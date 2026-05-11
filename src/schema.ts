// TypeBox tool parameter schema for the subagent tool

import { Type, type Static } from "typebox";

const ParallelTaskSchema = Type.Object({
  agent: Type.String({ description: "Voice name" }),
  task: Type.String({ description: "Task prompt" }),
  output: Type.Optional(Type.Union([Type.String(), Type.Literal(false)])),
  outputMode: Type.Optional(Type.Union([Type.Literal("inline"), Type.Literal("file-only")])),
  model: Type.Optional(Type.String()),
  cwd: Type.Optional(Type.String()),
  resume: Type.Optional(Type.Union([
    Type.String({ description: "Path to upstream resume file" }),
    Type.Array(Type.String(), { description: "Paths to upstream resume files" }),
  ])),
});

export const SubagentSchema = Type.Object({
  agent: Type.Optional(Type.String({ description: "Voice name (e.g., 'edi', 'garrus')" })),
  task: Type.Optional(Type.String({ description: "Task prompt with role instructions" })),
  output: Type.Optional(Type.Union([
    Type.String({ description: "Output file path" }),
    Type.Literal(false),
  ])),
  outputMode: Type.Optional(Type.Union([
    Type.Literal("inline"),
    Type.Literal("file-only"),
  ])),
  model: Type.Optional(Type.String({ description: "Model override" })),
  context: Type.Optional(Type.Union([
    Type.Literal("fresh"),
    Type.Literal("fork"),
  ])),
  cwd: Type.Optional(Type.String({ description: "Working directory override" })),
  async: Type.Optional(Type.Boolean({ description: "Run in background" })),
  depth: Type.Optional(Type.Number({ description: "Dispatch depth 1-5 for automatic model selection" })),
  resume: Type.Optional(Type.Union([
    Type.String({ description: "Path to upstream resume file" }),
    Type.Array(Type.String(), { description: "Paths to upstream resume files" }),
  ])),
  tasks: Type.Optional(Type.Array(ParallelTaskSchema, { description: "Parallel tasks" })),
  concurrency: Type.Optional(Type.Number({ description: "Max concurrent tasks (default: 4)" })),
  action: Type.Optional(Type.Union([
    Type.Literal("list"),
    Type.Literal("status"),
  ])),
  id: Type.Optional(Type.String({ description: "Run ID for status queries" })),
});

export type SubagentToolParams = Static<typeof SubagentSchema>;
