// Parallel dispatch — run N agents concurrently with semaphore

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentConfig, AgentResult, DispatchResumes, ParallelTask } from "../types.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveAgent } from "../discover/agents.ts";
import { dispatchSingle } from "./single.ts";
import { collectResumes } from "./resume.ts";

export interface ParallelDispatchInput {
  tasks: ParallelTask[];
  concurrency: number;
  context?: "fresh" | "fork";
  cwd: string;
  signal?: AbortSignal;
  ctx: ExtensionContext;
  onProgress?: (agent: string, status: string, detail?: string) => void;
  onAgentComplete?: (results: AgentResult[], total: number) => void;
}

export interface ParallelDispatchResult {
  results: AgentResult[];
  resumes?: DispatchResumes;
  runDir?: string;
}

export async function dispatchParallel(input: ParallelDispatchInput): Promise<ParallelDispatchResult> {
  const { tasks, concurrency, context, cwd, signal, ctx, onProgress, onAgentComplete } = input;
  const runId = crypto.randomUUID().slice(0, 8);

  if (tasks.length === 0) return { results: [] };

  // Pre-resolve all agents so resolution errors surface before dispatch starts
  const resolvedAgents: (AgentConfig | undefined)[] = await Promise.all(
    tasks.map((task) => resolveAgent(task.agent, task.cwd ?? cwd)),
  );

  // Create peer inbox directories, parent inbox, and build sibling manifest
  const runDir = path.join(os.tmpdir(), `simple-subs-${runId}`);
  const inboxPaths = new Map<number, string>();
  for (let i = 0; i < tasks.length; i++) {
    const inbox = path.join(runDir, `${tasks[i]!.agent}-${i}`, "inbox");
    fs.mkdirSync(inbox, { recursive: true });
    inboxPaths.set(i, inbox);
  }

  const parentInbox = path.join(runDir, "parent", "inbox");
  fs.mkdirSync(parentInbox, { recursive: true });

  const siblingLines = tasks.map((t, i) => `- ${t.agent}: ${path.join(runDir, `${t.agent}-${i}`, "inbox")}`);
  const siblingManifest = [
    "",
    "",
    "## Your Peers",
    "Peer inboxes:",
    ...siblingLines,
    `Parent inbox (CC findings here): ${parentInbox}`,
    "",
    "To share a finding with a peer:",
    `echo '{"from":"YOUR_NAME","type":"finding","topic":"auth","confidence":"high","body":"Token refresh is missing"}' > /path/to/peer/inbox/$(date +%s%N).json`,
    "",
    "Message types: finding, dead-end, question, answer, update",
    "Confidence: high (directly observed), medium (inferred), low (speculative)",
    "Messages are delivered automatically between your tool calls.",
  ].join("\n");

  const results = new Array<AgentResult>(tasks.length);
  let cursor = 0;

  async function runNext(): Promise<void> {
    while (cursor < tasks.length) {
      const index = cursor++;
      const task = tasks[index]!;
      const agentConfig = resolvedAgents[index];

      if (!agentConfig) {
        results[index] = {
          agent: task.agent,
          task: task.task,
          exitCode: 1,
          output: "",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
          durationMs: 0,
          toolCount: 0,
          error: `Agent '${task.agent}' not found`,
        };
        continue;
      }

      results[index] = await dispatchSingle({
        agent: agentConfig,
        task: task.task + siblingManifest,
        output: task.output,
        outputMode: task.outputMode,
        model: task.model,
        context,
        cwd: task.cwd ?? cwd,
        runId,
        index,
        extraEnv: {
          SIMPLE_SUBS_INBOX: inboxPaths.get(index)!,
          SIMPLE_SUBS_PARENT_INBOX: parentInbox,
        },
        resume: task.resume,
        signal,
        ctx,
        onProgress,
      });
      onAgentComplete?.(results.filter(Boolean), tasks.length);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, tasks.length) },
    runNext,
  );
  await Promise.all(workers);

  const resumes = collectResumes(results);
  return { results, resumes, runDir };
}
