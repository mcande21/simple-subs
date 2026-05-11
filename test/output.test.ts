import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { snapshotOutput, resolveOutput, formatOutputReference } from "../src/spawn/output.ts";

describe("snapshotOutput", () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = undefined;
    }
  });

  it("returns exists: false for a missing file", async () => {
    const snapshot = await snapshotOutput("/nonexistent/path/file.md");
    assert.deepEqual(snapshot, { exists: false });
  });

  it("returns exists: true with mtime and size for an existing file", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-output-test-"));
    const filePath = path.join(tmpDir, "output.md");
    fs.writeFileSync(filePath, "hello world");

    const snapshot = await snapshotOutput(filePath);
    assert.equal(snapshot.exists, true);
    assert.ok(typeof snapshot.mtime === "number" && snapshot.mtime > 0);
    assert.ok(typeof snapshot.size === "number" && snapshot.size > 0);
  });

  it("size reflects actual file content length", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-output-test-"));
    const filePath = path.join(tmpDir, "output.md");
    const content = "exactly this";
    fs.writeFileSync(filePath, content);

    const snapshot = await snapshotOutput(filePath);
    assert.equal(snapshot.size, Buffer.byteLength(content, "utf-8"));
  });
});

describe("formatOutputReference", () => {
  it("calculates bytes correctly", () => {
    const content = "hello";
    const ref = formatOutputReference("/tmp/test.md", content);
    assert.equal(ref.bytes, Buffer.byteLength(content, "utf-8"));
  });

  it("counts lines correctly for single line (no newline)", () => {
    const ref = formatOutputReference("/tmp/test.md", "one line");
    assert.equal(ref.lines, 1);
  });

  it("counts lines correctly for multi-line content", () => {
    const ref = formatOutputReference("/tmp/test.md", "line1\nline2\nline3");
    assert.equal(ref.lines, 3);
  });

  it("uses singular 'line' in message for single line", () => {
    const ref = formatOutputReference("/tmp/test.md", "one line");
    assert.ok(ref.message.includes("1 line)"), `expected '1 line)' in: ${ref.message}`);
  });

  it("uses plural 'lines' in message for multiple lines", () => {
    const ref = formatOutputReference("/tmp/test.md", "line1\nline2");
    assert.ok(ref.message.includes("lines)"), `expected 'lines)' in: ${ref.message}`);
  });

  it("includes the path in the message", () => {
    const ref = formatOutputReference("/tmp/some/path.md", "content");
    assert.ok(ref.message.includes("/tmp/some/path.md"));
  });

  it("resolves relative paths to absolute", () => {
    const ref = formatOutputReference("relative/path.md", "content");
    assert.ok(path.isAbsolute(ref.path));
  });
});

describe("resolveOutput", () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = undefined;
    }
  });

  it("writes agentOutput to file when agent did not write it (file missing before)", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-output-test-"));
    const outputPath = path.join(tmpDir, "result.md");
    const before = { exists: false };

    const { content, savedPath, error } = await resolveOutput(outputPath, "agent result", before);
    assert.equal(error, undefined);
    assert.equal(content, "agent result");
    assert.equal(savedPath, outputPath);
    assert.equal(fs.readFileSync(outputPath, "utf-8"), "agent result");
  });

  it("creates missing parent directories when writing", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-output-test-"));
    const outputPath = path.join(tmpDir, "nested", "deep", "result.md");
    const before = { exists: false };

    const { content, error } = await resolveOutput(outputPath, "nested result", before);
    assert.equal(error, undefined);
    assert.equal(content, "nested result");
    assert.ok(fs.existsSync(outputPath));
  });

  it("reads file when agent wrote it (mtime changed)", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-output-test-"));
    const outputPath = path.join(tmpDir, "result.md");

    // Pre-create file and snapshot it
    fs.writeFileSync(outputPath, "old content");
    const statBefore = fs.statSync(outputPath);
    const before = { exists: true, mtime: statBefore.mtimeMs, size: statBefore.size };

    // Simulate agent writing new content (ensure mtime differs by touching the file)
    // Small sleep to guarantee mtime difference on systems with low-res clocks
    await new Promise((r) => setTimeout(r, 10));
    fs.writeFileSync(outputPath, "agent wrote this");

    const { content, savedPath, error } = await resolveOutput(outputPath, "orchestrator fallback", before);
    assert.equal(error, undefined);
    assert.equal(content, "agent wrote this");
    assert.equal(savedPath, outputPath);
  });

  it("reads file when agent wrote it (file didn't exist before, now it does)", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-output-test-"));
    const outputPath = path.join(tmpDir, "result.md");
    const before = { exists: false };

    // Agent creates the file
    fs.writeFileSync(outputPath, "agent created this");

    const { content, error } = await resolveOutput(outputPath, "fallback", before);
    assert.equal(error, undefined);
    // File exists and before.exists=false → agent wrote it → read from file
    assert.equal(content, "agent created this");
  });
});
