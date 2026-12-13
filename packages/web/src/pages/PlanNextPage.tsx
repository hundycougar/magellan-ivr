import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  approvePlan,
  generatePlan,
  listPlans,
  listRuns,
  queuePlan,
  type ExplorationPlan,
  type RunSummary,
} from "../api/client";

export function PlanNextPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState(params.get("runId") ?? "");
  const [plans, setPlans] = useState<ExplorationPlan[]>([]);
  const [selected, setSelected] = useState<ExplorationPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const [r, p] = await Promise.all([listRuns(), listPlans()]);
    setRuns(r);
    setPlans(p);
  }

  useEffect(() => {
    void refresh().catch((err) => setError(String(err)));
  }, []);

  async function onGenerate() {
    if (!runId) return;
    setBusy(true);
    setError(null);
    try {
      const plan = await generatePlan(runId);
      setSelected(plan);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onApprove() {
    if (!selected) return;
    const plan = await approvePlan(selected.planId);
    setSelected(plan);
    await refresh();
  }

  async function onQueue() {
    if (!selected) return;
    const { run } = await queuePlan(selected.planId);
    navigate(`/live/${run.runId}`);
  }

  return (
    <section className="panel">
      <h2>Plan next steps</h2>
      <p className="lede">
        Propose unexplored DTMF branches from a completed run. Edit is light in
        MVP: approve the draft, then queue it as a replay.
      </p>

      <label htmlFor="based">Based on run</label>
      <select
        id="based"
        value={runId}
        onChange={(e) => setRunId(e.target.value)}
      >
        <option value="">Select…</option>
        {runs.map((r) => (
          <option key={r.runId} value={r.runId}>
            {r.status} · {r.destinationE164} · {r.runId.slice(0, 8)}
          </option>
        ))}
      </select>
      <div className="actions">
        <button type="button" disabled={!runId || busy} onClick={() => void onGenerate()}>
          {busy ? "Generating…" : "Generate proposals"}
        </button>
      </div>

      <h3>Open drafts</h3>
      <ul className="diff-list">
        {plans
          .filter(
            (p) =>
              p.status === "draft" ||
              p.status === "approved" ||
              p.status === "queued",
          )
          .map((p) => (
            <li key={p.planId}>
              <button
                type="button"
                className="secondary"
                onClick={() => setSelected(p)}
              >
                {p.status} · {p.proposedBranches.length} branches ·{" "}
                {p.planId.slice(0, 8)}
              </button>
            </li>
          ))}
        {plans.filter(
          (p) =>
            p.status === "draft" ||
            p.status === "approved" ||
            p.status === "queued",
        ).length === 0 && <li>No open drafts (consumed/discarded hidden).</li>}
      </ul>

      {selected && (
        <>
          <h3>Selected plan</h3>
          <p>
            Status <span className="status-pill">{selected.status}</span> ·
            based on{" "}
            <Link to={`/results/${selected.basedOnRunId}`}>
              {selected.basedOnRunId.slice(0, 8)}
            </Link>{" "}
            (opens number Results)
          </p>
          <ul>
            {selected.proposedBranches.map((b, i) => (
              <li key={`${b.fromNodeId}-${b.value}-${i}`}>
                Path{" "}
                <code>
                  {(b as { pathDigits?: string[] }).pathDigits?.join(" → ") ??
                    b.value}
                </code>
                {b.optionLabel ? ` · ${b.optionLabel}` : ""} — {b.rationale}
              </li>
            ))}
          </ul>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => void onApprove()}
              disabled={selected.status === "approved"}
            >
              Approve
            </button>
            <button
              type="button"
              onClick={() => void onQueue()}
              disabled={
                selected.status !== "approved" && selected.status !== "draft"
              }
            >
              Queue replay
            </button>
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
