// Parent inbox reader — lets Shepard monitor peer messages during parallel runs.

import * as fs from "node:fs";
import * as path from "node:path";
import type { PeerMessage } from "../types.ts";

/**
 * Read all peer messages written to the parent CC inbox for a given run.
 * Returns messages sorted by timestamp (ts field) falling back to filename order.
 */
export function readParentInbox(runDir: string): PeerMessage[] {
  const inboxDir = path.join(runDir, "parent", "inbox");
  let files: string[];
  try {
    files = fs.readdirSync(inboxDir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return [];
  }

  const messages: PeerMessage[] = [];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(inboxDir, file), "utf-8");
      const msg = JSON.parse(raw) as PeerMessage;
      messages.push(msg);
    } catch {
      // Malformed — skip
    }
  }

  return messages.sort((a, b) => {
    if (a.ts && b.ts) return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0;
    return 0;
  });
}

/**
 * Format a human-readable summary of parent inbox messages grouped by type.
 */
export function formatParentInboxSummary(messages: PeerMessage[]): string {
  if (messages.length === 0) return "No parent inbox messages.";

  return messages
    .map((msg) => {
      const parts = [`[${msg.from} · ${msg.type}`];
      if (msg.confidence) parts[0] += ` · ${msg.confidence}`;
      if (msg.topic) parts[0] += ` · ${msg.topic}`;
      parts[0] += "]";
      return `${parts[0]} ${msg.body}`;
    })
    .join("\n");
}
