// Agent discovery — scan ~/.pi/agents/ and project .pi/agents/ for voice files

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentConfig } from "../types.ts";
import { parseFrontmatter } from "./frontmatter.ts";

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function findNearestProjectRoot(cwd: string): string | null {
  let current = cwd;
  while (true) {
    if (isDirectory(path.join(current, ".pi"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function listMarkdownFiles(dir: string): string[] {
  const files: string[] = [];
  if (!fs.existsSync(dir)) return files;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  } catch {
    return files;
  }
  for (const entry of entries) {
    const filePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listMarkdownFiles(filePath));
    } else if (
      (entry.isFile() || entry.isSymbolicLink()) &&
      entry.name.endsWith(".md")
    ) {
      files.push(filePath);
    }
  }
  return files;
}

function loadAgentsFromDir(dir: string, source: "user" | "project"): AgentConfig[] {
  const agents: AgentConfig[] = [];
  for (const filePath of listMarkdownFiles(dir)) {
    let content: string;
    try {
      content = fs.readFileSync(filePath, "utf-8");
    } catch {
      continue;
    }

    const { frontmatter, body } = parseFrontmatter(content);
    if (!frontmatter["name"] || !frontmatter["description"]) continue;

    const rawTools = frontmatter["tools"]
      ?.split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    const tools: string[] = [];
    const mcpDirectTools: string[] = [];
    for (const tool of rawTools ?? []) {
      if (tool.startsWith("mcp:")) {
        mcpDirectTools.push(tool.slice(4));
      } else {
        tools.push(tool);
      }
    }

    const systemPromptMode =
      frontmatter["systemPromptMode"] === "append" ? "append" : "replace";

    const inheritProjectContext =
      frontmatter["inheritProjectContext"] === "false" ? false : true;

    const inheritSkills =
      frontmatter["inheritSkills"] === "true" ? true : false;

    const defaultContext =
      frontmatter["defaultContext"] === "fork"
        ? ("fork" as const)
        : frontmatter["defaultContext"] === "fresh"
          ? ("fresh" as const)
          : undefined;

    agents.push({
      name: frontmatter["name"],
      description: frontmatter["description"],
      tools: tools.length > 0 ? tools : undefined,
      mcpDirectTools: mcpDirectTools.length > 0 ? mcpDirectTools : undefined,
      model: frontmatter["model"],
      thinking: frontmatter["thinking"],
      systemPromptMode,
      inheritProjectContext,
      inheritSkills,
      defaultContext,
      systemPrompt: body,
      source,
      filePath,
    });
  }
  return agents;
}

let discoveryCache: { cwd: string; agents: AgentConfig[]; ts: number } | null = null;
const CACHE_TTL_MS = 5_000;

export async function discoverAgents(cwd: string): Promise<AgentConfig[]> {
  if (discoveryCache && discoveryCache.cwd === cwd && Date.now() - discoveryCache.ts < CACHE_TTL_MS) {
    return discoveryCache.agents;
  }

  const userDir = path.join(os.homedir(), ".pi", "agents");
  const projectRoot = findNearestProjectRoot(cwd);
  const projectDir = projectRoot ? path.join(projectRoot, ".pi", "agents") : null;

  const userAgents = loadAgentsFromDir(userDir, "user");
  const projectAgents = projectDir ? loadAgentsFromDir(projectDir, "project") : [];

  const merged = new Map<string, AgentConfig>();
  for (const agent of userAgents) {
    merged.set(agent.name, agent);
  }
  for (const agent of projectAgents) {
    merged.set(agent.name, agent);
  }

  const agents = Array.from(merged.values());
  discoveryCache = { cwd, agents, ts: Date.now() };
  return agents;
}

export function invalidateDiscoveryCache(): void {
  discoveryCache = null;
}

export async function resolveAgent(
  name: string,
  cwd: string,
): Promise<AgentConfig | undefined> {
  const agents = await discoverAgents(cwd);
  return agents.find((a) => a.name === name);
}
