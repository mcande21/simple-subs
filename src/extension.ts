import * as crypto from "node:crypto";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { SubagentSchema } from "./schema.ts";
import type { DispatchResult, SubagentParams } from "./types.ts";
import { discoverAgents, resolveAgent } from "./discover/agents.ts";
import { dispatchSingle } from "./dispatch/single.ts";
import { dispatchParallel } from "./dispatch/parallel.ts";
import { dispatchAsync, queryAsyncStatus, reapStaleRuns } from "./dispatch/async.ts";
import { renderCall, renderResult, formatAgentSummary, syncAnimation, type AnimationState, type CallRenderState } from "./render/tui.ts";
import { resolveModelFromDepth } from "./dispatch/model-routing.ts";
import { readParentInbox, formatParentInboxSummary } from "./dispatch/parent-inbox.ts";

function textResult(text: string): AgentToolResult<DispatchResult | null> {
  return { content: [{ type: "text", text }], details: null };
}

function dispatchToolResult(result: DispatchResult): AgentToolResult<DispatchResult> {
  const lines = result.results.map((r) => formatAgentSummary(r));
  return { content: [{ type: "text", text: lines.join("\n") }], details: result };
}

let lastReapTime = 0;
const REAP_INTERVAL_MS = 60_000;

const ORCHESTRATOR_NAME = `simple-subs-${crypto.randomUUID().slice(0, 8)}`;

export default function register(pi: ExtensionAPI): void {
  if (process.env["SIMPLE_SUBS_CHILD"] === "1") return;

  pi.on("session_start", () => {
    if (typeof (pi as any).setSessionName === "function") {
      (pi as any).setSessionName(ORCHESTRATOR_NAME);
    }
  });

  pi.registerTool({
    name: "subagent",
    label: "Dispatch",
    description: "Dispatch a Crucible subagent to execute a task",
    parameters: SubagentSchema,

    async execute(id, params, signal, onUpdate, ctx) {
      const p = params as SubagentParams;
      const baseCwd = ctx.cwd ?? process.cwd();
      const cwd = p.cwd ?? baseCwd;

      if (p.action === "list") {
        const now = Date.now();
        if (now - lastReapTime > REAP_INTERVAL_MS) {
          lastReapTime = now;
          setTimeout(() => reapStaleRuns(), 0);
        }
        const agents = await discoverAgents(cwd);
        if (agents.length === 0) return textResult("No agents found.");
        const lines = agents.map((a) => {
          const src = a.source === "project" ? " [project]" : "";
          return `  ${a.name}${src}  —  ${a.description}`;
        });
        return textResult(`Available agents (${agents.length}):\n${lines.join("\n")}`);
      }

      if (p.action === "status") {
        if (!p.id) return textResult("Error: id is required for action=status");
        const s = await queryAsyncStatus(p.id);
        switch (s.status) {
          case "unknown":
            return textResult(`Run ${p.id}: not found`);
          case "running":
            return textResult(`Run ${p.id}: running${s.meta ? `  started ${new Date(s.meta.startTime).toISOString()}` : ""}`);
          case "completed":
            return textResult(s.result ? `Run ${p.id}: completed  ${formatAgentSummary(s.result)}` : `Run ${p.id}: completed`);
          case "failed":
            return textResult(`Run ${p.id}: failed  ${s.result?.error ?? "unknown error"}`);
        }
      }

      if (p.tasks && p.tasks.length > 0) {
        const parallelRunId = crypto.randomUUID().slice(0, 8);
        const { results, resumes, runDir } = await dispatchParallel({
          tasks: p.tasks,
          concurrency: p.concurrency ?? 4,
          context: p.context,
          cwd,
          signal,
          ctx,
          onAgentComplete: (partial, total) => {
            if (!onUpdate) return;
            const dr: DispatchResult = { mode: "parallel", results: partial, runId: parallelRunId, context: p.context };
            onUpdate({ content: [{ type: "text", text: `${partial.length}/${total} agents complete` }], details: dr });
          },
        });
        const dr: DispatchResult = { mode: "parallel", results, runId: parallelRunId, context: p.context, resumes };
        const parentMessages = runDir ? readParentInbox(runDir) : [];
        const parentSummary = parentMessages.length > 0 ? `\n\nPeer traffic (${parentMessages.length} messages):\n${formatParentInboxSummary(parentMessages)}` : "";
        const lines = results.map((r) => formatAgentSummary(r));
        return { content: [{ type: "text", text: lines.join("\n") + parentSummary }], details: dr };
      }

      if (p.async) {
        if (!p.agent || !p.task) return textResult("Error: agent and task are required for async dispatch");
        const run = await dispatchAsync({ agent: p.agent, task: p.task, output: p.output, outputMode: p.outputMode, model: resolveModelFromDepth(p.depth, p.model), context: p.context, cwd, ctx });
        return textResult(`Started background run ${run.runId}. Use action=status id=${run.runId} to check progress.`);
      }

      if (!p.agent || !p.task) return textResult("Error: agent and task are required");
      const agentConfig = await resolveAgent(p.agent, cwd);
      if (!agentConfig) {
        const agents = await discoverAgents(cwd);
        return textResult(`Error: agent "${p.agent}" not found. Available: ${agents.map((a) => a.name).join(", ") || "none"}`);
      }

      const result = await dispatchSingle({
        agent: agentConfig,
        task: p.task,
        output: p.output,
        outputMode: p.outputMode,
        model: resolveModelFromDepth(p.depth, p.model),
        resume: p.resume,
        context: p.context,
        cwd,
        signal,
        ctx,
      });
      const resumes = result.resumePath ? { paths: [result.resumePath] } : undefined;
      return dispatchToolResult({ mode: "single", results: [result], runId: crypto.randomUUID().slice(0, 8), context: p.context, resumes });
    },

    renderCall(args, theme, context) {
      return renderCall(args as SubagentParams, theme, context as { invalidate: () => void; state: CallRenderState });
    },

    renderResult(result, options, theme, context) {
      if (result.details && typeof result.details === "object" && "mode" in result.details) {
        const dr = result.details as DispatchResult;
        const isPartial = options?.isPartial ?? false;
        if (context?.invalidate) {
          const state = (context.state ?? {}) as { animState?: AnimationState; completedAgents?: string[]; totalAgents?: number };
          if (!state.animState) state.animState = {};
          syncAnimation(isPartial, state.animState, context.invalidate);
          if (dr.mode === "parallel" && dr.results.length > 0) {
            state.completedAgents = dr.results.map((r) => r.agent);
          }
        }
        return renderResult(dr, theme, options?.expanded, isPartial);
      }
      const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      const c = new Container();
      c.addChild(new Text(text));
      return c;
    },
  });
}
