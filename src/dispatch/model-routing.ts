const MODEL_TIERS: Record<string, string> = {
  work: "claude-sonnet-4-6",
  strong: "claude-sonnet-4-6",
  flagship: "claude-opus-4-6",
};

export function resolveModelFromDepth(depth: number | undefined, explicitModel: string | undefined): string | undefined {
  if (explicitModel) return explicitModel;
  if (depth === undefined) return undefined;

  if (depth <= 2) return MODEL_TIERS.work;
  if (depth <= 3) return MODEL_TIERS.strong;
  return MODEL_TIERS.flagship;
}
