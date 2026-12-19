import { classifyDemo, classifyDemoMulti, normalizeDecision } from "./classify";
import { chatCompletions, hasDeepSeekKey } from "./deepseek";
import {
  contextualRequest,
  formatHistory,
  historyToMessages,
  previousRouteFromHistory,
  routeSwitched,
} from "./history";
import {
  LANGCHAIN_MULTI_TURN_ADDENDUM,
  LANGCHAIN_ROUTER_SYSTEM,
  langchainBookingHandler,
  langchainInfoHandler,
  langchainUnclearHandler,
} from "./prompts";
import { formatJson, makeStep, nowMs, pause } from "./trace";
import type { HistoryTurn, RouteLabel, RoutingOptions, RunResult, RuntimeMode, TraceStep } from "./types";

function handlerFor(decision: RouteLabel, request: string): { name: string; output: string } {
  if (decision === "booker") {
    return { name: "booking_handler", output: langchainBookingHandler(request) };
  }
  if (decision === "info") {
    return { name: "info_handler", output: langchainInfoHandler(request) };
  }
  return { name: "unclear_handler", output: langchainUnclearHandler(request) };
}

function branchNote(raw: string, decision: RouteLabel): string {
  const stripped = raw.trim();
  if (stripped === "booker") return "lambda x: x['decision'].strip() == 'booker'  →  branches['booker']";
  if (stripped === "info") return "lambda x: x['decision'].strip() == 'info'  →  branches['info']";
  return `默认分支：decision.strip() 为 '${stripped || "(empty)"}'，未精确匹配 booker / info，落入 unclear`;
}

async function runLangChainMulti(
  request: string,
  apiKey: string | undefined,
  history: HistoryTurn[],
): Promise<RunResult> {
  const started = nowMs();
  const mode: RuntimeMode = hasDeepSeekKey(apiKey) ? "live" : "demo";
  const steps: TraceStep[] = [];
  let index = 1;
  const previousRoute = previousRouteFromHistory(history);
  const system = `${LANGCHAIN_ROUTER_SYSTEM}\n\n${LANGCHAIN_MULTI_TURN_ADDENDUM}`;

  const inputStarted = nowMs();
  if (mode === "demo") await pause(40);
  steps.push(
    makeStep(index++, {
      actor: "User",
      actionType: "user_input",
      actionLabel: "提交多轮用户请求",
      input: request,
      output: formatJson({ request, previousRoute: previousRoute ?? null, history }),
      durationMs: nowMs() - inputStarted,
      nodeIds: ["user"],
      edgeIds: ["user-router"],
    }),
  );

  const contextStarted = nowMs();
  if (mode === "demo") await pause(40);
  steps.push(
    makeStep(index++, {
      actor: "Coordinator Router",
      actionType: "session_context",
      actionLabel: "读取会话历史，准备上下文分类",
      input: formatHistory(history),
      output: formatJson({
        previousRoute: previousRoute ?? null,
        latestRequest: request,
      }),
      durationMs: nowMs() - contextStarted,
      nodeIds: ["user", "router"],
      edgeIds: ["user-router"],
    }),
  );

  const classifyStarted = nowMs();
  let rawDecision = "";
  if (mode === "live") {
    const completion = await chatCompletions({
      messages: [
        { role: "system", content: system },
        ...historyToMessages(history),
        { role: "user", content: request },
      ],
      maxTokens: 16,
      apiKey,
    });
    rawDecision = completion.content;
  } else {
    await pause(180);
    rawDecision = classifyDemoMulti(request, previousRoute);
  }
  const classifyMs = nowMs() - classifyStarted;
  const decision = normalizeDecision(rawDecision);
  const switched = routeSwitched(previousRoute, decision);

  steps.push(
    makeStep(index++, {
      actor: "Coordinator Router",
      actionType: "llm_classification",
      actionLabel:
        mode === "live"
          ? "结合历史做 LLM 分类（deepseek-chat, temperature=0）"
          : "结合历史做演示分类",
      input: formatJson({
        system,
        history,
        user: request,
        previousRoute: previousRoute ?? null,
      }),
      output: formatJson({
        raw: rawDecision,
        stripped: rawDecision.trim(),
        previousRoute: previousRoute ?? null,
        routeSwitched: switched,
        continuity: previousRoute ? (switched ? "switched" : "stayed") : "first_turn",
      }),
      durationMs: classifyMs,
      nodeIds: ["router", "decision"],
      edgeIds: ["user-router", "router-decision"],
    }),
  );

  const branchStarted = nowMs();
  if (mode === "demo") await pause(50);
  steps.push(
    makeStep(index++, {
      actor: "RunnableBranch",
      actionType: "branch_match",
      actionLabel: switched ? "路由已切换，匹配新分支" : "按上下文 decision 匹配分支",
      input: formatJson({ decision: rawDecision, previousRoute: previousRoute ?? null }),
      output: formatJson({
        matchedBranch: decision,
        routeSwitched: switched,
        rule: branchNote(rawDecision, decision),
      }),
      durationMs: nowMs() - branchStarted,
      nodeIds: ["decision", "branch", decision],
      edgeIds: ["router-decision", "decision-branch", `branch-${decision}`],
    }),
  );

  const handlerStarted = nowMs();
  if (mode === "demo") await pause(70);
  const handled = handlerFor(decision, request);
  const contextualOutput = `${handled.output} Context used: ${history.length} prior turn(s).`;
  steps.push(
    makeStep(index++, {
      actor: handled.name,
      actionType: "handler_call",
      actionLabel: `触发 ${handled.name}（带会话上下文）`,
      input: formatJson({ request: contextualRequest(request, history), history }),
      output: contextualOutput,
      durationMs: nowMs() - handlerStarted,
      nodeIds: [decision, "handler"],
      edgeIds: [`branch-${decision}`, `${decision}-handler`],
    }),
  );

  const finalStarted = nowMs();
  if (mode === "demo") await pause(30);
  steps.push(
    makeStep(index++, {
      actor: "Coordinator",
      actionType: "final_response",
      actionLabel: "返回本轮最终输出",
      input: handled.output,
      output: handled.output,
      durationMs: nowMs() - finalStarted,
      nodeIds: ["handler", "final"],
      edgeIds: ["handler-final"],
    }),
  );

  return {
    id: crypto.randomUUID(),
    architecture: "langchain",
    mode,
    request,
    decision,
    rawDecision,
    handler: handled.name,
    finalOutput: handled.output,
    steps,
    totalDurationMs: nowMs() - started,
    createdAt: new Date().toISOString(),
    conversationMode: "multi",
    previousRoute,
    routeSwitched: switched,
    note: previousRoute
      ? switched
        ? `本轮从 ${previousRoute} 切换到 ${decision}。`
        : `本轮继续停留在 ${decision}。`
      : "多轮会话的第一轮。",
  };
}

export async function runLangChainRouting(
  request: string,
  apiKey?: string,
  options?: RoutingOptions,
): Promise<RunResult> {
  if (options?.conversationMode === "multi") {
    return runLangChainMulti(request, apiKey, options.history ?? []);
  }
  const started = nowMs();
  const mode: RuntimeMode = hasDeepSeekKey(apiKey) ? "live" : "demo";
  const steps: TraceStep[] = [];
  let index = 1;

  const inputStarted = nowMs();
  if (mode === "demo") await pause(40);
  steps.push(
    makeStep(index++, {
      actor: "User",
      actionType: "user_input",
      actionLabel: "提交用户请求",
      input: request,
      output: formatJson({ request }),
      durationMs: nowMs() - inputStarted,
      nodeIds: ["user"],
      edgeIds: ["user-router"],
    }),
  );

  const classifyStarted = nowMs();
  let rawDecision = "";
  if (mode === "live") {
    const completion = await chatCompletions({
      messages: [
        { role: "system", content: LANGCHAIN_ROUTER_SYSTEM },
        { role: "user", content: request },
      ],
      maxTokens: 16,
      apiKey,
    });
    rawDecision = completion.content;
  } else {
    await pause(180);
    rawDecision = classifyDemo(request);
  }
  const classifyMs = nowMs() - classifyStarted;
  const decision = normalizeDecision(rawDecision);

  steps.push(
    makeStep(index++, {
      actor: "Coordinator Router",
      actionType: "llm_classification",
      actionLabel: mode === "live" ? "LLM 分类（deepseek-chat, temperature=0）" : "演示分类（模拟 LLM 输出）",
      input: formatJson({
        system: LANGCHAIN_ROUTER_SYSTEM,
        user: request,
      }),
      output: formatJson({
        raw: rawDecision,
        stripped: rawDecision.trim(),
      }),
      durationMs: classifyMs,
      nodeIds: ["router", "decision"],
      edgeIds: ["user-router", "router-decision"],
    }),
  );

  const branchStarted = nowMs();
  if (mode === "demo") await pause(50);
  const matched = decision;
  steps.push(
    makeStep(index++, {
      actor: "RunnableBranch",
      actionType: "branch_match",
      actionLabel: "按 decision.strip() 匹配分支",
      input: formatJson({ decision: rawDecision, stripped: rawDecision.trim() }),
      output: formatJson({
        matchedBranch: matched,
        rule: branchNote(rawDecision, matched),
      }),
      durationMs: nowMs() - branchStarted,
      nodeIds: ["decision", "branch", matched],
      edgeIds: ["router-decision", "decision-branch", `branch-${matched}`],
    }),
  );

  const handlerStarted = nowMs();
  if (mode === "demo") await pause(70);
  const handled = handlerFor(matched, request);
  steps.push(
    makeStep(index++, {
      actor: handled.name,
      actionType: "handler_call",
      actionLabel: `触发 ${handled.name}`,
      input: formatJson({ request }),
      output: handled.output,
      durationMs: nowMs() - handlerStarted,
      nodeIds: [matched, "handler"],
      edgeIds: [`branch-${matched}`, `${matched}-handler`],
    }),
  );

  const finalStarted = nowMs();
  if (mode === "demo") await pause(30);
  steps.push(
    makeStep(index++, {
      actor: "Coordinator",
      actionType: "final_response",
      actionLabel: "返回最终输出",
      input: handled.output,
      output: handled.output,
      durationMs: nowMs() - finalStarted,
      nodeIds: ["handler", "final"],
      edgeIds: ["handler-final"],
    }),
  );

  const note =
    request.trim() === "Tell me about quantum physics."
      ? "书中 main() 把这句话当作 unclear 示例，但路由提示词写明：一般信息问题应输出 info。因此忠实执行提示词时，它通常会进入 info_handler。"
      : undefined;

  return {
    id: crypto.randomUUID(),
    architecture: "langchain",
    mode,
    request,
    decision: matched,
    rawDecision,
    handler: handled.name,
    finalOutput: handled.output,
    steps,
    totalDurationMs: nowMs() - started,
    createdAt: new Date().toISOString(),
    note,
  };
}
