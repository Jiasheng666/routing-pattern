import { classifyDemo, classifyDemoMulti } from "./classify";
import { chatCompletions, hasDeepSeekKey, parseToolArgs, type ChatTool } from "./deepseek";
import {
  formatHistory,
  historyToMessages,
  normalizeRoute,
  previousRouteFromHistory,
  routeSwitched,
} from "./history";
import {
  ADK_BOOKER_DESCRIPTION,
  ADK_COORDINATOR_INSTRUCTION,
  ADK_INFO_DESCRIPTION,
  ADK_MULTI_TURN_ADDENDUM,
  BOOKING_HANDLER_DOC_ADK,
  INFO_HANDLER_DOC_ADK,
  adkBookingHandler,
  adkInfoHandler,
} from "./prompts";
import { formatJson, makeStep, nowMs, pause } from "./trace";
import type { HistoryTurn, RoutingOptions, RunResult, RuntimeMode, TraceStep } from "./types";

const TRANSFER_TOOL: ChatTool = {
  type: "function",
  function: {
    name: "transfer_to_agent",
    description:
      "Transfer the conversation to a specialist sub-agent. Use this instead of answering the user directly.",
    parameters: {
      type: "object",
      properties: {
        agent_name: {
          type: "string",
          enum: ["Booker", "Info"],
          description: "The specialist agent that should take over: Booker or Info.",
        },
      },
      required: ["agent_name"],
    },
  },
};

const BOOKING_TOOL: ChatTool = {
  type: "function",
  function: {
    name: "booking_handler",
    description: BOOKING_HANDLER_DOC_ADK,
    parameters: {
      type: "object",
      properties: {
        request: { type: "string", description: "The user's request for a booking." },
      },
      required: ["request"],
    },
  },
};

const INFO_TOOL: ChatTool = {
  type: "function",
  function: {
    name: "info_handler",
    description: INFO_HANDLER_DOC_ADK,
    parameters: {
      type: "object",
      properties: {
        request: { type: "string", description: "The user's question." },
      },
      required: ["request"],
    },
  },
};

function coordinatorSystem(multi = false, activeAgent?: string): string {
  const base = `${ADK_COORDINATOR_INSTRUCTION}

Available sub-agents:
- Booker: ${ADK_BOOKER_DESCRIPTION}
- Info: ${ADK_INFO_DESCRIPTION}

When you delegate, call transfer_to_agent with agent_name set to Booker or Info.`;
  if (!multi) return base;
  return `${base}

${ADK_MULTI_TURN_ADDENDUM}
Currently active specialist: ${activeAgent || "none"}.`;
}

function specialistSystem(name: "Booker" | "Info"): string {
  if (name === "Booker") {
    return `You are Booker. ${ADK_BOOKER_DESCRIPTION}
Always call the booking_handler tool with the user's request. After the tool returns, reply with the tool result.`;
  }
  return `You are Info. ${ADK_INFO_DESCRIPTION}
Always call the info_handler tool with the user's request. After the tool returns, reply with the tool result.`;
}

async function runSpecialistLive(
  agent: "Booker" | "Info",
  request: string,
  steps: TraceStep[],
  indexStart: number,
  apiKey?: string,
  history: HistoryTurn[] = [],
): Promise<{ final: string; handler: string; nextIndex: number }> {
  let index = indexStart;
  const tool = agent === "Booker" ? BOOKING_TOOL : INFO_TOOL;
  const handlerName = agent === "Booker" ? "booking_handler" : "info_handler";
  const node = agent === "Booker" ? "booker" : "info";

  const callStarted = nowMs();
  const first = await chatCompletions({
    messages: [
      { role: "system", content: specialistSystem(agent) },
      ...historyToMessages(history),
      { role: "user", content: request },
    ],
    tools: [tool],
    maxTokens: 256,
    apiKey,
  });

  const toolCall = first.toolCalls.find((item) => item.function.name === handlerName) ?? first.toolCalls[0];
  steps.push(
    makeStep(index++, {
      actor: agent,
      actionType: "tool_call",
      actionLabel: toolCall
        ? `${agent} 调用 ${toolCall.function.name}`
        : `${agent} 未调用工具，直接生成文本`,
      input: formatJson({ request, system: specialistSystem(agent) }),
      output: formatJson({
        content: first.content,
        tool_calls: first.toolCalls,
      }),
      durationMs: nowMs() - callStarted,
      nodeIds: [node, "tool"],
      edgeIds: [`transfer-${node}`, `${node}-tool`],
    }),
  );

  if (!toolCall) {
    const fallback = first.content || `${agent} 未返回工具调用。`;
    steps.push(
      makeStep(index++, {
        actor: agent,
        actionType: "final_response",
        actionLabel: `${agent} 最终回复`,
        input: first.content,
        output: fallback,
        durationMs: 0,
        nodeIds: [node, "final"],
        edgeIds: ["tool-final"],
      }),
    );
    return { final: fallback, handler: "none", nextIndex: index };
  }

  const args = parseToolArgs(toolCall.function.arguments);
  const toolRequest = typeof args.request === "string" && args.request.trim() ? args.request : request;
  const toolStarted = nowMs();
  const toolOutput =
    handlerName === "booking_handler" ? adkBookingHandler(toolRequest) : adkInfoHandler(toolRequest);

  steps.push(
    makeStep(index++, {
      actor: handlerName,
      actionType: "tool_response",
      actionLabel: `${handlerName} 返回结果`,
      input: formatJson({ request: toolRequest }),
      output: toolOutput,
      durationMs: nowMs() - toolStarted,
      nodeIds: ["tool", "tool_result"],
      edgeIds: [`${node}-tool`, "tool-result"],
    }),
  );

  const finalStarted = nowMs();
  const second = await chatCompletions({
    messages: [
      { role: "system", content: specialistSystem(agent) },
      ...historyToMessages(history),
      { role: "user", content: request },
      {
        role: "assistant",
        content: first.content || null,
        tool_calls: first.toolCalls,
      },
      {
        role: "tool",
        tool_call_id: toolCall.id,
        content: toolOutput,
      },
    ],
    tools: [tool],
    maxTokens: 256,
    apiKey,
  });
  const finalText = second.content || toolOutput;
  steps.push(
    makeStep(index++, {
      actor: agent,
      actionType: "final_response",
      actionLabel: `${agent} 根据工具结果生成最终回复`,
      input: toolOutput,
      output: finalText,
      durationMs: nowMs() - finalStarted,
      nodeIds: ["tool_result", node, "final"],
      edgeIds: ["tool-result", "result-final"],
    }),
  );

  return { final: finalText, handler: handlerName, nextIndex: index };
}

async function runDemoAdk(request: string): Promise<RunResult> {
  const started = nowMs();
  const steps: TraceStep[] = [];
  let index = 1;
  const label = classifyDemo(request);
  const agent: "Booker" | "Info" = label === "booker" ? "Booker" : "Info";
  const node = agent === "Booker" ? "booker" : "info";
  const handlerName = agent === "Booker" ? "booking_handler" : "info_handler";
  const toolOutput = agent === "Booker" ? adkBookingHandler(request) : adkInfoHandler(request);
  const finalText =
    agent === "Booker"
      ? `已将预订请求转交给 Booker。${toolOutput}`
      : `已将信息请求转交给 Info。${toolOutput}`;

  const push = async (partial: Omit<TraceStep, "id" | "index">, wait: number) => {
    const t0 = nowMs();
    await pause(wait);
    steps.push(makeStep(index++, { ...partial, durationMs: nowMs() - t0 }));
  };

  await push(
    {
      actor: "User",
      actionType: "user_input",
      actionLabel: "提交用户请求",
      input: request,
      output: formatJson({ request }),
      durationMs: 0,
      nodeIds: ["user"],
      edgeIds: ["user-coordinator"],
    },
    40,
  );

  await push(
    {
      actor: "Coordinator",
      actionType: "llm_classification",
      actionLabel: "Coordinator 分析请求（演示）",
      input: formatJson({ instruction: ADK_COORDINATOR_INSTRUCTION, request }),
      output:
        label === "unclear"
          ? "请求意图不够明确。按 ADK 示例，Coordinator 只能转交 Booker 或 Info；演示模式将模糊请求交给 Info，并在说明中提示这一点。"
          : `判断该请求应交给 ${agent}。`,
      durationMs: 0,
      nodeIds: ["coordinator"],
      edgeIds: ["user-coordinator"],
    },
    180,
  );

  await push(
    {
      actor: "Coordinator",
      actionType: "transfer_to_agent",
      actionLabel: `调用 transfer_to_agent → ${agent}`,
      input: formatJson({ agent_name: agent }),
      output: formatJson({ transferred: true, agent_name: agent }),
      durationMs: 0,
      nodeIds: ["coordinator", "transfer", node],
      edgeIds: ["coordinator-transfer", `transfer-${node}`],
    },
    90,
  );

  await push(
    {
      actor: agent,
      actionType: "tool_call",
      actionLabel: `${agent} 调用 ${handlerName}`,
      input: formatJson({ request }),
      output: formatJson({
        tool: handlerName,
        arguments: { request },
      }),
      durationMs: 0,
      nodeIds: [node, "tool"],
      edgeIds: [`transfer-${node}`, `${node}-tool`],
    },
    120,
  );

  await push(
    {
      actor: handlerName,
      actionType: "tool_response",
      actionLabel: `${handlerName} 返回结果`,
      input: formatJson({ request }),
      output: toolOutput,
      durationMs: 0,
      nodeIds: ["tool", "tool_result"],
      edgeIds: [`${node}-tool`, "tool-result"],
    },
    70,
  );

  await push(
    {
      actor: agent,
      actionType: "final_response",
      actionLabel: `${agent} 生成最终回复`,
      input: toolOutput,
      output: finalText,
      durationMs: 0,
      nodeIds: ["tool_result", node, "final"],
      edgeIds: ["tool-result", "result-final"],
    },
    80,
  );

  const note =
    label === "unclear"
      ? "Google ADK 示例中的 Coordinator 只有 Booker 与 Info 两个子 Agent，没有 unclear 分支。模糊请求在该架构下通常仍会被转交，而不会像 LangChain 示例那样走 unclear_handler。"
      : undefined;

  return {
    id: crypto.randomUUID(),
    architecture: "adk",
    mode: "demo",
    request,
    decision: agent,
    handler: handlerName,
    finalOutput: finalText,
    steps,
    totalDurationMs: nowMs() - started,
    createdAt: new Date().toISOString(),
    note,
  };
}

function agentFromRoute(route?: string): "Booker" | "Info" | undefined {
  const normalized = normalizeRoute(route);
  if (normalized === "booker") return "Booker";
  if (normalized === "info") return "Info";
  return undefined;
}

async function runDemoAdkMulti(request: string, history: HistoryTurn[]): Promise<RunResult> {
  const started = nowMs();
  const steps: TraceStep[] = [];
  let index = 1;
  const previousRoute = previousRouteFromHistory(history);
  const previousAgent = agentFromRoute(previousRoute);
  const label = classifyDemoMulti(request, previousRoute);
  const agent: "Booker" | "Info" = label === "booker" ? "Booker" : "Info";
  const switched = routeSwitched(previousRoute, agent);
  const node = agent === "Booker" ? "booker" : "info";
  const handlerName = agent === "Booker" ? "booking_handler" : "info_handler";
  const toolOutput = agent === "Booker" ? adkBookingHandler(request) : adkInfoHandler(request);
  const continuity = !previousAgent ? "first_turn" : switched ? "switched" : "stayed";
  const finalText =
    continuity === "stayed"
      ? `继续由 ${agent} 处理本轮请求。${toolOutput}`
      : continuity === "switched"
        ? `已从 ${previousAgent} 切换到 ${agent}。${toolOutput}`
        : agent === "Booker"
          ? `已将预订请求转交给 Booker。${toolOutput}`
          : `已将信息请求转交给 Info。${toolOutput}`;

  const push = async (partial: Omit<TraceStep, "id" | "index">, wait: number) => {
    const t0 = nowMs();
    await pause(wait);
    steps.push(makeStep(index++, { ...partial, durationMs: nowMs() - t0 }));
  };

  await push(
    {
      actor: "User",
      actionType: "user_input",
      actionLabel: "提交多轮用户请求",
      input: request,
      output: formatJson({ request, previousRoute: previousRoute ?? null }),
      durationMs: 0,
      nodeIds: ["user"],
      edgeIds: ["user-coordinator"],
    },
    40,
  );

  await push(
    {
      actor: "Coordinator",
      actionType: "session_context",
      actionLabel: "Coordinator 复查会话历史与当前子 Agent",
      input: formatHistory(history),
      output: formatJson({
        previousRoute: previousRoute ?? null,
        activeAgent: previousAgent ?? null,
        latestRequest: request,
      }),
      durationMs: 0,
      nodeIds: ["coordinator"],
      edgeIds: ["user-coordinator"],
    },
    80,
  );

  await push(
    {
      actor: "Coordinator",
      actionType: "llm_classification",
      actionLabel: "Coordinator 结合历史决定是否切换子 Agent（演示）",
      input: formatJson({ instruction: coordinatorSystem(true, previousAgent), history, request }),
      output:
        continuity === "stayed"
          ? `最新请求仍属于 ${agent}，继续使用当前子 Agent。`
          : continuity === "switched"
            ? `最新请求应从 ${previousAgent} 切换到 ${agent}。`
            : `判断该请求应交给 ${agent}。`,
      durationMs: 0,
      nodeIds: ["coordinator"],
      edgeIds: ["user-coordinator"],
    },
    160,
  );

  await push(
    {
      actor: "Coordinator",
      actionType: continuity === "stayed" ? "continue_agent" : "transfer_to_agent",
      actionLabel:
        continuity === "stayed"
          ? `继续交给当前子 Agent → ${agent}`
          : `调用 transfer_to_agent → ${agent}`,
      input: formatJson({ agent_name: agent, previousAgent: previousAgent ?? null, continuity }),
      output: formatJson({ transferred: continuity !== "stayed", continued: continuity === "stayed", agent_name: agent }),
      durationMs: 0,
      nodeIds: ["coordinator", "transfer", node],
      edgeIds: ["coordinator-transfer", `transfer-${node}`],
    },
    90,
  );

  await push(
    {
      actor: agent,
      actionType: "tool_call",
      actionLabel: `${agent} 调用 ${handlerName}`,
      input: formatJson({ request, history }),
      output: formatJson({ tool: handlerName, arguments: { request } }),
      durationMs: 0,
      nodeIds: [node, "tool"],
      edgeIds: [`transfer-${node}`, `${node}-tool`],
    },
    120,
  );

  await push(
    {
      actor: handlerName,
      actionType: "tool_response",
      actionLabel: `${handlerName} 返回结果`,
      input: formatJson({ request }),
      output: toolOutput,
      durationMs: 0,
      nodeIds: ["tool", "tool_result"],
      edgeIds: [`${node}-tool`, "tool-result"],
    },
    70,
  );

  await push(
    {
      actor: agent,
      actionType: "final_response",
      actionLabel: `${agent} 结合上下文生成最终回复`,
      input: toolOutput,
      output: finalText,
      durationMs: 0,
      nodeIds: ["tool_result", node, "final"],
      edgeIds: ["tool-result", "result-final"],
    },
    80,
  );

  return {
    id: crypto.randomUUID(),
    architecture: "adk",
    mode: "demo",
    request,
    decision: agent,
    handler: handlerName,
    finalOutput: finalText,
    steps,
    totalDurationMs: nowMs() - started,
    createdAt: new Date().toISOString(),
    conversationMode: "multi",
    previousRoute,
    routeSwitched: switched,
    note:
      continuity === "switched"
        ? `本轮从 ${previousAgent} 切换到 ${agent}。`
        : continuity === "stayed"
          ? `本轮继续停留在 ${agent}。`
          : "多轮会话的第一轮。",
  };
}

async function runAdkMulti(request: string, apiKey: string | undefined, history: HistoryTurn[]): Promise<RunResult> {
  if (!hasDeepSeekKey(apiKey)) {
    return runDemoAdkMulti(request, history);
  }

  const started = nowMs();
  const steps: TraceStep[] = [];
  let index = 1;
  const previousRoute = previousRouteFromHistory(history);
  const previousAgent = agentFromRoute(previousRoute);
  const system = coordinatorSystem(true, previousAgent);

  steps.push(
    makeStep(index++, {
      actor: "User",
      actionType: "user_input",
      actionLabel: "提交多轮用户请求",
      input: request,
      output: formatJson({ request, previousRoute: previousRoute ?? null }),
      durationMs: 0,
      nodeIds: ["user"],
      edgeIds: ["user-coordinator"],
    }),
  );

  steps.push(
    makeStep(index++, {
      actor: "Coordinator",
      actionType: "session_context",
      actionLabel: "Coordinator 复查会话历史与当前子 Agent",
      input: formatHistory(history),
      output: formatJson({ previousRoute: previousRoute ?? null, activeAgent: previousAgent ?? null }),
      durationMs: 0,
      nodeIds: ["coordinator"],
      edgeIds: ["user-coordinator"],
    }),
  );

  const coordStarted = nowMs();
  const coordinator = await chatCompletions({
    messages: [
      { role: "system", content: system },
      ...historyToMessages(history),
      { role: "user", content: request },
    ],
    tools: [TRANSFER_TOOL],
    maxTokens: 256,
    apiKey,
  });
  const transfer = coordinator.toolCalls.find((item) => item.function.name === "transfer_to_agent");
  const args = transfer ? parseToolArgs(transfer.function.arguments) : {};
  const agentName = typeof args.agent_name === "string" ? args.agent_name : "";
  let agent: "Booker" | "Info" | null = agentName === "Booker" || agentName === "Info" ? agentName : null;
  let continued = false;
  if (!agent && previousAgent) {
    agent = previousAgent;
    continued = true;
  }

  steps.push(
    makeStep(index++, {
      actor: "Coordinator",
      actionType: "llm_classification",
      actionLabel: "Coordinator 结合历史分析请求（deepseek-chat）",
      input: formatJson({ instruction: system, history, request }),
      output: formatJson({
        content: coordinator.content,
        tool_calls: coordinator.toolCalls,
        continuedWithoutTransfer: continued,
      }),
      durationMs: nowMs() - coordStarted,
      nodeIds: ["coordinator"],
      edgeIds: ["user-coordinator"],
    }),
  );

  if (!agent) {
    const fallback = coordinator.content || "Coordinator 没有调用 transfer_to_agent，因此没有完成子 Agent 转交。";
    steps.push(
      makeStep(index++, {
        actor: "Coordinator",
        actionType: "final_response",
        actionLabel: "未完成转交",
        input: formatJson({ tool_calls: coordinator.toolCalls }),
        output: fallback,
        durationMs: 0,
        nodeIds: ["coordinator", "final"],
        edgeIds: ["coordinator-final"],
      }),
    );
    return {
      id: crypto.randomUUID(),
      architecture: "adk",
      mode: "live",
      request,
      decision: "none",
      handler: "none",
      finalOutput: fallback,
      steps,
      totalDurationMs: nowMs() - started,
      createdAt: new Date().toISOString(),
      conversationMode: "multi",
      previousRoute,
      routeSwitched: false,
    };
  }

  const switched = routeSwitched(previousRoute, agent);
  const node = agent === "Booker" ? "booker" : "info";
  steps.push(
    makeStep(index++, {
      actor: "Coordinator",
      actionType: continued || (!switched && previousAgent === agent) ? "continue_agent" : "transfer_to_agent",
      actionLabel:
        continued || (!switched && previousAgent === agent)
          ? `继续交给当前子 Agent → ${agent}`
          : `调用 transfer_to_agent → ${agent}`,
      input: formatJson({
        name: transfer ? "transfer_to_agent" : "continue_agent",
        arguments: args,
        previousAgent: previousAgent ?? null,
      }),
      output: formatJson({
        agent_name: agent,
        routeSwitched: switched,
        continued: continued || (!switched && previousAgent === agent),
      }),
      durationMs: 0,
      nodeIds: ["coordinator", "transfer", node],
      edgeIds: ["coordinator-transfer", `transfer-${node}`],
    }),
  );

  const specialist = await runSpecialistLive(agent, request, steps, index, apiKey, history);
  return {
    id: crypto.randomUUID(),
    architecture: "adk",
    mode: "live",
    request,
    decision: agent,
    handler: specialist.handler,
    finalOutput: specialist.final,
    steps,
    totalDurationMs: nowMs() - started,
    createdAt: new Date().toISOString(),
    conversationMode: "multi",
    previousRoute,
    routeSwitched: switched,
    note: previousAgent
      ? switched
        ? `本轮从 ${previousAgent} 切换到 ${agent}。`
        : `本轮继续停留在 ${agent}。`
      : "多轮会话的第一轮。",
  };
}

export async function runAdkRouting(
  request: string,
  apiKey?: string,
  options?: RoutingOptions,
): Promise<RunResult> {
  if (options?.conversationMode === "multi") {
    return runAdkMulti(request, apiKey, options.history ?? []);
  }
  if (!hasDeepSeekKey(apiKey)) {
    return runDemoAdk(request);
  }

  const started = nowMs();
  const mode: RuntimeMode = "live";
  const steps: TraceStep[] = [];
  let index = 1;

  const inputStarted = nowMs();
  steps.push(
    makeStep(index++, {
      actor: "User",
      actionType: "user_input",
      actionLabel: "提交用户请求",
      input: request,
      output: formatJson({ request }),
      durationMs: nowMs() - inputStarted,
      nodeIds: ["user"],
      edgeIds: ["user-coordinator"],
    }),
  );

  const coordStarted = nowMs();
  const coordinator = await chatCompletions({
    messages: [
      { role: "system", content: coordinatorSystem() },
      { role: "user", content: request },
    ],
    tools: [TRANSFER_TOOL],
    maxTokens: 256,
    apiKey,
  });
  const transfer = coordinator.toolCalls.find((item) => item.function.name === "transfer_to_agent");
  const args = transfer ? parseToolArgs(transfer.function.arguments) : {};
  const agentName = typeof args.agent_name === "string" ? args.agent_name : "";
  const agent: "Booker" | "Info" | null = agentName === "Booker" || agentName === "Info" ? agentName : null;

  steps.push(
    makeStep(index++, {
      actor: "Coordinator",
      actionType: "llm_classification",
      actionLabel: "Coordinator 分析请求（deepseek-chat）",
      input: formatJson({ instruction: coordinatorSystem(), request }),
      output: formatJson({
        content: coordinator.content,
        tool_calls: coordinator.toolCalls,
      }),
      durationMs: nowMs() - coordStarted,
      nodeIds: ["coordinator"],
      edgeIds: ["user-coordinator"],
    }),
  );

  if (!agent || !transfer) {
    const fallback =
      coordinator.content ||
      "Coordinator 没有调用 transfer_to_agent，因此没有完成子 Agent 转交。";
    steps.push(
      makeStep(index++, {
        actor: "Coordinator",
        actionType: "final_response",
        actionLabel: "未完成转交",
        input: formatJson({ tool_calls: coordinator.toolCalls }),
        output: fallback,
        durationMs: 0,
        nodeIds: ["coordinator", "final"],
        edgeIds: ["coordinator-final"],
      }),
    );
    return {
      id: crypto.randomUUID(),
      architecture: "adk",
      mode,
      request,
      decision: "none",
      handler: "none",
      finalOutput: fallback,
      steps,
      totalDurationMs: nowMs() - started,
      createdAt: new Date().toISOString(),
      note: "忠实观察：若模型没有调用 transfer_to_agent，轨迹会停在 Coordinator。",
    };
  }

  const node = agent === "Booker" ? "booker" : "info";
  steps.push(
    makeStep(index++, {
      actor: "Coordinator",
      actionType: "transfer_to_agent",
      actionLabel: `调用 transfer_to_agent → ${agent}`,
      input: formatJson({ name: "transfer_to_agent", arguments: args }),
      output: formatJson({ transferred: true, agent_name: agent }),
      durationMs: 0,
      nodeIds: ["coordinator", "transfer", node],
      edgeIds: ["coordinator-transfer", `transfer-${node}`],
    }),
  );

  const specialist = await runSpecialistLive(agent, request, steps, index, apiKey);
  return {
    id: crypto.randomUUID(),
    architecture: "adk",
    mode,
    request,
    decision: agent,
    handler: specialist.handler,
    finalOutput: specialist.final,
    steps,
    totalDurationMs: nowMs() - started,
    createdAt: new Date().toISOString(),
  };
}
