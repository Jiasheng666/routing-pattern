import type { HistoryTurn, RouteLabel } from "./types";

export const MAX_HISTORY_TURNS = 16;
export const MAX_TURN_CHARS = 500;

export function normalizeRoute(route?: string | null): RouteLabel | undefined {
  if (!route) return undefined;
  const value = route.trim().toLowerCase();
  if (value === "booker") return "booker";
  if (value === "info") return "info";
  if (value === "unclear") return "unclear";
  return undefined;
}

export function previousRouteFromHistory(history: HistoryTurn[]): string | undefined {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const turn = history[i];
    if (turn.role === "assistant" && turn.route) return turn.route;
  }
  return undefined;
}

export function routeSwitched(previous: string | undefined, current: string): boolean {
  const prev = normalizeRoute(previous);
  const next = normalizeRoute(current);
  if (!prev || !next) return false;
  return prev !== next;
}

export function formatHistory(history: HistoryTurn[]): string {
  if (!history.length) return "(empty session)";
  return history
    .map((turn, index) => {
      const route = turn.route ? ` [${turn.route}]` : "";
      return `${index + 1}. ${turn.role}${route}: ${turn.text}`;
    })
    .join("\n");
}

export function historyToMessages(history: HistoryTurn[]): Array<{ role: "user" | "assistant"; content: string }> {
  return history.map((turn) => ({
    role: turn.role,
    content: turn.route && turn.role === "assistant" ? `[route=${turn.route}] ${turn.text}` : turn.text,
  }));
}

export function contextualRequest(request: string, history: HistoryTurn[]): string {
  if (!history.length) return request;
  return `${request}\n\n[Conversation context]\n${formatHistory(history)}`;
}

export function parseHistory(value: unknown): HistoryTurn[] {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new Error("history 必须是数组。");
  }
  if (value.length > MAX_HISTORY_TURNS) {
    throw new Error(`history 最多 ${MAX_HISTORY_TURNS} 轮。`);
  }
  return value.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`history[${index}] 无效。`);
    }
    const role = (item as { role?: unknown }).role;
    const text = (item as { text?: unknown }).text;
    const route = (item as { route?: unknown }).route;
    const handler = (item as { handler?: unknown }).handler;
    if (role !== "user" && role !== "assistant") {
      throw new Error(`history[${index}].role 必须是 user 或 assistant。`);
    }
    if (typeof text !== "string" || !text.trim()) {
      throw new Error(`history[${index}].text 必须是非空字符串。`);
    }
    if (text.trim().length > MAX_TURN_CHARS) {
      throw new Error(`history[${index}].text 请控制在 ${MAX_TURN_CHARS} 字以内。`);
    }
    const turn: HistoryTurn = { role, text: text.trim() };
    if (typeof route === "string" && route.trim()) turn.route = route.trim().slice(0, 32);
    if (typeof handler === "string" && handler.trim()) turn.handler = handler.trim().slice(0, 64);
    return turn;
  });
}
