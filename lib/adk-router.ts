import { classifyDemo } from "./classify";
import { chatCompletions, hasDeepSeekKey, parseToolArgs, type ChatTool } from "./deepseek";
import {
  ADK_BOOKER_DESCRIPTION,
  ADK_COORDINATOR_INSTRUCTION,
  ADK_INFO_DESCRIPTION,
  BOOKING_HANDLER_DOC_ADK,
  INFO_HANDLER_DOC_ADK,
  adkBookingHandler,
  adkInfoHandler,
} from "./prompts";
import { formatJson, makeStep, nowMs, pause } from "./trace";
import type { RunResult, RuntimeMode, TraceStep } from "./types";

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

function coordinatorSystem(): string {
  return `${ADK_COORDINATOR_INSTRUCTION}

Available sub-agents:
- Booker: ${ADK_BOOKER_DESCRIPTION}
- Info: ${ADK_INFO_DESCRIPTION}

When you delegate, call transfer_to_agent with agent_name set to Booker or Info.`;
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
): Promise<{ final: string; handler: string; nextIndex: number }> {
  let index = indexStart;
  const tool = agent === "Booker" ? BOOKING_TOOL : INFO_TOOL;
  const handlerName = agent === "Booker" ? "booking_handler" : "info_handler";
  const node = agent === "Booker" ? "booker" : "info";

  const callStarted = nowMs();
  const first = await chatCompletions({
    messages: [
      { role: "system", content: specialistSystem(agent) },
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

export async function runAdkRouting(request: string, apiKey?: string): Promise<RunResult> {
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
