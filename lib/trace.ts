import type { TraceStep } from "./types";

export function nowMs(): number {
  return Date.now();
}

export async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function makeStep(
  index: number,
  partial: Omit<TraceStep, "id" | "index">,
): TraceStep {
  return {
    id: `step-${index}`,
    index,
    ...partial,
  };
}

export function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
