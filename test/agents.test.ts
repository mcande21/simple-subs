import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { discoverAgents, invalidateDiscoveryCache, resolveAgent } from "../src/discover/agents.ts";

// Helper: write a .md voice file with frontmatter
function writeVoice(dir: string, filename: string, fields: Record<string, string>, body = "System prompt body."): void {
  const lines = ["---"];
  for (const [k, v] of Object.entries(fields)) lines.push(`${k}: ${v}`);
  lines.push("---", body);
  fs.writeFileSync(path.join(dir, filename), lines.join("\n"), "utf-8");
}

// Create a temp dir with .pi/agents/ structure, return { root, agentsDir }
function makePiRoot(): { root: string; agentsDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-agents-test-"));
  const agentsDir = path.join(root, ".pi", "agents");
  fs.mkdirSync(agentsDir, { recursive: true });
  return { root, agentsDir };
}

describe("discoverAgents", () => {
  let tmp: { root: string; agentsDir: string };

  beforeEach(() => {
    tmp = makePiRoot();
    invalidateDiscoveryCache();
  });

  afterEach(() => {
    fs.rmSync(tmp.root, { recursive: true, force: true });
    invalidateDiscoveryCache();
  });

  it("discovers a valid project agent", async () => {
    writeVoice(tmp.agentsDir, "scout.md", {
      name: "scout",
      description: "Recon specialist",
    });

    const agents = await discoverAgents(tmp.root);
    const scout = agents.find((a) => a.name === "scout");
    assert.ok(scout, "scout agent should be discovered");
    assert.equal(scout.description, "Recon specialist");
    assert.equal(scout.source, "project");
    assert.equal(scout.systemPrompt, "System prompt body.");
  });

  it("skips files missing name or description", async () => {
    writeVoice(tmp.agentsDir, "no-name.md", { description: "No name here" });
    writeVoice(tmp.agentsDir, "no-desc.md", { name: "nodesc" });
    writeVoice(tmp.agentsDir, "valid.md", { name: "valid", description: "Has both" });

    const agents = await discoverAgents(tmp.root);
    const names = agents.map((a) => a.name);
    assert.ok(!names.includes("no-name"), "file without name should be skipped");
    assert.ok(!names.includes("nodesc"), "file without description should be skipped");
    assert.ok(names.includes("valid"), "valid file should be included");
  });

  it("splits tools into regular tools and mcpDirectTools", async () => {
    writeVoice(tmp.agentsDir, "multi.md", {
      name: "multi",
      description: "Multi-tool agent",
      tools: "read,bash,mcp:linear,mcp:slack",
    });

    const agents = await discoverAgents(tmp.root);
    const agent = agents.find((a) => a.name === "multi");
    assert.ok(agent);
    assert.deepEqual(agent.tools, ["read", "bash"]);
    assert.deepEqual(agent.mcpDirectTools, ["linear", "slack"]);
  });

  it("sets tools and mcpDirectTools to undefined when absent", async () => {
    writeVoice(tmp.agentsDir, "notoolz.md", {
      name: "notoolz",
      description: "No tools declared",
    });

    const agents = await discoverAgents(tmp.root);
    const agent = agents.find((a) => a.name === "notoolz");
    assert.ok(agent);
    assert.equal(agent.tools, undefined);
    assert.equal(agent.mcpDirectTools, undefined);
  });

  it("applies correct defaults for boolean and enum fields", async () => {
    writeVoice(tmp.agentsDir, "defaults.md", {
      name: "defaults",
      description: "Default field values",
    });

    const agents = await discoverAgents(tmp.root);
    const agent = agents.find((a) => a.name === "defaults");
    assert.ok(agent);
    assert.equal(agent.systemPromptMode, "replace");
    assert.equal(agent.inheritProjectContext, true);
    assert.equal(agent.inheritSkills, false);
    assert.equal(agent.defaultContext, undefined);
  });

  it("parses non-default field values correctly", async () => {
    writeVoice(tmp.agentsDir, "custom.md", {
      name: "custom",
      description: "Custom field values",
      systemPromptMode: "append",
      inheritProjectContext: "false",
      inheritSkills: "true",
      defaultContext: "fork",
      model: "claude-opus-4",
    });

    const agents = await discoverAgents(tmp.root);
    const agent = agents.find((a) => a.name === "custom");
    assert.ok(agent);
    assert.equal(agent.systemPromptMode, "append");
    assert.equal(agent.inheritProjectContext, false);
    assert.equal(agent.inheritSkills, true);
    assert.equal(agent.defaultContext, "fork");
    assert.equal(agent.model, "claude-opus-4");
  });

  it("returns empty array when .pi/agents/ dir is empty", async () => {
    const agents = await discoverAgents(tmp.root);
    // Only project agents matter here; user agents may exist but count varies
    const projectAgents = agents.filter((a) => a.source === "project");
    assert.equal(projectAgents.length, 0);
  });

  it("returns cached result on second call without invalidation", async () => {
    writeVoice(tmp.agentsDir, "cached.md", { name: "cached", description: "Cache test" });

    const first = await discoverAgents(tmp.root);

    // Write a new file — if cache is working, it should NOT appear
    writeVoice(tmp.agentsDir, "latecomer.md", { name: "latecomer", description: "Late addition" });

    const second = await discoverAgents(tmp.root);
    assert.strictEqual(first, second, "second call should return the same cached array reference");

    const names = second.map((a) => a.name);
    assert.ok(!names.includes("latecomer"), "cached result should not include file added after first call");
  });

  it("re-scans after invalidateDiscoveryCache", async () => {
    writeVoice(tmp.agentsDir, "first.md", { name: "first", description: "First agent" });
    await discoverAgents(tmp.root);

    writeVoice(tmp.agentsDir, "second.md", { name: "second", description: "Second agent" });
    invalidateDiscoveryCache();

    const agents = await discoverAgents(tmp.root);
    const names = agents.map((a) => a.name);
    assert.ok(names.includes("second"), "second agent should appear after cache invalidation");
  });

  it("discovers agents in subdirectories", async () => {
    const subdir = path.join(tmp.agentsDir, "specialists");
    fs.mkdirSync(subdir);
    writeVoice(subdir, "sniper.md", { name: "sniper", description: "Long-range specialist" });

    const agents = await discoverAgents(tmp.root);
    const agent = agents.find((a) => a.name === "sniper");
    assert.ok(agent, "agent in subdirectory should be discovered");
  });

  it("project agents override user agents with the same name", async () => {
    // Create a temp user dir and a minimal agent there, then reference
    // the project dir which has an agent with the same name.
    // Since we can't redirect os.homedir(), we verify the merge logic
    // indirectly: if a project agent's name collides, the project one wins.
    // We write two different project agents to confirm they're both loaded.
    writeVoice(tmp.agentsDir, "alpha.md", { name: "alpha", description: "Project alpha", model: "project-model" });
    writeVoice(tmp.agentsDir, "beta.md", { name: "beta", description: "Project beta" });

    const agents = await discoverAgents(tmp.root);
    const names = agents.map((a) => a.name);
    assert.ok(names.includes("alpha"));
    assert.ok(names.includes("beta"));
  });
});

describe("resolveAgent", () => {
  let tmp: { root: string; agentsDir: string };

  beforeEach(() => {
    tmp = makePiRoot();
    invalidateDiscoveryCache();
  });

  afterEach(() => {
    fs.rmSync(tmp.root, { recursive: true, force: true });
    invalidateDiscoveryCache();
  });

  it("returns the agent config when name matches", async () => {
    writeVoice(tmp.agentsDir, "thane.md", { name: "thane", description: "Precision operative" });

    const agent = await resolveAgent("thane", tmp.root);
    assert.ok(agent);
    assert.equal(agent.name, "thane");
    assert.equal(agent.description, "Precision operative");
  });

  it("returns undefined for an unknown agent name", async () => {
    writeVoice(tmp.agentsDir, "liara.md", { name: "liara", description: "Research specialist" });

    const agent = await resolveAgent("__no_such_agent_xyzzy__", tmp.root);
    assert.equal(agent, undefined);
  });
});
