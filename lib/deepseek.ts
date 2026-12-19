const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const MODEL = "deepseek-chat";

const MAX_API_KEY_CHARS = 256;

export function normalizeApiKey(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function envDeepSeekKey(): string | undefined {
  return normalizeApiKey(process.env.DEEPSEEK_API_KEY);
}

export function resolveDeepSeekKey(override?: string | null): string | undefined {
  return normalizeApiKey(override) ?? envDeepSeekKey();
}

export function hasDeepSeekKey(override?: string | null): boolean {
  return Boolean(resolveDeepSeekKey(override));
}

export function readCustomApiKeyHeader(request: Request): string | undefined {
  const raw = request.headers.get("x-deepseek-api-key");
  if (raw == null) return undefined;
  const key = raw.trim();
  if (!key) return undefined;
  if (key.length > MAX_API_KEY_CHARS) {
    throw new Error("自定义 API Key 过长。");
  }
  if (/[\r\n\0]/.test(key) || /\s/.test(key)) {
    throw new Error("自定义 API Key 格式无效。");
  }
  return key;
}

export function redactSecrets(text: string, secrets: Array<string | undefined>): string {
  let current = text;
  for (const secret of secrets) {
    if (!secret) continue;
    current = current.split(secret).join("[redacted]");
  }
  return current;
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
  apiKey?: string;
}): Promise<ChatCompletionResult> {
  const apiKey = resolveDeepSeekKey(options.apiKey);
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
    // Do not forward provider error bodies: they can echo fragments of the API key.
    await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      throw new Error("DeepSeek 认证失败，请检查 API Key 是否有效。");
    }
    throw new Error(`DeepSeek API 返回 ${response.status}，请稍后重试。`);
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
