import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildArgs, applyThinkingSuffix } from "../src/spawn/args.ts";
import type { AgentConfig } from "../src/types.ts";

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

describe("applyThinkingSuffix", () => {
  it("returns undefined when model is undefined", () => {
    assert.equal(applyThinkingSuffix(undefined, "medium"), undefined);
  });

  it("returns model unchanged when thinking is undefined", () => {
    assert.equal(applyThinkingSuffix("claude-sonnet-4", undefined), "claude-sonnet-4");
  });

  it("returns model unchanged when thinking is 'off'", () => {
    assert.equal(applyThinkingSuffix("claude-sonnet-4", "off"), "claude-sonnet-4");
  });

  it("appends thinking suffix to bare model", () => {
    assert.equal(applyThinkingSuffix("claude-sonnet-4", "medium"), "claude-sonnet-4:medium");
  });

  it("does not double-apply suffix when model already has a thinking level", () => {
    assert.equal(applyThinkingSuffix("claude-sonnet-4:high", "medium"), "claude-sonnet-4:high");
  });

  it("does not treat arbitrary colon suffixes as thinking levels", () => {
    // "claude-sonnet-4:custom" — "custom" is not a known thinking level
    assert.equal(applyThinkingSuffix("claude-sonnet-4:custom", "medium"), "claude-sonnet-4:custom:medium");
  });
});

describe("buildArgs", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanups.splice(0)) fn();
  });

  it("builds base args with --mode json -p and --no-session", () => {
    const agent = makeAgent();
    const { args, cleanup } = buildArgs({ agent, task: "Do a thing", cwd: "/tmp" });
    cleanups.push(cleanup);

    assert.ok(args.includes("--mode"));
    assert.ok(args.includes("json"));
    assert.ok(args.includes("-p"));
    assert.ok(args.includes("--no-session"));
  });

  it("includes task text in args", () => {
    const agent = makeAgent();
    const { args, cleanup } = buildArgs({ agent, task: "Do a thing", cwd: "/tmp" });
    cleanups.push(cleanup);

    assert.ok(args.some((a) => a.includes("Do a thing")));
  });

  it("applies thinking suffix from agent config", () => {
    const agent = makeAgent({ model: "claude-sonnet-4", thinking: "medium" });
    const { args, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    cleanups.push(cleanup);

    const modelIdx = args.indexOf("--model");
    assert.ok(modelIdx !== -1, "should have --model flag");
    assert.equal(args[modelIdx + 1], "claude-sonnet-4:medium");
  });

  it("does not apply thinking suffix when model already has one", () => {
    const agent = makeAgent({ model: "claude-sonnet-4:high", thinking: "medium" });
    const { args, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    cleanups.push(cleanup);

    const modelIdx = args.indexOf("--model");
    assert.ok(modelIdx !== -1);
    assert.equal(args[modelIdx + 1], "claude-sonnet-4:high");
  });

  it("model override takes precedence over agent.model", () => {
    const agent = makeAgent({ model: "claude-haiku" });
    const { args, cleanup } = buildArgs({ agent, task: "task", model: "claude-opus-4", cwd: "/tmp" });
    cleanups.push(cleanup);

    const modelIdx = args.indexOf("--model");
    assert.ok(modelIdx !== -1);
    assert.equal(args[modelIdx + 1], "claude-opus-4");
  });

  it("sets SIMPLE_SUBS_CHILD env var", () => {
    const agent = makeAgent();
    const { env, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    cleanups.push(cleanup);

    assert.equal(env["SIMPLE_SUBS_CHILD"], "1");
  });

  it("sets MCP_DIRECT_TOOLS to __none__ when no mcpDirectTools", () => {
    const agent = makeAgent();
    const { env, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    cleanups.push(cleanup);

    assert.equal(env["MCP_DIRECT_TOOLS"], "__none__");
  });

  it("sets MCP_DIRECT_TOOLS when mcpDirectTools is provided", () => {
    const agent = makeAgent({ mcpDirectTools: ["tool-a", "tool-b"] });
    const { env, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    cleanups.push(cleanup);

    assert.equal(env["MCP_DIRECT_TOOLS"], "tool-a,tool-b");
  });

  it("calls cleanup without error", () => {
    const agent = makeAgent({ systemPrompt: "You are helpful." });
    const { cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    assert.doesNotThrow(cleanup);
    // Second call should also be safe (best-effort rmSync)
    assert.doesNotThrow(cleanup);
  });

  it("writes session file dir when sessionFile is provided", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-test-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const sessionFile = path.join(tmpDir, "subdir", "session.json");
    const agent = makeAgent();
    const { args, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp", sessionFile });
    cleanups.push(cleanup);

    assert.ok(args.includes("--session"));
    assert.ok(args.includes(sessionFile));
    // The directory should have been created
    assert.ok(fs.existsSync(path.dirname(sessionFile)));
  });

  it("adds --no-skills when inheritSkills is false", () => {
    const agent = makeAgent({ inheritSkills: false });
    const { args, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    cleanups.push(cleanup);

    assert.ok(args.includes("--no-skills"));
  });

  it("does not add --no-skills when inheritSkills is true", () => {
    const agent = makeAgent({ inheritSkills: true });
    const { args, cleanup } = buildArgs({ agent, task: "task", cwd: "/tmp" });
    cleanups.push(cleanup);

    assert.ok(!args.includes("--no-skills"));
  });
});
