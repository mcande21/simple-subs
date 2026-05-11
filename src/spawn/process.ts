// Child process lifecycle — spawn pi, stream stdout, parse JSON events, collect result

import { spawn } from "node:child_process";
import type { SpawnConfig, SpawnResult, TokenUsage, AgentProgress } from "../types.ts";
import { resolvePiBinary } from "./pi-binary.ts";
import { buildArgs } from "./args.ts";

const FINAL_STOP_GRACE_MS = 1_000;
const HARD_KILL_MS = 3_000;
const MAX_STDERR_BYTES = 4_096;

function emptyUsage(): TokenUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 };
}

/**
 * Extract plain text from a pi message content array.
 * Content items may be { type: "text", text: string } or other shapes.
 */
function extractText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((c): c is { type: string; text: string } => typeof c === "object" && c !== null && (c as { type?: unknown }).type === "text")
    .map((c) => c.text)
    .join("");
}

/**
 * Spawn Pi as a child process, parse its stdout JSON event stream, and collect results.
 *
 * On clean stop (stopReason "stop", no tool calls): 1s drain grace → SIGTERM → 3s → SIGKILL.
 * Abort signal follows the same SIGTERM → SIGKILL escalation.
 */
export function spawnAgent(config: SpawnConfig): Promise<SpawnResult> {
  return new Promise<SpawnResult>((resolve) => {
    const { agent, task, model, cwd, sessionFile, env: extraEnv, signal, onProgress } = config;
    const startTime = Date.now();

    // Build args and environment
    const { args, env: builtEnv, cleanup } = buildArgs({
      agent,
      task,
      model,
      cwd,
      sessionFile,
    });

    const binary = resolvePiBinary();
    const fullArgs = [...binary.args, ...args];
    const spawnEnv = { ...process.env, ...builtEnv, ...(extraEnv ?? {}) };

    const proc = spawn(binary.command, fullArgs, {
      cwd,
      env: spawnEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    // Accumulated state
    const usage = emptyUsage();
    let toolCount = 0;
    let currentTool: string | undefined;
    let outputText = "";
    let resolvedModel: string | undefined;
    let error: string | undefined;
    let interrupted = false;

    // Drain / kill timers
    let childExited = false;
    let settled = false;
    let forcedTermination = false;
    let cleanStopReceived = false;
    let finalDrainTimer: NodeJS.Timeout | undefined;
    let finalKillTimer: NodeJS.Timeout | undefined;

    const clearDrainTimers = (): void => {
      if (finalDrainTimer) {
        clearTimeout(finalDrainTimer);
        finalDrainTimer = undefined;
      }
      if (finalKillTimer) {
        clearTimeout(finalKillTimer);
        finalKillTimer = undefined;
      }
    };

    const startDrain = (): void => {
      if (childExited || finalDrainTimer || settled) return;
      finalDrainTimer = setTimeout(() => {
        if (settled) return;
        proc.kill("SIGTERM");
        forcedTermination = true;
        finalKillTimer = setTimeout(() => {
          if (settled) return;
          proc.kill("SIGKILL");
        }, HARD_KILL_MS);
        finalKillTimer.unref?.();
      }, FINAL_STOP_GRACE_MS);
      finalDrainTimer.unref?.();
    };

    // Progress reporting helper
    const reportProgress = (status: AgentProgress["status"]): void => {
      if (!onProgress) return;
      onProgress({
        agent: agent.name,
        status,
        durationMs: Date.now() - startTime,
        toolCount,
        currentTool,
        tokens: usage.input + usage.output,
      });
    };

    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      clearDrainTimers();
      if (abortHandler && signal) signal.removeEventListener("abort", abortHandler);
      cleanup();

      const result: SpawnResult = {
        pid: proc.pid,
        exitCode,
        output: outputText,
        usage,
        toolCount,
        model: resolvedModel,
        error,
        interrupted: interrupted || undefined,
      };
      resolve(result);
    };

    // Line-by-line JSON event parser
    let buf = "";
    let stderrBuf = "";

    const processLine = (line: string): void => {
      if (!line.trim()) return;

      let evt: {
        type?: string;
        toolName?: string;
        args?: unknown;
        message?: {
          role?: string;
          content?: unknown;
          usage?: {
            input?: number;
            output?: number;
            cacheRead?: number;
            cacheWrite?: number;
            cost?: { total?: number };
          };
          model?: string;
          errorMessage?: string;
          stopReason?: string;
        };
      };

      try {
        evt = JSON.parse(line) as typeof evt;
      } catch {
        // Non-JSON stdout lines (e.g., debug output) — ignore
        return;
      }

      if (evt.type === "tool_execution_start") {
        toolCount++;
        currentTool = evt.toolName;
        reportProgress("running");
      }

      if (evt.type === "tool_execution_end") {
        currentTool = undefined;
        reportProgress("running");
      }

      if (evt.type === "message_end" && evt.message?.role === "assistant") {
        const msg = evt.message;

        // Accumulate usage
        usage.turns++;
        const u = msg.usage;
        if (u) {
          usage.input += u.input ?? 0;
          usage.output += u.output ?? 0;
          usage.cacheRead += u.cacheRead ?? 0;
          usage.cacheWrite += u.cacheWrite ?? 0;
          usage.cost += u.cost?.total ?? 0;
        }

        // Capture model from first assistant message that reports it
        if (!resolvedModel && msg.model) resolvedModel = msg.model;

        // Capture error message if present
        if (msg.errorMessage) error = msg.errorMessage;

        // Accumulate output text
        const text = extractText(msg.content);
        if (text) outputText = text; // take the last assistant text (final answer)

        // Check for terminal stop condition
        const hasToolCall =
          Array.isArray(msg.content) &&
          msg.content.some(
            (part) =>
              typeof part === "object" &&
              part !== null &&
              (part as { type?: unknown }).type === "toolCall",
          );

        if (msg.stopReason === "stop" && !hasToolCall) {
          cleanStopReceived = !msg.errorMessage;
          startDrain();
        }

        reportProgress("running");
      }

      if (evt.type === "tool_result_end" && evt.message) {
        // Track tool result — no accumulation needed beyond what message_end provides
        reportProgress("running");
      }
    };

    // Wire stdout streaming
    proc.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      lines.forEach(processLine);
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString();
      if (stderrBuf.length > MAX_STDERR_BYTES) stderrBuf = stderrBuf.slice(-MAX_STDERR_BYTES);
    });

    proc.on("exit", () => {
      childExited = true;
      clearDrainTimers();
    });

    proc.on("close", (code, signalName) => {
      clearDrainTimers();

      // Flush any remaining buffered output
      if (buf.trim()) processLine(buf);

      // If process exited non-zero without an error message, use stderr
      const forcedDrainAfterCleanStop = forcedTermination && cleanStopReceived && !error;
      if (code !== 0 && stderrBuf.trim() && !error && !forcedDrainAfterCleanStop) {
        error = stderrBuf.trim();
      }

      // Determine final exit code
      let finalCode: number;
      if (forcedDrainAfterCleanStop) {
        finalCode = 0;
      } else if (forcedTermination || signalName) {
        finalCode = code ?? 1;
      } else {
        finalCode = code ?? 0;
      }

      if (finalCode === 0) {
        reportProgress("completed");
      } else {
        reportProgress("failed");
      }

      finish(finalCode);
    });

    proc.on("error", (err) => {
      clearDrainTimers();
      if (!error) {
        error = err instanceof Error ? err.message : String(err);
      }
      reportProgress("failed");
      finish(1);
    });

    let abortHandler: (() => void) | undefined;
    if (signal) {
      abortHandler = (): void => {
        if (settled) return;
        interrupted = true;
        proc.kill("SIGTERM");
        setTimeout(() => {
          if (!proc.killed) proc.kill("SIGKILL");
        }, HARD_KILL_MS).unref?.();
      };
      if (signal.aborted) {
        abortHandler();
      } else {
        signal.addEventListener("abort", abortHandler, { once: true });
      }
    }

    // Report initial "starting" status
    reportProgress("starting");
  });
}
