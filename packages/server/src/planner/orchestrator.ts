import {
  destinationIdFromE164,
  makeEnvelope,
  newId,
  nowIso,
  normalizePromptText,
  type BedrockConfig,
  type CreateRunRequest,
  type DesktopAdapter,
  type EmbeddingsProvider,
  type GraphEdge,
  type GraphNode,
  type HearingAdapter,
  type MessageQueue,
  type PlannerAI,
  type PromptEndPayload,
  type PromptRecord,
  type QueueEnvelope,
  type RunRecord,
  type RunStore,
  type SemanticJudge,
  type StepRecord,
  type TimingConfig,
  type TranscriptSegmentPayload,
} from "@magellan/core";
import { graphToMermaid } from "../graph/mermaid.js";
import { graphToSvg } from "../graph/svg.js";
import { diffAgainstBaseline } from "../diff/compare-runs.js";
import type { MagellanBedrockClient } from "../adapters/bedrock/client.js";
import {
  analyzeIvrMenuPrompt,
  decideMenuAction,
  mergePromptTexts,
  shouldAdvanceDespiteWait,
  speechOptionKey,
} from "./menu-prompt.js";
import {
  inferLineContext,
  looksLikeDidntCatchThat,
} from "./line-context.js";
import { classifyIvrAndBuildPlan } from "./ivr-classify.js";
import {
  judgeReadyToSpeak,
  type ReadyToSpeakResult,
} from "./ready-to-speak.js";
import {
  preferRicherPromptText,
  promptsNearDuplicate,
} from "./prompt-similarity.js";
import { matchExpectedPrompt } from "./step-matcher.js";
import {
  markOptionExplored,
  mergeIntoDestinationTree,
  mergeNodeOptions,
  optionsFromAnalysis,
} from "../plans/menu-tree.js";
import { mergeRunIntoDestinationKnowledge } from "../knowledge/destination-knowledge.js";
import {
  consumePlanForFinishedRun,
  discardOpenPlansIfComplete,
} from "../plans/exploration-status.js";
import {
  isSilenceProbe,
  updateTestingPlanAfterRun,
} from "../plans/testing-plan.js";

/** Max times we re-send the same digit for a near-identical menu after a send. */
const MAX_SAME_MENU_DIGIT_RETRIES = 1;

export interface OrchestratorDeps {
  store: RunStore;
  queue: MessageQueue;
  desktop: DesktopAdapter;
  hearing: HearingAdapter;
  plannerAI: PlannerAI;
  embeddings: EmbeddingsProvider;
  judge: SemanticJudge;
  timing: TimingConfig;
  /** Optional Bedrock client for post-recon IVR classification. */
  bedrockClient?: MagellanBedrockClient | null;
  bedrockConfig?: Pick<
    BedrockConfig,
    "plannerModelId" | "maxTokens" | "timeoutMs" | "maxRetries"
  > | null;
}

interface LiveRun {
  run: RunRecord;
  stepListId: string;
  steps: StepRecord[];
  replayIndex: number;
  lastNodeId: string | null;
  depth: number;
  visitedNodeIds: string[];
  recentTranscript: string[];
  /** Merged IVR menu text across incomplete prompt_end slices. */
  accumulatedPromptText: string;
  /** Graph nodes created this run (for near-duplicate merge). */
  nodes: GraphNode[];
  /** Last digit we sent and the menu text we reacted to. */
  lastSentDigit: string | null;
  lastSentMenuNormalized: string | null;
  /** How many times we've re-pressed lastSentDigit for a near-identical menu. */
  sameMenuDigitRetries: number;
  /**
   * Digits already explored per normalized menu fingerprint (branch discovery).
   * Seeded from prior destination runs when available.
   */
  exploredDigitsByMenu: Map<string, Set<string>>;
  waitingForPrompt: boolean;
  activeWaitStepId: string | null;
  paused: boolean;
  abortRequested: boolean;
  replanMode: boolean;
  resolveIdle: (() => void) | null;
  /** Recon: heard a first-level ask (menu / open intent / speech). */
  reconHeardAsk: boolean;
  /** Recon: last finished-menu fingerprint (detect repeats). */
  reconLastAskNorm: string | null;
  /** Wall-clock ms of last final transcript (silence measurement). */
  lastAudioAtMs: number;
  /** Normalized prompt text we already spoke for (once per prompt). */
  lastSpokenPromptNorm: string | null;
  /** After Magellan spoke: wait for didn't-catch + full re-ask before speaking again. */
  awaitingReprompt: boolean;
  /**
   * Replay/crawl: onPromptEnd already passed ready-to-speak for an upcoming say.
   * Force-match the wait step so planned say runs (hint may be privacy vs ask).
   */
  replaySpeechReady: boolean;
  /** Speech discovery: kick explore-all after recon classify+plan. */
  autoExploreAfterRecon: boolean;
}

/**
 * Phase 1 planner loop: adaptive explore and planned replay with replan on mismatch.
 */
export class RunOrchestrator {
  private readonly lives = new Map<string, LiveRun>();
  private wired = false;

  /** Wired by API routes for speech-discovery one-click crawl. */
  onReconComplete:
    | ((args: {
        runId: string;
        destinationId: string;
      }) => Promise<void>)
    | null = null;

  constructor(private readonly deps: OrchestratorDeps) {}

  wireAdapters(): void {
    if (this.wired) return;
    this.wired = true;
    this.deps.desktop.onEvent(async (event) => {
      try {
        await this.deps.queue.publish(event as QueueEnvelope);
      } catch (err) {
        console.error("[orchestrator] desktop event handler failed", err);
      }
    });
    this.deps.hearing.onEvent(async (event) => {
      try {
        await this.deps.queue.publish(event as QueueEnvelope);
        if (event.name === "transcript_segment") {
          await this.onTranscript(
            event as QueueEnvelope<TranscriptSegmentPayload>,
          );
        } else if (event.name === "prompt_end") {
          await this.onPromptEnd(event as QueueEnvelope<PromptEndPayload>);
        }
      } catch (err) {
        console.error("[orchestrator] hearing event handler failed", err);
      }
    });
  }

  async startRun(req: CreateRunRequest): Promise<RunRecord> {
    this.wireAdapters();
    const destinationId = destinationIdFromE164(req.destinationE164);
    const runId = newId();
    const baseline = await this.deps.store.getLastRunForDestination(destinationId);
    const phase =
      req.mode === "recon"
        ? "recon"
        : (req.phase ?? "dtmf");
    let run = await this.deps.store.createRun({
      ...req,
      runId,
      destinationId,
      maxDepth: req.maxDepth ?? this.deps.timing.maxDepth,
      maxRuntimeMs: req.maxRuntimeMs ?? this.deps.timing.maxRuntimeMs,
      phase,
    });
    const speechDiscovery =
      Boolean(req.autoExploreAfterRecon) ||
      (req.tags ?? []).includes("speech-discovery");
    const initialTags = [
      ...new Set([
        ...(req.tags ?? []),
        ...(speechDiscovery ? (["speech-discovery"] as const) : []),
      ]),
    ];

    run = await this.deps.store.updateRun(runId, {
      baselineRunId: baseline?.runId ?? null,
      sessionId: this.deps.desktop.sessionId,
      status: "running",
      startedAt: nowIso(),
      ...(initialTags.length ? { tags: initialTags } : {}),
    });

    const stepListId = newId();
    let steps: StepRecord[] = [];
    let replanMode = false;

    if (req.mode === "replay") {
      const source = await this.loadReplaySteps(req);
      steps = source.map((s, index) => ({
        ...s,
        stepId: newId(),
        stepListId,
        index,
        status: "pending" as const,
        observedPromptId: null,
        startedAt: null,
        endedAt: null,
      }));
    }

    await this.deps.store.saveStepList(
      {
        stepListId,
        runId,
        label:
          req.mode === "replay"
            ? "replay"
            : req.mode === "recon"
              ? "recon"
              : "adaptive",
        createdAt: nowIso(),
      },
      steps,
    );
    run = await this.deps.store.updateRun(runId, { stepListId });

    const live: LiveRun = {
      run,
      stepListId,
      steps,
      replayIndex: 0,
      lastNodeId: null,
      depth: 0,
      visitedNodeIds: [],
      recentTranscript: [],
      accumulatedPromptText: "",
      nodes: [],
      lastSentDigit: null,
      lastSentMenuNormalized: null,
      sameMenuDigitRetries: 0,
      exploredDigitsByMenu: await this.seedExploredDigits(
        destinationId,
        baseline?.runId ?? null,
      ),
      waitingForPrompt: true,
      activeWaitStepId: null,
      paused: false,
      abortRequested: false,
      replanMode,
      resolveIdle: null,
      reconHeardAsk: false,
      reconLastAskNorm: null,
      lastAudioAtMs: Date.now(),
      lastSpokenPromptNorm: null,
      awaitingReprompt: false,
      replaySpeechReady: false,
      autoExploreAfterRecon: speechDiscovery && req.mode === "recon",
    };
    this.lives.set(runId, live);

    this.deps.desktop.bindRun?.(runId, req.speechBackend);

    if (!this.deps.desktop.isReady()) {
      await this.deps.desktop.start();
    }

    // Arm wait before dial so the first prompt_end attaches to a step.
    await this.openWaitStep(live);

    await this.publishCommand(runId, "dial", {
      destinationE164: req.destinationE164,
      speechBackend: req.speechBackend ?? null,
    });
    await this.deps.desktop.mute(runId);
    await this.deps.desktop.dial(runId, req.destinationE164);

    // Safety timeout
    setTimeout(() => {
      void this.failIfStillRunning(runId, "max runtime exceeded");
    }, run.maxRuntimeMs);

    return run;
  }

  async pause(runId: string, reason?: string): Promise<void> {
    const live = this.requireLive(runId);
    live.paused = true;
    await this.deps.store.updateRun(runId, { status: "paused" });
    await this.deps.queue.publish(
      makeEnvelope({
        runId,
        sessionId: this.deps.desktop.sessionId,
        direction: "event",
        name: "run_paused",
        payload: { reason },
      }),
    );
  }

  async resume(runId: string): Promise<void> {
    const live = this.requireLive(runId);
    live.paused = false;
    await this.deps.store.updateRun(runId, { status: "running" });
    await this.deps.queue.publish(
      makeEnvelope({
        runId,
        sessionId: this.deps.desktop.sessionId,
        direction: "event",
        name: "run_resumed",
        payload: {},
      }),
    );
  }

  async abort(runId: string, reason = "aborted by operator"): Promise<void> {
    const live = this.lives.get(runId);
    if (!live) return;
    live.abortRequested = true;
    for (const step of live.steps) {
      if (step.status === "active" && step.action === "send_digits") {
        step.status = "failed";
        step.endedAt = nowIso();
        step.rationale = `${step.rationale ?? ""}\nAborted before digit ack.`
          .trim();
        await this.deps.store.upsertStep(step);
      }
    }
    await this.publishCommand(runId, "hangup", { reason });
    try {
      await this.deps.desktop.hangup(runId, reason);
    } catch (err) {
      console.error("[orchestrator] hangup during abort failed", err);
    }
    await this.finishRun(live, "cancelled", reason);
  }

  getLive(runId: string): LiveRun | undefined {
    return this.lives.get(runId);
  }

  private async loadReplaySteps(req: CreateRunRequest): Promise<StepRecord[]> {
    if (req.sourcePlanId) {
      const plan = await this.deps.store.getPlan(req.sourcePlanId);
      if (!plan) throw new Error(`Plan not found: ${req.sourcePlanId}`);
      return plan.stepList;
    }
    if (!req.replayOfRunId) {
      throw new Error("replay mode requires replayOfRunId or sourcePlanId");
    }
    return this.deps.store.getStepsForRun(req.replayOfRunId);
  }

  private async onTranscript(
    event: QueueEnvelope<TranscriptSegmentPayload>,
  ): Promise<void> {
    const live = this.lives.get(event.runId);
    if (!live || event.payload.isPartial) return;
    live.lastAudioAtMs = Date.now();
    live.recentTranscript.push(event.payload.text);
    if (live.recentTranscript.length > 40) live.recentTranscript.shift();
  }

  private async onPromptEnd(
    event: QueueEnvelope<PromptEndPayload>,
  ): Promise<void> {
    const live = this.lives.get(event.runId);
    if (!live || live.paused || live.abortRequested) return;
    if (!live.waitingForPrompt) return;

    const prompt = await this.persistPrompt(live, event.payload);
    live.lastAudioAtMs = Date.now();
    const { node, mergedExisting } = await this.upsertNode(live, prompt);

    // Growing ASR / near-duplicate of the active wait: refresh the node text
    // and keep waiting — do not create another wait step or re-press digits.
    if (mergedExisting && !live.lastSentDigit) {
      if (live.activeWaitStepId) {
        const waitStep = live.steps.find(
          (s) => s.stepId === live.activeWaitStepId,
        );
        if (waitStep) {
          waitStep.observedPromptId = prompt.promptId;
          await this.deps.store.upsertStep(waitStep);
        }
      }
      live.waitingForPrompt = true;
      return;
    }

    live.lastNodeId = node.nodeId;
    if (!live.visitedNodeIds.includes(node.nodeId)) {
      live.visitedNodeIds.push(node.nodeId);
    }

    // Adaptive: if we still lack DTMF options, keep the same wait step open
    // instead of matching it and opening another (narrative pause spam).
    // Never idle forever on a finished prompt (e.g. "do you copy?") — advance.
    if (live.run.mode !== "replay" || live.replanMode) {
      const fullText = mergePromptTexts(
        live.accumulatedPromptText,
        prompt.text,
      );
      const analysis = analyzeIvrMenuPrompt(fullText);
      const menuAction = decideMenuAction(
        analysis,
        "en",
        this.triedDigitsForMenu(live, fullText),
      );
      if (
        menuAction.kind === "wait" &&
        !shouldAdvanceDespiteWait(analysis)
      ) {
        live.accumulatedPromptText = fullText;
        live.waitingForPrompt = true;
        if (live.activeWaitStepId) {
          const waitStep = live.steps.find(
            (s) => s.stepId === live.activeWaitStepId,
          );
          if (waitStep) {
            waitStep.observedPromptId = prompt.promptId;
            waitStep.rationale = menuAction.rationale;
            await this.deps.store.upsertStep(waitStep);
          }
        } else {
          await this.openWaitStep(live);
        }
        return;
      }
    }

    // Speech turn-taking: if the next replay action is say, do not advance
    // until ready-to-speak (blocks crawl saying over privacy/preamble).
    if (live.run.mode === "replay" && !live.replanMode) {
      const nextAction = this.peekNextReplayAction(live);
      if (nextAction === "say") {
        const fullText = mergePromptTexts(
          live.accumulatedPromptText,
          prompt.text,
        );
        const gate = await this.ensureReadyToSpeak(live, fullText);
        if (gate.ready !== "yes") {
          live.replaySpeechReady = false;
          live.accumulatedPromptText = fullText;
          live.waitingForPrompt = true;
          if (live.activeWaitStepId) {
            const waitStep = live.steps.find(
              (s) => s.stepId === live.activeWaitStepId,
            );
            if (waitStep) {
              waitStep.observedPromptId = prompt.promptId;
              waitStep.rationale =
                `${waitStep.rationale ?? ""}\nTurn-taking [${gate.source}]: ${gate.rationale}`.trim();
              await this.deps.store.upsertStep(waitStep);
            }
          } else {
            await this.openWaitStep(live);
          }
          return;
        }
        live.replaySpeechReady = true;
        live.accumulatedPromptText = fullText;
      }
    }

    live.waitingForPrompt = false;

    if (live.activeWaitStepId) {
      const waitStep = live.steps.find((s) => s.stepId === live.activeWaitStepId);
      if (waitStep) {
        waitStep.observedPromptId = prompt.promptId;
        waitStep.status = "matched";
        waitStep.endedAt = nowIso();
        await this.deps.store.upsertStep(waitStep);
      }
      live.activeWaitStepId = null;
    }

    if (live.run.mode === "recon" || live.run.phase === "recon") {
      await this.advanceRecon(live, prompt, node);
    } else if (live.run.mode === "replay" && !live.replanMode) {
      await this.advanceReplay(live, prompt, node);
    } else {
      await this.advanceAdaptive(live, prompt, node);
    }
  }

  private peekNextReplayAction(live: LiveRun): StepRecord["action"] | null {
    for (let i = live.replayIndex; i < live.steps.length; i++) {
      const a = live.steps[i]!.action;
      if (a === "wait_for_prompt_end") continue;
      return a;
    }
    return null;
  }

  /**
   * Turn-taking gate before any SPEECH. Uses LLM + heuristics + silence fallback.
   */
  private async ensureReadyToSpeak(
    live: LiveRun,
    promptText: string,
  ): Promise<ReadyToSpeakResult> {
    const norm = normalizePromptText(promptText);
    const silenceMs = Math.max(0, Date.now() - live.lastAudioAtMs);
    // prompt_end already implies ~promptSilenceMs of quiet; credit that floor.
    const creditedSilence = Math.max(
      silenceMs,
      this.deps.timing.promptSilenceMs,
    );
    const alreadySpoke =
      Boolean(live.lastSpokenPromptNorm) &&
      promptsNearDuplicate(live.lastSpokenPromptNorm!, norm);
    return judgeReadyToSpeak(
      {
        promptText,
        recentTranscript: live.recentTranscript,
        silenceMs: creditedSilence,
        silenceThresholdMs: Math.max(1_200, this.deps.timing.promptSilenceMs * 2),
        alreadySpokeForThisPrompt: alreadySpoke,
        awaitingReprompt: live.awaitingReprompt,
      },
      this.deps.bedrockClient ?? null,
      this.deps.bedrockConfig ?? null,
    );
  }

  /**
   * Recon: dial, listen only (no DTMF/say), hang up after first-level prompts
   * including repeats/timeouts have been heard.
   */
  private async advanceRecon(
    live: LiveRun,
    prompt: PromptRecord,
    node: GraphNode,
  ): Promise<void> {
    const fullText = mergePromptTexts(
      live.accumulatedPromptText,
      prompt.text,
    );
    const analysis = analyzeIvrMenuPrompt(fullText);
    const hasAsk =
      analysis.speechPrompt ||
      analysis.speechOptions.length > 0 ||
      analysis.options.length > 0 ||
      /\b(why\s+are\s+you\s+calling|how\s+can\s+i\s+help|in\s+a\s+few\s+words)\b/i.test(
        fullText,
      );

    if (analysis.looksIncomplete && !analysis.timeoutCue) {
      live.accumulatedPromptText = fullText;
      live.waitingForPrompt = true;
      await this.openWaitStep(live);
      return;
    }

    if (hasAsk) {
      const norm = normalizePromptText(fullText);
      if (
        live.reconHeardAsk &&
        live.reconLastAskNorm &&
        promptsNearDuplicate(live.reconLastAskNorm, norm)
      ) {
        // Same first-level menu replayed (repeat/timeout loop) — done listening.
        live.accumulatedPromptText = "";
        await this.hangupAndComplete(
          live,
          "Recon: first-level menu repeated; hang up.",
        );
        return;
      }
      live.reconHeardAsk = true;
      live.reconLastAskNorm = norm;
    }

    if (analysis.timeoutCue && live.reconHeardAsk) {
      live.accumulatedPromptText = "";
      await this.hangupAndComplete(
        live,
        "Recon: heard ask plus timeout/repeat cue; hang up.",
      );
      return;
    }

    // Open-intent re-prompt after silence ("I didn't catch that") = first-level
    // timeout behavior even when TIMEOUT_CUE_RE doesn't match.
    if (live.reconHeardAsk && looksLikeDidntCatchThat(fullText)) {
      live.accumulatedPromptText = "";
      await this.hangupAndComplete(
        live,
        "Recon: heard ask plus didn't-catch re-prompt; hang up.",
      );
      return;
    }

    // Keep listening through preamble and first ask (including post-ask silence
    // until timeout/repeat arrives). Cap via maxRuntimeMs safety timer.
    live.accumulatedPromptText = fullText;
    live.waitingForPrompt = true;
    await this.openWaitStep(live);
    void node;
  }

  private async advanceAdaptive(
    live: LiveRun,
    prompt: PromptRecord,
    node: GraphNode,
  ): Promise<void> {
    if (node.isTerminal || live.depth >= live.run.maxDepth) {
      await this.hangupAndComplete(live, "terminal or max depth");
      return;
    }

    // Merge consecutive silence-split menu slices into one prompt before planning.
    const fullText = mergePromptTexts(
      live.accumulatedPromptText,
      prompt.text,
    );
    const analysis = analyzeIvrMenuPrompt(fullText);
    const tried = this.triedDigitsForMenu(live, fullText);
    const menuAction = decideMenuAction(analysis, "en", tried);

    if (menuAction.kind === "wait" && !shouldAdvanceDespiteWait(analysis)) {
      live.accumulatedPromptText = fullText;
      live.waitingForPrompt = true;
      await this.openWaitStep(live);
      return;
    }

    if (menuAction.kind === "repeat") {
      live.accumulatedPromptText = "";
      await this.sendDigitStepGuarded(
        live,
        menuAction.digit,
        menuAction.rationale,
        node,
        fullText,
      );
      return;
    }

    // Complete language menus: prefer English without guessing mid-list digits.
    if (
      analysis.looksLikeLanguageMenu &&
      analysis.englishDigit &&
      !analysis.speechPrompt
    ) {
      live.accumulatedPromptText = "";
      await this.sendDigitStepGuarded(
        live,
        analysis.englishDigit,
        `Language menu: prefer English (digit ${analysis.englishDigit}).`,
        node,
        fullText,
      );
      return;
    }

    // Parsed branch options (incl. multi-option): prefer untried digits for
    // adaptive branch discovery instead of always asking Bedrock for "1".
    if (menuAction.kind === "choose" && !analysis.speechPrompt) {
      live.accumulatedPromptText = "";
      await this.sendDigitStepGuarded(
        live,
        menuAction.digit,
        menuAction.rationale,
        node,
        fullText,
      );
      return;
    }

    const heardDigits = analysis.options.map((o) => o.digit);
    const allowedDigits =
      heardDigits.length > 0
        ? heardDigits
        : ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "#"];

    const transcriptTexts = [
      ...live.recentTranscript,
      ...live.nodes.map((n) => n.label),
      fullText,
    ];
    const line = inferLineContext(live.run.destinationE164, transcriptTexts);
    // Prefer recon classification when available on the destination tree.
    let companyName = line.companyName;
    let domainHints = [...line.domainHints];
    if (this.deps.store.getDestinationMenuTree) {
      try {
        const tree = await this.deps.store.getDestinationMenuTree(
          live.run.destinationId,
        );
        const c = tree?.ivrClassification;
        if (c?.companyName) companyName = c.companyName;
        if (c?.businessType && c.businessType !== "unknown") {
          if (!domainHints.includes(c.businessType)) {
            domainHints.push(c.businessType);
          }
        }
        if (c?.interactionModel === "open_intent") {
          domainHints.push("open_intent");
        }
      } catch {
        // ignore store miss
      }
    }
    const listedSpeech = analysis.speechOptions.map((o) => o.phrase);
    const triedSay = this.triedSayPhrases(live, fullText);
    const lastSay = this.lastSayPhrase(live);
    const didntCatch = looksLikeDidntCatchThat(fullText);
    const needsSpeechPlan =
      analysis.speechPrompt ||
      listedSpeech.length > 0 ||
      menuAction.kind === "say" ||
      didntCatch ||
      ((live.run.phase === "speech" || live.run.phase === "mixed") &&
        heardDigits.length === 0 &&
        shouldAdvanceDespiteWait(analysis));

    if (needsSpeechPlan) {
      const speechDecision = await this.deps.plannerAI.decide({
        runId: live.run.runId,
        mode: live.replanMode ? "adaptive" : live.run.mode,
        phase: live.run.phase === "dtmf" ? "speech" : live.run.phase,
        promptText: fullText,
        recentTranscript: live.recentTranscript,
        depth: live.depth,
        visitedNodeIds: live.visitedNodeIds,
        allowedDigits: heardDigits,
        maxDepth: live.run.maxDepth,
        destinationE164: live.run.destinationE164,
        companyName,
        domainHints: [
          ...domainHints,
          ...line.suggestedIntents.map((s) => `suggest:${s}`),
        ],
        // Only IVR-listed options are verbatim-required; open intent uses domainHints.
        listedSpeechOptions: listedSpeech,
        triedSayPhrases: triedSay,
        lastSayPhrase: lastSay,
        didntCatchThat: didntCatch,
      });

      if (
        speechDecision.nextSay &&
        !speechDecision.hangup &&
        !speechDecision.terminal
      ) {
        const gate = await this.ensureReadyToSpeak(live, fullText);
        if (gate.ready !== "yes") {
          live.accumulatedPromptText = fullText;
          live.waitingForPrompt = true;
          await this.openWaitStep(live);
          return;
        }
        const phrase = speechDecision.nextSay.trim();
        const key = speechOptionKey(phrase);
        live.accumulatedPromptText = "";
        this.markDigitExplored(live, fullText, key);
        const kindNote = speechDecision.promptKind
          ? ` [${speechDecision.promptKind}]`
          : "";
        await this.sendSayStep(
          live,
          phrase,
          key,
          `LLM speech${kindNote}: ${speechDecision.rationale} | ready[${gate.source}]: ${gate.rationale}`,
          node,
          fullText,
        );
        return;
      }

      if (speechDecision.promptKind === "preamble" || (!speechDecision.nextSay && !speechDecision.nextDigits && !speechDecision.hangup)) {
        live.accumulatedPromptText = fullText;
        live.waitingForPrompt = true;
        await this.openWaitStep(live);
        return;
      }

      if (speechDecision.hangup || speechDecision.terminal) {
        live.accumulatedPromptText = "";
        await this.hangupAndComplete(live, speechDecision.rationale);
        return;
      }

      if (speechDecision.nextDigits && heardDigits.includes(speechDecision.nextDigits)) {
        live.accumulatedPromptText = "";
        await this.sendDigitStepGuarded(
          live,
          speechDecision.nextDigits,
          `LLM speech planner DTMF: ${speechDecision.rationale}`,
          node,
          fullText,
        );
        return;
      }

      // Speech planner returned nothing actionable — keep listening once.
      live.accumulatedPromptText = fullText;
      live.waitingForPrompt = true;
      await this.openWaitStep(live);
      return;
    }

    const decision = await this.deps.plannerAI.decide({
      runId: live.run.runId,
      mode: live.replanMode ? "adaptive" : live.run.mode,
      phase: live.run.phase,
      promptText: fullText,
      recentTranscript: live.recentTranscript,
      depth: live.depth,
      visitedNodeIds: live.visitedNodeIds,
      allowedDigits,
      maxDepth: live.run.maxDepth,
      destinationE164: live.run.destinationE164,
      companyName,
      domainHints,
      triedSayPhrases: triedSay,
      lastSayPhrase: lastSay,
      didntCatchThat: didntCatch,
    });

    if (decision.nextSay && !decision.hangup && !decision.terminal) {
      const gate = await this.ensureReadyToSpeak(live, fullText);
      if (gate.ready !== "yes") {
        live.accumulatedPromptText = fullText;
        live.waitingForPrompt = true;
        await this.openWaitStep(live);
        return;
      }
      const phrase = decision.nextSay.trim();
      const key = speechOptionKey(phrase);
      live.accumulatedPromptText = "";
      this.markDigitExplored(live, fullText, key);
      await this.sendSayStep(
        live,
        phrase,
        key,
        `LLM${decision.promptKind ? ` [${decision.promptKind}]` : ""}: ${decision.rationale} | ready[${gate.source}]: ${gate.rationale}`,
        node,
        fullText,
      );
      return;
    }

    if (decision.hangup || decision.terminal) {
      const speechish =
        live.run.phase === "speech" ||
        live.run.phase === "mixed" ||
        analysis.speechPrompt;
      if (
        speechish &&
        !analysis.timeoutCue &&
        heardDigits.length === 0 &&
        analysis.speechOptions.length === 0
      ) {
        // Planner often hangups on AA-style privacy preambles; keep listening.
        live.accumulatedPromptText = fullText;
        live.waitingForPrompt = true;
        await this.openWaitStep(live);
        return;
      }
      live.accumulatedPromptText = "";
      await this.hangupAndComplete(live, decision.rationale);
      return;
    }

    if (!decision.nextDigits) {
      // Planner declined — if we have heard options, press an untried one;
      // never idle forever on a finished / timeout-cue prompt.
      // Never fall back to digits on a speech prompt.
      if (heardDigits[0] && !analysis.speechPrompt) {
        const fallback = heardDigits.find((d) => !tried.has(d)) ?? heardDigits[0]!;
        live.accumulatedPromptText = "";
        await this.sendDigitStepGuarded(
          live,
          fallback,
          `Planner declined; exploring option ${fallback}.`,
          node,
          fullText,
        );
        return;
      }
      if (shouldAdvanceDespiteWait(analysis) || analysis.timeoutCue) {
        // Speech / mixed crawl: privacy preambles often look "finished" before
        // the real say-menu arrives. Keep listening unless the IVR is timing out.
        const speechish =
          live.run.phase === "speech" ||
          live.run.phase === "mixed" ||
          analysis.speechPrompt;
        if (speechish && !analysis.timeoutCue && heardDigits.length === 0) {
          live.accumulatedPromptText = fullText;
          live.waitingForPrompt = true;
          await this.openWaitStep(live);
          return;
        }
        await this.hangupAndComplete(
          live,
          analysis.speechPrompt
            ? "Finished speech prompt with no phrase; ending run."
            : "Finished prompt with no actionable DTMF; ending run.",
        );
        return;
      }
      live.accumulatedPromptText = fullText;
      live.waitingForPrompt = true;
      await this.openWaitStep(live);
      return;
    }

    // Prefer English if the planner somehow picked another language digit.
    let digit =
      analysis.englishDigit &&
      analysis.looksLikeLanguageMenu &&
      decision.nextDigits !== analysis.englishDigit
        ? analysis.englishDigit
        : decision.nextDigits;

    // Prefer an untried heard digit when the planner re-picks an explored one.
    if (heardDigits.length > 0) {
      if (!heardDigits.includes(digit)) {
        digit =
          heardDigits.find((d) => !tried.has(d)) ?? heardDigits[0]!;
      } else if (tried.has(digit)) {
        const untried = heardDigits.find((d) => !tried.has(d));
        if (untried) digit = untried;
      }
    }

    live.accumulatedPromptText = "";

    const rationale =
      digit !== decision.nextDigits
        ? `Prefer ${digit} over planner pick ${decision.nextDigits}: ${decision.rationale}`
        : decision.rationale;

    await this.sendDigitStepGuarded(live, digit, rationale, node, fullText);
  }

  /**
   * Cap re-pressing the same digit when the IVR replays an identical menu
   * (e.g. language loop after English). Allow one retry, then wait/hang up.
   */
  private lastSayPhrase(live: LiveRun): string | null {
    for (let i = live.steps.length - 1; i >= 0; i--) {
      const s = live.steps[i]!;
      if (s.action === "say" && s.value) {
        return s.value.replace(/^say:/, "");
      }
    }
    return null;
  }

  private triedSayPhrases(live: LiveRun, menuText: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const s of live.steps) {
      if (s.action !== "say" || !s.value) continue;
      const phrase = s.value.replace(/^say:/, "");
      const key = phrase.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(phrase);
    }
    for (const key of this.triedDigitsForMenu(live, menuText)) {
      if (!key.startsWith("say:")) continue;
      const phrase = key.slice(4);
      if (!phrase || seen.has(phrase.toLowerCase())) continue;
      seen.add(phrase.toLowerCase());
      out.push(phrase);
    }
    return out;
  }

  private triedDigitsForMenu(live: LiveRun, menuText: string): Set<string> {
    const menuNorm = normalizePromptText(menuText);
    const direct = live.exploredDigitsByMenu.get(menuNorm);
    if (direct && direct.size > 0) return new Set(direct);
    // Near-duplicate menus share exploration progress.
    for (const [key, digits] of live.exploredDigitsByMenu) {
      if (promptsNearDuplicate(key, menuNorm)) return new Set(digits);
    }
    return new Set();
  }

  private markDigitExplored(
    live: LiveRun,
    menuText: string,
    digit: string,
  ): void {
    const menuNorm = normalizePromptText(menuText);
    let set = live.exploredDigitsByMenu.get(menuNorm);
    if (!set) {
      for (const [key, digits] of live.exploredDigitsByMenu) {
        if (promptsNearDuplicate(key, menuNorm)) {
          set = digits;
          break;
        }
      }
    }
    if (!set) {
      set = new Set();
      live.exploredDigitsByMenu.set(menuNorm, set);
    }
    set.add(digit);
  }

  /** Seed branch-discovery state from a prior destination run's DTMF edges. */
  private async seedExploredDigits(
    destinationId: string,
    baselineRunId: string | null,
  ): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>();
    const runId =
      baselineRunId ??
      (await this.deps.store.getLastRunForDestination(destinationId))?.runId ??
      null;
    if (!runId) return out;
    try {
      const graph = await this.deps.store.getGraph(runId);
      const nodeById = new Map(graph.nodes.map((n) => [n.nodeId, n]));
      for (const edge of graph.edges) {
        if (edge.action !== "DTMF" || !edge.value) continue;
        const from = nodeById.get(edge.fromNodeId);
        const menuText = from?.label ?? "";
        if (!menuText.trim()) continue;
        const key = normalizePromptText(menuText);
        let set = out.get(key);
        if (!set) {
          set = new Set();
          out.set(key, set);
        }
        set.add(edge.value);
      }
    } catch (err) {
      console.error("[orchestrator] seedExploredDigits failed", err);
    }
    return out;
  }

  private async sendDigitStepGuarded(
    live: LiveRun,
    digits: string,
    rationale: string,
    fromNode: GraphNode,
    menuText: string,
  ): Promise<void> {
    const menuNorm = normalizePromptText(menuText);
    const sameMenu =
      live.lastSentDigit === digits &&
      live.lastSentMenuNormalized != null &&
      promptsNearDuplicate(live.lastSentMenuNormalized, menuNorm);

    if (sameMenu) {
      if (live.sameMenuDigitRetries >= MAX_SAME_MENU_DIGIT_RETRIES) {
        // Same digit exhausted — try an untried sibling on this menu before hanging up.
        const analysis = analyzeIvrMenuPrompt(menuText);
        const tried = this.triedDigitsForMenu(live, menuText);
        tried.add(digits);
        const next = analysis.options.find((o) => !tried.has(o.digit));
        if (next) {
          this.markDigitExplored(live, menuText, digits);
          live.sameMenuDigitRetries = 0;
          live.lastSentDigit = next.digit;
          live.lastSentMenuNormalized = menuNorm;
          this.markDigitExplored(live, menuText, next.digit);
          await this.sendDigitStep(
            live,
            next.digit,
            `Branch discovery after repeat: try untried ${next.digit} (${next.label}).`,
            fromNode,
          );
          return;
        }
        await this.hangupAndComplete(
          live,
          `Same menu after digit ${digits} repeated; stopping to avoid loop.`,
        );
        return;
      }
      live.sameMenuDigitRetries += 1;
    } else {
      live.sameMenuDigitRetries = 0;
    }

    live.lastSentDigit = digits;
    live.lastSentMenuNormalized = menuNorm;
    this.markDigitExplored(live, menuText, digits);
    await this.sendDigitStep(live, digits, rationale, fromNode);
  }

  private async advanceReplay(
    live: LiveRun,
    prompt: PromptRecord,
    node: GraphNode,
  ): Promise<void> {
    // Find next pending send_digits (or hangup) in loaded list
    while (live.replayIndex < live.steps.length) {
      const step = live.steps[live.replayIndex]!;
      if (step.action === "wait_for_prompt_end") {
        // Match expected hint against observed. Path drift fallback: if the
        // next planned digit is present in the heard menu, continue by order.
        let cosine: number | null = null;
        if (step.expectedPromptHint) {
          const [a, b] = await this.deps.embeddings.embed([
            step.expectedPromptHint,
            prompt.text,
          ]);
          if (a && b) cosine = this.deps.embeddings.cosineSimilarity(a, b);
        }
        let result = matchExpectedPrompt({
          expectedHint: step.expectedPromptHint,
          observedText: prompt.text,
          cosineSimilarity: cosine,
        });
        // Ready-to-speak already approved this prompt for an upcoming say —
        // do not replan on hint mismatch (privacy hint vs open-intent ask).
        if (result === "mismatch" && live.replaySpeechReady) {
          const nextIsSay = live.steps
            .slice(live.replayIndex + 1)
            .find(
              (s) =>
                s.action === "say" ||
                s.action === "send_digits" ||
                s.action === "hangup",
            )?.action === "say";
          if (nextIsSay) {
            result = "matched";
            step.rationale =
              `${step.rationale ?? ""}\nReady-to-speak passed; accepting prompt for planned say despite hint drift.`.trim();
            live.replaySpeechReady = false;
          }
        }
        if (result === "mismatch") {
          const nextDigit = live.steps
            .slice(live.replayIndex + 1)
            .find((s) => s.action === "send_digits")?.value;
          const heard = analyzeIvrMenuPrompt(prompt.text).options.map(
            (o) => o.digit,
          );
          if (nextDigit && heard.includes(nextDigit)) {
            result = "matched";
            step.rationale =
              `${step.rationale ?? ""}\nPath drift: menu text differed but digit ${nextDigit} present — continuing by digit order.`.trim();
          }
        }
        step.observedPromptId = prompt.promptId;
        step.status = result;
        step.endedAt = nowIso();
        await this.deps.store.upsertStep(step);
        live.replayIndex++;
        if (result === "mismatch") {
          live.replanMode = true;
          await this.deps.store.updateRun(live.run.runId, {
            tags: [...new Set([...live.run.tags, "replay_with_replan" as const])],
          });
          live.run.tags = [
            ...new Set([...live.run.tags, "replay_with_replan" as const]),
          ];
          await this.advanceAdaptive(live, prompt, node);
          return;
        }
        continue;
      }

      if (step.action === "send_digits" && step.value) {
        step.status = "active";
        step.startedAt = nowIso();
        await this.deps.store.upsertStep(step);
        await this.publishCommand(live.run.runId, "send_digits", {
          digits: step.value,
          stepId: step.stepId,
          gapAfterMs: this.deps.timing.toneGapAfterMs,
        });
        const fromNodeId = live.lastNodeId;
        live.replayIndex++;
        live.depth += 1;
        live.waitingForPrompt = true;
        live.lastNodeId = fromNodeId;
        (live as LiveRun & { pendingDigit?: string; pendingAction?: "DTMF" | "SPEECH" }).pendingDigit =
          step.value;
        (live as LiveRun & { pendingAction?: "DTMF" | "SPEECH" }).pendingAction =
          "DTMF";
        await this.openWaitStep(live);
        await this.deps.desktop.sendDigits(
          live.run.runId,
          step.value,
          step.stepId,
          this.deps.timing.toneGapAfterMs,
        );
        step.status = "matched";
        step.endedAt = nowIso();
        await this.deps.store.upsertStep(step);
        return;
      }

      if (step.action === "say" && step.value) {
        const promptForGate =
          live.accumulatedPromptText ||
          live.nodes[live.nodes.length - 1]?.label ||
          "";
        const key = step.value.startsWith("say:")
          ? step.value
          : `say:${step.value}`;
        const phrase = step.value.replace(/^say:/, "");
        const silence = isSilenceProbe(phrase);

        if (!silence) {
          const gate = await this.ensureReadyToSpeak(live, promptForGate);
          if (gate.ready !== "yes") {
            live.waitingForPrompt = true;
            live.accumulatedPromptText = promptForGate;
            step.rationale =
              `${step.rationale ?? ""}\nDeferred speak [${gate.source}]: ${gate.rationale}`.trim();
            await this.deps.store.upsertStep(step);
            await this.openWaitStep(live);
            return;
          }
          step.status = "active";
          step.startedAt = nowIso();
          step.rationale =
            `${step.rationale ?? ""}\nSpeak at ${step.startedAt} after ready[${gate.source}]: ${gate.rationale}`.trim();
        } else {
          step.status = "active";
          step.startedAt = nowIso();
          step.rationale =
            `${step.rationale ?? ""}\nSilence probe at ${step.startedAt}: wait without speaking.`.trim();
        }
        await this.deps.store.upsertStep(step);
        await this.publishCommand(live.run.runId, "say", {
          text: phrase,
          stepId: step.stepId,
          gapAfterMs: this.deps.timing.toneGapAfterMs,
        });
        const fromNodeId = live.lastNodeId;
        live.replayIndex++;
        live.depth += 1;
        live.waitingForPrompt = true;
        live.lastNodeId = fromNodeId;
        live.lastSpokenPromptNorm = normalizePromptText(promptForGate);
        live.awaitingReprompt = true;
        live.accumulatedPromptText = "";
        (live as LiveRun & { pendingDigit?: string; pendingAction?: "DTMF" | "SPEECH" }).pendingDigit =
          key;
        (live as LiveRun & { pendingAction?: "DTMF" | "SPEECH" }).pendingAction =
          "SPEECH";
        await this.openWaitStep(live);
        if (silence) {
          await new Promise((r) =>
            setTimeout(r, Math.max(2_000, this.deps.timing.promptSilenceMs * 2)),
          );
        } else {
          // acxd-direct only releases magellanPendingSay inside speak() — call only when ready.
          await this.deps.desktop.speak(
            live.run.runId,
            phrase,
            step.stepId,
            this.deps.timing.toneGapAfterMs,
          );
        }
        step.status = "matched";
        step.endedAt = nowIso();
        await this.deps.store.upsertStep(step);
        return;
      }

      if (step.action === "hangup") {
        step.status = "matched";
        step.endedAt = nowIso();
        await this.deps.store.upsertStep(step);
        await this.hangupAndComplete(live, "replay hangup");
        return;
      }

      live.replayIndex++;
    }

    // Exhausted replay list
    await this.hangupAndComplete(live, "replay complete");
  }

  private async sendSayStep(
    live: LiveRun,
    phrase: string,
    key: string,
    rationale: string,
    fromNode: GraphNode,
    promptTextForFingerprint = "",
  ): Promise<void> {
    const startedAt = nowIso();
    const step: StepRecord = {
      stepId: newId(),
      stepListId: live.stepListId,
      index: live.steps.length,
      action: "say",
      value: phrase,
      expectedPromptHint: null,
      observedPromptId: null,
      status: "active",
      startedAt,
      endedAt: null,
      rationale: `${rationale} | speakAt=${startedAt}`,
    };
    live.steps.push(step);
    await this.deps.store.upsertStep(step);
    await this.deps.store.updateRun(live.run.runId, {
      currentStepIndex: step.index,
      phase: live.run.phase === "dtmf" ? "mixed" : live.run.phase,
    });
    live.run.phase = live.run.phase === "dtmf" ? "mixed" : live.run.phase;

    await this.publishCommand(live.run.runId, "say", {
      text: phrase,
      stepId: step.stepId,
      gapAfterMs: this.deps.timing.toneGapAfterMs,
    });

    // Arm wait before speak so a fast sim/next prompt_end is not dropped.
    const pending = live as LiveRun & {
      pendingDigit?: string;
      pendingFrom?: string;
      pendingAction?: "DTMF" | "SPEECH";
    };
    pending.pendingDigit = key;
    pending.pendingAction = "SPEECH";
    pending.pendingFrom = fromNode.nodeId;
    live.depth += 1;
    live.waitingForPrompt = true;
    live.lastSpokenPromptNorm = normalizePromptText(
      promptTextForFingerprint || phrase,
    );
    live.awaitingReprompt = true;
    await this.openWaitStep(live);

    try {
      if (live.abortRequested) {
        throw new Error("abort requested before say");
      }
      if (isSilenceProbe(phrase)) {
        step.rationale = `${step.rationale}\nSilence probe: wait without speaking.`;
        await this.deps.store.upsertStep(step);
        await new Promise((r) =>
          setTimeout(r, Math.max(2_000, this.deps.timing.promptSilenceMs * 2)),
        );
      } else {
        // Gate already passed: acxd-direct releases magellanPendingSay here only.
        await this.deps.desktop.speak(
          live.run.runId,
          phrase,
          step.stepId,
          this.deps.timing.toneGapAfterMs,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      step.status = "failed";
      step.endedAt = nowIso();
      step.rationale = `${step.rationale}\nSpeak failed: ${message}`;
      await this.deps.store.upsertStep(step);
      console.error(
        `[orchestrator] say="${phrase}" failed for run=${live.run.runId}:`,
        message,
      );
      return;
    }
    step.status = "matched";
    step.endedAt = nowIso();
    await this.deps.store.upsertStep(step);
  }

  private async sendDigitStep(
    live: LiveRun,
    digits: string,
    rationale: string,
    fromNode: GraphNode,
  ): Promise<void> {
    const step: StepRecord = {
      stepId: newId(),
      stepListId: live.stepListId,
      index: live.steps.length,
      action: "send_digits",
      value: digits,
      expectedPromptHint: null,
      observedPromptId: null,
      status: "active",
      startedAt: nowIso(),
      endedAt: null,
      rationale,
    };
    live.steps.push(step);
    await this.deps.store.upsertStep(step);
    await this.deps.store.updateRun(live.run.runId, {
      currentStepIndex: step.index,
    });

    await this.publishCommand(live.run.runId, "send_digits", {
      digits,
      stepId: step.stepId,
      gapAfterMs: this.deps.timing.toneGapAfterMs,
    });

    // Arm wait before sendDigits so a fast next prompt_end is not dropped.
    (live as LiveRun & { pendingDigit?: string; pendingFrom?: string; pendingAction?: "DTMF" | "SPEECH" }).pendingDigit =
      digits;
    (live as LiveRun & { pendingFrom?: string }).pendingFrom = fromNode.nodeId;
    (live as LiveRun & { pendingAction?: "DTMF" | "SPEECH" }).pendingAction = "DTMF";
    live.depth += 1;
    live.waitingForPrompt = true;
    await this.openWaitStep(live);

    try {
      if (live.abortRequested) {
        throw new Error("abort requested before send_digits");
      }
      await this.deps.desktop.sendDigits(
        live.run.runId,
        digits,
        step.stepId,
        this.deps.timing.toneGapAfterMs,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      step.status = "failed";
      step.endedAt = nowIso();
      step.rationale = `${rationale}\nDigit send failed: ${message}`;
      await this.deps.store.upsertStep(step);
      console.error(
        `[orchestrator] send_digits=${digits} failed for run=${live.run.runId}:`,
        message,
      );
      return;
    }
    step.status = "matched";
    step.endedAt = nowIso();
    await this.deps.store.upsertStep(step);
  }

  private async openWaitStep(live: LiveRun): Promise<void> {
    // In replay, wait steps may already exist; for adaptive we append.
    if (live.run.mode === "replay" && !live.replanMode) {
      const next = live.steps[live.replayIndex];
      if (next?.action === "wait_for_prompt_end") {
        next.status = "active";
        next.startedAt = nowIso();
        await this.deps.store.upsertStep(next);
        live.activeWaitStepId = next.stepId;
        live.waitingForPrompt = true;
        await this.publishCommand(live.run.runId, "wait_for_prompt_end", {
          timeoutMs: this.deps.timing.promptEndTimeoutMs,
          silenceMs: this.deps.timing.promptSilenceMs,
          minMs: this.deps.timing.promptMinMs,
          stepId: next.stepId,
        });
        return;
      }
    }

    const step: StepRecord = {
      stepId: newId(),
      stepListId: live.stepListId,
      index: live.steps.length,
      action: "wait_for_prompt_end",
      value: null,
      expectedPromptHint: null,
      observedPromptId: null,
      status: "active",
      startedAt: nowIso(),
      endedAt: null,
      rationale: null,
    };
    live.steps.push(step);
    live.activeWaitStepId = step.stepId;
    live.waitingForPrompt = true;
    await this.deps.store.upsertStep(step);
    await this.publishCommand(live.run.runId, "wait_for_prompt_end", {
      timeoutMs: this.deps.timing.promptEndTimeoutMs,
      silenceMs: this.deps.timing.promptSilenceMs,
      minMs: this.deps.timing.promptMinMs,
      stepId: step.stepId,
    });
  }

  private async persistPrompt(
    live: LiveRun,
    payload: PromptEndPayload,
  ): Promise<PromptRecord> {
    const prompt: PromptRecord = {
      promptId: payload.promptId,
      runId: live.run.runId,
      nodeId: null,
      text: payload.text,
      normalizedText: normalizePromptText(payload.text),
      promptType: /goodbye|terminal/i.test(payload.text) ? "terminal" : "dtmf",
      startMs: payload.startMs,
      endMs: payload.endMs,
      embeddingRef: null,
    };
    await this.deps.store.upsertPrompt(prompt);
    return prompt;
  }

  private async upsertNode(
    live: LiveRun,
    prompt: PromptRecord,
  ): Promise<{ node: GraphNode; mergedExisting: boolean }> {
    const pending = live as LiveRun & {
      pendingDigit?: string;
      pendingFrom?: string;
    };

    // Collapse growing/truncated ASR into the open node at this depth when no
    // digit has been sent yet (same menu instance, not a post-digit replay).
    const prior =
      !pending.pendingDigit
        ? [...live.nodes]
            .reverse()
            .find(
              (n) =>
                n.depth === live.depth &&
                promptsNearDuplicate(n.label, prompt.text),
            )
        : undefined;

    const analysis = analyzeIvrMenuPrompt(prompt.text);
    const promptType =
      prompt.promptType === "terminal"
        ? prompt.promptType
        : analysis.speechPrompt && analysis.options.length > 0
          ? "mixed"
          : analysis.speechPrompt
            ? "speech"
            : analysis.options.length > 0
              ? "dtmf"
              : prompt.promptType;
    prompt.promptType = promptType;

    const heardOptions = optionsFromAnalysis(
      analysis.options,
      this.triedDigitsForMenu(live, prompt.text),
      [],
      analysis.speechOptions,
    );

    if (prior) {
      prior.label = preferRicherPromptText(prior.label, prompt.text);
      prior.promptId = prompt.promptId;
      prior.promptType = prompt.promptType;
      prior.isTerminal =
        prompt.promptType === "terminal" || /\bgoodbye\b/i.test(prior.label);
      prior.options = mergeNodeOptions(prior.options, heardOptions);
      prior.repeatDigit = analysis.repeatDigit;
      prior.timeoutCue = analysis.timeoutCue;
      prompt.nodeId = prior.nodeId;
      await this.deps.store.upsertPrompt(prompt);
      await this.deps.store.upsertNode(prior);
      live.lastNodeId = prior.nodeId;
      return { node: prior, mergedExisting: true };
    }

    const node: GraphNode = {
      nodeId: newId(),
      runId: live.run.runId,
      promptId: prompt.promptId,
      label: prompt.text,
      promptType: prompt.promptType,
      depth: live.depth,
      isTerminal:
        prompt.promptType === "terminal" ||
        /\bgoodbye\b/i.test(prompt.text),
      options: heardOptions,
      repeatDigit: analysis.repeatDigit,
      timeoutCue: analysis.timeoutCue,
    };
    prompt.nodeId = node.nodeId;
    live.nodes.push(node);
    await this.deps.store.upsertPrompt(prompt);
    await this.deps.store.upsertNode(node);

    const pendingExt = pending as typeof pending & {
      pendingAction?: "DTMF" | "SPEECH";
    };
    const edgeAction =
      pendingExt.pendingAction ??
      (pending.pendingDigit?.startsWith("say:") ? "SPEECH" : "DTMF");
    const edgeValue =
      edgeAction === "SPEECH"
        ? (pending.pendingDigit ?? "").replace(/^say:/, "")
        : (pending.pendingDigit ?? "");

    if (pending.pendingDigit && pending.pendingFrom) {
      const edge: GraphEdge = {
        edgeId: newId(),
        runId: live.run.runId,
        fromNodeId: pending.pendingFrom,
        toNodeId: node.nodeId,
        action: edgeAction,
        value: edgeValue,
      };
      await this.deps.store.upsertEdge(edge);
      await this.linkParentOption(
        live,
        pending.pendingFrom,
        pending.pendingDigit,
        node.nodeId,
      );
      delete pending.pendingDigit;
      delete pending.pendingFrom;
      delete pendingExt.pendingAction;
    } else if (pending.pendingDigit && live.lastNodeId) {
      const edge: GraphEdge = {
        edgeId: newId(),
        runId: live.run.runId,
        fromNodeId: live.lastNodeId,
        toNodeId: node.nodeId,
        action: edgeAction,
        value: edgeValue,
      };
      await this.deps.store.upsertEdge(edge);
      await this.linkParentOption(
        live,
        live.lastNodeId,
        pending.pendingDigit,
        node.nodeId,
      );
      delete pending.pendingDigit;
      delete pendingExt.pendingAction;
    }

    return { node, mergedExisting: false };
  }

  private async linkParentOption(
    live: LiveRun,
    fromNodeId: string,
    digit: string,
    childNodeId: string,
  ): Promise<void> {
    const parent = live.nodes.find((n) => n.nodeId === fromNodeId);
    if (!parent) return;
    Object.assign(parent, markOptionExplored(parent, digit, childNodeId));
    await this.deps.store.upsertNode(parent);
  }

  private async hangupAndComplete(live: LiveRun, reason: string): Promise<void> {
    if (live.abortRequested) return;
    live.abortRequested = true;
    await this.publishCommand(live.run.runId, "hangup", { reason });
    try {
      await this.deps.desktop.hangup(live.run.runId, reason);
    } catch (err) {
      console.error("[orchestrator] hangupAndComplete hangup failed", err);
    }
    await this.finishRun(live, "completed");
  }

  private async finishRun(
    live: LiveRun,
    status: RunRecord["status"],
    error?: string,
  ): Promise<void> {
    const runId = live.run.runId;
    const graph = await this.deps.store.getGraph(runId);
    const mermaid = graphToMermaid(graph.nodes, graph.edges);
    const svg = graphToSvg(graph.nodes, graph.edges);
    await this.deps.store.writeArtifact(
      runId,
      live.run.destinationId,
      "flow.mmd",
      mermaid,
    );
    await this.deps.store.writeArtifact(
      runId,
      live.run.destinationId,
      "flow.svg",
      svg,
    );

    // Persist / merge destination menu tree (all heard options across runs).
    let mergedTree =
      this.deps.store.getDestinationMenuTree &&
      this.deps.store.saveDestinationMenuTree
        ? await this.deps.store.getDestinationMenuTree(live.run.destinationId)
        : null;
    if (this.deps.store.getDestinationMenuTree && this.deps.store.saveDestinationMenuTree) {
      try {
        const prior = mergedTree;
        mergedTree = mergeIntoDestinationTree(
          prior,
          live.run.destinationId,
          runId,
          graph.nodes,
          graph.edges,
        );
        await this.deps.store.saveDestinationMenuTree(mergedTree);
        await this.deps.store.writeArtifact(
          runId,
          live.run.destinationId,
          "menu-tree.json",
          JSON.stringify(mergedTree, null, 2),
        );
      } catch (err) {
        console.error("[orchestrator] destination menu tree merge failed", err);
      }
    }

    // Recon → classify IVR + build testing plan on the destination tree/run.
    if (
      (status === "completed" || status === "failed") &&
      (live.run.mode === "recon" || live.run.phase === "recon")
    ) {
      try {
        const prompts = await this.deps.store.listPromptsForRun(runId);
        const { classification, testingPlan } = await classifyIvrAndBuildPlan({
          destinationE164: live.run.destinationE164,
          destinationId: live.run.destinationId,
          basedOnRunId: runId,
          prompts,
          nodes: graph.nodes,
          edges: graph.edges,
          client: this.deps.bedrockClient ?? null,
          config: this.deps.bedrockConfig ?? null,
        });
        await this.deps.store.updateRun(runId, {
          ivrClassification: classification,
          testingPlanId: testingPlan.planId,
        });
        if (
          this.deps.store.saveDestinationMenuTree &&
          (mergedTree || this.deps.store.getDestinationMenuTree)
        ) {
          const tree =
            mergedTree ??
            (await this.deps.store.getDestinationMenuTree!(
              live.run.destinationId,
            ));
          if (tree) {
            const next = {
              ...tree,
              ivrClassification: classification,
              testingPlan,
              updatedAt: nowIso(),
            };
            await this.deps.store.saveDestinationMenuTree(next);
            await this.deps.store.writeArtifact(
              runId,
              live.run.destinationId,
              "testing-plan.json",
              JSON.stringify(testingPlan, null, 2),
            );
            await this.deps.store.writeArtifact(
              runId,
              live.run.destinationId,
              "ivr-classification.json",
              JSON.stringify(classification, null, 2),
            );
          }
        }
        if (
          live.autoExploreAfterRecon &&
          this.onReconComplete &&
          testingPlan.items.length > 0
        ) {
          try {
            await this.onReconComplete({
              runId,
              destinationId: live.run.destinationId,
            });
          } catch (err) {
            console.error(
              "[orchestrator] speech-discovery explore-all failed",
              err,
            );
          }
        }
      } catch (err) {
        console.error("[orchestrator] recon classify/plan failed", err);
      }
    } else if (
      (status === "completed" || status === "failed" || status === "cancelled") &&
      this.deps.store.getDestinationMenuTree &&
      this.deps.store.saveDestinationMenuTree
    ) {
      // Crawl/adaptive: refresh testing plan statuses from this call.
      try {
        const tree =
          mergedTree ??
          (await this.deps.store.getDestinationMenuTree(
            live.run.destinationId,
          ));
        if (tree?.testingPlan) {
          const crawlPrompts = await this.deps.store.listPromptsForRun(runId);
          const updatedPlan = updateTestingPlanAfterRun({
            plan: tree.testingPlan,
            steps: live.steps,
            nodes: graph.nodes.length ? graph.nodes : tree.nodes,
            edges: graph.edges.length ? graph.edges : tree.edges,
            runStatus: status,
            promptTexts: crawlPrompts.map((p) => p.text).filter(Boolean),
          });
          await this.deps.store.saveDestinationMenuTree({
            ...tree,
            testingPlan: updatedPlan,
            updatedAt: nowIso(),
          });
          await this.deps.store.writeArtifact(
            runId,
            live.run.destinationId,
            "testing-plan.json",
            JSON.stringify(updatedPlan, null, 2),
          );
        }
      } catch (err) {
        console.error("[orchestrator] testing plan update failed", err);
      }
    }

    if (live.run.baselineRunId) {
      await diffAgainstBaseline({
        store: this.deps.store,
        runId,
        baselineRunId: live.run.baselineRunId,
        embeddings: this.deps.embeddings,
        judge: this.deps.judge,
      });
    }

    await this.deps.store.updateRun(runId, {
      status,
      endedAt: nowIso(),
      error: error ?? null,
    });
    this.lives.delete(runId);

    // Mark the exploration plan that queued this run as consumed.
    try {
      const finished = await this.deps.store.getRun(runId);
      if (finished) await consumePlanForFinishedRun(this.deps.store, finished);
    } catch (err) {
      console.error("[orchestrator] consume plan failed", err);
    }

    // Advance an active crawl queue (one call at a time) when this run ends.
    if (status === "completed" || status === "failed" || status === "cancelled") {
      void this.advanceCrawlAfterRun(live.run.destinationId, runId, status);
      void discardOpenPlansIfComplete(
        this.deps.store,
        live.run.destinationId,
      ).catch((err) =>
        console.error("[orchestrator] discard-open-plans failed", err),
      );
      void mergeRunIntoDestinationKnowledge(this.deps.store, runId).catch(
        (err) =>
          console.error("[orchestrator] destination knowledge merge failed", err),
      );
    }
  }

  /**
   * Optional hook set by the API layer to start the next crawl replay without
   * circular imports. When unset, crawl jobs stay parked until manually queued.
   */
  onCrawlAdvance:
    | ((job: {
        crawlId: string;
        destinationId: string;
        basedOnRunId: string;
        targetIndex: number;
      }) => Promise<void>)
    | null = null;

  private async advanceCrawlAfterRun(
    destinationId: string,
    finishedRunId: string,
    status: RunRecord["status"],
  ): Promise<void> {
    if (!this.deps.store.getActiveCrawlForDestination || !this.deps.store.saveCrawlJob) {
      return;
    }
    const job = await this.deps.store.getActiveCrawlForDestination(destinationId);
    if (!job || job.activeRunId !== finishedRunId) return;

    if (status === "cancelled") {
      job.status = "aborted";
      job.activeRunId = null;
      job.updatedAt = nowIso();
      await this.deps.store.saveCrawlJob(job);
      return;
    }

    job.nextIndex += 1;
    if (job.nextIndex >= job.targets.length) {
      job.status = "completed";
      job.activeRunId = null;
      job.updatedAt = nowIso();
      await this.deps.store.saveCrawlJob(job);
      return;
    }

    job.activeRunId = null;
    job.updatedAt = nowIso();
    await this.deps.store.saveCrawlJob(job);
    if (this.onCrawlAdvance) {
      try {
        await this.onCrawlAdvance({
          crawlId: job.crawlId,
          destinationId,
          basedOnRunId: finishedRunId,
          targetIndex: job.nextIndex,
        });
      } catch (err) {
        console.error("[orchestrator] crawl advance failed", err);
      }
    }
  }

  private async failIfStillRunning(runId: string, reason: string): Promise<void> {
    const live = this.lives.get(runId);
    if (!live) return;
    // Avoid racing a hangup already in finishRun (e.g. recon classify still running).
    if (live.abortRequested) return;
    live.abortRequested = true;
    await this.publishCommand(runId, "hangup", { reason });
    try {
      await this.deps.desktop.hangup(runId, reason);
    } catch {
      // ignore
    }
    await this.finishRun(live, "failed", reason);
  }

  private async publishCommand(
    runId: string,
    name: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.deps.queue.publish(
      makeEnvelope({
        runId,
        sessionId: this.deps.desktop.sessionId,
        direction: "command",
        name,
        payload,
      }),
    );
  }

  private requireLive(runId: string): LiveRun {
    const live = this.lives.get(runId);
    if (!live) throw new Error(`No active run: ${runId}`);
    return live;
  }
}
