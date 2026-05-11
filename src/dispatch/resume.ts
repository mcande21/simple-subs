import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentResult, DispatchResumes } from "../types.ts";

const MAX_RESUME_TOKENS = 1500;
const APPROX_CHARS_PER_TOKEN = 4;
const MAX_RESUME_CHARS = MAX_RESUME_TOKENS * APPROX_CHARS_PER_TOKEN;

function truncateResume(content: string): string {
  if (content.length <= MAX_RESUME_CHARS) return content;
  return content.slice(0, MAX_RESUME_CHARS) + "\n\n[resume truncated — exceeded token budget]";
}

export function collectResumes(results: AgentResult[]): DispatchResumes | undefined {
  const paths = results
    .map((r) => r.resumePath)
    .filter((p): p is string => p !== undefined);

  if (paths.length === 0) return undefined;

  const sections: string[] = [];
  for (const p of paths) {
    try {
      const content = fs.readFileSync(p, "utf-8").trim();
      if (content) {
        const label = path.basename(p, ".md");
        sections.push(`### ${label}\n${truncateResume(content)}`);
      }
    } catch {
      // Resume file unreadable — skip
    }
  }

  if (sections.length === 0) return { paths };

  const merged = sections.join("\n\n");
  return { paths, merged };
}

export function writeMergedResume(resumes: DispatchResumes, outputDir: string): string | undefined {
  if (!resumes.merged) return undefined;
  const mergedPath = path.join(outputDir, "merged-resume.md");
  try {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(mergedPath, `# Merged Context Resumes\n\n${resumes.merged}`, "utf-8");
    return mergedPath;
  } catch {
    return undefined;
  }
}
