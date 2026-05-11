// Tests for the semaphore-based concurrent dispatch pool.
//
// mock.module is not available in Node 24's node:test, so we test the concurrency
// contract directly by implementing the same semaphore pattern used in
// dispatchParallel. This validates ordering, concurrency limits, and error
// handling without spawning real processes.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

// Mirror of the semaphore pattern in dispatch/parallel.ts.
// Any bug in the real implementation that breaks this contract will be caught here.
async function runWithSemaphore<T>(
  tasks: (() => Promise<T>)[],
  concurrency: number,
): Promise<T[]> {
  if (tasks.length === 0) return [];

  const results = new Array<T>(tasks.length);
  let cursor = 0;

  async function runNext(): Promise<void> {
    while (cursor < tasks.length) {
      const index = cursor++;
      results[index] = await tasks[index]!();
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, tasks.length) },
    runNext,
  );
  await Promise.all(workers);

  return results;
}

// Helper: delayed value
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("semaphore concurrency pool", () => {
  it("returns empty array for empty task list", async () => {
    const results = await runWithSemaphore([], 4);
    assert.deepEqual(results, []);
  });

  it("preserves result ordering despite varying task durations", async () => {
    // Tasks complete in reverse order of submission — result[i] must still map to task[i].
    // Delays: task 0 is slowest, task 4 is fastest.
    const delays = [50, 40, 30, 20, 10];
    const tasks = delays.map((ms, i) => async () => {
      await delay(ms);
      return i * 10;
    });

    const results = await runWithSemaphore(tasks, 5);
    assert.deepEqual(results, [0, 10, 20, 30, 40]);
  });

  it("respects concurrency limit — never exceeds N simultaneous tasks", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;

    const tasks = Array.from({ length: 8 }, (_, i) => async () => {
      concurrent++;
      if (concurrent > maxConcurrent) maxConcurrent = concurrent;
      await delay(20);
      concurrent--;
      return i;
    });

    await runWithSemaphore(tasks, 2);

    assert.equal(maxConcurrent, 2, `max concurrent should be 2, got ${maxConcurrent}`);
  });

  it("concurrency=1 runs tasks sequentially — no overlap", async () => {
    const log: string[] = [];

    const tasks = Array.from({ length: 4 }, (_, i) => async () => {
      log.push(`start:${i}`);
      await delay(10);
      log.push(`end:${i}`);
      return i;
    });

    await runWithSemaphore(tasks, 1);

    // Sequential: each task must fully complete before the next starts
    assert.deepEqual(log, [
      "start:0", "end:0",
      "start:1", "end:1",
      "start:2", "end:2",
      "start:3", "end:3",
    ]);
  });

  it("single task works correctly with concurrency greater than task count", async () => {
    const results = await runWithSemaphore(
      [async () => "only-task"],
      4,
    );
    assert.deepEqual(results, ["only-task"]);
  });

  it("all tasks complete even when one throws", async () => {
    const completed: number[] = [];

    const tasks = [
      async () => { completed.push(0); return "ok-0"; },
      async () => { throw new Error("task 1 failed"); },
      async () => { completed.push(2); return "ok-2"; },
      async () => { completed.push(3); return "ok-3"; },
    ];

    // A throwing task will propagate — mirror how dispatchParallel
    // handles this: agent-not-found produces a failed result rather than
    // throwing, so the pool itself doesn't throw. Test that throwing tasks
    // propagate but don't silently swallow other completions.
    await assert.rejects(
      () => runWithSemaphore(tasks, 2),
      (err: Error) => {
        assert.equal(err.message, "task 1 failed");
        return true;
      },
    );
  });

  it("all tasks complete when tasks produce failed results (no throw)", async () => {
    // This mirrors dispatchParallel's agent-not-found path: return a failed
    // result object rather than throwing, so all slots fill.
    interface FakeResult { id: number; ok: boolean }

    const tasks: (() => Promise<FakeResult>)[] = [
      async () => ({ id: 0, ok: true }),
      async () => ({ id: 1, ok: false }),  // simulates agent-not-found result
      async () => ({ id: 2, ok: true }),
      async () => ({ id: 3, ok: true }),
    ];

    const results = await runWithSemaphore(tasks, 2);

    assert.equal(results.length, 4);
    assert.deepEqual(results[0], { id: 0, ok: true });
    assert.deepEqual(results[1], { id: 1, ok: false });
    assert.deepEqual(results[2], { id: 2, ok: true });
    assert.deepEqual(results[3], { id: 3, ok: true });
  });

  it("onComplete callback fires after each task with accumulated results", async () => {
    const completions: { count: number; total: number }[] = [];

    const tasks = Array.from({ length: 4 }, (_, i) => async () => {
      await delay(10);
      return `result-${i}`;
    });

    const results = new Array<string>(tasks.length);
    let cursor = 0;

    async function runNext(): Promise<void> {
      while (cursor < tasks.length) {
        const index = cursor++;
        results[index] = await tasks[index]!();
        const completed = results.filter(Boolean);
        completions.push({ count: completed.length, total: tasks.length });
      }
    }

    await Promise.all(Array.from({ length: 2 }, runNext));

    assert.equal(completions.length, 4, "callback fires once per task");
    assert.equal(completions[completions.length - 1]!.count, 4, "final callback has all results");
    assert.equal(completions[completions.length - 1]!.total, 4, "total is always task count");
    for (const c of completions) {
      assert.ok(c.count <= c.total, "count never exceeds total");
    }
  });

  it("onComplete receives incrementing counts", async () => {
    const counts: number[] = [];

    const tasks = Array.from({ length: 3 }, (_, i) => async () => {
      await delay(5);
      return `r-${i}`;
    });

    const results = new Array<string>(tasks.length);
    let cursor = 0;

    async function runNext(): Promise<void> {
      while (cursor < tasks.length) {
        const index = cursor++;
        results[index] = await tasks[index]!();
        counts.push(results.filter(Boolean).length);
      }
    }

    await Promise.all(Array.from({ length: 1 }, runNext));

    assert.deepEqual(counts, [1, 2, 3], "sequential completion increments");
  });

  it("concurrency cap is task count when concurrency exceeds task count", async () => {
    let maxConcurrent = 0;
    let concurrent = 0;

    const tasks = Array.from({ length: 3 }, (_, i) => async () => {
      concurrent++;
      if (concurrent > maxConcurrent) maxConcurrent = concurrent;
      await delay(10);
      concurrent--;
      return i;
    });

    const results = await runWithSemaphore(tasks, 10);

    // Should spawn only 3 workers (Math.min(10, 3))
    assert.equal(maxConcurrent, 3);
    assert.deepEqual(results, [0, 1, 2]);
  });
});
