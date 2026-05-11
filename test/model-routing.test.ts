import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveModelFromDepth } from "../src/dispatch/model-routing.ts";

describe("resolveModelFromDepth", () => {
  it("explicit model overrides depth", () => {
    assert.equal(resolveModelFromDepth(1, "custom-model"), "custom-model");
    assert.equal(resolveModelFromDepth(5, "custom-model"), "custom-model");
  });

  it("undefined depth returns undefined", () => {
    assert.equal(resolveModelFromDepth(undefined, undefined), undefined);
  });

  it("depth 1-2 returns work tier (sonnet)", () => {
    const m1 = resolveModelFromDepth(1, undefined)!;
    const m2 = resolveModelFromDepth(2, undefined)!;
    assert.ok(m1.includes("sonnet"), `depth 1: ${m1}`);
    assert.ok(m2.includes("sonnet"), `depth 2: ${m2}`);
  });

  it("depth 3 returns strong tier (sonnet)", () => {
    const m = resolveModelFromDepth(3, undefined)!;
    assert.ok(m.includes("sonnet"), `depth 3: ${m}`);
  });

  it("depth 4-5 returns flagship tier (opus)", () => {
    const m4 = resolveModelFromDepth(4, undefined)!;
    const m5 = resolveModelFromDepth(5, undefined)!;
    assert.ok(m4.includes("opus"), `depth 4: ${m4}`);
    assert.ok(m5.includes("opus"), `depth 5: ${m5}`);
  });
});
