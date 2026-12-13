import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  createRun,
  destinationIdFromE164,
  resultsNumberPath,
  resultsRunPath,
  downloadRunPdf,
  listHistory,
  type HistoryRunSummary,
} from "../api/client";

function formatDuration(ms: number | null): string {
  if (ms == null) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function HistoryPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<HistoryRunSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    void listHistory()
      .then(setRows)
      .catch((err) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
  }, []);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.destinationE164.toLowerCase().includes(q) ||
        r.runId.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q),
    );
  }, [rows, filter]);

  async function runAgain(row: HistoryRunSummary) {
    setBusyId(row.runId);
    setError(null);
    try {
      const run = await createRun({
        destinationE164: row.destinationE164,
        mode: "recon",
        phase: "recon",
        maxDepth: 6,
        speechBackend: "acxd-direct",
        tags: ["speech-discovery"],
        autoExploreAfterRecon: true,
      });
      navigate(`/live/${run.runId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="panel">
      <h2>History</h2>
      <p className="lede">
        Past runs with coverage, IVR classification, and testing-plan progress.
        Click a <strong>number</strong> to open Results (cumulative knowledge).
        “Open run” drills into that call inside the learning log.
      </p>
      <label htmlFor="hist-filter">Filter</label>
      <input
        id="hist-filter"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Destination, status, or run id…"
      />
      {error && <p className="error">{error}</p>}
      <div className="history-table-wrap">
        <table className="history-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Destination</th>
              <th>Mode</th>
              <th>Duration</th>
              <th>Outcome</th>
              <th>Classification / plan</th>
              <th>Coverage</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.runId}>
                <td>
                  <div>{formatWhen(r.startedAt)}</div>
                  <div className="muted mono">{r.runId.slice(0, 8)}</div>
                </td>
                <td className="mono">
                  <Link
                    to={resultsNumberPath(
                      r.destinationId ||
                        destinationIdFromE164(r.destinationE164),
                    )}
                    title="Open Results for this number"
                  >
                    {r.destinationE164}
                  </Link>
                </td>
                <td>
                  <span className="status-pill">{r.mode}</span>
                  {r.tags?.includes("speech-discovery") ? (
                    <div className="muted">speech discovery</div>
                  ) : null}
                </td>
                <td>{formatDuration(r.durationMs)}</td>
                <td>
                  <span className="status-pill">{r.status}</span>
                  {r.error ? (
                    <div className="muted" title={r.error}>
                      {r.error.slice(0, 48)}
                      {r.error.length > 48 ? "…" : ""}
                    </div>
                  ) : null}
                </td>
                <td>
                  {r.interactionModel ? (
                    <div>
                      {r.interactionModel}
                      {r.companyName ? ` · ${r.companyName}` : ""}
                    </div>
                  ) : (
                    <span className="muted">—</span>
                  )}
                  {r.testingPlanTotal != null ? (
                    <div className="muted">
                      plan{" "}
                      {(r.testingPlanTotal ?? 0) -
                        (r.testingPlanPending ?? 0)}
                      /{r.testingPlanTotal} done
                      {r.testingPlanPending
                        ? ` · ${r.testingPlanPending} pending`
                        : ""}
                    </div>
                  ) : null}
                  {r.explorationSummary ? (
                    <div
                      className={
                        r.explorationComplete
                          ? "muted exploration-ok"
                          : "muted exploration-todo"
                      }
                    >
                      {r.explorationComplete
                        ? "Exploration complete"
                        : "Not complete"}
                      {r.explorationRemaining != null
                        ? ` · ${r.explorationRemaining} remaining`
                        : ""}
                      {r.explorationDeadEnds
                        ? ` · ${r.explorationDeadEnds} dead ends`
                        : ""}
                    </div>
                  ) : null}
                  <div className="muted">
                    {r.nodeCount} nodes · {r.stepCount} steps
                  </div>
                </td>
                <td>
                  {r.explorationSummary ? (
                    <div>
                      {r.explorationComplete ? "done" : "open"}
                      {r.testingPlanTotal != null
                        ? ` · ${(r.testingPlanTotal ?? 0) - (r.testingPlanPending ?? 0)}/${r.testingPlanTotal}`
                        : ""}
                    </div>
                  ) : r.totalOptions > 0 ? (
                    `${r.exploredOptions}/${r.totalOptions}`
                  ) : (
                    "—"
                  )}
                </td>
                <td>
                  <div className="actions tight">
                    <Link
                      to={resultsRunPath(
                        r.destinationId ||
                          destinationIdFromE164(r.destinationE164),
                        r.runId,
                      )}
                    >
                      Open run
                    </Link>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busyId === r.runId}
                      onClick={() => void runAgain(r)}
                    >
                      {busyId === r.runId ? "Starting…" : "Run again"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => downloadRunPdf(r.runId)}
                    >
                      PDF
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={8}>No runs yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
