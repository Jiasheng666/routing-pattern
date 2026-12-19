/** Exact Chapter 2 prompts and handler texts, adapted only for DeepSeek as in the uploaded examples. */

export const LANGCHAIN_MULTI_TURN_ADDENDUM = `You are continuing a multi-turn conversation.
Use the prior turns and the latest user message together.
- If the latest message continues a flight or hotel booking already in progress, output 'booker'.
- If the latest message asks a general information question, output 'info', even if earlier turns were bookings.
- If the latest message is unclear in context, output 'unclear'.
ONLY output one word: 'booker', 'info', or 'unclear'.`;

export const ADK_MULTI_TURN_ADDENDUM =
  "This is a multi-turn session. Review the conversation history and the currently active specialist agent.\n" +
  "- If the latest user message continues the active specialist's task, transfer to that same agent.\n" +
  "- If the latest user message belongs to the other specialist, call transfer_to_agent to switch.\n" +
  "- Do not answer the user directly.";

export const LANGCHAIN_ROUTER_SYSTEM = `Analyze the user's request and determine which specialist handler should process it.
     - If the request is related to booking flights or hotels, output 'booker'.
     - For all other general information questions, output 'info'.
     - If the request is unclear or doesn't fit either category, output 'unclear'.
     ONLY output one word: 'booker', 'info', or 'unclear'.`;

export const ADK_COORDINATOR_INSTRUCTION =
  "You are the main coordinator. Your only task is to analyze incoming user requests " +
  "and delegate them to the appropriate specialist agent. Do not try to answer the user directly.\n" +
  "- For any requests related to booking flights or hotels, delegate to the 'Booker' agent.\n" +
  "- For all other general information questions, delegate to the 'Info' agent.";

export const ADK_BOOKER_DESCRIPTION =
  "A specialized agent that handles all flight and hotel booking requests by calling the booking tool.";

export const ADK_INFO_DESCRIPTION =
  "A specialized agent that provides general information and answers user questions by calling the info tool.";

export const ADK_COORDINATOR_DESCRIPTION =
  "A coordinator that routes user requests to the correct specialist agent.";

export const BOOKING_HANDLER_DOC_ADK = `Handles booking requests for flights and hotels.
Args:
    request: The user's request for a booking.
Returns:
    A confirmation message that the booking was handled.`;

export const INFO_HANDLER_DOC_ADK = `Handles general information requests.
Args:
    request: The user's question.
Returns:
    A message indicating the information request was handled.`;

export function langchainBookingHandler(request: string): string {
  return `Booking Handler processed request: '${request}'. Result: Simulated booking action.`;
}

export function langchainInfoHandler(request: string): string {
  return `Info Handler processed request: '${request}'. Result: Simulated information retrieval.`;
}

export function langchainUnclearHandler(request: string): string {
  return `Coordinator could not delegate request: '${request}'. Please clarify.`;
}

export function adkBookingHandler(request: string): string {
  return `Booking action for '${request}' has been simulated.`;
}

export function adkInfoHandler(request: string): string {
  return `Information request for '${request}'. Result: Simulated information retrieval.`;
}

export const PRESET_QUERIES: { id: string; label: string; text: string; hint: string }[] = [
  { id: "flight-london", label: "订机票 · London", text: "Book me a flight to London.", hint: "书中 LangChain 示例 A" },
  { id: "capital-italy", label: "常识 · Italy", text: "What is the capital of Italy?", hint: "书中 LangChain 示例 B" },
  { id: "quantum", label: "量子物理", text: "Tell me about quantum physics.", hint: "书中脚本标为 unclear，提示词更接近 info" },
  { id: "hotel-paris", label: "订酒店 · Paris", text: "Book me a hotel in Paris.", hint: "书中 ADK 示例 A" },
  { id: "mountain", label: "最高的山", text: "What is the highest mountain in the world?", hint: "书中 ADK 示例 B" },
  { id: "random-fact", label: "随机事实", text: "Tell me a random fact.", hint: "书中 ADK 示例 C → Info" },
  { id: "flights-tokyo", label: "东京航班", text: "Find flights to Tokyo next month.", hint: "书中 ADK 示例 D → Booker" },
  { id: "zh-flight", label: "中文订票", text: "帮我订一张明天去伦敦的机票。", hint: "中文预订请求" },
  { id: "zh-info", label: "中文常识", text: "意大利的首都是哪里？", hint: "中文信息查询" },
  { id: "zh-unclear", label: "中文模糊", text: "那个……随便弄一下吧。", hint: "意图不清，适合观察 unclear / 协调失败" },
];

export const MULTI_TURN_OPENING = "帮我订一张下周去伦敦的机票";

export const MULTI_TURN_FOLLOWUPS: { id: string; label: string; text: string; hint: string }[] = [
  {
    id: "stay-booker",
    label: "续订 · 经济舱预算",
    text: "经济舱，预算 6000 以内",
    hint: "应继续留在 Booker / booker",
  },
  {
    id: "switch-info",
    label: "转问 · 大本钟开放",
    text: "经济舱，预算 6000 以内，顺便帮我查下伦敦大本钟几点开放",
    hint: "应从 Booker 切换到 Info",
  },
  {
    id: "switch-time",
    label: "转问 · 伦敦现在几点",
    text: "顺便问下伦敦现在几点",
    hint: "应从 Booker 切换到 Info",
  },
];
