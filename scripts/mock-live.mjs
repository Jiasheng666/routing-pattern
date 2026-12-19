/**
 * Verifies the live DeepSeek code path with a mocked Chat Completions API.
 * Does not call the real network and does not use a real key.
 */
process.env.DEEPSEEK_API_KEY = "mock-live-key";

const calls = [];

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

globalThis.fetch = async (url, options) => {
  const href = String(url);
  if (!href.startsWith("https://api.deepseek.com/")) {
    throw new Error(`unexpected fetch: ${href}`);
  }
  const payload = JSON.parse(String(options.body));
  calls.push(payload);
  if (payload.model !== "deepseek-chat" || payload.temperature !== 0) {
    throw new Error("live calls must use deepseek-chat and temperature 0");
  }
  const auth = options.headers.Authorization || options.headers.authorization;
  if (auth !== "Bearer mock-live-key") {
    throw new Error("missing bearer token");
  }

  const system = payload.messages?.[0]?.content ?? "";
  const user = payload.messages?.find((m) => m.role === "user")?.content ?? "";
  const hasTools = Array.isArray(payload.tools) && payload.tools.length > 0;
  const toolResult = payload.messages?.find((m) => m.role === "tool");

  if (!hasTools) {
    const decision = /flight|hotel|机票|酒店|订/.test(user) ? "booker" : /随便|那个/.test(user) ? "unclear" : "info";
    return jsonResponse({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: decision } }],
    });
  }

  if (system.includes("main coordinator") || system.includes("transfer_to_agent")) {
    const agent = /flight|hotel|机票|酒店|订/.test(user) ? "Booker" : "Info";
    return jsonResponse({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_transfer",
                type: "function",
                function: { name: "transfer_to_agent", arguments: JSON.stringify({ agent_name: agent }) },
              },
            ],
          },
        },
      ],
    });
  }

  if (toolResult) {
    return jsonResponse({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: String(toolResult.content) } }],
    });
  }

  const booking = system.includes("You are Booker");
  const toolName = booking ? "booking_handler" : "info_handler";
  return jsonResponse({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_handler",
              type: "function",
              function: { name: toolName, arguments: JSON.stringify({ request: user }) },
            },
          ],
        },
      },
    ],
  });
};

const { runLangChainRouting } = await import("../lib/langchain-router.ts");
const { runAdkRouting } = await import("../lib/adk-router.ts");

const lc = await runLangChainRouting("Book me a flight to London.");
if (lc.mode !== "live" || lc.decision !== "booker" || lc.handler !== "booking_handler") {
  throw new Error(`langchain live mismatch: ${JSON.stringify({ mode: lc.mode, decision: lc.decision, handler: lc.handler })}`);
}
if (!lc.steps.some((s) => s.actionType === "llm_classification") || !lc.finalOutput.includes("Booking Handler processed request")) {
  throw new Error("langchain live trace incomplete");
}

const quantum = await runLangChainRouting("Tell me about quantum physics.");
if (quantum.decision !== "info") throw new Error("quantum should classify as info");

const adk = await runAdkRouting("Book me a hotel in Paris.");
if (adk.mode !== "live" || adk.decision !== "Booker" || adk.handler !== "booking_handler") {
  throw new Error(`adk live mismatch: ${JSON.stringify({ mode: adk.mode, decision: adk.decision, handler: adk.handler })}`);
}
const types = adk.steps.map((s) => s.actionType);
for (const needed of ["llm_classification", "transfer_to_agent", "tool_call", "tool_response", "final_response"]) {
  if (!types.includes(needed)) throw new Error(`adk live missing ${needed}: ${types.join(",")}`);
}

console.log(JSON.stringify({ ok: true, calls: calls.length, langchainSteps: lc.steps.length, adkSteps: adk.steps.length }, null, 2));
