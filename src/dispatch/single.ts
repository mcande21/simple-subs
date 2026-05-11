import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentConfig, AgentResult, SpawnConfig } from "../types.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawnAgent } from "../spawn/process.ts";
import { snapshotOutput, resolveOutput, formatOutputReference } from "../spawn/output.ts";
import { applyIntercomBridge, buildIntercomEnv, resolveOrchestratorTarget, resolveChildIntercomTarget } from "../bridge/intercom.ts";
import { createForkResolver } from "../bridge/fork.ts";

export interface SingleDispatchInput {
  agent: AgentConfig;
  task: string;
  output?: string | false;
  outputMode?: "inline" | "file-only";
  model?: string;
  context?: "fresh" | "fork";
  cwd: string;
  runId?: string;
  index?: number;
  resume?: string | string[];
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  ctx: ExtensionContext;
  onProgress?: (agent: string, status: string, detail?: string) => void;
}

export async function dispatchSingle(input: SingleDispatchInput): Promise<AgentResult> {
  const { agent: agentConfig, task, output, outputMode, model, cwd, signal, ctx, onProgress } = input;
  const startTime = Date.now();
  const effectiveContext = input.context ?? agentConfig.defaultContext ?? "fresh";
  const runId = input.runId ?? crypto.randomUUID().slice(0, 8);
  const sessionManager = (ctx as any)?.sessionManager as unknown;

  let bridgedAgent: AgentConfig = agentConfig;
  let intercomError: string | undefined;
  let intercomEnv: Record<string, string> = {};

  try {
    const sm = sessionManager as { getSessionName?: () => string | undefined; getLeafId?: () => string | null; getSessionId?: () => string } | undefined;
    const orchestratorTarget = resolveOrchestratorTarget(sm?.getSessionName?.(), sm?.getSessionId?.());
    const childTarget = resolveChildIntercomTarget(runId, agentConfig.name, input.index);
    bridgedAgent = applyIntercomBridge(agentConfig, orchestratorTarget);
    intercomEnv = buildIntercomEnv(orchestratorTarget, runId, agentConfig.name, childTarget, input.index);
  } catch (err) {
    intercomError = `Intercom bridge failed: ${err instanceof Error ? err.message : String(err)}`;
  }

  let sessionFile: string | undefined;
  let forkError: string | undefined;

  try {
    const forkResolver = createForkResolver(sessionManager, effectiveContext);
    sessionFile = forkResolver.sessionFileForIndex(input.index);
  } catch (err) {
    forkError = `Fork context failed, running fresh: ${err instanceof Error ? err.message : String(err)}`;
  }

  // Inject upstream resume content into the task prompt
  let augmentedTask = task;
  if (input.resume) {
    const paths = Array.isArray(input.resume) ? input.resume : [input.resume];
    const sections: string[] = [];
    for (const p of paths) {
      try {
        const content = fs.readFileSync(p, "utf-8").trim();
        if (content) sections.push(`### Upstream Resume (${path.basename(p, ".md")})\n${content}`);
      } catch {
        // Resume file missing or unreadable — skip silently
      }
    }
    if (sections.length > 0) {
      augmentedTask = task + "\n\n## Upstream Context\n" + sections.join("\n\n");
    }
  }

  const outputPath = typeof output === "string" ? output : undefined;
  const snapshot = outputPath ? await snapshotOutput(outputPath) : undefined;

  const spawnConfig: SpawnConfig = {
    agent: bridgedAgent,
    task: augmentedTask,
    model,
    cwd,
    outputPath,
    sessionFile,
    env: { ...intercomEnv, ...input.extraEnv },
    signal,
    onProgress: onProgress
      ? (progress) => onProgress(progress.agent, progress.status, progress.currentTool)
      : undefined,
  };

  const spawnResult = await spawnAgent(spawnConfig);
  const durationMs = Date.now() - startTime;

  let finalOutput = spawnResult.output;
  let savedOutputPath: string | undefined;
  let outputReference = undefined;
  let outputError: string | undefined;

  if (outputPath && snapshot !== undefined) {
    const resolved = await resolveOutput(outputPath, spawnResult.output, snapshot);
    finalOutput = resolved.content;
    savedOutputPath = resolved.savedPath;
    if (resolved.error) outputError = resolved.error;

    if (outputMode === "file-only" && savedOutputPath) {
      outputReference = formatOutputReference(savedOutputPath, resolved.content);
      finalOutput = "";
    }
  }

  // Detect resume file written by the agent
  let resumePath: string | undefined;
  if (outputPath) {
    const resumeCandidate = path.join(path.dirname(outputPath), `${agentConfig.name}-resume.md`);
    try {
      fs.accessSync(resumeCandidate);
      resumePath = resumeCandidate;
    } catch {
      // No resume written — that's fine
    }
  }

  const errors: string[] = [];
  if (spawnResult.error) errors.push(spawnResult.error);
  if (outputError) errors.push(outputError);
  if (intercomError) errors.push(intercomError);
  if (forkError) errors.push(forkError);

  return {
    agent: agentConfig.name,
    task,
    exitCode: spawnResult.exitCode,
    output: finalOutput,
    model: spawnResult.model,
    usage: spawnResult.usage,
    durationMs,
    toolCount: spawnResult.toolCount,
    error: errors.length > 0 ? errors.join("; ") : undefined,
    interrupted: spawnResult.interrupted,
    savedOutputPath,
    outputReference,
    resumePath,
  };
}
