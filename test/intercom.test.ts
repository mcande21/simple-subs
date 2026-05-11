import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildIntercomInstruction,
  applyIntercomBridge,
  resolveOrchestratorTarget,
  resolveChildIntercomTarget,
  INTERCOM_BRIDGE_MARKER,
} from "../src/bridge/intercom.ts";
import type { AgentConfig } from "../src/types.ts";

function makeAgent(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    name: "test-agent",
    description: "A test agent",
    systemPrompt: "",
    systemPromptMode: "append",
    inheritProjectContext: false,
    inheritSkills: false,
    filePath: "/fake/agent.md",
    source: "user",
    ...overrides,
  };
}

describe("buildIntercomInstruction", () => {
  it("includes the INTERCOM_BRIDGE_MARKER", () => {
    const instruction = buildIntercomInstruction("orchestrator");
    assert.ok(instruction.startsWith(INTERCOM_BRIDGE_MARKER));
  });

  it("includes contact_supervisor guidance", () => {
    const instruction = buildIntercomInstruction("my-session");
    assert.ok(instruction.includes("contact_supervisor"));
  });
});

describe("applyIntercomBridge", () => {
  it("adds bridge tools to agent with no existing tools", () => {
    const agent = makeAgent();
    const result = applyIntercomBridge(agent, "orchestrator");

    assert.ok(result.tools?.includes("intercom"));
    assert.ok(result.tools?.includes("contact_supervisor"));
  });

  it("appends bridge tools without removing existing tools", () => {
    const agent = makeAgent({ tools: ["existing-tool"] });
    const result = applyIntercomBridge(agent, "orchestrator");

    assert.ok(result.tools?.includes("existing-tool"));
    assert.ok(result.tools?.includes("intercom"));
    assert.ok(result.tools?.includes("contact_supervisor"));
  });

  it("injects the marker into systemPrompt", () => {
    const agent = makeAgent({ systemPrompt: "You are an assistant." });
    const result = applyIntercomBridge(agent, "orchestrator");

    assert.ok(result.systemPrompt.includes(INTERCOM_BRIDGE_MARKER));
    assert.ok(result.systemPrompt.startsWith("You are an assistant."));
  });

  it("is idempotent — second call does not duplicate the marker", () => {
    const agent = makeAgent({ systemPrompt: "Base prompt." });
    const once = applyIntercomBridge(agent, "orchestrator");
    const twice = applyIntercomBridge(once, "orchestrator");

    const count = (twice.systemPrompt.match(new RegExp(INTERCOM_BRIDGE_MARKER, "g")) ?? []).length;
    assert.equal(count, 1);
  });

  it("is idempotent — second call does not duplicate bridge tools", () => {
    const agent = makeAgent();
    const once = applyIntercomBridge(agent, "orchestrator");
    const twice = applyIntercomBridge(once, "orchestrator");

    const intercomCount = twice.tools?.filter((t) => t === "intercom").length ?? 0;
    assert.equal(intercomCount, 1);
  });
});

describe("resolveOrchestratorTarget", () => {
  it("returns sessionName when provided", () => {
    assert.equal(resolveOrchestratorTarget("my-session", "abc123"), "my-session");
  });

  it("falls back to session-{id} when sessionName is empty", () => {
    assert.equal(resolveOrchestratorTarget("", "abc123"), "session-abc123");
    assert.equal(resolveOrchestratorTarget(undefined, "abc123"), "session-abc123");
  });

  it("falls back to 'orchestrator' when both are absent", () => {
    assert.equal(resolveOrchestratorTarget(undefined, undefined), "orchestrator");
    assert.equal(resolveOrchestratorTarget("", undefined), "orchestrator");
  });

  it("trims whitespace from sessionName", () => {
    assert.equal(resolveOrchestratorTarget("  ", "abc123"), "session-abc123");
  });
});

describe("resolveChildIntercomTarget", () => {
  it("builds base target from runId and agentName", () => {
    assert.equal(resolveChildIntercomTarget("run-1", "edi"), "run-1-edi");
  });

  it("appends index when provided", () => {
    assert.equal(resolveChildIntercomTarget("run-1", "edi", 0), "run-1-edi-0");
    assert.equal(resolveChildIntercomTarget("run-1", "edi", 2), "run-1-edi-2");
  });
});
