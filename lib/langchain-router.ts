import { classifyDemo, normalizeDecision } from "./classify";
import { chatCompletions, hasDeepSeekKey } from "./deepseek";
import {
  LANGCHAIN_ROUTER_SYSTEM,
  langchainBookingHandler,
  langchainInfoHandler,
  langchainUnclearHandler,
} from "./prompts";
import { formatJson, makeStep, nowMs, pause } from "./trace";
import type { RouteLabel, RunResult, RuntimeMode, TraceStep } from "./types";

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

export async function runLangChainRouting(request: string, apiKey?: string): Promise<RunResult> {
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
