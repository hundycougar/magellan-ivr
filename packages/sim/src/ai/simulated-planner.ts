import type {
  PlannerAI,
  PlannerContext,
  PlannerDecision,
} from "@magellan/core";

/**
 * Rule-based planner for simulation: picks the first unused allowed digit,
 * prefers exploring new branches, hangs up on terminal prompts.
 * Prefers English on language menus; waits/repeats on incomplete menus.
 */
export class SimulatedPlannerAI implements PlannerAI {
  async decide(context: PlannerContext): Promise<PlannerDecision> {
    const text = context.promptText.toLowerCase();
    const terminal =
      /\bgoodbye\b/.test(text) ||
      /\bterminal\b/.test(text) ||
      /\bending call\b/.test(text) ||
      context.depth >= context.maxDepth;

    if (terminal) {
      return {
        classification: "terminal",
        promptKind: "terminal",
        nextDigits: null,
        nextSay: null,
        hangup: true,
        rationale: "Terminal or max-depth prompt; hang up.",
        terminal: true,
      };
    }

    // Speech-first: listed options verbatim, else domain-aware open intent.
    const listed = context.listedSpeechOptions ?? [];
    const tried = new Set(
      (context.triedSayPhrases ?? []).map((p) => p.toLowerCase()),
    );
    if (listed.length > 0 || context.phase === "speech" || /\bsay\b|\bin a few words\b/i.test(text)) {
      if (listed.length > 0) {
        const pick =
          listed.find((o) => !tried.has(o.toLowerCase())) ?? listed[0]!;
        return {
          classification: "speech",
          promptKind: "spoken_menu",
          nextDigits: null,
          nextSay: pick,
          hangup: false,
          rationale: `Sim speech menu: say "${pick}" verbatim.`,
          terminal: false,
        };
      }
      const domain = context.domainHints ?? [];
      const suggestions =
        domain.includes("airline") || /airline|flight|american/i.test(text)
          ? ["reservations", "flight status", "change flight", "speak to an agent"]
          : ["speak to an agent", "customer service", "help"];
      let pick =
        suggestions.find((p) => !tried.has(p.toLowerCase())) ?? suggestions[0]!;
      if (
        context.didntCatchThat &&
        context.lastSayPhrase &&
        pick.toLowerCase() === context.lastSayPhrase.toLowerCase()
      ) {
        pick =
          suggestions.find(
            (p) => p.toLowerCase() !== context.lastSayPhrase!.toLowerCase(),
          ) ?? pick;
      }
      return {
        classification: "speech",
        promptKind: context.didntCatchThat ? "retry_after_miss" : "open_intent",
        nextDigits: null,
        nextSay: pick,
        hangup: false,
        rationale: `Sim open intent for ${context.companyName ?? "this line"}: say "${pick}".`,
        terminal: false,
      };
    }

    const englishDigit = extractLabeledDigit(text, /\benglish\b/);
    if (englishDigit) {
      return {
        classification: "dtmf",
        promptKind: "dtmf_menu",
        nextDigits: englishDigit,
        nextSay: null,
        hangup: false,
        rationale: `Language menu: prefer English (digit ${englishDigit}).`,
        terminal: false,
      };
    }

    const repeatDigit = extractRepeatDigit(text);
    const mentioned = extractMentionedDigits(text);
    const looksIncomplete =
      mentioned.length > 0 &&
      !mentioned.includes("1") &&
      !mentioned.includes("2") &&
      Number(mentioned[0]) >= 3;

    if (looksIncomplete) {
      if (repeatDigit) {
        return {
          classification: "dtmf",
          promptKind: "dtmf_menu",
          nextDigits: repeatDigit,
          nextSay: null,
          hangup: false,
          rationale: `Incomplete menu; press ${repeatDigit} to repeat.`,
          terminal: false,
        };
      }
      return {
        classification: "dtmf",
        promptKind: "dtmf_menu",
        nextDigits: null,
        nextSay: null,
        hangup: false,
        rationale: "Incomplete menu; wait for full prompt or loop.",
        terminal: false,
      };
    }

    const candidates =
      mentioned.length > 0
        ? mentioned
        : context.allowedDigits.length > 0
          ? context.allowedDigits
          : ["1", "2", "0", "9", "#"];

    // Prefer a digit not yet implied by visited path labels (simple explore).
    const pick =
      candidates.find((d) => !context.visitedNodeIds.includes(`digit:${d}`)) ??
      candidates[0] ??
      "1";

    return {
      classification: "dtmf",
      promptKind: "dtmf_menu",
      nextDigits: pick,
      nextSay: null,
      hangup: false,
      rationale: `Adaptive explore: send digit ${pick} after prompt.`,
      terminal: false,
    };
  }

  async proposeUnexploredBranches(input: {
    runId: string;
    nodes: Array<{
      nodeId: string;
      label: string;
      promptType: string;
      isTerminal: boolean;
    }>;
    edges: Array<{
      fromNodeId: string;
      action: string;
      value: string;
      toNodeId: string;
    }>;
  }) {
    const out: Array<{
      fromNodeId: string;
      action: "DTMF" | "SPEECH";
      value: string;
      rationale: string;
    }> = [];

    for (const node of input.nodes) {
      if (node.isTerminal) continue;
      const mentioned = extractMentionedDigits(node.label);
      const taken = new Set(
        input.edges
          .filter((e) => e.fromNodeId === node.nodeId && e.action === "DTMF")
          .map((e) => e.value),
      );
      for (const digit of mentioned) {
        if (taken.has(digit)) continue;
        out.push({
          fromNodeId: node.nodeId,
          action: "DTMF",
          value: digit,
          rationale: `Prompt mentions ${digit} but no edge was explored.`,
        });
      }
    }
    return out;
  }
}

function extractMentionedDigits(text: string): string[] {
  const found: string[] = [];
  const re =
    /press\s+([0-9#*])|press\s+pound|#\b|\b([0-9])\s+for\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const d = (m[1] ?? m[2] ?? "").replace(/pound/i, "#");
    if (d && !found.includes(d)) found.push(d);
  }
  return found;
}

function extractLabeledDigit(text: string, label: RegExp): string | null {
  const re =
    /press\s+(?:the\s+)?([0-9#*]|pound|star)\s+(?:for|to)\s+([^.,;]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const digit = (m[1] ?? "").replace(/pound/i, "#").replace(/star/i, "*");
    const optionLabel = m[2] ?? "";
    if (digit && label.test(optionLabel)) return digit;
  }
  return null;
}

function extractRepeatDigit(text: string): string | null {
  const m =
    /press\s+(?:the\s+)?([0-9#*]|pound|star)\s+to\s+(?:repeat|hear\s+(?:this|the)\s+menu|listen\s+again)/i.exec(
      text,
    );
  if (!m?.[1]) return null;
  return m[1].replace(/pound/i, "#").replace(/star/i, "*");
}
