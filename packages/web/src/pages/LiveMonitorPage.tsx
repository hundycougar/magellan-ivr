import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  abortRun,
  getRun,
  listRuns,
  pauseRun,
  resumeRun,
  resultsRunPath,
  subscribeRunEvents,
  type RunSummary,
} from "../api/client";

interface LogLine {
  ts: string;
  text: string;
}

export function LiveMonitorPage() {
  const { runId: paramRunId } = useParams();
  const navigate = useNavigate();
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState(paramRunId ?? "");
  const [status, setStatus] = useState("—");
  const [transcript, setTranscript] = useState<string[]>([]);
  const [livePartial, setLivePartial] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [currentStep, setCurrentStep] = useState<string>("—");
  const [error, setError] = useState<string | null>(null);
  const [discoveryNote, setDiscoveryNote] = useState<string | null>(null);
  const [watchedRun, setWatchedRun] = useState<RunSummary | null>(null);

  useEffect(() => {
    void listRuns().then(setRuns).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (paramRunId) setRunId(paramRunId);
  }, [paramRunId]);

  useEffect(() => {
    if (!runId) return;
    setTranscript([]);
    setLivePartial(null);
    setLog([]);
    void getRun(runId)
      .then((snap) => {
        setStatus(snap.run.status);
        setWatchedRun(snap.run);
        setTranscript(snap.prompts.map((p) => p.text));
      })
      .catch((err) => setError(String(err)));

    const unsub = subscribeRunEvents(runId, {
      onQueue: (msg) => {
        const m = msg as {
          ts: string;
          direction: string;
          name: string;
          payload: Record<string, unknown>;
        };
        setLog((prev) =>
          [
            ...prev,
            {
              ts: m.ts,
              text: `${m.direction} ${m.name} ${JSON.stringify(m.payload)}`,
            },
          ].slice(-200),
        );
        if (m.name === "transcript_segment") {
          const text = String(m.payload.text ?? "");
          if (m.payload.isPartial) {
            setLivePartial(text);
          } else {
            // Finals are merged into one prompt_end — keep live line updated only.
            setLivePartial(text);
          }
        }
        if (m.name === "prompt_end") {
          setLivePartial(null);
          setTranscript((t) => {
            const text = String(m.payload.text ?? "");
            if (!text) return t;
            if (t[t.length - 1] === text) return t;
            // Replace last if this is a richer continuation of the same prompt.
            const last = t[t.length - 1] ?? "";
            if (
              last &&
              (text.startsWith(last) ||
                text.toLowerCase().includes(last.toLowerCase()))
            ) {
              return [...t.slice(0, -1), text];
            }
            return [...t, text];
          });
        }
        if (m.name === "call_state") {
          setStatus(String(m.payload.state ?? status));
        }
      },
      onSnapshot: (snap) => {
        const s = snap as {
          run: RunSummary;
          currentStep: { action: string; value: string | null; status: string } | null;
        };
        setStatus(s.run.status);
        setWatchedRun(s.run);
        if (s.currentStep) {
          setCurrentStep(
            `${s.currentStep.action} ${s.currentStep.value ?? ""} (${s.currentStep.status})`,
          );
        }
      },
      onError: () => setError("SSE disconnected or API unreachable"),
    });
    return unsub;
  }, [runId]);

  // Speech discovery: after recon completes, follow the auto-started crawl run.
  useEffect(() => {
    if (!watchedRun || !runId) return;
    const discovery = watchedRun.tags?.includes("speech-discovery");
    if (!discovery) return;
    if (!["completed", "failed"].includes(watchedRun.status)) return;
    if (watchedRun.mode !== "recon") return;
    setDiscoveryNote(
      "Recon finished — classification & testing plan ready. Following Explore all…",
    );
    let cancelled = false;
    const dest = watchedRun.destinationId;
    const started = Date.now();
    const tick = async () => {
      while (!cancelled && Date.now() - started < 45_000) {
        try {
          const all = await listRuns();
          setRuns(all);
          const next = all.find(
            (r) =>
              r.destinationId === dest &&
              r.runId !== runId &&
              ["queued", "running"].includes(r.status) &&
              r.mode === "replay",
          );
          if (next) {
            setDiscoveryNote(
              `Explore all started · following ${next.runId.slice(0, 8)}…`,
            );
            navigate(`/live/${next.runId}`);
            return;
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (!cancelled) {
        setDiscoveryNote(
          "Recon done. Open Results for classification, plan, Explore next/all, and PDF.",
        );
      }
    };
    void tick();
    return () => {
      cancelled = true;
    };
  }, [watchedRun, runId, navigate]);

  const activeRuns = useMemo(
    () =>
      runs.filter((r) =>
        ["queued", "running", "paused"].includes(r.status),
      ),
    [runs],
  );

  return (
    <section className="panel">
      <h2>Live monitor</h2>
      <p className="lede">
        Transcript, call state, and command/event log for one runId. Pause,
        resume, or abort without leaving the page.
      </p>
      <label htmlFor="run">Run</label>
      <select
        id="run"
        value={runId}
        onChange={(e) => setRunId(e.target.value)}
      >
        <option value="">Select…</option>
        {[...activeRuns, ...runs.filter((r) => !activeRuns.includes(r))]
          .slice(0, 40)
          .map((r) => (
            <option key={r.runId} value={r.runId}>
              {r.status} · {r.destinationE164} · {r.runId.slice(0, 8)}
            </option>
          ))}
      </select>

      {runId && (
        <>
          <p>
            Status: <span className="status-pill">{status}</span> · Step:{" "}
            <span className="status-pill">{currentStep}</span>
            {watchedRun?.tags?.includes("speech-discovery") ? (
              <>
                {" "}
                · <span className="status-pill">speech discovery</span>
              </>
            ) : null}
          </p>
          {discoveryNote && <p className="muted">{discoveryNote}</p>}
          <div className="actions">
            <button type="button" className="secondary" onClick={() => void pauseRun(runId)}>
              Pause
            </button>
            <button type="button" className="secondary" onClick={() => void resumeRun(runId)}>
              Resume
            </button>
            <button type="button" className="danger" onClick={() => void abortRun(runId)}>
              Abort
            </button>
            <Link
              to={
                watchedRun?.destinationId
                  ? resultsRunPath(watchedRun.destinationId, runId)
                  : `/results/${runId}`
              }
            >
              Open results
            </Link>
          </div>
          <h3>Transcript</h3>
          <div className="transcript">
            {transcript.length === 0 && !livePartial
              ? "Waiting for hearing events…"
              : transcript.map((t, i) => (
                  <p key={`${i}-${t.slice(0, 12)}`}>{t}</p>
                ))}
            {livePartial ? (
              <p className="partial-live">
                <em>{livePartial}</em>
              </p>
            ) : null}
          </div>
          <h3>Command / event log</h3>
          <div className="log">
            {log.map((l, i) => (
              <div key={`${l.ts}-${i}`}>
                [{l.ts}] {l.text}
              </div>
            ))}
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
