import type {
  FrontierTarget,
  GraphEdge,
  GraphNode,
  PathStep,
  StepRecord,
  TestingPlan,
  TestingPlanItem,
} from "@magellan/core";
import { nowIso } from "@magellan/core";
import { analyzeIvrMenuPrompt } from "../planner/menu-prompt.js";
import { computeFrontier } from "./menu-tree.js";

/** Convert pending testing-plan items into crawl frontier targets. */
export function testingPlanToFrontierTargets(
  plan: TestingPlan,
): FrontierTarget[] {
  return [...plan.items]
    .filter((i) => i.status === "pending" || i.status === "in_progress")
    .sort((a, b) => a.priority - b.priority)
    .map((item) => {
      const steps =
        item.pathSteps && item.pathSteps.length > 0
          ? item.pathSteps
          : [{ action: item.action, value: item.value }];
      const pathDigits = steps.map((s) =>
        s.action === "SPEECH" ? `say:${s.value.toLowerCase()}` : s.value,
      );
      const leaf = steps[steps.length - 1]!;
      const digit =
        leaf.action === "SPEECH"
          ? `say:${leaf.value.toLowerCase()}`
          : leaf.value;
      return {
        fromNodeId: `plan:${item.itemId}`,
        digit,
        optionLabel: item.value,
        optionType: (item.action === "SPEECH" ? "speech" : "dtmf") as
          | "speech"
          | "dtmf",
        phrase: item.action === "SPEECH" ? item.value : null,
        pathToMenu: pathDigits.slice(0, -1),
        pathDigits,
        pathSteps: steps,
        menuHint: item.rationale,
      };
    });
}

/**
 * Prefer testing-plan pending items, then append frontier targets not already
 * covered (same action+value). Keeps crawl queue compatible with Explore all.
 */
export function mergeTestingPlanWithFrontier(
  plan: TestingPlan | null | undefined,
  nodes: GraphNode[],
  edges: GraphEdge[],
): FrontierTarget[] {
  const frontier = computeFrontier(nodes, edges);
  if (!plan?.items.length) return frontier;

  const fromPlan = testingPlanToFrontierTargets(plan);
  const covered = new Set(
    fromPlan.map((t) => `${t.optionType ?? "dtmf"}:${t.digit.toLowerCase()}`),
  );
  const extra = frontier.filter((t) => {
    const key = `${t.optionType ?? "dtmf"}:${t.digit.toLowerCase()}`;
    return !covered.has(key);
  });
  return [...fromPlan, ...extra];
}

/** Mark the crawl target that is about to run as in_progress. */
export function markTestingPlanItemInProgress(
  plan: TestingPlan,
  target: FrontierTarget,
): TestingPlan {
  const items = plan.items.map((item) => {
    if (!matchesTarget(item, target)) return item;
    if (item.status !== "pending" && item.status !== "in_progress") return item;
    return { ...item, status: "in_progress" as const };
  });
  return { ...plan, items, updatedAt: nowIso() };
}

/**
 * Heuristic follow-ups from a newly heard prompt (e.g. "say your flight number").
 * Phrases are natural caller replies Magellan can speak on the next crawl.
 */
export function discoverFollowUpIntents(
  promptTexts: string[],
  parentPath?: PathStep[],
): Array<{
  action: "SPEECH";
  value: string;
  rationale: string;
  pathSteps: PathStep[];
}> {
  const out: Array<{
    action: "SPEECH";
    value: string;
    rationale: string;
    pathSteps: PathStep[];
  }> = [];
  const seen = new Set<string>();

  const push = (value: string, rationale: string) => {
    const v = value.trim();
    if (!v) return;
    const key = v.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const leaf: PathStep = { action: "SPEECH", value: v };
    out.push({
      action: "SPEECH",
      value: v,
      rationale,
      pathSteps: [...(parentPath ?? []), leaf],
    });
  };

  for (const text of promptTexts) {
    if (!text?.trim()) continue;

    // Listed speech options on the new prompt.
    for (const o of analyzeIvrMenuPrompt(text).speechOptions) {
      push(o.phrase, `Follow-up listed option from branch prompt: "${o.phrase}".`);
    }

    // Slot-fill style asks → sample natural replies.
    if (/\b(?:say|speak|enter|provide|tell\s+me)\b[\s\S]{0,40}\bflight\s+number\b/i.test(text)) {
      push(
        "one two three",
        "Follow-up: IVR asked for a flight number after this branch.",
      );
    }
    if (
      /\b(?:say|speak|enter|provide|tell\s+me)\b[\s\S]{0,48}\b(record\s+locator|confirmation(?:\s+code|\s+number)?|booking\s+code|pnr)\b/i.test(
        text,
      )
    ) {
      push(
        "ABC one two three",
        "Follow-up: IVR asked for a confirmation / record locator.",
      );
    }
    if (
      /\b(?:say|speak|enter|provide|tell\s+me)\b[\s\S]{0,40}\b(frequent\s+flyer|aadvantage|loyalty|member(?:ship)?\s+number)\b/i.test(
        text,
      )
    ) {
      push(
        "one two three four five six",
        "Follow-up: IVR asked for a loyalty / frequent-flyer number.",
      );
    }
    if (
      /\b(?:say|speak|enter|provide|tell\s+me)\b[\s\S]{0,40}\b(phone\s+number|callback\s+number|mobile\s+number)\b/i.test(
        text,
      )
    ) {
      push(
        "five five five one two one two",
        "Follow-up: IVR asked for a phone number.",
      );
    }
    if (
      /\b(?:say|speak|enter|provide|spell|tell\s+me)\b[\s\S]{0,40}\b(last\s+name|first\s+name|passenger\s+name|full\s+name)\b/i.test(
        text,
      )
    ) {
      push("Smith", "Follow-up: IVR asked for a passenger name.");
    }
    if (
      /\b(?:say|speak|enter|provide|tell\s+me)\b[\s\S]{0,40}\b(departure\s+city|arrival\s+city|destination|origin)\b/i.test(
        text,
      )
    ) {
      push("Dallas", "Follow-up: IVR asked for a city / airport.");
    }
    if (
      /\b(?:say|speak|enter|provide|tell\s+me)\b[\s\S]{0,40}\b(date|travel\s+date|departure\s+date)\b/i.test(
        text,
      )
    ) {
      push(
        "next Monday",
        "Follow-up: IVR asked for a travel date.",
      );
    }
  }

  return out;
}

/**
 * After a crawl/adaptive call, update plan statuses from steps + new frontier.
 * Succeeded: we executed the item's action. Dead end: executed but no new
 * untried children and hangup. Failed: run failed. Reprioritize remaining.
 * Also grows the plan with frontier discoveries and follow-up slot prompts.
 */
export function updateTestingPlanAfterRun(input: {
  plan: TestingPlan;
  steps: StepRecord[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  runStatus: "completed" | "failed" | "cancelled";
  /** Newly heard prompt texts this call (for follow-up intent growth). */
  promptTexts?: string[];
}): TestingPlan {
  const { plan, steps, nodes, edges, runStatus } = input;
  const said = steps
    .filter((s) => s.action === "say" && s.value)
    .map((s) => s.value!.trim().toLowerCase());
  const pressed = steps
    .filter((s) => s.action === "send_digits" && s.value)
    .map((s) => s.value!.trim());

  const frontier = computeFrontier(nodes, edges);
  const frontierKeys = new Set(
    frontier.map((t) => t.digit.toLowerCase()),
  );

  let lastSucceededPath: PathStep[] | undefined;

  const items: TestingPlanItem[] = plan.items.map((item) => {
    const valueKey =
      item.action === "SPEECH"
        ? `say:${item.value.toLowerCase()}`
        : item.value;
    const executed =
      item.action === "SPEECH"
        ? said.includes(item.value.toLowerCase())
        : pressed.includes(item.value);

    if (!executed) {
      // Newly discovered frontier options stay pending; bump priority lower.
      if (
        item.status === "pending" &&
        frontierKeys.has(valueKey.toLowerCase())
      ) {
        return item;
      }
      return item;
    }

    if (runStatus === "failed") {
      return {
        ...item,
        status: "failed" as const,
        notes: item.notes ?? "Run failed while trying this branch.",
      };
    }
    if (runStatus === "cancelled") {
      return {
        ...item,
        status: "skipped" as const,
        notes: item.notes ?? "Run cancelled.",
      };
    }

    // Succeeded if we left the root / took an edge; dead_end if hangup soon after.
    const hangup = steps.some((s) => s.action === "hangup");
    const progressed = steps.some(
      (s) =>
        (s.action === "say" || s.action === "send_digits") &&
        s.status === "matched",
    );
    const stillOnFrontier = frontierKeys.has(valueKey.toLowerCase());
    if (hangup && !progressed) {
      return {
        ...item,
        status: "dead_end" as const,
        notes: item.notes ?? "No progress after trying this branch.",
      };
    }
    if (stillOnFrontier && hangup) {
      return {
        ...item,
        status: "dead_end" as const,
        notes: item.notes ?? "Tried; still unexpanded / dead end.",
      };
    }
    lastSucceededPath =
      item.pathSteps && item.pathSteps.length > 0
        ? item.pathSteps
        : [{ action: item.action, value: item.value }];
    return {
      ...item,
      status: "succeeded" as const,
      notes: item.notes ?? "Executed on crawl call.",
    };
  });

  // Append newly discovered frontier leaves not already in the plan.
  const existing = new Set(
    items.map((i) =>
      i.action === "SPEECH"
        ? `say:${i.value.toLowerCase()}`
        : i.value.toLowerCase(),
    ),
  );
  for (const t of frontier) {
    const key = t.digit.toLowerCase();
    if (existing.has(key)) continue;
    existing.add(key);
    const action = t.optionType === "speech" ? "SPEECH" : "DTMF";
    const value =
      action === "SPEECH"
        ? (t.phrase ?? t.digit.replace(/^say:/, ""))
        : t.digit;
    items.push({
      itemId: `discovered-${key}-${Date.now()}`,
      action,
      value,
      rationale: `Discovered during crawl: ${t.optionLabel}`,
      status: "pending",
      priority: 50 + items.length,
      kind: "listed",
      pathSteps: t.pathSteps,
      notes: "Added after crawl call",
    });
  }

  // Grow with follow-up intents inferred from prompts heard on this branch.
  const promptTexts =
    input.promptTexts?.filter(Boolean) ??
    nodes.map((n) => n.label).filter(Boolean);
  if (runStatus === "completed" && promptTexts.length > 0) {
    for (const fu of discoverFollowUpIntents(promptTexts, lastSucceededPath)) {
      const key = `say:${fu.value.toLowerCase()}`;
      if (existing.has(key)) continue;
      // Also skip if the same leaf value already exists at any path depth.
      if (
        items.some(
          (i) =>
            i.action === "SPEECH" &&
            i.value.toLowerCase() === fu.value.toLowerCase() &&
            JSON.stringify(i.pathSteps ?? []) === JSON.stringify(fu.pathSteps),
        )
      ) {
        continue;
      }
      existing.add(key);
      items.push({
        itemId: `followup-${key}-${Date.now()}-${items.length}`,
        action: "SPEECH",
        value: fu.value,
        rationale: fu.rationale,
        status: "pending",
        priority: 45 + items.length,
        kind: "follow_up",
        pathSteps: fu.pathSteps,
        notes: "Added after branch from follow-up prompt",
      });
    }
  }

  // Reprioritize: pending first by priority, then in_progress.
  items.sort((a, b) => {
    const rank = (s: TestingPlanItem["status"]) =>
      s === "in_progress" ? 0 : s === "pending" ? 1 : 2;
    return rank(a.status) - rank(b.status) || a.priority - b.priority;
  });

  return {
    ...plan,
    items,
    updatedAt: nowIso(),
  };
}

function matchesTarget(item: TestingPlanItem, target: FrontierTarget): boolean {
  if (target.fromNodeId === `plan:${item.itemId}`) return true;
  const itemDigit =
    item.action === "SPEECH"
      ? `say:${item.value.toLowerCase()}`
      : item.value;
  return target.digit.toLowerCase() === itemDigit.toLowerCase();
}

/** True when the plan asks Magellan to wait without speaking. */
export function isSilenceProbe(phrase: string | null | undefined): boolean {
  return /^\(\s*silence\s*\)$/i.test((phrase ?? "").trim());
}
