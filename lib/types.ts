export type Architecture = "langchain" | "adk";
export type RuntimeMode = "live" | "demo";
export type RouteLabel = "booker" | "info" | "unclear";

export type TraceStep = {
  id: string;
  index: number;
  actor: string;
  actionType: string;
  actionLabel: string;
  input: string;
  output: string;
  durationMs: number;
  nodeIds: string[];
  edgeIds: string[];
};

export type RunResult = {
  id: string;
  architecture: Architecture;
  mode: RuntimeMode;
  request: string;
  decision: string;
  rawDecision?: string;
  handler: string;
  finalOutput: string;
  steps: TraceStep[];
  totalDurationMs: number;
  createdAt: string;
  note?: string;
  error?: string;
};

export type StatusResponse = {
  mode: RuntimeMode;
  model: string;
  temperature: number;
  baseUrl: string;
};
