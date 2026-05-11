// Async/background dispatch — spawn in background, notify on completion

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentResult, AsyncRunMeta } from "../types.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveAgent } from "../discover/agents.ts";
import { dispatchSingle } from "./single.ts";

export interface AsyncDispatchInput {
  agent: string;
  task: string;
  output?: string | false;
  outputMode?: "inline" | "file-only";
  model?: string;
  context?: "fresh" | "fork";
  cwd: string;
  ctx: ExtensionContext;
}

// ~/.pi/agent/extensions/simple-subs/async/
const ASYNC_DIR = path.join(
  os.homedir(),
  ".pi",
  "agent",
  "extensions",
  "simple-subs",
  "async",
);

function runDir(runId: string): string {
  return path.join(ASYNC_DIR, runId);
}

function metaPath(runId: string): string {
  return path.join(runDir(runId), "meta.json");
}

function resultPath(runId: string): string {
  return path.join(runDir(runId), "result.json");
}

function readJsonFile<T>(filePath: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return undefined;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface ResultFile {
  status: "completed" | "failed";
  result: AgentResult;
}

export async function dispatchAsync(
  input: AsyncDispatchInput,
): Promise<{ runId: string; status: "started" }> {
  const { agent: agentName, task, output, outputMode, model, context, cwd, ctx } = input;

  const runId = crypto.randomUUID().slice(0, 8);
  const dir = runDir(runId);
  fs.mkdirSync(dir, { recursive: true });

  const agentConfig = await resolveAgent(agentName, cwd);
  if (!agentConfig) {
    throw new Error(`Agent '${agentName}' not found`);
  }

  const meta: AsyncRunMeta = {
    runId,
    agent: agentName,
    task: task.slice(0, 500),
    pid: process.pid,
    startTime: Date.now(),
    cwd,
  };

  fs.writeFileSync(metaPath(runId), JSON.stringify(meta, null, 2));

  // Fire-and-forget: run in background without blocking the caller
  void (async () => {
    let status: "completed" | "failed" = "completed";
    let agentResult: AgentResult;

    try {
      agentResult = await dispatchSingle({
        agent: agentConfig,
        task,
        output,
        outputMode,
        model,
        context,
        cwd,
        ctx,
      });

      // Treat non-zero exit as failed
      if (agentResult.exitCode !== 0) {
        status = "failed";
      }
    } catch (err) {
      status = "failed";
      agentResult = {
        agent: agentName,
        task,
        exitCode: 1,
        output: "",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
        durationMs: Date.now() - meta.startTime,
        toolCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const resultFile: ResultFile = { status, result: agentResult };
    fs.writeFileSync(resultPath(runId), JSON.stringify(resultFile, null, 2));

    // Best-effort Pi event emission — ctx.ui may not be available in background
    try {
      const ui = (ctx as any).ui;
      if (ui && typeof ui.sendNotification === "function") {
        ui.sendNotification(`Async agent '${agentName}' ${status} (run ${runId})`);
      }
    } catch {
      // Notifications are best-effort
    }
  })();

  return { runId, status: "started" };
}

export async function queryAsyncStatus(runId: string): Promise<{
  status: "running" | "completed" | "failed" | "unknown";
  result?: AgentResult;
  meta?: AsyncRunMeta;
}> {
  const meta = readJsonFile<AsyncRunMeta>(metaPath(runId));

  if (!meta) {
    return { status: "unknown" };
  }

  const resultFile = readJsonFile<ResultFile>(resultPath(runId));

  if (resultFile) {
    return {
      status: resultFile.status,
      result: resultFile.result,
      meta,
    };
  }

  // Result not written yet — check if the process is still alive
  const alive = isProcessAlive(meta.pid);
  return {
    status: alive ? "running" : "failed",
    meta,
  };
}

const STALE_RUN_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

export function reapStaleRuns(): number {
  if (!fs.existsSync(ASYNC_DIR)) return 0;
  let reaped = 0;
  const now = Date.now();
  try {
    for (const entry of fs.readdirSync(ASYNC_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(ASYNC_DIR, entry.name);
      const meta = readJsonFile<AsyncRunMeta>(path.join(dir, "meta.json"));
      if (!meta) continue;
      if (now - meta.startTime < STALE_RUN_AGE_MS) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      reaped++;
    }
  } catch {
    // best effort
  }
  return reaped;
}
