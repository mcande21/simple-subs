// Intercom bridge — inject supervisor contact instructions into child system prompts

import type { AgentConfig } from "../types.ts";

export const INTERCOM_BRIDGE_MARKER = "Intercom orchestration channel:";

const INTERCOM_TEMPLATE = `The inherited thread is reference-only. Do not continue that conversation.

Use contact_supervisor first for decisions, blockers, or scope ambiguity:
  contact_supervisor({ reason: "need_decision", message: "<question>" })

After contact_supervisor with reason "need_decision", stay alive and
continue only after the reply arrives.

Do not use contact_supervisor for routine completion. Return a focused result.`;

export function buildIntercomInstruction(_orchestratorTarget: string): string {
  return `${INTERCOM_BRIDGE_MARKER}\n${INTERCOM_TEMPLATE}`;
}

export function buildIntercomEnv(
  orchestratorTarget: string,
  runId: string,
  agentName: string,
  childTarget: string,
  index?: number,
): Record<string, string> {
  return {
    PI_SUBAGENT_ORCHESTRATOR_TARGET: orchestratorTarget,
    PI_SUBAGENT_RUN_ID: runId,
    PI_SUBAGENT_CHILD_AGENT: agentName,
    PI_SUBAGENT_CHILD_INDEX: String(index ?? 0),
    PI_SUBAGENT_INTERCOM_SESSION_NAME: childTarget,
  };
}

export function applyIntercomBridge(
  agent: AgentConfig,
  orchestratorTarget: string,
): AgentConfig {
  const trimmedPrompt = agent.systemPrompt?.trim() ?? "";

  // Already applied — skip
  if (trimmedPrompt.includes(INTERCOM_BRIDGE_MARKER)) return agent;

  const instruction = buildIntercomInstruction(orchestratorTarget);
  const systemPrompt = trimmedPrompt ? `${trimmedPrompt}\n\n${instruction}` : instruction;

  const bridgeTools = ["intercom", "contact_supervisor"];
  const tools = agent.tools
    ? [...agent.tools, ...bridgeTools.filter((t) => !agent.tools!.includes(t))]
    : bridgeTools;

  return { ...agent, systemPrompt, tools };
}

export function resolveOrchestratorTarget(sessionName?: string, sessionId?: string): string {
  const trimmed = sessionName?.trim();
  if (trimmed) return trimmed;
  if (sessionId) return `session-${sessionId}`;
  return "orchestrator";
}

export function resolveChildIntercomTarget(runId: string, agentName: string, index?: number): string {
  const base = `${runId}-${agentName}`;
  return index !== undefined ? `${base}-${index}` : base;
}
