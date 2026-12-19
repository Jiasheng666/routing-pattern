import type { RouteLabel } from "./types";

const BOOKING_HINTS = [
  "book",
  "booking",
  "flight",
  "flights",
  "hotel",
  "hotels",
  "reserve",
  "reservation",
  "ticket",
  "机票",
  "航班",
  "酒店",
  "订票",
  "订酒店",
  "预订",
  "订一张",
  "订一间",
  "订个",
];

const UNCLEAR_HINTS = [
  "随便",
  "那个",
  "弄一下",
  "嗯",
  "???",
  "……",
  "...",
  "whatever",
  "something",
  "do it",
  "help me",
];

export function classifyDemo(request: string): RouteLabel {
  const text = request.trim();
  const lower = text.toLowerCase();
  if (!text) return "unclear";

  const booking = BOOKING_HINTS.some((hint) => lower.includes(hint));
  if (booking) return "booker";

  const vague =
    text.length <= 4 ||
    UNCLEAR_HINTS.some((hint) => lower.includes(hint.toLowerCase())) ||
    /^[.…。？?！!\s]+$/.test(text);

  const infoLike =
    /[?？]/.test(text) ||
    /what|who|where|when|why|how|tell me|capital|mountain|fact|explain|about/i.test(text) ||
    /什么|哪里|谁|为何|怎么|介绍|首都|最高|事实|量子|物理/.test(text);

  if (vague && !infoLike) return "unclear";
  if (infoLike || text.length >= 8) return "info";
  return "unclear";
}

const BOOKING_DETAIL_HINTS = [
  "经济舱",
  "商务舱",
  "头等舱",
  "预算",
  "靠窗",
  "过道",
  "economy",
  "business class",
  "budget",
  "window seat",
];

const INFO_FOLLOWUP_HINTS = [
  "几点",
  "开放",
  "现在几点",
  "顺便问",
  "顺便查",
  "查下",
  "查一下",
  "问下",
  "what time",
  "opening",
  "open hours",
];

export function classifyDemoMulti(request: string, previousRoute?: string): RouteLabel {
  const text = request.trim();
  const lower = text.toLowerCase();
  const previous = previousRoute?.trim().toLowerCase();
  const infoFollowup = INFO_FOLLOWUP_HINTS.some((hint) => lower.includes(hint.toLowerCase()));
  const bookingDetail = BOOKING_DETAIL_HINTS.some((hint) => lower.includes(hint.toLowerCase()));
  const latest = classifyDemo(request);

  if (infoFollowup) return "info";
  if (previous === "booker" && (bookingDetail || latest === "booker") && latest !== "unclear") {
    return "booker";
  }
  if (previous === "booker" && bookingDetail && !infoFollowup) return "booker";
  if (latest !== "unclear") return latest;
  if (previous === "booker" || previous === "info") return previous;
  return latest;
}

export function normalizeDecision(raw: string): RouteLabel {
  const token = raw.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (token === "booker" || token === "info" || token === "unclear") return token;
  if (raw.trim().toLowerCase().includes("booker")) return "booker";
  if (raw.trim().toLowerCase().includes("unclear")) return "unclear";
  if (raw.trim().toLowerCase().includes("info")) return "info";
  return "unclear";
}
