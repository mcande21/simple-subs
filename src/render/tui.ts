import { Container, Text, type Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { AgentProgress, AgentResult, DispatchResult, SubagentParams } from "../types.ts";

// ── animation ──────────────────────────────────────────────────────────────

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ANIMATION_MS = 80;

function spinnerFrame(): string {
  return SPINNER[Math.floor(Date.now() / ANIMATION_MS) % SPINNER.length]!;
}

export interface AnimationState {
  timer?: ReturnType<typeof setInterval>;
}

export function syncAnimation(
  isRunning: boolean,
  state: AnimationState,
  invalidate: () => void,
): void {
  if (!isRunning) {
    if (state.timer) { clearInterval(state.timer); state.timer = undefined; }
    return;
  }
  if (state.timer) return;
  state.timer = setInterval(() => {
    try { invalidate(); } catch { syncAnimation(false, state, invalidate); }
  }, ANIMATION_MS);
  state.timer.unref?.();
}

// ── helpers ─────────────────────────────────────────────────────────────────

function fmt(ms: number): string {
  return (ms / 1000).toFixed(1);
}

function extractTaskSummary(task: string): string {
  // Try structured ## Task section first
  const taskMatch = task.match(/##\s*Task\s*\n([\s\S]*?)(?:\n##|\n```|$)/);
  if (taskMatch?.[1]?.trim()) return taskMatch[1].trim().split("\n")[0]!;
  // Try "Task:" inline prefix
  const inlineMatch = task.match(/Task:\s*(.+)/);
  if (inlineMatch?.[1]?.trim()) return inlineMatch[1].trim();
  // Filter boilerplate, take first meaningful line
  const skip = /^(#|You are operating|Role:|Verification:|Output:|Context:|Boundaries:|Focus:|Success criteria:|Do not modify|Writing assigned|Your scratch:|Shared handoffs:|Your Peers|Use intercom|Check intercom|echo '|Peer inboxes:|Messages are delivered|\s*$|-\s+\w+:\s+\w+-)/;
  const lines = task.split("\n").filter((l) => !skip.test(l.trim()));
  return lines[0]?.trim() ?? "…";
}

function taskPreview(task: string, maxLen = 60): string {
  const summary = extractTaskSummary(task);
  if (summary.length <= maxLen) return summary;
  return summary.slice(0, maxLen - 1) + "…";
}

function makeContainer(lines: string[]): Component {
  const c = new Container();
  for (const line of lines) c.addChild(new Text(line));
  return c;
}

function fg(theme: Theme | undefined, color: Parameters<Theme["fg"]>[0], text: string): string {
  return theme ? theme.fg(color, text) : text;
}

function bold(theme: Theme | undefined, text: string): string {
  return theme ? theme.bold(text) : text;
}

function statusGlyph(r: AgentResult, theme: Theme | undefined, running = false): string {
  if (running) return fg(theme, "accent", spinnerFrame());
  if (r.interrupted) return fg(theme, "warning", "■");
  if (r.exitCode === 0) return fg(theme, "success", "✓");
  return fg(theme, "error", "✗");
}

function progressGlyph(p: AgentProgress, theme: Theme | undefined): string {
  if (p.status === "running" || p.status === "starting") return fg(theme, "accent", spinnerFrame());
  if (p.status === "completed") return fg(theme, "success", "✓");
  if (p.status === "failed") return fg(theme, "error", "✗");
  return fg(theme, "dim", "◦");
}

/** Core stats string: `12.3s · 5 tools · 450 tokens · $0.0034` */
function statsLine(r: AgentResult, theme: Theme | undefined): string {
  const tokens = r.usage.input + r.usage.output;
  const parts = [
    `${fmt(r.durationMs)}s`,
    `${r.toolCount} tool${r.toolCount !== 1 ? "s" : ""}`,
    `${tokens.toLocaleString()} tokens`,
    `$${r.usage.cost.toFixed(4)}`,
  ];
  return fg(theme, "dim", parts.join(" · "));
}

// ── formatAgentSummary ───────────────────────────────────────────────────────

/**
 * Returns a plain-text (or themed) single-agent summary string.
 * Used both in TUI contexts and as plain text for the tool result content.
 */
export function formatAgentSummary(r: AgentResult, theme?: Theme): string {
  const glyph = statusGlyph(r, theme);
  const name = bold(theme, fg(theme, "toolTitle", r.agent));
  const stats = statsLine(r, theme);
  let line = `${glyph} ${name} · ${stats}`;

  if (r.outputReference) {
    const ref = r.outputReference;
    const detail = fg(theme, "dim", `${ref.path} (${ref.lines} lines)`);
    line += `\n  output: ${detail}`;
  }
  if (r.resumePath) {
    line += `\n  resume: ${fg(theme, "dim", r.resumePath)}`;
  }
  if (r.error) {
    const label = r.exitCode !== 0 ? "error" : "warning";
    const color = r.exitCode !== 0 ? "error" : "warning";
    line += `\n  ${fg(theme, color, `${label}: ${r.error}`)}`;
  }
  return line;
}

// ── renderCall ───────────────────────────────────────────────────────────────

export interface CallRenderState {
  animState?: AnimationState;
  startTime?: number;
  completedAgents?: string[];
  totalAgents?: number;
}

export function renderCall(params: SubagentParams, theme?: Theme, context?: { invalidate: () => void; state: CallRenderState }): Component {
  if (params.action === "list") return makeContainer(["Querying list..."]);
  if (params.action === "status") {
    return makeContainer([`Querying status${params.id ? ` (${params.id})` : ""}...`]);
  }

  // Start animation if context available
  if (context?.invalidate) {
    const state = context.state ?? {};
    if (!state.animState) state.animState = {};
    if (!state.startTime) state.startTime = Date.now();
    syncAnimation(true, state.animState, context.invalidate);
  }

  const elapsed = context?.state?.startTime ? fmt(Date.now() - context.state.startTime) + "s" : "";
  const spinner = fg(theme, "accent", spinnerFrame());

  // Parallel dispatch
  if (params.tasks && params.tasks.length > 0) {
    const total = context?.state?.totalAgents ?? params.tasks.length;
    const done = context?.state?.completedAgents ?? [];
    const names = params.tasks.map((t) => {
      const isDone = done.includes(t.agent);
      return isDone ? fg(theme, "success", `✓${t.agent}`) : fg(theme, "accent", t.agent);
    }).join(", ");
    const progress = done.length > 0 ? ` · ${fg(theme, "success", `${done.length}`)}/${total}` : "";
    return makeContainer([`${spinner} ${bold(theme, `${total} agents`)} [${names}]${progress}${elapsed ? ` · ${fg(theme, "dim", elapsed)}` : ""}`]);
  }

  const agentName = bold(theme, fg(theme, "accent", params.agent ?? "agent"));

  // Async dispatch
  if (params.async) {
    return makeContainer([`${spinner} ${agentName} ${fg(theme, "warning", "(background)")}`]);
  }

  // Single dispatch
  const preview = params.task ? `(${taskPreview(params.task)})` : "";
  const dimElapsed = elapsed ? ` · ${fg(theme, "dim", elapsed)}` : "";
  return makeContainer([`${spinner} ${agentName} ${preview}${dimElapsed}`]);
}

// ── renderResult ─────────────────────────────────────────────────────────────

function compactLine(r: AgentResult, theme: Theme | undefined): string {
  const glyph = statusGlyph(r, theme);
  const name = bold(theme, fg(theme, "toolTitle", r.agent));
  const stats = statsLine(r, theme);
  const out = r.outputReference ? ` → ${fg(theme, "dim", `${r.outputReference.lines} lines`)}` : "";
  const err = r.error ? ` · ${fg(theme, r.exitCode !== 0 ? "error" : "warning", r.error)}` : "";
  return `${glyph} ${name} · ${stats}${out}${err}`;
}

export function renderResult(result: DispatchResult, theme?: Theme, expanded = false, isPartial = false): Component {
  if (result.results.length === 0) {
    if (isPartial) return makeContainer([`${fg(theme, "accent", spinnerFrame())} ${fg(theme, "dim", "running…")}`]);
    return makeContainer(["No results."]);
  }

  if (result.mode === "parallel") {
    return renderParallelResult(result, theme, expanded || isPartial);
  }

  const r = result.results[0]!;
  if (!expanded) return makeContainer([compactLine(r, theme)]);
  return makeContainer(formatAgentSummary(r, theme).split("\n"));
}

function renderParallelResult(result: DispatchResult, theme: Theme | undefined, expanded: boolean): Component {
  const results = result.results;
  const totalTokens = results.reduce((s, r) => s + r.usage.input + r.usage.output, 0);
  const totalCost = results.reduce((s, r) => s + r.usage.cost, 0);
  const ok = results.filter((r) => r.exitCode === 0 && !r.interrupted).length;
  const fail = results.filter((r) => r.exitCode !== 0 && !r.interrupted).length;
  const summary = `${bold(theme, `${results.length} agents`)} · ${fg(theme, "success", `${ok} ok`)}${fail > 0 ? ` · ${fg(theme, "error", `${fail} failed`)}` : ""} · ${fg(theme, "dim", `${totalTokens.toLocaleString()} tok · $${totalCost.toFixed(4)}`)}`;

  if (!expanded) return makeContainer([summary]);

  const lines: string[] = [summary];
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    const connector = fg(theme, "dim", i === results.length - 1 ? "└" : "├");
    lines.push(`${connector} ${compactLine(r, theme)}`);
  }
  return makeContainer(lines);
}

// ── renderWidget ─────────────────────────────────────────────────────────────

export function renderWidget(progress: AgentProgress[], theme?: Theme): Component {
  if (progress.length === 0) return makeContainer(["Waiting for agents..."]);

  const lines = progress.map((p) => {
    const glyph = progressGlyph(p, theme);
    const name = bold(theme, p.agent);
    const stats = fg(theme, "dim", `${fmt(p.durationMs)}s · ${p.toolCount} tools`);
    const activity = p.currentTool
      ? ` ${fg(theme, "dim", "· " + p.currentTool)}`
      : (p.status === "running" ? ` ${fg(theme, "dim", "· thinking…")}` : "");
    return `${glyph} ${name} · ${stats}${activity}`;
  });

  return makeContainer(lines);
}
