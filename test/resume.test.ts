import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectResumes, writeMergedResume } from "../src/dispatch/resume.ts";
import type { AgentResult, TokenUsage } from "../src/types.ts";

function makeUsage(): TokenUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 };
}

function makeResult(overrides: Partial<AgentResult> = {}): AgentResult {
  return { agent: "test", task: "", exitCode: 0, output: "", usage: makeUsage(), durationMs: 0, toolCount: 0, ...overrides };
}

let tmpDir: string | undefined;

function makeTmp(): string {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-resume-test-"));
  return tmpDir;
}

afterEach(() => {
  if (tmpDir) { fs.rmSync(tmpDir, { recursive: true, force: true }); tmpDir = undefined; }
});

describe("collectResumes", () => {
  it("returns undefined when no results have resumePath", () => {
    const result = collectResumes([makeResult(), makeResult()]);
    assert.equal(result, undefined);
  });

  it("collects paths from results that have resumePath", () => {
    const dir = makeTmp();
    const p1 = path.join(dir, "scout-resume.md");
    const p2 = path.join(dir, "build-resume.md");
    fs.writeFileSync(p1, "scout findings");
    fs.writeFileSync(p2, "build findings");

    const result = collectResumes([
      makeResult({ resumePath: p1 }),
      makeResult(),
      makeResult({ resumePath: p2 }),
    ]);

    assert.ok(result);
    assert.deepEqual(result.paths, [p1, p2]);
  });

  it("merges content with labeled sections", () => {
    const dir = makeTmp();
    const p1 = path.join(dir, "garrus-resume.md");
    const p2 = path.join(dir, "liara-resume.md");
    fs.writeFileSync(p1, "Garrus found things");
    fs.writeFileSync(p2, "Liara found other things");

    const result = collectResumes([
      makeResult({ resumePath: p1 }),
      makeResult({ resumePath: p2 }),
    ]);

    assert.ok(result?.merged);
    assert.ok(result.merged.includes("### garrus-resume"));
    assert.ok(result.merged.includes("Garrus found things"));
    assert.ok(result.merged.includes("### liara-resume"));
    assert.ok(result.merged.includes("Liara found other things"));
  });

  it("skips unreadable resume files", () => {
    const result = collectResumes([
      makeResult({ resumePath: "/tmp/nonexistent-resume-file.md" }),
    ]);

    assert.ok(result);
    assert.equal(result.paths.length, 1);
    assert.equal(result.merged, undefined);
  });

  it("skips empty resume files", () => {
    const dir = makeTmp();
    const p = path.join(dir, "empty-resume.md");
    fs.writeFileSync(p, "   ");

    const result = collectResumes([makeResult({ resumePath: p })]);

    assert.ok(result);
    assert.equal(result.merged, undefined);
  });

  it("truncates resumes exceeding token budget", () => {
    const dir = makeTmp();
    const p = path.join(dir, "verbose-resume.md");
    const longContent = "x".repeat(7000);
    fs.writeFileSync(p, longContent);

    const result = collectResumes([makeResult({ resumePath: p })]);

    assert.ok(result?.merged);
    assert.ok(result.merged.includes("[resume truncated"));
    assert.ok(result.merged.length < 7000);
  });

  it("does not truncate resumes within budget", () => {
    const dir = makeTmp();
    const p = path.join(dir, "short-resume.md");
    fs.writeFileSync(p, "Brief findings");

    const result = collectResumes([makeResult({ resumePath: p })]);

    assert.ok(result?.merged);
    assert.ok(!result.merged.includes("[resume truncated"));
  });
});

describe("writeMergedResume", () => {
  it("writes merged content to outputDir", () => {
    const dir = makeTmp();
    const resumes = { paths: ["/tmp/a.md"], merged: "merged content" };

    const result = writeMergedResume(resumes, dir);

    assert.ok(result);
    assert.ok(result.endsWith("merged-resume.md"));
    const content = fs.readFileSync(result, "utf-8");
    assert.ok(content.includes("merged content"));
    assert.ok(content.includes("# Merged Context Resumes"));
  });

  it("creates output directory if missing", () => {
    const dir = path.join(makeTmp(), "nested", "dir");

    const result = writeMergedResume({ paths: [], merged: "test" }, dir);

    assert.ok(result);
    assert.ok(fs.existsSync(result));
  });

  it("returns undefined when no merged content", () => {
    const result = writeMergedResume({ paths: ["/tmp/a.md"] }, makeTmp());
    assert.equal(result, undefined);
  });
});
