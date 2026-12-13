import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  backfillNumberKnowledge,
  cleanupDestinationExploration,
  clearDestinationBaseline,
  downloadNumberPdf,
  downloadRunPdf,
  exploreAll,
  exploreNext,
  exportMermaid,
  getMenuTree,
  getNumberFlowSvg,
  getNumberKnowledge,
  getRun,
  resultsRunPath,
  type MenuTreeView,
  type NumberKnowledge,
  type RunSnapshot,
} from "../api/client";

type Tab =
  | "overview"
  | "flow"
  | "prompts"
  | "intents"
  | "plan"
  | "log";

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export interface NumberKnowledgePanelProps {
  destinationId: string;
  /** When set, open Run log and expand this run’s drill-down. */
  focusRunId?: string | null;
}

export function NumberKnowledgePanel({
  destinationId,
  focusRunId = null,
}: NumberKnowledgePanelProps) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>(focusRunId ? "log" : "overview");
  const [data, setData] = useState<NumberKnowledge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drillRunId, setDrillRunId] = useState<string | null>(
    focusRunId ?? null,
  );
  const [drillSnap, setDrillSnap] = useState<RunSnapshot | null>(null);
  const [drillTree, setDrillTree] = useState<MenuTreeView | null>(null);
  const [drillMermaid, setDrillMermaid] = useState("");
  const [drillSvg, setDrillSvg] = useState("");
  const [flowView, setFlowView] = useState<"graph" | "outline">("graph");
  const [flowSvg, setFlowSvg] = useState("");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  async function loadKnowledge() {
    setError(null);
    const k = await getNumberKnowledge(destinationId);
    setData(k);
    return k;
  }

  useEffect(() => {
    void loadKnowledge().catch((err) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
    setSelectedNodeId(null);
    setFlowSvg("");
  }, [destinationId]);

  useEffect(() => {
    if (focusRunId) {
      setTab("log");
      setDrillRunId(focusRunId);
    }
  }, [focusRunId]);

  useEffect(() => {
    if (tab !== "flow") return;
    let cancelled = false;
    void getNumberFlowSvg(destinationId)
      .then((svg) => {
        if (!cancelled) setFlowSvg(svg);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [tab, destinationId, data?.updatedAt]);

  useEffect(() => {
    if (!drillRunId) {
      setDrillSnap(null);
      setDrillTree(null);
      setDrillMermaid("");
      setDrillSvg("");
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const s = await getRun(drillRunId);
        if (cancelled) return;
        setDrillSnap(s);
        const [m, svgRes, tree] = await Promise.all([
          exportMermaid(drillRunId),
          fetch(`/api/runs/${drillRunId}/export/svg`).then((r) => r.text()),
          getMenuTree(drillRunId),
        ]);
        if (cancelled) return;
        setDrillMermaid(m);
        setDrillSvg(svgRes);
        setDrillTree(tree);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [drillRunId]);

  function openRunDrill(runId: string) {
    setTab("log");
    setDrillRunId(runId);
    navigate(resultsRunPath(destinationId, runId), { replace: true });
  }

  function closeRunDrill() {
    setDrillRunId(null);
    navigate(`/results/n/${destinationId}`, { replace: true });
  }

  const exploreSeedRunId =
    drillRunId ??
    data?.learningLog?.[data.learningLog.length - 1]?.runId ??
    data?.sourceRunIds?.[data.sourceRunIds.length - 1] ??
    null;

  if (!data && !error) {
    return <p className="muted">Loading number knowledge…</p>;
  }

  return (
    <>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void backfillNumberKnowledge(destinationId)
              .then(() => loadKnowledge())
              .catch((err) =>
                setError(err instanceof Error ? err.message : String(err)),
              )
              .finally(() => setBusy(false));
          }}
        >
          Rebuild from runs
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => downloadNumberPdf(destinationId)}
        >
          Download number PDF
        </button>
        {exploreSeedRunId ? (
          <>
            <button
              type="button"
              disabled={busy || !(data?.exploration?.nextSteps?.length)}
              onClick={() => {
                setBusy(true);
                setError(null);
                void exploreNext(exploreSeedRunId)
                  .then(({ run }) => navigate(`/live/${run.runId}`))
                  .catch((err) =>
                    setError(err instanceof Error ? err.message : String(err)),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              Explore next
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || !(data?.exploration?.nextSteps?.length)}
              onClick={() => {
                setBusy(true);
                setError(null);
                void exploreAll(exploreSeedRunId)
                  .then(({ run }) => navigate(`/live/${run.runId}`))
                  .catch((err) =>
                    setError(err instanceof Error ? err.message : String(err)),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              Explore all remaining
            </button>
          </>
        ) : null}
        <Link to="/">Start another</Link>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="tabs number-tabs" role="tablist">
        {(
          [
            ["overview", "Overview"],
            ["flow", "Call flow"],
            ["prompts", "Prompts"],
            ["intents", "Intents"],
            ["plan", "Plan & next"],
            ["log", "Run log"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className={tab === id ? "active" : undefined}
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {!data ? null : (
        <>
          {tab === "overview" && (
            <>
              {data.exploration && (
                <div
                  className={
                    data.exploration.complete
                      ? "exploration-banner complete"
                      : "exploration-banner incomplete"
                  }
                >
                  <h3>
                    {data.exploration.complete
                      ? "Exploration complete"
                      : "Not complete: next steps"}
                  </h3>
                  <p>{data.exploration.summary}</p>
                  {!data.exploration.complete &&
                    data.exploration.nextSteps.length > 0 && (
                      <ol>
                        {data.exploration.nextSteps.map((s) => (
                          <li key={`${s.action}:${s.value}`}>
                            <code>
                              {s.action}:{s.value}
                            </code>{" "}
                            · {s.rationale}
                          </li>
                        ))}
                      </ol>
                    )}
                  {(data.exploration.staleQueuedPlans > 0 ||
                    data.exploration.complete) && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        void cleanupDestinationExploration(destinationId)
                          .then(() => loadKnowledge())
                          .catch((err) =>
                            setError(
                              err instanceof Error ? err.message : String(err),
                            ),
                          )
                          .finally(() => setBusy(false));
                      }}
                    >
                      Clear stale drafts / sync exploration
                    </button>
                  )}
                </div>
              )}
              <ul className="diff-list">
                <li>
                  <span className="tag">runs</span> {data.runCount}
                </li>
                <li>
                  <span className="tag">updated</span>{" "}
                  {formatWhen(data.updatedAt)}
                </li>
                <li>
                  <span className="tag">model</span>{" "}
                  {data.classification?.interactionModel ?? "—"}
                  {data.classification?.businessType
                    ? ` · ${data.classification.businessType}`
                    : ""}
                </li>
                <li>
                  <span className="tag">coverage</span>{" "}
                  {data.tree.coverage.exploredOptions}/
                  {data.tree.coverage.totalOptions} options ·{" "}
                  {data.prompts.length} prompts · {data.intents.length} intents
                </li>
                {data.classification?.rationale ? (
                  <li>{data.classification.rationale}</li>
                ) : null}
              </ul>
            </>
          )}

          {tab === "flow" && (
            <>
              <h3>Merged call flow</h3>
              <p className="muted">
                Across {data.runCount} run{data.runCount === 1 ? "" : "s"} ·{" "}
                {data.tree.nodes.length} nodes · {data.tree.edges.length} edges
                · solid = explored · dashed = unexplored. Click a node for the
                full prompt and related runs.
              </p>
              <div className="actions">
                <button
                  type="button"
                  className={flowView === "graph" ? undefined : "secondary"}
                  onClick={() => setFlowView("graph")}
                >
                  Graph
                </button>
                <button
                  type="button"
                  className={flowView === "outline" ? undefined : "secondary"}
                  onClick={() => setFlowView("outline")}
                >
                  Outline
                </button>
              </div>
              {flowView === "graph" && (
                <>
                  {flowSvg ? (
                    <div
                      className="graph-box number-flow-graph"
                      role="img"
                      aria-label="Merged call flow graph"
                      dangerouslySetInnerHTML={{ __html: flowSvg }}
                      onClick={(e) => {
                        const t = e.target as Element | null;
                        const g = t?.closest?.("[data-node-id]");
                        const id = g?.getAttribute("data-node-id");
                        if (id) setSelectedNodeId(id);
                      }}
                    />
                  ) : (
                    <p className="muted">Loading graph…</p>
                  )}
                  {selectedNodeId &&
                    (() => {
                      const node = data.tree.nodes.find(
                        (n) => n.nodeId === selectedNodeId,
                      );
                      if (!node) {
                        return (
                          <p className="muted">
                            Node {selectedNodeId.slice(0, 8)}… not found.
                          </p>
                        );
                      }
                      const outEdges = data.tree.edges.filter(
                        (ed) => ed.fromNodeId === node.nodeId,
                      );
                      const inEdges = data.tree.edges.filter(
                        (ed) => ed.toNodeId === node.nodeId,
                      );
                      const needle = node.label
                        .replace(/\s+/g, " ")
                        .trim()
                        .slice(0, 48)
                        .toLowerCase();
                      const relatedLog = data.learningLog.filter((e) => {
                        const blob = [
                          e.summary,
                          e.transcriptExcerpt ?? "",
                          ...e.learned,
                        ]
                          .join(" ")
                          .toLowerCase();
                        return needle.length > 12 && blob.includes(needle);
                      });
                      const relatedPrompts = data.prompts.filter((p) =>
                        p.canonicalText
                          .toLowerCase()
                          .includes(needle.slice(0, 32)),
                      );
                      return (
                        <div className="node-detail">
                          <div className="actions tight">
                            <strong>Selected node</strong>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setSelectedNodeId(null)}
                            >
                              Clear
                            </button>
                          </div>
                          <p>{node.label}</p>
                          <p className="muted">
                            depth {node.depth}
                            {node.isTerminal ? " · terminal" : ""} ·{" "}
                            {node.options?.length ?? 0} option(s)
                          </p>
                          {node.options && node.options.length > 0 && (
                            <ul className="diff-list">
                              {node.options.map((o) => (
                                <li key={o.digit}>
                                  <span className="status-pill">
                                    {o.status}
                                  </span>{" "}
                                  <code>{o.digit}</code> · {o.label}
                                </li>
                              ))}
                            </ul>
                          )}
                          {(inEdges.length > 0 || outEdges.length > 0) && (
                            <>
                              <h4>Edges</h4>
                              <ul className="diff-list">
                                {inEdges.map((ed) => (
                                  <li key={ed.edgeId}>
                                    in ←{" "}
                                    <code>
                                      {ed.action}:{ed.value}
                                    </code>
                                  </li>
                                ))}
                                {outEdges.map((ed) => (
                                  <li key={ed.edgeId}>
                                    out →{" "}
                                    <code>
                                      {ed.action}:{ed.value}
                                    </code>
                                  </li>
                                ))}
                              </ul>
                            </>
                          )}
                          {relatedPrompts.length > 0 && (
                            <>
                              <h4>Prompts library</h4>
                              <ul className="diff-list">
                                {relatedPrompts.slice(0, 3).map((p) => (
                                  <li key={p.promptKey}>
                                    {p.canonicalText}
                                    <div className="muted">
                                      seen {p.timesSeen}
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            </>
                          )}
                          <h4>Related run log</h4>
                          {relatedLog.length === 0 ? (
                            <p className="muted">
                              No learning-log entries matched this prompt text.
                            </p>
                          ) : (
                            <ul className="diff-list">
                              {relatedLog
                                .slice()
                                .reverse()
                                .slice(0, 8)
                                .map((e) => (
                                  <li key={e.entryId}>
                                    <strong>Run {e.runOrdinal}</strong>{" "}
                                    <span className="status-pill">
                                      {e.status}
                                    </span>{" "}
                                    {e.summary}
                                    <div className="actions tight">
                                      <button
                                        type="button"
                                        className="secondary"
                                        onClick={() => openRunDrill(e.runId)}
                                      >
                                        Open in log
                                      </button>
                                      <Link to={`/live/${e.runId}`}>Live</Link>
                                    </div>
                                  </li>
                                ))}
                            </ul>
                          )}
                        </div>
                      );
                    })()}
                </>
              )}
              {flowView === "outline" && (
                <pre className="outline-pre">
                  {data.outline || "(no tree yet)"}
                </pre>
              )}
            </>
          )}

          {tab === "prompts" && (
            <>
              <h3>Prompts library</h3>
              <ul className="diff-list">
                {data.prompts.map((p) => (
                  <li key={p.promptKey}>
                    {p.changed ? <span className="tag">changed</span> : null}{" "}
                    {p.canonicalText}
                    <div className="muted">
                      seen {p.timesSeen} · confidence {p.confidence.toFixed(2)}
                      {p.durationMsAvg != null
                        ? ` · avg ${p.durationMsAvg}ms`
                        : ""}
                    </div>
                    {p.variants.length > 1 ? (
                      <ul>
                        {p.variants.map((v, i) => (
                          <li key={i} className="muted">
                            ×{v.seenCount}: {v.text}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
                {data.prompts.length === 0 && (
                  <li className="muted">No prompts yet.</li>
                )}
              </ul>
            </>
          )}

          {tab === "intents" && (
            <>
              <h3>Intents tried</h3>
              <ul className="diff-list">
                {data.intents.map((i) => (
                  <li key={`${i.action}:${i.value}`}>
                    <span className="status-pill">{i.lastStatus}</span>{" "}
                    {i.kind ? <span className="tag">{i.kind}</span> : null}{" "}
                    <code>
                      {i.action}:{i.value}
                    </code>{" "}
                    · tried {i.timesTried}
                    {i.lastRunId ? (
                      <>
                        {" "}
                        · last{" "}
                        <button
                          type="button"
                          className="linkish"
                          onClick={() => openRunDrill(i.lastRunId!)}
                        >
                          {i.lastRunId.slice(0, 8)}
                        </button>
                      </>
                    ) : null}
                  </li>
                ))}
                {data.intents.length === 0 && (
                  <li className="muted">No intents tried yet.</li>
                )}
              </ul>
            </>
          )}

          {tab === "plan" && (
            <>
              <h3>Testing plan</h3>
              {data.testingPlan?.items?.length ? (
                <ol>
                  {data.testingPlan.items.map((item) => (
                    <li key={item.itemId}>
                      <span className="status-pill">{item.status}</span>{" "}
                      {item.kind ? (
                        <span className="tag">{item.kind}</span>
                      ) : null}{" "}
                      <code>
                        {item.action}:{item.value}
                      </code>{" "}
                      · {item.rationale}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="muted">No testing plan yet.</p>
              )}
              {data.exploration && !data.exploration.complete ? (
                <>
                  <h3>Next recommended</h3>
                  <ol>
                    {data.exploration.nextSteps.map((s) => (
                      <li key={`${s.action}:${s.value}`}>
                        <code>
                          {s.action}:{s.value}
                        </code>{" "}
                        · {s.rationale}
                      </li>
                    ))}
                  </ol>
                </>
              ) : null}
            </>
          )}

          {tab === "log" && (
            <>
              <h3>Learning log</h3>
              <p className="muted">
                Each entry is one call. Expand a run for steps, graph, and
                PDF — the primary result for this number stays above.
              </p>
              <ul className="diff-list learning-log">
                {[...data.learningLog].reverse().map((e) => {
                  const open = drillRunId === e.runId;
                  return (
                    <li
                      key={e.entryId}
                      className={open ? "log-entry open" : "log-entry"}
                    >
                      <div className="log-entry-head">
                        <strong>Run {e.runOrdinal}</strong>{" "}
                        <span className="status-pill">{e.mode}</span>{" "}
                        <span className="status-pill">{e.status}</span>{" "}
                        <span className="muted">{formatWhen(e.at)}</span>
                      </div>
                      <div>{e.summary}</div>
                      <ul>
                        {e.learned.map((line, i) => (
                          <li key={i} className="muted">
                            {line}
                          </li>
                        ))}
                      </ul>
                      {e.transcriptExcerpt ? (
                        <div className="muted">“{e.transcriptExcerpt}”</div>
                      ) : null}
                      <div className="actions tight">
                        <button
                          type="button"
                          className="secondary"
                          onClick={() =>
                            open ? closeRunDrill() : openRunDrill(e.runId)
                          }
                        >
                          {open ? "Hide run detail" : "Show run detail"}
                        </button>
                        <Link to={`/live/${e.runId}`}>Live</Link>
                        {e.recordingHint ? (
                          <span className="muted mono">{e.recordingHint}</span>
                        ) : null}
                      </div>

                      {open && drillSnap && drillSnap.run.runId === e.runId && (
                        <div className="run-drilldown">
                          <h4>Run detail · {e.runId.slice(0, 8)}</h4>
                          <p>
                            <span className="status-pill">
                              {drillSnap.run.status}
                            </span>{" "}
                            · baseline{" "}
                            {drillSnap.run.baselineRunId?.slice(0, 8) ?? "none"}
                          </p>
                          <div className="actions tight">
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => downloadRunPdf(e.runId)}
                            >
                              Run PDF
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => {
                                void clearDestinationBaseline(destinationId)
                                  .then((r) => {
                                    window.alert(
                                      `Cleared baseline for ${r.cleared} prior run(s).`,
                                    );
                                  })
                                  .catch((err) =>
                                    setError(
                                      err instanceof Error
                                        ? err.message
                                        : String(err),
                                    ),
                                  );
                              }}
                            >
                              Clear destination baseline
                            </button>
                          </div>
                          <h4>Steps</h4>
                          <ol>
                            {drillSnap.steps.map((s) => (
                              <li key={s.stepId}>
                                <code>
                                  {s.action}
                                  {s.value ? `:${s.value}` : ""}
                                </code>{" "}
                                · {s.status}
                                {s.rationale ? ` · ${s.rationale}` : ""}
                              </li>
                            ))}
                          </ol>
                          <h4>This run’s tree</h4>
                          <pre className="outline-pre">
                            {drillTree?.outline || "(empty)"}
                          </pre>
                          {drillSvg ? (
                            <div
                              className="graph-box"
                              dangerouslySetInnerHTML={{ __html: drillSvg }}
                            />
                          ) : null}
                          <h4>Diff vs baseline</h4>
                          {!drillSnap.diff && (
                            <p className="muted">No baseline diff.</p>
                          )}
                          {drillSnap.diff && (
                            <ul className="diff-list">
                              {drillSnap.diff.structural.map((f, i) => (
                                <li key={`s-${i}`}>
                                  <span className="tag">{f.kind}</span>
                                  {f.summary}
                                </li>
                              ))}
                              {drillSnap.diff.semantic.map((f, i) => (
                                <li key={`m-${i}`}>
                                  <span className="tag">semantic</span>
                                  {f.judgeRationale}
                                </li>
                              ))}
                              {drillSnap.diff.structural.length === 0 &&
                                drillSnap.diff.semantic.length === 0 && (
                                  <li>No structural or radical changes.</li>
                                )}
                            </ul>
                          )}
                          {drillMermaid ? (
                            <>
                              <h4>Mermaid</h4>
                              <pre className="log">{drillMermaid}</pre>
                            </>
                          ) : null}
                        </div>
                      )}
                    </li>
                  );
                })}
                {data.learningLog.length === 0 && (
                  <li className="muted">No learning entries yet.</li>
                )}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}
