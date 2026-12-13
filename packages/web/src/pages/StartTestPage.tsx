import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  createRun,
  destinationIdFromE164,
  resultsNumberPath,
  getHealth,
  listRecentDestinations,
  listRuns,
  type RunSummary,
  type SpeechBackendKind,
} from "../api/client";

const QUICK_PICK_KEY = "magellan.recentDestinations";

type StartMode = "speech-discovery" | "adaptive" | "replay" | "recon";

function loadLocalQuickPicks(): string[] {
  try {
    const raw = localStorage.getItem(QUICK_PICK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string").slice(0, 3);
  } catch {
    return [];
  }
}

function saveLocalQuickPick(e164: string): void {
  const next = [e164, ...loadLocalQuickPicks().filter((x) => x !== e164)].slice(
    0,
    3,
  );
  try {
    localStorage.setItem(QUICK_PICK_KEY, JSON.stringify(next));
  } catch {
    // ignore quota / private mode
  }
}

export function StartTestPage() {
  const navigate = useNavigate();
  const [destinationE164, setDestination] = useState("+15555550100");
  const [mode, setMode] = useState<StartMode>("speech-discovery");
  const [phase, setPhase] = useState<"dtmf" | "speech" | "mixed">("speech");
  const [replayOfRunId, setReplayOf] = useState("");
  const [maxDepth, setMaxDepth] = useState(6);
  const [speechBackend, setSpeechBackend] =
    useState<SpeechBackendKind>("acxd-direct");
  const [prior, setPrior] = useState<RunSummary[]>([]);
  const [quickPicks, setQuickPicks] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void listRuns()
      .then(setPrior)
      .catch(() => setPrior([]));
    const local = loadLocalQuickPicks();
    void listRecentDestinations()
      .then(({ destinations }) => {
        const merged = [
          ...destinations,
          ...local.filter((x) => !destinations.includes(x)),
        ].slice(0, 3);
        setQuickPicks(merged.length ? merged : local);
        if (merged[0] && destinationE164 === "+15555550100") {
          // Keep AA default unless user already has a recent pick loaded into the field.
        }
      })
      .catch(() => setQuickPicks(local));
    void getHealth()
      .then((h) => {
        if (
          h.speechBackend === "mic" ||
          h.speechBackend === "acxd-conference" ||
          h.speechBackend === "acxd-direct"
        ) {
          setSpeechBackend(h.speechBackend);
        }
      })
      .catch(() => {
        /* keep acxd-direct default for speech discovery */
      });
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      saveLocalQuickPick(destinationE164);
      setQuickPicks((prev) =>
        [destinationE164, ...prev.filter((x) => x !== destinationE164)].slice(
          0,
          3,
        ),
      );
      const speechDiscovery = mode === "speech-discovery";
      const run = await createRun({
        destinationE164,
        mode: speechDiscovery || mode === "recon" ? "recon" : mode,
        phase:
          speechDiscovery || mode === "recon"
            ? "recon"
            : mode === "replay"
              ? undefined
              : phase,
        maxDepth,
        speechBackend,
        replayOfRunId:
          mode === "replay" && replayOfRunId ? replayOfRunId : undefined,
        tags: speechDiscovery ? ["speech-discovery"] : undefined,
        autoExploreAfterRecon: speechDiscovery,
      });
      navigate(`/live/${run.runId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>Start a test</h2>
      <p className="lede">
        Pick a number and how Magellan should explore the IVR. Speech discovery
        listens first (recon), classifies the line, builds a testing plan, then
        explores every pending branch automatically.
      </p>
      <form onSubmit={onSubmit}>
        <label htmlFor="dest">Destination (E.164)</label>
        <input
          id="dest"
          value={destinationE164}
          onChange={(e) => setDestination(e.target.value)}
          placeholder="+1…"
          required
        />
        {quickPicks.length > 0 && (
          <div className="quick-picks" aria-label="Recent destinations">
            <span className="muted">Recent:</span>
            {quickPicks.map((n) => (
              <span key={n} className="chip-group">
                <button
                  type="button"
                  className="chip"
                  onClick={() => setDestination(n)}
                >
                  {n}
                </button>
                <Link
                  className="chip-link"
                  to={resultsNumberPath(destinationIdFromE164(n))}
                  title="Open Results for this number"
                >
                  results
                </Link>
              </span>
            ))}
          </div>
        )}
        <div className="row">
          <div>
            <label htmlFor="mode">Mode</label>
            <select
              id="mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as StartMode)}
            >
              <option value="speech-discovery">
                Speech discovery (recon → plan → explore)
              </option>
              <option value="adaptive">Adaptive explore</option>
              <option value="recon">Recon only (listen / classify)</option>
              <option value="replay">Planned replay</option>
            </select>
          </div>
          {mode === "adaptive" && (
            <div>
              <label htmlFor="phase">Phase</label>
              <select
                id="phase"
                value={phase}
                onChange={(e) =>
                  setPhase(e.target.value as "dtmf" | "speech" | "mixed")
                }
              >
                <option value="speech">Speech</option>
                <option value="dtmf">DTMF</option>
                <option value="mixed">Mixed</option>
              </select>
            </div>
          )}
          <div>
            <label htmlFor="depth">Max depth</label>
            <input
              id="depth"
              type="number"
              min={1}
              max={30}
              value={maxDepth}
              onChange={(e) => setMaxDepth(Number(e.target.value))}
            />
          </div>
        </div>
        <label htmlFor="speechBackend">Speech backend</label>
        <select
          id="speechBackend"
          value={speechBackend}
          onChange={(e) =>
            setSpeechBackend(e.target.value as SpeechBackendKind)
          }
        >
          <option value="acxd-direct">
            acxd-direct — SOVC / no agent desktop (default)
          </option>
          <option value="mic">mic — Polly → softphone (CCP)</option>
          <option value="acxd-conference">
            acxd-conference — Speak QC + softphone
          </option>
        </select>
        <p className="muted">
          Defaults to the server MAGELLAN_SPEECH_BACKEND (acxd-direct on this
          stack). Direct mode hears via Connect media streaming; DTMF is not
          available mid-call.
        </p>
        {mode === "speech-discovery" && (
          <p className="muted">
            One click: recon call → IVR classification + testing plan → Explore
            all remaining branches (one call at a time). Watch Live, then open
            Results for the tree, plan, and PDF.
          </p>
        )}
        {mode === "replay" && (
          <>
            <label htmlFor="replay">Prior run to replay</label>
            <select
              id="replay"
              value={replayOfRunId}
              onChange={(e) => setReplayOf(e.target.value)}
              required
            >
              <option value="">Select a run…</option>
              {prior.map((r) => (
                <option key={r.runId} value={r.runId}>
                  {r.destinationE164} · {r.status} · {r.runId.slice(0, 8)}
                </option>
              ))}
            </select>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="submit" disabled={busy}>
            {busy
              ? "Starting…"
              : mode === "speech-discovery"
                ? "Start speech discovery"
                : "Start"}
          </button>
        </div>
      </form>
    </section>
  );
}
