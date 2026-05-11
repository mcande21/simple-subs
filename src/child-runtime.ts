// Child-side runtime extension — loaded in spawned subagent processes.
// Bridges environment variables to Pi session APIs and drains the peer inbox.

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PeerMessage } from "./types.ts";

const INBOX_ENV = "SIMPLE_SUBS_INBOX";
const seenFiles = new Set<string>();

function formatPeerMessage(msg: PeerMessage | { from: string; body: string }): string {
  // Typed protocol
  if ("type" in msg && msg.type) {
    const typed = msg as PeerMessage;
    const parts = [`[peer ${typed.from} · ${typed.type}`];
    if (typed.confidence) parts[0] += ` · ${typed.confidence}`;
    parts[0] += "]";
    return `${parts[0]} ${typed.body}`;
  }
  // Backward compat: legacy {from, body}
  return `[peer ${msg.from}] ${msg.body}`;
}

function drainInbox(pi: ExtensionAPI): void {
  const inboxDir = process.env[INBOX_ENV];
  if (!inboxDir) return;

  let files: string[];
  try {
    files = fs.readdirSync(inboxDir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return;
  }

  const newFiles = files.filter((f) => !seenFiles.has(f));
  if (newFiles.length === 0) return;
  for (const f of newFiles) seenFiles.add(f);

  for (const file of newFiles) {
    try {
      const raw = fs.readFileSync(path.join(inboxDir, file), "utf-8");
      const msg = JSON.parse(raw) as PeerMessage | { from: string; body: string };
      (pi as any).sendMessage?.({
        customType: "simple-subs-peer-message",
        content: [{ type: "text", text: formatPeerMessage(msg) }],
        display: false,
      });
    } catch {
      // Malformed message — skip
    }
  }
}

export default function registerChildRuntime(pi: ExtensionAPI): void {
  if (process.env["SIMPLE_SUBS_CHILD"] !== "1") return;

  let pollTimer: ReturnType<typeof setInterval> | undefined;

  pi.on("before_agent_start", async () => {
    const sessionName = process.env["PI_SUBAGENT_INTERCOM_SESSION_NAME"]?.trim();
    if (sessionName && typeof (pi as any).setSessionName === "function") {
      (pi as any).setSessionName(sessionName);
    }

    if (process.env[INBOX_ENV]) {
      pollTimer = setInterval(() => drainInbox(pi), 3000);
      pollTimer.unref?.();
    }
  });

  pi.on("turn_end", () => drainInbox(pi));
  pi.on("agent_end", () => {
    drainInbox(pi);
    if (pollTimer) { clearInterval(pollTimer); pollTimer = undefined; }
  });
}
