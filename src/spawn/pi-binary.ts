// Pi binary resolution — find the pi executable on macOS/Linux
// TODO: add Windows support (see simple-subs pi-spawn.ts for reference)

import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const MACOS_SEARCH_PATHS = [
  "/usr/local/bin/pi",
  "/opt/homebrew/bin/pi",
  "/usr/bin/pi",
];

function isExecutable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isNodeScript(filePath: string): boolean {
  return /\.(?:mjs|cjs|js)$/i.test(filePath);
}

/**
 * Try to resolve pi from the pi-coding-agent package's bin field.
 * This handles cases where pi is installed as a node package rather than a native binary.
 */
function resolveFromPackage(): { command: string; args: string[] } | undefined {
  try {
    const packageJsonPath = require.resolve("@earendil-works/pi-coding-agent/package.json") as string;
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8")) as {
      bin?: string | Record<string, string>;
    };
    const binField = packageJson.bin;
    const binRelPath =
      typeof binField === "string"
        ? binField
        : binField?.pi ?? Object.values(binField ?? {})[0];
    if (!binRelPath) return undefined;

    const binAbsPath = path.resolve(path.dirname(packageJsonPath), binRelPath);
    if (!fs.existsSync(binAbsPath)) return undefined;

    if (isNodeScript(binAbsPath)) {
      // Script-based pi: run with the current node executable
      return { command: process.execPath, args: [binAbsPath] };
    }

    if (isExecutable(binAbsPath)) {
      return { command: binAbsPath, args: [] };
    }
  } catch {
    // Package not available — fall through to PATH/common locations
  }
  return undefined;
}

/**
 * Resolve the pi executable.
 *
 * Resolution order:
 * 1. @earendil-works/pi-coding-agent package bin
 * 2. Common macOS install locations
 * 3. Fall back to "pi" on PATH (let the OS resolve it)
 *
 * Returns { command, args } where args is the prefix args before the pi CLI args.
 * Callers should do: spawn(command, [...args, ...piArgs]).
 */
let cached: { command: string; args: string[] } | undefined;

export function resolvePiBinary(): { command: string; args: string[] } {
  if (cached) return cached;

  const fromPackage = resolveFromPackage();
  if (fromPackage) { cached = fromPackage; return cached; }

  for (const candidate of MACOS_SEARCH_PATHS) {
    if (isExecutable(candidate)) {
      cached = { command: candidate, args: [] };
      return cached;
    }
  }

  cached = { command: "pi", args: [] };
  return cached;
}
