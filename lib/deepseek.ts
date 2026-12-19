const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const MODEL = "deepseek-chat";

export function hasDeepSeekKey(): boolean {
  return Boolean(process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_API_KEY.trim());
}

export function deepSeekMeta() {
  return {
    model: MODEL,
    temperature: 0,
    baseUrl: DEEPSEEK_BASE_URL,
  };
}

type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  name?: string;
};

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ChatTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ChatCompletionResult = {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string;
  rawMessage: ChatMessage;
};

export async function chatCompletions(options: {
  messages: ChatMessage[];
  tools?: ChatTool[];
  maxTokens?: number;
}): Promise<ChatCompletionResult> {
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY is not configured");
  }

  const body: Record<string, unknown> = {
    model: MODEL,
    temperature: 0,
    messages: options.messages,
    max_tokens: options.maxTokens ?? 512,
  };
  if (options.tools?.length) {
    body.tools = options.tools;
    body.tool_choice = "auto";
  }

  const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 240).replace(apiKey, "[redacted]");
    throw new Error(`DeepSeek API 返回 ${response.status}${detail ? `：${detail}` : ""}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{
      finish_reason?: string;
      message?: ChatMessage;
    }>;
  };
  const choice = json.choices?.[0];
  const message = choice?.message ?? { role: "assistant", content: "" };
  return {
    content: (message.content ?? "").trim(),
    toolCalls: message.tool_calls ?? [],
    finishReason: choice?.finish_reason ?? "",
    rawMessage: message,
  };
}

export function parseToolArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
