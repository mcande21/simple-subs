// Unit tests for spawnAgent (spawn/process.ts).
//
// mock.module is not available in Node 24's node:test, and child_process named
// imports are frozen ESM bindings that can't be patched after load. Instead we
// use real child_process.spawn with a fake "pi" shell script injected at the
// front of PATH via SpawnConfig.env. Each test writes a tiny script that emits
// specific JSON event lines, giving us full control over what spawnAgent parses
// without touching the source under test.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnAgent } from "../src/spawn/process.ts";
import type { AgentConfig, SpawnConfig, AgentProgress } from "../src/types.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeAgent(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    name: "test-agent",
    description: "A test agent",
    systemPrompt: "",
    systemPromptMode: "append",
    inheritProjectContext: false,
    inheritSkills: false,
    filePath: "/fake/path/agent.md",
    source: "user",
    ...overrides,
  };
}

/**
 * Write a shell script to `dir/pi` that prints `lines` to stdout then exits
 * with `exitCode`. Each line is written via a separate `printf` call to avoid
 * shell quoting issues with JSON content.
 */
function writeFakePi(dir: string, lines: string[], exitCode = 0): void {
  const body = lines
    .map((l) => `printf '%s\\n' ${JSON.stringify(l)}`)
    .join("\n");
  const script = `#!/bin/sh\n${body}\nexit ${exitCode}\n`;
  fs.writeFileSync(path.join(dir, "pi"), script, { mode: 0o755 });
}

/**
 * Write a fake pi that emits lines to stdout then writes `stderrLine` to
 * stderr and exits with `exitCode`.
 */
function writeFakePiWithStderr(
  dir: string,
  stdoutLines: string[],
  stderrLine: string,
  exitCode: number,
): void {
  const body = stdoutLines
    .map((l) => `printf '%s\\n' ${JSON.stringify(l)}`)
    .join("\n");
  const script = `#!/bin/sh\n${body}\nprintf '%s\\n' ${JSON.stringify(stderrLine)} >&2\nexit ${exitCode}\n`;
  fs.writeFileSync(path.join(dir, "pi"), script, { mode: 0o755 });
}

/** Build a minimal SpawnConfig that injects a fake pi binary dir into PATH. */
function makeConfig(
  fakePiDir: string,
  overrides: Partial<SpawnConfig> = {},
): SpawnConfig {
  return {
    agent: makeAgent(),
    task: "do something",
    cwd: os.tmpdir(),
    env: { PATH: `${fakePiDir}:${process.env["PATH"] ?? ""}` },
    ...overrides,
  };
}

// Canned JSON event builders
function toolStartEvt(toolName: string): string {
  return JSON.stringify({ type: "tool_execution_start", toolName });
}

function toolEndEvt(): string {
  return JSON.stringify({ type: "tool_execution_end" });
}

function messageEndEvt(opts: {
  text?: string;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
  hasToolCall?: boolean;
}): string {
  const content: unknown[] = [];
  if (opts.text !== undefined) content.push({ type: "text", text: opts.text });
  if (opts.hasToolCall) content.push({ type: "toolCall", name: "some_tool" });

  const message: Record<string, unknown> = {
    role: "assistant",
    content,
    stopReason: opts.stopReason ?? "stop",
  };
  if (opts.model) message["model"] = opts.model;
  if (opts.errorMessage) message["errorMessage"] = opts.errorMessage;
  if (opts.usage) message["usage"] = opts.usage;

  return JSON.stringify({ type: "message_end", message });
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

let tmpRoot: string;

before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-process-test-"));
});

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("spawnAgent", () => {
  // -------------------------------------------------------------------------
  // Basic flow
  // -------------------------------------------------------------------------

  it("returns exitCode 0 and output on a clean stop", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      messageEndEvt({ text: "hello world", model: "claude-test", stopReason: "stop" }),
    ]);

    const result = await spawnAgent(makeConfig(dir));

    assert.equal(result.exitCode, 0);
    assert.equal(result.output, "hello world");
  });

  // -------------------------------------------------------------------------
  // Output text extraction
  // -------------------------------------------------------------------------

  it("extracts text from message_end content array", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      messageEndEvt({ text: "final answer", stopReason: "stop" }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.output, "final answer");
  });

  it("uses the last assistant text when multiple message_end events fire", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      messageEndEvt({ text: "intermediate", model: "claude-test" }),
      toolStartEvt("bash"),
      toolEndEvt(),
      messageEndEvt({ text: "final", stopReason: "stop" }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.output, "final");
  });

  it("returns empty output when message has no text content", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    // message_end with no content at all
    writeFakePi(dir, [
      JSON.stringify({
        type: "message_end",
        message: { role: "assistant", content: [], stopReason: "stop" },
      }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.output, "");
  });

  // -------------------------------------------------------------------------
  // Usage accumulation
  // -------------------------------------------------------------------------

  it("accumulates usage across multiple message_end events", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      messageEndEvt({
        text: "turn 1",
        usage: { input: 100, output: 50, cacheRead: 10, cacheWrite: 5, cost: { total: 0.01 } },
      }),
      toolStartEvt("bash"),
      toolEndEvt(),
      messageEndEvt({
        text: "turn 2",
        stopReason: "stop",
        usage: { input: 200, output: 80, cacheRead: 20, cacheWrite: 8, cost: { total: 0.02 } },
      }),
    ]);

    const result = await spawnAgent(makeConfig(dir));

    assert.equal(result.usage.input, 300);
    assert.equal(result.usage.output, 130);
    assert.equal(result.usage.cacheRead, 30);
    assert.equal(result.usage.cacheWrite, 13);
    assert.ok(Math.abs(result.usage.cost - 0.03) < 0.0001, "cost should sum");
    assert.equal(result.usage.turns, 2);
  });

  it("handles missing usage fields gracefully (partial usage object)", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      messageEndEvt({
        text: "hi",
        stopReason: "stop",
        usage: { input: 50 }, // output, cacheRead, etc. absent
      }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.usage.input, 50);
    assert.equal(result.usage.output, 0);
    assert.equal(result.usage.cacheRead, 0);
    assert.equal(result.usage.cost, 0);
  });

  // -------------------------------------------------------------------------
  // Model capture
  // -------------------------------------------------------------------------

  it("captures model from the first message_end that reports it", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      messageEndEvt({ text: "t1", model: "claude-first" }),
      toolStartEvt("bash"),
      toolEndEvt(),
      messageEndEvt({ text: "t2", model: "claude-second", stopReason: "stop" }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.model, "claude-first");
  });

  // -------------------------------------------------------------------------
  // Tool counting
  // -------------------------------------------------------------------------

  it("counts tool executions", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      toolStartEvt("bash"),
      toolEndEvt(),
      toolStartEvt("read_file"),
      toolEndEvt(),
      messageEndEvt({ text: "done", stopReason: "stop" }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.toolCount, 2);
  });

  // -------------------------------------------------------------------------
  // Error handling
  // -------------------------------------------------------------------------

  it("captures errorMessage from message_end", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      messageEndEvt({
        stopReason: "stop",
        errorMessage: "something went wrong",
      }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.error, "something went wrong");
  });

  it("uses stderr content as error when process exits non-zero with no JSON error", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePiWithStderr(dir, [], "fatal: binary exploded", 1);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.exitCode, 1);
    assert.equal(result.error, "fatal: binary exploded");
  });

  it("propagates non-zero exit code", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePiWithStderr(dir, [], "crash", 2);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.exitCode, 2);
  });

  // -------------------------------------------------------------------------
  // Robustness: non-JSON and empty lines
  // -------------------------------------------------------------------------

  it("silently ignores non-JSON stdout lines", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      "this is not json",
      "also not: {broken",
      messageEndEvt({ text: "good", stopReason: "stop" }),
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, "good");
  });

  it("skips empty and whitespace-only lines", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    // Include blank lines between real events
    writeFakePi(dir, [
      "",
      "   ",
      messageEndEvt({ text: "ok", stopReason: "stop" }),
      "",
    ]);

    const result = await spawnAgent(makeConfig(dir));
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, "ok");
  });

  // -------------------------------------------------------------------------
  // Progress callbacks
  // -------------------------------------------------------------------------

  it("fires progress callbacks with correct statuses", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [
      toolStartEvt("bash"),
      toolEndEvt(),
      messageEndEvt({ text: "done", stopReason: "stop" }),
    ]);

    const statuses: AgentProgress["status"][] = [];
    const result = await spawnAgent(
      makeConfig(dir, {
        onProgress(p) {
          statuses.push(p.status);
        },
      }),
    );

    assert.equal(result.exitCode, 0);
    assert.ok(statuses.includes("starting"), "should fire starting");
    assert.ok(statuses.includes("running"), "should fire running");
    assert.ok(statuses.includes("completed"), "should fire completed");
  });

  it("fires 'failed' progress status on non-zero exit", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePiWithStderr(dir, [], "oops", 1);

    const statuses: AgentProgress["status"][] = [];
    await spawnAgent(
      makeConfig(dir, {
        onProgress(p) {
          statuses.push(p.status);
        },
      }),
    );

    assert.ok(statuses.includes("failed"), "should fire failed on error exit");
  });

  it("reports agent name in progress events", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    writeFakePi(dir, [messageEndEvt({ text: "hi", stopReason: "stop" })]);

    const names: string[] = [];
    await spawnAgent(
      makeConfig(dir, {
        agent: makeAgent({ name: "my-special-agent" }),
        onProgress(p) {
          names.push(p.agent);
        },
      }),
    );

    assert.ok(names.every((n) => n === "my-special-agent"));
  });

  // -------------------------------------------------------------------------
  // Abort signal
  // -------------------------------------------------------------------------

  it("sets interrupted when aborted via AbortSignal", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    // Write a script that sleeps long enough to be killed
    const script = `#!/bin/sh\nsleep 30\n`;
    fs.writeFileSync(path.join(dir, "pi"), script, { mode: 0o755 });

    const controller = new AbortController();
    const promise = spawnAgent(makeConfig(dir, { signal: controller.signal }));

    // Abort after a short delay to let the process start
    await new Promise<void>((r) => setTimeout(r, 80));
    controller.abort();

    const result = await promise;
    assert.equal(result.interrupted, true);
  });

  it("aborts immediately when signal is already aborted", async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "t-"));
    const script = `#!/bin/sh\nsleep 30\n`;
    fs.writeFileSync(path.join(dir, "pi"), script, { mode: 0o755 });

    const controller = new AbortController();
    controller.abort(); // pre-aborted

    const result = await spawnAgent(makeConfig(dir, { signal: controller.signal }));
    assert.equal(result.interrupted, true);
  });
});
