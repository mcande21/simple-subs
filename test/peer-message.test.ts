// Tests for structured peer messaging protocol (Phase 1).

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { PeerMessage } from "../src/types.ts";
import { readParentInbox, formatParentInboxSummary } from "../src/dispatch/parent-inbox.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function writeMessage(dir: string, name: string, msg: object): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(msg));
}

// Minimal formatPeerMessage extracted for unit testing without importing the
// full child-runtime (which references Pi extension APIs not available here).
function formatPeerMessage(msg: PeerMessage | { from: string; body: string }): string {
  if ("type" in msg && msg.type) {
    const typed = msg as PeerMessage;
    const parts = [`[peer ${typed.from} · ${typed.type}`];
    if (typed.confidence) parts[0] += ` · ${typed.confidence}`;
    parts[0] += "]";
    return `${parts[0]} ${typed.body}`;
  }
  return `[peer ${msg.from}] ${msg.body}`;
}

// ---------------------------------------------------------------------------
// PeerMessage schema
// ---------------------------------------------------------------------------

describe("PeerMessage schema", () => {
  it("accepts all valid types", () => {
    const types: PeerMessage["type"][] = ["finding", "dead-end", "question", "answer", "update"];
    for (const type of types) {
      const msg: PeerMessage = { from: "garrus", type, body: "test" };
      assert.equal(msg.type, type);
    }
  });

  it("accepts all valid confidence levels", () => {
    const levels: PeerMessage["confidence"][] = ["high", "medium", "low"];
    for (const confidence of levels) {
      const msg: PeerMessage = { from: "liara", type: "finding", confidence, body: "test" };
      assert.equal(msg.confidence, confidence);
    }
  });

  it("optional fields are truly optional", () => {
    const msg: PeerMessage = { from: "edi", type: "update", body: "done" };
    assert.ok(!msg.topic);
    assert.ok(!msg.confidence);
    assert.ok(!msg.to);
    assert.ok(!msg.replyTo);
    assert.ok(!msg.id);
    assert.ok(!msg.ts);
  });

  it("supports full optional field set", () => {
    const msg: PeerMessage = {
      from: "tali",
      type: "answer",
      topic: "auth",
      confidence: "high",
      body: "Use approach A",
      to: "garrus",
      replyTo: "msg-001",
      id: "msg-002",
      ts: "2026-05-11T00:00:00.000Z",
    };
    assert.equal(msg.from, "tali");
    assert.equal(msg.replyTo, "msg-001");
    assert.equal(msg.id, "msg-002");
  });
});

// ---------------------------------------------------------------------------
// formatPeerMessage — type-aware rendering
// ---------------------------------------------------------------------------

describe("formatPeerMessage", () => {
  it("renders finding with confidence", () => {
    const msg: PeerMessage = { from: "garrus", type: "finding", confidence: "high", body: "Token validation skips refresh check" };
    assert.equal(formatPeerMessage(msg), "[peer garrus · finding · high] Token validation skips refresh check");
  });

  it("renders dead-end without confidence", () => {
    const msg: PeerMessage = { from: "liara", type: "dead-end", body: "Tried X, didn't work because Y" };
    assert.equal(formatPeerMessage(msg), "[peer liara · dead-end] Tried X, didn't work because Y");
  });

  it("renders question", () => {
    const msg: PeerMessage = { from: "edi", type: "question", body: "Should we use approach A or B?" };
    assert.equal(formatPeerMessage(msg), "[peer edi · question] Should we use approach A or B?");
  });

  it("renders answer", () => {
    const msg: PeerMessage = { from: "garrus", type: "answer", body: "Use approach A because..." };
    assert.equal(formatPeerMessage(msg), "[peer garrus · answer] Use approach A because...");
  });

  it("renders update", () => {
    const msg: PeerMessage = { from: "tali", type: "update", body: "Finished reviewing auth module" };
    assert.equal(formatPeerMessage(msg), "[peer tali · update] Finished reviewing auth module");
  });

  it("falls back to legacy {from, body} format", () => {
    const msg = { from: "wrex", body: "Legacy message" };
    assert.equal(formatPeerMessage(msg), "[peer wrex] Legacy message");
  });

  it("omits confidence tag when not set", () => {
    const msg: PeerMessage = { from: "mordin", type: "finding", body: "No confidence set" };
    const formatted = formatPeerMessage(msg);
    assert.ok(!formatted.includes("undefined"));
    assert.equal(formatted, "[peer mordin · finding] No confidence set");
  });
});

// ---------------------------------------------------------------------------
// Parent inbox
// ---------------------------------------------------------------------------

describe("readParentInbox", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-test-"));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty array when inbox does not exist", () => {
    const result = readParentInbox(path.join(tmpDir, "nonexistent"));
    assert.deepEqual(result, []);
  });

  it("returns empty array when inbox exists but is empty", () => {
    const runDir = path.join(tmpDir, "empty-run");
    fs.mkdirSync(path.join(runDir, "parent", "inbox"), { recursive: true });
    assert.deepEqual(readParentInbox(runDir), []);
  });

  it("reads and parses messages from inbox", () => {
    const runDir = path.join(tmpDir, "run-read");
    const inboxDir = path.join(runDir, "parent", "inbox");
    const msg: PeerMessage = { from: "garrus", type: "finding", confidence: "high", body: "Found it", ts: "2026-05-11T01:00:00.000Z" };
    writeMessage(inboxDir, "001.json", msg);

    const result = readParentInbox(runDir);
    assert.equal(result.length, 1);
    assert.equal(result[0]!.from, "garrus");
    assert.equal(result[0]!.type, "finding");
    assert.equal(result[0]!.body, "Found it");
  });

  it("sorts messages by ts field", () => {
    const runDir = path.join(tmpDir, "run-sort");
    const inboxDir = path.join(runDir, "parent", "inbox");

    const msgB: PeerMessage = { from: "liara", type: "update", body: "second", ts: "2026-05-11T02:00:00.000Z" };
    const msgA: PeerMessage = { from: "garrus", type: "finding", body: "first", ts: "2026-05-11T01:00:00.000Z" };
    // Write B before A in filename order to test ts sorting
    writeMessage(inboxDir, "001.json", msgB);
    writeMessage(inboxDir, "002.json", msgA);

    const result = readParentInbox(runDir);
    assert.equal(result.length, 2);
    assert.equal(result[0]!.body, "first");
    assert.equal(result[1]!.body, "second");
  });

  it("skips malformed JSON files", () => {
    const runDir = path.join(tmpDir, "run-malformed");
    const inboxDir = path.join(runDir, "parent", "inbox");
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, "bad.json"), "not json {{{");
    const good: PeerMessage = { from: "tali", type: "update", body: "ok" };
    writeMessage(inboxDir, "good.json", good);

    const result = readParentInbox(runDir);
    assert.equal(result.length, 1);
    assert.equal(result[0]!.from, "tali");
  });
});

// ---------------------------------------------------------------------------
// formatParentInboxSummary
// ---------------------------------------------------------------------------

describe("formatParentInboxSummary", () => {
  it("returns no-messages string for empty input", () => {
    assert.equal(formatParentInboxSummary([]), "No parent inbox messages.");
  });

  it("formats messages with type and optional fields", () => {
    const messages: PeerMessage[] = [
      { from: "garrus", type: "finding", confidence: "high", topic: "auth", body: "Token skip" },
      { from: "liara", type: "dead-end", body: "Dead end reached" },
    ];
    const summary = formatParentInboxSummary(messages);
    assert.ok(summary.includes("[garrus · finding · high · auth] Token skip"));
    assert.ok(summary.includes("[liara · dead-end] Dead end reached"));
  });
});
