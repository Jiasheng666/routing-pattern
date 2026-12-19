import { deepSeekMeta, hasDeepSeekKey } from "@/lib/deepseek";
import type { StatusResponse } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET() {
  const meta = deepSeekMeta();
  const body: StatusResponse = {
    mode: hasDeepSeekKey() ? "live" : "demo",
    model: meta.model,
    temperature: meta.temperature,
    baseUrl: meta.baseUrl,
  };
  return Response.json(body, {
    headers: { "cache-control": "no-store" },
  });
}
