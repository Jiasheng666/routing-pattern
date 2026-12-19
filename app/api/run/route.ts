import { runAdkRouting } from "@/lib/adk-router";
import { readCustomApiKeyHeader, redactSecrets } from "@/lib/deepseek";
import { parseHistory } from "@/lib/history";
import { runLangChainRouting } from "@/lib/langchain-router";
import { allowRequest, clientKey } from "@/lib/rate-limit";
import type { Architecture, ConversationMode } from "@/lib/types";

export const dynamic = "force-dynamic";

const MAX_REQUEST_CHARS = 500;

function isArchitecture(value: unknown): value is Architecture {
  return value === "langchain" || value === "adk";
}

function isConversationMode(value: unknown): value is ConversationMode {
  return value === "single" || value === "multi";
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
  const modeValue = (payload as { mode?: unknown }).mode;
  const historyValue = (payload as { history?: unknown }).history;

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
  if (modeValue != null && !isConversationMode(modeValue)) {
    return Response.json({ error: "mode 必须是 single 或 multi。" }, { status: 400 });
  }
  const conversationMode: ConversationMode = modeValue === "multi" ? "multi" : "single";
  let history = [];
  try {
    history = conversationMode === "multi" ? parseHistory(historyValue) : [];
  } catch (error) {
    const message = error instanceof Error ? error.message : "history 无效。";
    return Response.json({ error: message }, { status: 400, headers: { "cache-control": "no-store" } });
  }

  let customKey: string | undefined;
  try {
    customKey = readCustomApiKeyHeader(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "自定义 API Key 无效。";
    return Response.json({ error: message }, { status: 400, headers: { "cache-control": "no-store" } });
  }

  try {
    const options = { conversationMode, history };
    const result =
      architecture === "langchain"
        ? await runLangChainRouting(trimmed, customKey, options)
        : await runAdkRouting(trimmed, customKey, options);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const raw = error instanceof Error ? error.message : "路由执行失败。";
    const message = redactSecrets(raw, [customKey]);
    return Response.json(
      { error: message },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
