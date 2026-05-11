import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Container, Text } from "@earendil-works/pi-tui";
import { formatAgentSummary, renderCall, renderResult, renderWidget } from "../src/render/tui.ts";
import type { AgentResult, DispatchResult, AgentProgress, SubagentParams, TokenUsage } from "../src/types.ts";

// --- helpers ---

function texts(c: Container): string[] {
  return (c.children as Text[]).map((t) => (t as any).text as string);
}

function makeUsage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: 0.0012, turns: 1, ...overrides };
}

function makeResult(overrides: Partial<AgentResult> = {}): AgentResult {
  return {
    agent: "edi",
    task: "do the thing",
    exitCode: 0,
    output: "",
    usage: makeUsage(),
    durationMs: 2500,
    toolCount: 3,
    ...overrides,
  };
}

// --- formatAgentSummary ---

describe("formatAgentSummary", () => {
  it("successful result: includes agent, glyph, duration, tools, tokens, cost", () => {
    const s = formatAgentSummary(makeResult());
    assert.ok(s.includes("edi"), "agent name");
    assert.ok(s.includes("✓"), "success glyph");
    assert.ok(s.includes("2.5s"), "duration");
    assert.ok(s.includes("3 tools"), "tool count");
    assert.ok(s.includes("150"), "tokens (input+output)");
    assert.ok(s.includes("$0.0012"), "cost");
  });

  it("failed result: includes error glyph and error message", () => {
    const s = formatAgentSummary(makeResult({ exitCode: 1, error: "timeout" }));
    assert.ok(s.includes("✗"), "error glyph");
    assert.ok(s.includes("error: timeout"), "error label");
  });

  it("interrupted result: includes interrupted glyph", () => {
    const s = formatAgentSummary(makeResult({ interrupted: true }));
    assert.ok(s.includes("■"), "interrupted glyph");
  });

  it("with outputReference: includes output path", () => {
    const s = formatAgentSummary(
      makeResult({ outputReference: { path: "/tmp/out.txt", bytes: 42, lines: 3, message: "" } })
    );
    assert.ok(s.includes("output: /tmp/out.txt"), "output path");
  });

  it("error with exitCode 0: shows warning not error", () => {
    const s = formatAgentSummary(makeResult({ exitCode: 0, error: "minor issue" }));
    assert.ok(s.includes("warning: minor issue"), "warning label");
    assert.ok(!s.includes("error:"), "no error label");
  });
});

// --- renderCall ---

describe("renderCall", () => {
  it("action=list returns Querying list", () => {
    const c = renderCall({ action: "list" }) as Container;
    assert.ok(texts(c).some((t) => t.includes("Querying list...")));
  });

  it("action=status with id includes the id", () => {
    const c = renderCall({ action: "status", id: "abc-123" }) as Container;
    assert.ok(texts(c).some((t) => t.includes("abc-123")));
  });

  it("parallel tasks shows count and agent names", () => {
    const params: SubagentParams = {
      tasks: [
        { agent: "edi", task: "scan" },
        { agent: "joker", task: "fly" },
      ],
    };
    const c = renderCall(params) as Container;
    const line = texts(c).join(" ");
    assert.ok(line.includes("2"), "count");
    assert.ok(line.includes("edi"), "edi name");
    assert.ok(line.includes("joker"), "joker name");
  });

  it("async dispatch shows (background)", () => {
    const c = renderCall({ agent: "edi", async: true }) as Container;
    assert.ok(texts(c).some((t) => t.includes("(background)")));
  });

  it("single dispatch shows agent name and task preview", () => {
    const c = renderCall({ agent: "liara", task: "research protheans" }) as Container;
    const line = texts(c).join(" ");
    assert.ok(line.includes("liara"), "agent name");
    assert.ok(line.includes("research protheans"), "task preview");
  });

  it("long task is truncated at 80 chars", () => {
    const longTask = "x".repeat(100);
    const c = renderCall({ agent: "edi", task: longTask }) as Container;
    const line = texts(c).join(" ");
    // preview = 79 chars + ellipsis char
    assert.ok(line.includes("…"), "truncation ellipsis");
    const preview = line.slice(line.indexOf("x"));
    assert.ok(preview.length <= 81, `preview length ${preview.length} within bound`);
  });
});

// --- renderResult ---

describe("renderResult", () => {
  it("single result formats the agent summary", () => {
    const dispatch: DispatchResult = {
      mode: "single",
      results: [makeResult()],
      runId: "r1",
    };
    const c = renderResult(dispatch) as Container;
    const line = texts(c).join("\n");
    assert.ok(line.includes("edi"), "agent name");
    assert.ok(line.includes("✓"), "success glyph");
  });

  it("parallel compact shows aggregate summary", () => {
    const dispatch: DispatchResult = {
      mode: "parallel",
      results: [makeResult({ agent: "edi" }), makeResult({ agent: "joker" })],
      runId: "r2",
    };
    const c = renderResult(dispatch) as Container;
    const line = texts(c).join("\n");
    assert.ok(line.includes("2 agents"), "agent count");
    assert.ok(line.includes("2 ok"), "success count");
    assert.equal(texts(c).length, 1, "single line in compact mode");
  });

  it("parallel expanded shows per-agent tree", () => {
    const dispatch: DispatchResult = {
      mode: "parallel",
      results: [makeResult({ agent: "edi" }), makeResult({ agent: "joker" })],
      runId: "r2",
    };
    const c = renderResult(dispatch, undefined, true) as Container;
    const line = texts(c).join("\n");
    assert.ok(line.includes("edi"), "edi name");
    assert.ok(line.includes("joker"), "joker name");
  });

  it("empty results shows No results", () => {
    const dispatch: DispatchResult = { mode: "single", results: [], runId: "r3" };
    const c = renderResult(dispatch) as Container;
    assert.ok(texts(c).some((t) => t.includes("No results.")));
  });
});

// --- renderWidget ---

describe("renderWidget", () => {
  it("empty progress shows Waiting for agents", () => {
    const c = renderWidget([]) as Container;
    assert.ok(texts(c).some((t) => t.includes("Waiting for agents...")));
  });

  it("active progress shows agent, spinner, duration, tools, and current tool", () => {
    const progress: AgentProgress[] = [
      { agent: "edi", status: "running", durationMs: 1200, toolCount: 2, currentTool: "Bash" },
    ];
    const c = renderWidget(progress) as Container;
    const line = texts(c).join(" ");
    assert.ok(line.includes("edi"), "agent");
    assert.ok(line.includes("1.2s"), "duration");
    assert.ok(line.includes("2 tools"), "tool count");
    assert.ok(line.includes("Bash"), "current tool");
  });

  it("running agent with no tool shows thinking on same line", () => {
    const progress: AgentProgress[] = [
      { agent: "garrus", status: "running", durationMs: 3000, toolCount: 0 },
    ];
    const c = renderWidget(progress) as Container;
    const allText = texts(c).join(" ");
    assert.ok(allText.includes("garrus"), "agent");
    assert.ok(allText.includes("thinking"), "thinking fallback");
    assert.equal(texts(c).length, 1, "single line");
  });
});
