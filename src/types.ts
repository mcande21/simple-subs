// Shared types for simple-subs

export interface PeerMessage {
  from: string;
  type: "finding" | "dead-end" | "question" | "answer" | "update";
  topic?: string;
  confidence?: "high" | "medium" | "low";
  body: string;
  to?: string;
  replyTo?: string;
  id?: string;
  ts?: string;
}

export interface AgentConfig {
  name: string;
  description: string;
  tools?: string[];
  mcpDirectTools?: string[];
  model?: string;
  thinking?: string;
  systemPromptMode: "append" | "replace";
  inheritProjectContext: boolean;
  inheritSkills: boolean;
  defaultContext?: "fresh" | "fork";
  systemPrompt: string;
  filePath: string;
  source: "user" | "project";
}

export interface ParallelTask {
  agent: string;
  task: string;
  output?: string | false;
  outputMode?: "inline" | "file-only";
  model?: string;
  cwd?: string;
  resume?: string | string[];
}

export interface DispatchResumes {
  paths: string[];
  merged?: string;
}

export interface SubagentParams {
  agent?: string;
  task?: string;
  output?: string | false;
  outputMode?: "inline" | "file-only";
  model?: string;
  context?: "fresh" | "fork";
  cwd?: string;
  async?: boolean;
  depth?: number;
  resume?: string | string[];
  tasks?: ParallelTask[];
  concurrency?: number;
  action?: "list" | "status";
  id?: string;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  turns: number;
}

export interface OutputReference {
  path: string;
  bytes: number;
  lines: number;
  message: string;
}

export interface AgentResult {
  agent: string;
  task: string;
  exitCode: number;
  output: string;
  model?: string;
  usage: TokenUsage;
  durationMs: number;
  toolCount: number;
  error?: string;
  interrupted?: boolean;
  savedOutputPath?: string;
  outputReference?: OutputReference;
  resumePath?: string;
}

export interface DispatchResult {
  mode: "single" | "parallel";
  results: AgentResult[];
  runId: string;
  context?: "fresh" | "fork";
  resumes?: DispatchResumes;
}

export interface AsyncRunMeta {
  runId: string;
  agent: string;
  task: string;
  pid: number;
  startTime: number;
  cwd: string;
}

export interface AgentProgress {
  agent: string;
  status: "starting" | "running" | "completed" | "failed";
  durationMs: number;
  toolCount: number;
  currentTool?: string;
  tokens?: number;
}

export interface SpawnConfig {
  agent: AgentConfig;
  task: string;
  model?: string;
  cwd: string;
  outputPath?: string;
  sessionFile?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  onProgress?: (progress: AgentProgress) => void;
}

export interface SpawnResult {
  pid?: number;
  exitCode: number;
  output: string;
  usage: TokenUsage;
  toolCount: number;
  model?: string;
  error?: string;
  interrupted?: boolean;
}

export interface OutputSnapshot {
  exists: boolean;
  mtime?: number;
  size?: number;
}
