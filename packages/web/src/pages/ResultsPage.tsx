import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import {
  destinationIdFromE164,
  getRun,
  listNumbers,
  listRecentDestinations,
  resultsNumberPath,
  resultsRunPath,
  type NumberKnowledgeSummary,
} from "../api/client";
import { NumberKnowledgePanel } from "../components/NumberKnowledgePanel";

/**
 * Results is number-centric: cumulative knowledge for the selected destination.
 * A single run is a secondary drill-down under the learning log.
 */
export function ResultsPage() {
  const { destinationId: paramDest, runId: paramRunId } = useParams<{
    destinationId?: string;
    runId?: string;
  }>();
  const navigate = useNavigate();
  const [numbers, setNumbers] = useState<NumberKnowledgeSummary[]>([]);
  const [recents, setRecents] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState(paramDest ?? "");

  useEffect(() => {
    void listNumbers()
      .then((r) => setNumbers(r.numbers ?? []))
      .catch(() => undefined);
    void listRecentDestinations()
      .then((r) => setRecents(r.destinations ?? []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (paramDest) setSelectedId(paramDest);
  }, [paramDest]);

  function selectNumber(destinationId: string) {
    setSelectedId(destinationId);
    navigate(resultsNumberPath(destinationId));
  }

  const selectedMeta =
    numbers.find((n) => n.destinationId === selectedId) ?? null;

  return (
    <section className="panel">
      <h2>Results</h2>
      <p className="lede">
        Cumulative knowledge for a dialed number — merged call flow, prompts,
        intents, plan, and learning log. Individual runs live inside the log.
      </p>

      <label htmlFor="results-number">Number</label>
      <select
        id="results-number"
        value={selectedId}
        onChange={(e) => {
          const id = e.target.value;
          if (id) selectNumber(id);
          else {
            setSelectedId("");
            navigate("/results");
          }
        }}
      >
        <option value="">Select a number…</option>
        {numbers.map((n) => (
          <option key={n.destinationId} value={n.destinationId}>
            {n.destinationE164}
            {n.companyName ? ` · ${n.companyName}` : ""} · {n.runCount} run
            {n.runCount === 1 ? "" : "s"}
          </option>
        ))}
      </select>

      {!selectedId && recents.length > 0 && (
        <div className="quick-picks" aria-label="Recent destinations">
          <span className="muted">Recent:</span>
          {recents.map((n) => {
            const id = destinationIdFromE164(n);
            return (
              <button
                key={n}
                type="button"
                className="chip"
                onClick={() => selectNumber(id)}
              >
                {n}
              </button>
            );
          })}
        </div>
      )}

      {!selectedId && numbers.length === 0 && (
        <p className="muted">
          No numbers yet.{" "}
          <Link to="/">Start a run</Link> — results land here for that number.
        </p>
      )}

      {selectedId ? (
        <>
          <h3 className="results-number-heading">
            {selectedMeta?.destinationE164 ?? selectedId}
            {selectedMeta?.companyName ? (
              <span className="muted"> · {selectedMeta.companyName}</span>
            ) : null}
          </h3>
          <NumberKnowledgePanel
            destinationId={selectedId}
            focusRunId={paramRunId ?? null}
          />
        </>
      ) : null}

    </section>
  );
}

/** Legacy `/results/:runId` → number-centric Results with that run drilled open. */
export function ResultsRunRedirect() {
  const { runId } = useParams<{ runId: string }>();
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!runId) return;
    void getRun(runId)
      .then((snap) => {
        const dest = snap.run.destinationId;
        setTarget(resultsRunPath(dest, runId));
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
  }, [runId]);

  if (error) {
    return (
      <section className="panel">
        <h2>Results</h2>
        <p className="error">{error}</p>
        <Link to="/results">Pick a number</Link>
      </section>
    );
  }
  if (!target) {
    return (
      <section className="panel">
        <h2>Results</h2>
        <p className="muted">Opening number knowledge…</p>
      </section>
    );
  }
  return <Navigate to={target} replace />;
}
