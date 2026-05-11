// Output file handling — write, snapshot, detect agent-written, format reference

import * as fs from "node:fs";
import * as path from "node:path";
import type { OutputSnapshot, OutputReference } from "../types.ts";

// ─── Helpers ────────────────────────────────────────────────────────────────

function countLines(text: string): number {
  if (!text) return 0;
  const matches = text.match(/\r\n|\r|\n/g);
  return (matches?.length ?? 0) + (/[\r\n]$/.test(text) ? 0 : 1);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  return `${value.toFixed(1)} ${units[unitIdx]}`;
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Stat the output file before spawn so we can detect whether the agent wrote it.
 * Returns exists=false if the file doesn't exist yet (expected for new outputs).
 */
export async function snapshotOutput(outputPath: string): Promise<OutputSnapshot> {
  try {
    const stat = await fs.promises.stat(outputPath);
    return { exists: true, mtime: stat.mtimeMs, size: stat.size };
  } catch {
    return { exists: false };
  }
}

/**
 * After spawn completes, determine what to return as the final output content.
 *
 * Detection logic:
 *   - If the file's mtime or size changed since `before`, the agent wrote it → read it
 *   - Otherwise, write `agentOutput` to the path ourselves
 *
 * Returns:
 *   content    — the final content (either what the agent wrote or agentOutput)
 *   savedPath  — path the content was saved to (if saving happened)
 *   error      — error message if read/write failed
 */
export async function resolveOutput(
  outputPath: string,
  agentOutput: string,
  before: OutputSnapshot,
): Promise<{ content: string; savedPath?: string; error?: string }> {
  // Check current state of the file
  let agentWroteFile = false;
  try {
    const stat = await fs.promises.stat(outputPath);
    agentWroteFile =
      !before.exists ||
      stat.mtimeMs !== before.mtime ||
      stat.size !== before.size;
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return {
        content: agentOutput,
        error: `Failed to inspect output file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    // File doesn't exist — agent did not write it
  }

  if (agentWroteFile) {
    // Agent wrote the file — read and return its content
    try {
      const content = await fs.promises.readFile(outputPath, "utf-8");
      return { content, savedPath: outputPath };
    } catch (err) {
      return {
        content: agentOutput,
        error: `Failed to read agent-written output file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // Agent did not write the file — persist agentOutput ourselves
  try {
    await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.promises.writeFile(outputPath, agentOutput, "utf-8");
    return { content: agentOutput, savedPath: outputPath };
  } catch (err) {
    return {
      content: agentOutput,
      error: `Failed to write output file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Build an OutputReference descriptor for the saved file.
 * Used by file-only output mode to return a compact reference instead of inline content.
 */
export function formatOutputReference(savedPath: string, content: string): OutputReference {
  const absolutePath = path.resolve(savedPath);
  const bytes = Buffer.byteLength(content, "utf-8");
  const lines = countLines(content);
  return {
    path: absolutePath,
    bytes,
    lines,
    message: `Output saved to: ${absolutePath} (${formatBytes(bytes)}, ${lines} ${lines === 1 ? "line" : "lines"}). Read this file if needed.`,
  };
}
