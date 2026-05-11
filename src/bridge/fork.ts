// Fork context — branch from parent session for child agent context

export interface ForkResolver {
  sessionFileForIndex(index?: number): string | undefined;
}

interface ForkableSessionManagerStatic {
  open(path: string): { createBranchedSession(leafId: string): string | undefined };
}

interface ForkableSessionManager {
  getSessionFile(): string | undefined;
  getLeafId(): string | null;
  constructor: ForkableSessionManagerStatic;
}

function isForkable(sm: unknown): sm is ForkableSessionManager {
  if (!sm || typeof sm !== "object") return false;
  return (
    typeof (sm as ForkableSessionManager).getSessionFile === "function" &&
    typeof (sm as ForkableSessionManager).getLeafId === "function" &&
    typeof (sm as ForkableSessionManager).constructor?.open === "function"
  );
}

export function createForkResolver(
  sessionManager: unknown,
  context: "fresh" | "fork",
): ForkResolver {
  if (context !== "fork") {
    return { sessionFileForIndex: () => undefined };
  }

  if (!isForkable(sessionManager)) {
    throw new Error("Fork context requires a session manager with getSessionFile, getLeafId, and constructor.open.");
  }

  const parentSessionFile = sessionManager.getSessionFile();
  if (!parentSessionFile) {
    throw new Error("Forked subagent context requires a persisted parent session.");
  }

  const leafId = sessionManager.getLeafId();
  if (!leafId) {
    throw new Error("Forked subagent context requires a current leaf to fork from.");
  }

  const cache = new Map<number, string>();

  return {
    sessionFileForIndex(index = 0): string | undefined {
      const cached = cache.get(index);
      if (cached) return cached;
      try {
        const source = sessionManager.constructor.open(parentSessionFile);
        const sessionFile = source.createBranchedSession(leafId);
        if (!sessionFile) {
          throw new Error("Session manager did not return a session file.");
        }
        cache.set(index, sessionFile);
        return sessionFile;
      } catch (error) {
        const cause = error instanceof Error ? error : new Error(String(error));
        throw new Error(`Failed to create forked subagent session: ${cause.message}`, { cause });
      }
    },
  };
}
