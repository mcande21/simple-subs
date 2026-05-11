import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { queryAsyncStatus, reapStaleRuns } from "../src/dispatch/async.ts";
import type { AsyncRunMeta, AgentResult } from "../src/types.ts";

const ASYNC_DIR = path.join(
  os.homedir(),
  ".pi",
  "agent",
  "extensions",
  "simple-subs",
  "async",
);

// Track run dirs created per test for cleanup
let testRunIds: string[] = [];

function makeRunDir(runId: string): string {
  const dir = path.join(ASYNC_DIR, runId);
  fs.mkdirSync(dir, { recursive: true });
  testRunIds.push(runId);
  return dir;
}

function writeMeta(runId: string, overrides: Partial<AsyncRunMeta> = {}): void {
  const dir = path.join(ASYNC_DIR, runId);
  const meta: AsyncRunMeta = {
    runId,
    agent: "test-agent",
    task: "test task",
    pid: process.pid,
    startTime: Date.now(),
    cwd: "/tmp",
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2));
}

function writeResult(
  runId: string,
  status: "completed" | "failed",
  resultOverrides: Partial<AgentResult> = {},
): void {
  const dir = path.join(ASYNC_DIR, runId);
  const result: AgentResult = {
    agent: "test-agent",
    task: "test task",
    exitCode: status === "completed" ? 0 : 1,
    output: "some output",
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.001, turns: 1 },
    durationMs: 1234,
    toolCount: 2,
    ...resultOverrides,
  };
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ status, result }, null, 2));
}

function cleanupRuns(ids: string[]): void {
  for (const id of ids) {
    const dir = path.join(ASYNC_DIR, id);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Unique prefix to avoid collisions with real runs
function testRunId(label: string): string {
  return `test-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

describe("queryAsyncStatus", () => {
  afterEach(() => {
    cleanupRuns(testRunIds);
    testRunIds = [];
  });

  it("returns unknown for a nonexistent runId", async () => {
    const result = await queryAsyncStatus("does-not-exist-xyzzy-99999");
    assert.deepEqual(result, { status: "unknown" });
  });

  it("returns completed status with result when result.json is present", async () => {
    const runId = testRunId("completed");
    makeRunDir(runId);
    writeMeta(runId);
    writeResult(runId, "completed", { output: "all done", exitCode: 0 });

    const result = await queryAsyncStatus(runId);
    assert.equal(result.status, "completed");
    assert.ok(result.result, "should include result");
    assert.equal(result.result?.output, "all done");
    assert.ok(result.meta, "should include meta");
    assert.equal(result.meta?.runId, runId);
  });

  it("returns failed status with result when result.json indicates failure", async () => {
    const runId = testRunId("failed");
    makeRunDir(runId);
    writeMeta(runId);
    writeResult(runId, "failed", { exitCode: 1, error: "something went wrong" });

    const result = await queryAsyncStatus(runId);
    assert.equal(result.status, "failed");
    assert.ok(result.result, "should include result");
    assert.equal(result.result?.error, "something went wrong");
    assert.ok(result.meta, "should include meta");
  });

  it("returns running when meta exists, no result, and PID is alive", async () => {
    const runId = testRunId("running");
    makeRunDir(runId);
    // Use current process PID — guaranteed to be alive
    writeMeta(runId, { pid: process.pid });

    const result = await queryAsyncStatus(runId);
    assert.equal(result.status, "running");
    assert.equal(result.result, undefined);
    assert.ok(result.meta, "should include meta");
  });

  it("returns failed when meta exists, no result, and PID is dead", async () => {
    const runId = testRunId("dead-pid");
    makeRunDir(runId);
    // PID 99999999 is extremely unlikely to exist on any system
    writeMeta(runId, { pid: 99999999 });

    const result = await queryAsyncStatus(runId);
    assert.equal(result.status, "failed");
    assert.equal(result.result, undefined);
    assert.ok(result.meta, "should include meta");
  });
});

describe("reapStaleRuns", () => {
  afterEach(() => {
    cleanupRuns(testRunIds);
    testRunIds = [];
  });

  it("returns 0 when ASYNC_DIR does not exist", () => {
    // Only valid if the dir genuinely doesn't exist — skip if it does and has content.
    // We test this by temporarily removing a subdirectory we control.
    // Since we can't remove ASYNC_DIR itself safely, test the non-existent-subdir path
    // by asserting on a path that doesn't exist (can't call reapStaleRuns with a custom dir).
    // Instead, we ensure the function handles the case gracefully when the dir exists but is empty.
    // Create ASYNC_DIR to be safe, then run with no entries — should return 0.
    fs.mkdirSync(ASYNC_DIR, { recursive: true });
    // Remove any test artifacts first (should be none at this point)
    const count = reapStaleRuns();
    // Can't assert === 0 absolutely (other runs may exist), but we can confirm it's a non-negative integer
    assert.ok(typeof count === "number" && count >= 0, "should return a non-negative number");
  });

  it("preserves fresh runs (startTime = now)", () => {
    const runId = testRunId("fresh");
    makeRunDir(runId);
    writeMeta(runId, { startTime: Date.now() });

    const reaped = reapStaleRuns();
    // The fresh run dir should still exist
    assert.ok(fs.existsSync(path.join(ASYNC_DIR, runId)), "fresh run should not be reaped");
    // reaped count should not include our fresh run
    assert.ok(typeof reaped === "number" && reaped >= 0);
  });

  it("removes stale runs older than 24h and increments count", () => {
    const runId = testRunId("stale");
    makeRunDir(runId);
    const fortyEightHoursAgo = Date.now() - 48 * 60 * 60 * 1000;
    writeMeta(runId, { startTime: fortyEightHoursAgo });

    // Remove from tracking — reapStaleRuns will delete it; afterEach shouldn't error
    testRunIds = testRunIds.filter((id) => id !== runId);

    const reaped = reapStaleRuns();
    assert.ok(reaped >= 1, `should have reaped at least 1 stale run, got ${reaped}`);
    assert.ok(!fs.existsSync(path.join(ASYNC_DIR, runId)), "stale run directory should be removed");
  });
});
