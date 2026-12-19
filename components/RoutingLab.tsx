"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ADK_BOOKER_DESCRIPTION,
  ADK_COORDINATOR_INSTRUCTION,
  ADK_INFO_DESCRIPTION,
  ADK_MULTI_TURN_ADDENDUM,
  BOOKING_HANDLER_DOC_ADK,
  INFO_HANDLER_DOC_ADK,
  LANGCHAIN_MULTI_TURN_ADDENDUM,
  LANGCHAIN_ROUTER_SYSTEM,
  MULTI_TURN_FOLLOWUPS,
  MULTI_TURN_OPENING,
  PRESET_QUERIES,
} from "@/lib/prompts";
import type {
  Architecture,
  ConversationMode,
  HistoryTurn,
  RunResult,
  RuntimeMode,
  StatusResponse,
  TraceStep,
} from "@/lib/types";

type ThreadTurn = {
  id: string;
  role: "user" | "assistant";
  text: string;
  route?: string;
  switched?: boolean;
};

const HISTORY_KEY = "routing-pattern-history-v1";
const CUSTOM_KEY_STORAGE = "routing-pattern-custom-deepseek-key";

type FlowNode = { id: string; role: string; name: string; tone?: "booker" | "info" | "unclear" };
type FlowRow = { kind: "sequence" | "choice"; nodes: FlowNode[] };

const LANGCHAIN_ROWS: FlowRow[] = [
  {
    kind: "sequence",
    nodes: [
      { id: "user", role: "输入", name: "用户请求" },
      { id: "router", role: "LLM", name: "Coordinator 分类" },
      { id: "decision", role: "输出", name: "booker / info / unclear" },
      { id: "branch", role: "控制流", name: "RunnableBranch" },
    ],
  },
  {
    kind: "choice",
    nodes: [
      { id: "booker", role: "分支", name: "booker", tone: "booker" },
      { id: "info", role: "分支", name: "info", tone: "info" },
      { id: "unclear", role: "分支", name: "unclear", tone: "unclear" },
    ],
  },
  {
    kind: "sequence",
    nodes: [
      { id: "handler", role: "处理函数", name: "booking / info / unclear handler" },
      { id: "final", role: "输出", name: "最终结果" },
    ],
  },
];

const ADK_ROWS: FlowRow[] = [
  {
    kind: "sequence",
    nodes: [
      { id: "user", role: "输入", name: "用户请求" },
      { id: "coordinator", role: "父 Agent", name: "Coordinator" },
      { id: "transfer", role: "工具", name: "transfer_to_agent" },
    ],
  },
  {
    kind: "choice",
    nodes: [
      { id: "booker", role: "子 Agent", name: "Booker", tone: "booker" },
      { id: "info", role: "子 Agent", name: "Info", tone: "info" },
    ],
  },
  {
    kind: "sequence",
    nodes: [
      { id: "tool", role: "工具调用", name: "booking_handler / info_handler" },
      { id: "tool_result", role: "工具返回", name: "模拟执行结果" },
      { id: "final", role: "输出", name: "最终回复" },
    ],
  },
];

function loadHistory(): RunResult[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RunResult[];
    return Array.isArray(parsed) ? parsed.slice(0, 20) : [];
  } catch {
    return [];
  }
}

function architectureLabel(architecture: Architecture) {
  return architecture === "langchain" ? "LangChain" : "Google ADK";
}

export function RoutingLab() {
  const [architecture, setArchitecture] = useState<Architecture>("langchain");
  const [conversationMode, setConversationMode] = useState<ConversationMode>("single");
  const [thread, setThread] = useState<ThreadTurn[]>([]);
  const [query, setQuery] = useState(PRESET_QUERIES[0].text);
  const [mode, setMode] = useState<RuntimeMode>("demo");
  const [statusMeta, setStatusMeta] = useState<StatusResponse | null>(null);
  const [customKey, setCustomKey] = useState("");
  const [showCustomKey, setShowCustomKey] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [current, setCurrent] = useState<RunResult | null>(null);
  const [history, setHistory] = useState<RunResult[]>([]);
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const runningRef = useRef(false);
  const conversationModeRef = useRef<ConversationMode>("single");
  conversationModeRef.current = conversationMode;

  useEffect(() => {
    setHistory(loadHistory());
    try {
      const saved = window.sessionStorage.getItem(CUSTOM_KEY_STORAGE);
      if (saved) setCustomKey(saved);
    } catch {
      // sessionStorage may be unavailable; keep the key in memory only.
    }
    fetch("/api/status")
      .then((res) => res.json())
      .then((data: StatusResponse) => {
        setMode(data.mode);
        setStatusMeta(data);
      })
      .catch(() => setMode("demo"));
  }, []);

  const customKeyActive = customKey.trim().length > 0;

  function updateCustomKey(next: string) {
    setCustomKey(next);
    setError("");
    try {
      const trimmed = next.trim();
      if (trimmed) window.sessionStorage.setItem(CUSTOM_KEY_STORAGE, trimmed);
      else window.sessionStorage.removeItem(CUSTOM_KEY_STORAGE);
    } catch {
      // Ignore storage failures; the in-memory value still works for this page.
    }
  }

  function clearCustomKey() {
    setCustomKey("");
    setShowCustomKey(false);
    setError("");
    try {
      window.sessionStorage.removeItem(CUSTOM_KEY_STORAGE);
    } catch {
      // Ignore storage failures.
    }
  }

  useEffect(() => {
    if (!playing || !current) return;
    if (stepIndex >= current.steps.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setStepIndex((value) => value + 1), 850);
    return () => window.clearTimeout(timer);
  }, [playing, stepIndex, current]);

  const visibleSteps = current ? current.steps.slice(0, stepIndex + 1) : [];
  const activeStep: TraceStep | undefined = current?.steps[stepIndex];
  const visitedNodes = new Set(visibleSteps.flatMap((step) => step.nodeIds));
  const currentNodes = new Set(activeStep?.nodeIds ?? []);
  const diagramArchitecture = current?.architecture ?? architecture;
  const rows = (diagramArchitecture === "langchain" ? LANGCHAIN_ROWS : ADK_ROWS).map((row) => ({
    ...row,
    nodes: row.nodes.map((node) => {
      if (!current) return node;
      if (node.id === "handler") return { ...node, name: current.handler };
      if (node.id === "tool") return { ...node, name: current.handler === "none" ? node.name : current.handler };
      if (node.id === "decision" && current.rawDecision) return { ...node, name: current.decision };
      return node;
    }),
  }));
  const playbackDone = Boolean(current && stepIndex >= current.steps.length - 1);

  const promptBlocks = useMemo(() => {
    if (architecture === "langchain") {
      return [
        { title: "Coordinator 路由系统提示词（书中原文）", body: LANGCHAIN_ROUTER_SYSTEM },
        ...(conversationMode === "multi"
          ? [{ title: "多轮路由补充说明", body: LANGCHAIN_MULTI_TURN_ADDENDUM }]
          : []),
        {
          title: "三个模拟 Handler",
          body:
            "booking_handler → Booking Handler processed request: '{request}'. Result: Simulated booking action.\n" +
            "info_handler → Info Handler processed request: '{request}'. Result: Simulated information retrieval.\n" +
            "unclear_handler → Coordinator could not delegate request: '{request}'. Please clarify.",
        },
        {
          title: "为什么 “Tell me about quantum physics.” 会走到 info",
          body:
            "提示词把“航班/酒店预订”分给 booker，把“其他一般信息问题”分给 info，只有不清楚或不属于这两类时才输出 unclear。量子物理是一般知识问题，因此按提示词应路由到 info。书中示例脚本把它标成 unclear，是讲解口径与提示词之间的差异，适合课堂上对照。",
        },
      ];
    }
    return [
      { title: "Coordinator instruction（书中原文）", body: ADK_COORDINATOR_INSTRUCTION },
      ...(conversationMode === "multi"
        ? [{ title: "多轮会话补充说明", body: ADK_MULTI_TURN_ADDENDUM }]
        : []),
      { title: "Booker description", body: ADK_BOOKER_DESCRIPTION },
      { title: "Info description", body: ADK_INFO_DESCRIPTION },
      { title: "booking_handler 工具说明", body: BOOKING_HANDLER_DOC_ADK },
      { title: "info_handler 工具说明", body: INFO_HANDLER_DOC_ADK },
      {
        title: "ADK 与 LangChain 的差别",
        body:
          "ADK 示例没有 unclear 子 Agent。Coordinator 的任务是分析请求并转交给 Booker 或 Info，然后由子 Agent 调用对应工具。模糊请求在这一架构里通常仍会被转交，而不会进入 LangChain 的 unclear_handler。",
      },
    ];
  }, [architecture, conversationMode]);

  function threadHistory(items: ThreadTurn[]): HistoryTurn[] {
    return items.map((item) => ({
      role: item.role,
      text: item.text,
      route: item.route,
    }));
  }

  function clearSession() {
    setThread([]);
    setCurrent(null);
    setPlaying(false);
    setStepIndex(0);
    setError("");
    setQuery(conversationMode === "multi" ? MULTI_TURN_OPENING : "");
  }

  async function runQuery(text = query, historyOverride?: HistoryTurn[]) {
    const trimmed = text.trim();
    if (!trimmed || runningRef.current) return null;
    runningRef.current = true;
    setRunning(true);
    setError("");
    setPlaying(false);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const trimmedKey = customKey.trim();
      if (trimmedKey) headers["X-DeepSeek-API-Key"] = trimmedKey;
      const activeMode = conversationModeRef.current;
      const history = activeMode === "multi" ? (historyOverride ?? threadHistory(thread)) : undefined;
      const response = await fetch("/api/run", {
        method: "POST",
        headers,
        body: JSON.stringify({
          architecture,
          request: trimmed,
          ...(activeMode === "multi" ? { mode: "multi", history } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "运行失败");
      }
      const result = data as RunResult;
      setCurrent(result);
      setStepIndex(0);
      setPlaying(true);
      if (activeMode === "multi") {
        setThread((prev) => {
          const base = historyOverride
            ? historyOverride.map((item, index) => ({
                id: `hist-${index}-${item.role}`,
                role: item.role,
                text: item.text,
                route: item.route,
              }))
            : prev;
          return [
            ...base,
            { id: `${result.id}-user`, role: "user", text: trimmed },
            {
              id: `${result.id}-assistant`,
              role: "assistant",
              text: result.finalOutput,
              route: result.decision,
              switched: Boolean(result.routeSwitched),
            },
          ];
        });
      }
      setHistory((prev) => {
        const next = [result, ...prev.filter((item) => item.id !== result.id)].slice(0, 20);
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
        return next;
      });
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : "运行失败");
      return null;
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }

  async function runMultiTurnScript(followUp: string) {
    if (runningRef.current) return;
    conversationModeRef.current = "multi";
    setConversationMode("multi");
    setThread([]);
    setQuery(MULTI_TURN_OPENING);
    const first = await runQuery(MULTI_TURN_OPENING, []);
    if (!first) return;
    const history: HistoryTurn[] = [
      { role: "user", text: MULTI_TURN_OPENING },
      { role: "assistant", text: first.finalOutput, route: first.decision, handler: first.handler },
    ];
    setQuery(followUp);
    await runQuery(followUp, history);
  }

  function switchConversationMode(next: ConversationMode) {
    conversationModeRef.current = next;
    setConversationMode(next);
    setThread([]);
    setCurrent(null);
    setPlaying(false);
    setStepIndex(0);
    setError("");
    setQuery(next === "multi" ? MULTI_TURN_OPENING : PRESET_QUERIES[0].text);
  }

  function switchArchitecture(next: Architecture) {
    setArchitecture(next);
    setThread([]);
    if (current && current.architecture !== next) {
      setCurrent(null);
      setPlaying(false);
      setStepIndex(0);
    }
  }

  function restoreRun(run: RunResult) {
    setArchitecture(run.architecture);
    setQuery(run.request);
    setCurrent(run);
    setStepIndex(run.steps.length - 1);
    setPlaying(false);
    setError("");
  }

  return (
    <div className="page">
      <header className="hero">
        <div>
          <p className="kicker">Agentic Design Patterns · Chapter 2</p>
          <h1>路由模式 Routing</h1>
          <p className="lede">
            交互演示 Antonio Gullì《Agentic Design Patterns》第 2 章的两种路由实现：LangChain 用提示词分类加
            RunnableBranch；Google ADK 由 Coordinator 调用 transfer_to_agent，把请求交给 Booker 或 Info。
          </p>
        </div>
        <div className="badges">
          <div className={`badge ${customKeyActive || mode === "live" ? "live" : "demo"}`}>
            {customKeyActive ? "Live DeepSeek（自定义密钥）" : mode === "live" ? "Live DeepSeek 模式" : "演示模式"}
          </div>
          <div className="badge meta">
            {statusMeta ? `${statusMeta.model} · temperature=${statusMeta.temperature}` : "deepseek-chat · temperature=0"}
          </div>
          <div className="key-panel">
            <label className="field-label" htmlFor="custom-deepseek-key">
              自定义 DeepSeek API Key
            </label>
            <div className="key-row">
              <input
                id="custom-deepseek-key"
                type={showCustomKey ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={customKey}
                onChange={(event) => updateCustomKey(event.target.value)}
                placeholder="sk-..."
              />
              <button className="ghost" type="button" onClick={() => setShowCustomKey((value) => !value)}>
                {showCustomKey ? "隐藏" : "显示"}
              </button>
              <button className="ghost" type="button" onClick={clearCustomKey} disabled={!customKey}>
                清除
              </button>
            </div>
            <p className="hint">仅保存在本标签页会话中，不会写入服务器。填写后即可用自己的密钥实测 LangChain 与 ADK。</p>
          </div>
        </div>
      </header>

      <div className="layout">
        <aside className="panel console">
          <h2>查询控制台</h2>
          <div className="mode-switch">
            <button
              className={conversationMode === "single" ? "active" : ""}
              type="button"
              onClick={() => switchConversationMode("single")}
            >
              单轮模式（原书默认）
            </button>
            <button
              className={conversationMode === "multi" ? "active" : ""}
              type="button"
              onClick={() => switchConversationMode("multi")}
            >
              多轮会话模式
            </button>
          </div>
          <div className="arch-switch">
            <button
              className={architecture === "langchain" ? "active" : ""}
              onClick={() => switchArchitecture("langchain")}
              type="button"
            >
              <strong>LangChain 路由</strong>
              <span>Prompt 分类 + RunnableBranch</span>
            </button>
            <button
              className={architecture === "adk" ? "active" : ""}
              onClick={() => switchArchitecture("adk")}
              type="button"
            >
              <strong>Google ADK 路由</strong>
              <span>Coordinator 自动转交</span>
            </button>
          </div>

          <label className="field-label" htmlFor="query">
            输入中文或英文请求
          </label>
          <textarea
            id="query"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void runQuery();
              }
            }}
            placeholder="例如：Book me a flight to London."
          />
          <div className="actions">
            <button className="primary" type="button" disabled={running} onClick={() => void runQuery()}>
              {running ? "正在路由…" : "运行路由"}
            </button>
            <button className="ghost" type="button" onClick={() => setQuery("")}>
              清空
            </button>
          </div>
          {error ? <div className="error">{error}</div> : null}
          <p className="hint">Ctrl / ⌘ + Enter 也可运行。Handler 与书中一样只做模拟，不会真的订票。</p>

          {conversationMode === "multi" ? (
            <div className="multi-panel">
              <div className="section-head">
                <h2>多轮会话</h2>
                <button className="ghost" type="button" onClick={clearSession}>
                  新建会话 / 清空对话
                </button>
              </div>
              {thread.length === 0 ? (
                <p className="empty">先发送开场订票请求，再点下面的跟进语句，观察路由是留下还是切换。</p>
              ) : (
                <div className="thread">
                  {thread.map((turn, index) => {
                    const priorAssistant = thread.slice(0, index).some((item) => item.role === "assistant");
                    return (
                      <div key={turn.id} className={`bubble ${turn.role}`}>
                        <div className="bubble-meta">
                          {turn.role === "user" ? "用户" : "路由结果"}
                          {turn.route ? <span className="chip">{turn.route}</span> : null}
                          {turn.role === "assistant" && turn.route ? (
                            <span className={`chip ${turn.switched ? "switch" : "stay"}`}>
                              {!priorAssistant ? "首轮" : turn.switched ? "切换路由" : "保持路由"}
                            </span>
                          ) : null}
                        </div>
                        <div>{turn.text}</div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="presets" style={{ marginTop: 10 }}>
                <button
                  className="preset"
                  type="button"
                  disabled={running}
                  onClick={() => {
                    setQuery(MULTI_TURN_OPENING);
                    void runQuery(MULTI_TURN_OPENING);
                  }}
                >
                  开场 · 订伦敦机票
                </button>
                {MULTI_TURN_FOLLOWUPS.map((item) => (
                  <button
                    key={item.id}
                    className="preset"
                    type="button"
                    title={item.hint}
                    disabled={running}
                    onClick={() => {
                      if (thread.length === 0) {
                        void runMultiTurnScript(item.text);
                        return;
                      }
                      setQuery(item.text);
                      void runQuery(item.text);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <h2 style={{ marginTop: 18 }}>书中预设与中文示例</h2>
          <div className="presets" style={{ marginTop: 10 }}>
            {PRESET_QUERIES.map((preset) => (
              <button
                key={preset.id}
                className="preset"
                type="button"
                title={preset.hint}
                onClick={() => {
                  setQuery(preset.text);
                  void runQuery(preset.text);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </aside>

        <div className="maincol">
          <section className="panel diagram">
            <div className="section-head">
              <h2>架构流程图 · {architectureLabel(diagramArchitecture)}</h2>
              <div className="playbar">
                <button type="button" onClick={() => setPlaying((value) => !value)} disabled={!current}>
                  {playing ? "暂停" : "播放"}
                </button>
                <button
                  type="button"
                  disabled={!current || stepIndex <= 0}
                  onClick={() => {
                    setPlaying(false);
                    setStepIndex((value) => Math.max(0, value - 1));
                  }}
                >
                  上一步
                </button>
                <button
                  type="button"
                  disabled={!current || !current.steps.length || stepIndex >= current.steps.length - 1}
                  onClick={() => {
                    setPlaying(false);
                    setStepIndex((value) => Math.min((current?.steps.length ?? 1) - 1, value + 1));
                  }}
                >
                  下一步
                </button>
                <button
                  type="button"
                  disabled={!current}
                  onClick={() => {
                    setPlaying(false);
                    setStepIndex(0);
                  }}
                >
                  回到起点
                </button>
              </div>
            </div>
            <div className="flow">
              {rows.map((row, rowIndex) => (
                <div key={rowIndex}>
                  {rowIndex > 0 ? <div className={`down ${visitedNodes.size ? "active" : ""}`}>↓</div> : null}
                  <div className={`flow-row ${row.kind === "choice" ? "choice" : ""}`}>
                    {row.nodes.map((node, nodeIndex) => (
                      <div key={node.id} style={{ display: "contents" }}>
                        {nodeIndex > 0 ? (
                          row.kind === "choice" ? (
                            <div className="choice-sep">或</div>
                          ) : (
                            <div className={`arrow ${currentNodes.has(node.id) || visitedNodes.has(node.id) ? "active" : ""}`}>→</div>
                          )
                        ) : null}
                        <div
                          className={[
                            "node",
                            node.tone ?? "",
                            currentNodes.has(node.id) ? "active" : "",
                            visitedNodes.has(node.id) ? "visited" : "",
                          ].join(" ")}
                        >
                          <div className="role">{node.role}</div>
                          <div className="name">{node.name}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {current ? (
              <p className="hint">
                当前步骤 {Math.min(stepIndex + 1, current.steps.length)} / {current.steps.length}
                {activeStep ? ` · ${activeStep.actor} · ${activeStep.actionLabel}` : ""}
              </p>
            ) : (
              <p className="empty">运行一条请求后，流程图会按真实轨迹点亮当前节点。</p>
            )}
          </section>

          {current && playbackDone ? (
            <section className="panel result">
              <div className="section-head">
                <h2>本次路由结果</h2>
                <span className="chip">{current.mode === "live" ? "Live" : "Demo"} · {current.totalDurationMs} ms</span>
              </div>
              <div className="result-box">
                <div>
                  <strong>决策：</strong>
                  {current.rawDecision ? `原始输出 “${current.rawDecision}” → ` : ""}
                  {current.decision}
                </div>
                <div>
                  <strong>触发处理：</strong>
                  {current.handler}
                </div>
                <div>
                  <strong>最终输出：</strong>
                  {current.finalOutput}
                </div>
                {current.conversationMode === "multi" ? (
                  <div>
                    <strong>多轮状态：</strong>
                    {current.previousRoute
                      ? current.routeSwitched
                        ? `从 ${current.previousRoute} 切换到 ${current.decision}`
                        : `继续停留在 ${current.decision}`
                      : "会话首轮"}
                  </div>
                ) : null}
              </div>
              {current.note ? <div className="note">{current.note}</div> : null}
            </section>
          ) : null}

          <section className="panel trace">
            <div className="section-head">
              <h2>逐步轨迹时间线</h2>
              <span className="meta-line">每一步显示执行者、动作类型、输入/输出与耗时</span>
            </div>
            {!current ? (
              <p className="empty">轨迹会在运行后出现，可逐步回放。</p>
            ) : (
              <div className="timeline">
                {current.steps.map((step, index) => (
                  <article
                    key={step.id}
                    className={`step ${index === stepIndex ? "current" : ""} ${index <= stepIndex ? "seen" : ""}`}
                  >
                    <div className="step-top">
                      <div>
                        <span className="chip">#{step.index}</span>{" "}
                        <strong>{step.actor}</strong> · {step.actionLabel}
                      </div>
                      <div className="meta-line">
                        {step.actionType} · {step.durationMs} ms
                      </div>
                    </div>
                    <div className="meta-line">输入</div>
                    <pre>{step.input}</pre>
                    <div className="meta-line">输出</div>
                    <pre>{step.output}</pre>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <div className="bottom">
        <details className="panel prompts" open>
          <summary>查看底层系统提示词 / Agent 指令</summary>
          {promptBlocks.map((block) => (
            <div className="prompt-block" key={block.title}>
              <h3>{block.title}</h3>
              <pre>{block.body}</pre>
            </div>
          ))}
        </details>

        <section className="panel history">
          <div className="section-head">
            <h2>运行历史</h2>
            <button
              className="ghost"
              type="button"
              onClick={() => {
                setHistory([]);
                window.localStorage.removeItem(HISTORY_KEY);
              }}
            >
              清空历史
            </button>
          </div>
          {history.length === 0 ? (
            <p className="empty">还没有运行记录。点一条历史即可回看当时的路由路径。</p>
          ) : (
            <div className="history-list">
              {history.map((item) => (
                <button
                  key={item.id}
                  className={`history-item ${current?.id === item.id ? "active" : ""}`}
                  type="button"
                  onClick={() => restoreRun(item)}
                >
                  <div className="q">{item.request}</div>
                  <div className="s">
                    {architectureLabel(item.architecture)} · {item.decision} · {item.handler} · {item.totalDurationMs} ms
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
