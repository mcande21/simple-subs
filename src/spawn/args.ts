// CLI argument builder — construct pi CLI args from dispatch config

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentConfig } from "../types.ts";

export interface ArgsInput {
  agent: AgentConfig;
  task: string;
  model?: string;
  cwd: string;
  sessionFile?: string;
}

export interface ArgsOutput {
  args: string[];
  env: Record<string, string>;
  cleanup: () => void;
}

/** Thinking level suffixes understood by pi's --model flag */
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"];

/** Max task length before we overflow to a temp file */
const TASK_ARG_LIMIT = 10_000;

/**
 * Apply thinking suffix to a model string unless the model already has one.
 * e.g. "claude-sonnet-4" + "medium" → "claude-sonnet-4:medium"
 *      "claude-sonnet-4:high" + "medium" → "claude-sonnet-4:high" (already has one)
 */
export function applyThinkingSuffix(
  model: string | undefined,
  thinking: string | undefined,
): string | undefined {
  if (!model || !thinking || thinking === "off") return model;
  const colonIdx = model.lastIndexOf(":");
  if (colonIdx !== -1 && THINKING_LEVELS.includes(model.substring(colonIdx + 1))) return model;
  return `${model}:${thinking}`;
}

/**
 * Build CLI args for `pi --mode json -p <task>`.
 *
 * Returns:
 *   args    — full CLI arg list to pass after the pi binary
 *   env     — extra env vars to merge with process.env at spawn time
 *   cleanup — call after the child process exits to remove temp files
 */
export function buildArgs(input: ArgsInput): ArgsOutput {
  const { agent, task, model, sessionFile } = input;

  // Base flags: JSON streaming output mode
  const args: string[] = ["--mode", "json", "-p"];

  // Session file for fork context
  if (sessionFile) {
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    args.push("--session", sessionFile);
  } else {
    args.push("--no-session");
  }

  // Model with optional thinking suffix
  const modelArg = applyThinkingSuffix(model ?? agent.model, agent.thinking);
  if (modelArg) {
    args.push("--model", modelArg);
  }

  // System prompt (write to temp file — pi expects a file path)
  let tempDir: string | undefined;
  if (agent.systemPrompt?.trim()) {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "simple-subs-"));
    const stem = (agent.name ?? "prompt").replace(/[^\w.-]/g, "_");
    const promptPath = path.join(tempDir, `${stem}.md`);
    fs.writeFileSync(promptPath, agent.systemPrompt.trim(), { mode: 0o600 });
    if (agent.systemPromptMode === "replace") {
      args.push("--system-prompt", promptPath);
    } else {
      args.push("--append-system-prompt", promptPath);
    }
  }

  // Tools list (builtin tool names only — path-based tools not supported here)
  if (agent.tools?.length) {
    const builtins = agent.tools.filter(
      (t) => !t.includes("/") && !t.endsWith(".ts") && !t.endsWith(".js"),
    );
    if (builtins.length > 0) {
      args.push("--tools", builtins.join(","));
    }
  }

  // Inherit flags
  if (!agent.inheritSkills) {
    args.push("--no-skills");
  }

  // Task — overflow to temp file if too long
  if (task.length > TASK_ARG_LIMIT) {
    if (!tempDir) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "simple-subs-"));
    }
    const taskPath = path.join(tempDir, "task.md");
    fs.writeFileSync(taskPath, `Task: ${task}`, { mode: 0o600 });
    args.push(`@${taskPath}`);
  } else {
    args.push(`Task: ${task}`);
  }

  // Environment variables
  const env: Record<string, string> = {
    // Mark this as a dispatch child so the dispatch extension skips self-registration
    SIMPLE_SUBS_CHILD: "1",
    // Propagate inherit flags for any nested subagent logic
    PI_SUBAGENT_INHERIT_PROJECT_CONTEXT: agent.inheritProjectContext ? "1" : "0",
    PI_SUBAGENT_INHERIT_SKILLS: agent.inheritSkills ? "1" : "0",
  };

  // MCP direct tools
  if (agent.mcpDirectTools?.length) {
    env["MCP_DIRECT_TOOLS"] = agent.mcpDirectTools.join(",");
  } else {
    env["MCP_DIRECT_TOOLS"] = "__none__";
  }

  const cleanup = (): void => {
    if (!tempDir) return;
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best effort — OS will clean /tmp eventually
    }
  };

  return { args, env, cleanup };
}
