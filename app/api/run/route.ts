import { runAdkRouting } from "@/lib/adk-router";
import { runLangChainRouting } from "@/lib/langchain-router";
import { allowRequest, clientKey } from "@/lib/rate-limit";
import type { Architecture } from "@/lib/types";

export const dynamic = "force-dynamic";

const MAX_REQUEST_CHARS = 500;

function isArchitecture(value: unknown): value is Architecture {
  return value === "langchain" || value === "adk";
}

export async function POST(request: Request) {
  if (!allowRequest(clientKey(request))) {
    return Response.json(
      { error: "请求过于频繁，请稍后再试。" },
      { status: 429, headers: { "cache-control": "no-store" } },
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "请求体必须是 JSON。" }, { status: 400 });
  }

  if (!payload || typeof payload !== "object") {
    return Response.json({ error: "请求体无效。" }, { status: 400 });
  }

  const architecture = (payload as { architecture?: unknown }).architecture;
  const text = (payload as { request?: unknown }).request;

  if (!isArchitecture(architecture)) {
    return Response.json({ error: "architecture 必须是 langchain 或 adk。" }, { status: 400 });
  }
  if (typeof text !== "string") {
    return Response.json({ error: "request 必须是字符串。" }, { status: 400 });
  }

  const trimmed = text.trim();
  if (!trimmed) {
    return Response.json({ error: "请输入要路由的请求。" }, { status: 400 });
  }
  if (trimmed.length > MAX_REQUEST_CHARS) {
    return Response.json({ error: `请求请控制在 ${MAX_REQUEST_CHARS} 字以内。` }, { status: 400 });
  }

  try {
    const result =
      architecture === "langchain"
        ? await runLangChainRouting(trimmed)
        : await runAdkRouting(trimmed);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "路由执行失败。";
    return Response.json(
      { error: message },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
