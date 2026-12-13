/**
 * IVR menu prompt helpers: digit/label extraction, repeat detection,
 * incompleteness heuristics, and English preference.
 */

export interface MenuOption {
  digit: string;
  label: string;
}

export interface SpeechOption {
  /** Stable key used in trees (`say:billing`). */
  key: string;
  phrase: string;
  label: string;
}

export interface MenuAnalysis {
  options: MenuOption[];
  /** Spoken keyword options ("say billing or say support"). */
  speechOptions: SpeechOption[];
  /**
   * Prompt expects spoken input (say/tell/speak / "in a few words") even if
   * no keyword list was parsed.
   */
  speechPrompt: boolean;
  /** Digit for "press N to repeat" / "press N to hear this menu again", if any. */
  repeatDigit: string | null;
  /** Digit labeled English (or similar), if any. */
  englishDigit: string | null;
  looksLikeLanguageMenu: boolean;
  /** True when the heard text looks like a mid-menu slice or truncated list. */
  looksIncomplete: boolean;
  /**
   * True when the utterance looks finished (question close, long prompt with
   * Press cues) so the planner must not wait forever for more audio.
   */
  looksFinished: boolean;
  /**
   * IVR is timing out / demanding any input ("Press any key", "signal lost").
   * Not a branch option — press a real option immediately.
   */
  timeoutCue: boolean;
}

/** Numeric, symbol, or ASR-spelled digit token after "Press". */
const DIGIT_TOKEN =
  "[0-9#*]|pound|star|zero|oh|one|two|three|four|five|six|seven|eight|nine";

const OPTION_RE = new RegExp(
  String.raw`press\s+(?:the\s+)?(${DIGIT_TOKEN})\s+(?:for|to)\s+([^.,;]+?)(?=(?:\.|,|;|\s+press\s+|$))`,
  "gi",
);

/**
 * Bare "Press one. Find the device…" / "Press 2. Go straight to nebula…"
 * — digit then punctuation/space, label until the next Press (not for/to form).
 */
const BARE_PRESS_RE = new RegExp(
  String.raw`press\s+(?:the\s+)?(${DIGIT_TOKEN})\s*[.:]?\s+(?!(?:for|to)\b)([\s\S]*?)(?=\s*press\s+|$)`,
  "gi",
);

/** ASR often drops "Press" and emits "One for the front door. Press 2 for…" */
const SPOKEN_OPTION_RE =
  /\b(one|two|three|four|five|six|seven|eight|nine|zero|oh)\s+for\s+([^.,;]+?)(?=(?:\.|,|;|\s+(?:press|one|two|three|four|five|six|seven|eight|nine)\b|$))/gi;

/** "Press 0 to repeat" / "Press 0 any time to repeat" / "Press one to listen again". */
const REPEAT_RE = new RegExp(
  String.raw`press\s+(?:the\s+)?(${DIGIT_TOKEN})\s+(?:(?:at\s+)?any\s*time\s+)?to\s+(?:repeat|hear\s+(?:this|the)\s+menu|listen\s+again)`,
  "i",
);

const PRESS_ANY_KEY_RE = /\bpress\s+any\s+key\b/i;
const TIMEOUT_CUE_RE =
  /\b(press\s+any\s+key|signal\s+lost|we('ve| have)\s+lost\s+you|we\s+need\s+an\s+answer)\b/i;

/** "say billing or say support" / "say billing, say transfers" (keyword-sized). */
const SAY_OPTION_RE =
  /\bsay\s+([a-z][a-z0-9']{0,24})(?=\s+or\s+say\b|\s*,\s*say\b|\s+or\s+|\s+to\b|\s*[.!,;?]|$)/gi;

const SPEECH_PROMPT_RE =
  /\b(?:say|speak|tell\s+me|in\s+a\s+few\s+words)\b/i;

export function speechOptionKey(phrase: string): string {
  return `say:${phrase.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

function pushSpeechOption(
  out: SpeechOption[],
  seen: Set<string>,
  raw: string,
): void {
  const phrase = raw.trim().replace(/\s+/g, " ").toLowerCase();
  if (!phrase || phrase === "or") return;
  // Skip instructional fragments that aren't keywords.
  if (
    /^(your|the|a|an|me|why|what|something|anything|things|the\s+word)\b/i.test(
      phrase,
    )
  ) {
    return;
  }
  // Multi-word examples are OK ("change flight"); cap length.
  if (phrase.length > 48) return;
  const key = speechOptionKey(phrase);
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ key, phrase, label: phrase });
}

export function extractSpeechOptions(text: string): SpeechOption[] {
  const out: SpeechOption[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  SAY_OPTION_RE.lastIndex = 0;
  while ((m = SAY_OPTION_RE.exec(text)) !== null) {
    pushSpeechOption(out, seen, m[1]!);
  }

  // "say things like change flight, book a new reservation, or flight status"
  const like = text.match(
    /\bsay\s+things\s+like\s+(.+?)(?:[.!?]|$)/i,
  );
  if (like?.[1]) {
    // Prefer ", or" / " or " before bare commas so "A, B, or C" → [A,B,C].
    for (const part of like[1].split(/\s*,\s*or\s+|\s+or\s+|\s*,\s*/i)) {
      pushSpeechOption(out, seen, part.replace(/^or\s+/i, ""));
    }
  }
  return out;
}

export function looksLikeSpeechPrompt(text: string): boolean {
  if (!SPEECH_PROMPT_RE.test(text)) return false;
  // Pure DTMF menus that mention "speak to an agent" still have Press options —
  // treat as speech prompt only when speech cues dominate or say-options exist.
  const speechOpts = extractSpeechOptions(text);
  if (speechOpts.length > 0) return true;
  if (/\bin\s+a\s+few\s+words\b/i.test(text)) return true;
  if (/\b(tell\s+me\s+why|why\s+you(?:'re| are)\s+calling)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:please\s+)?(?:say|speak)\b/i.test(text) && !/\bpress\s+/i.test(text)) {
    return true;
  }
  return false;
}

const LANG_HINT_RE =
  /\b(language|english|spanish|french|mandarin|chinese|korean|vietnamese|arabic|portuguese|german|hindi)\b/i;
const ENGLISH_LABEL_RE = /\benglish\b/i;

const SPOKEN_DIGIT: Record<string, string> = {
  zero: "0",
  oh: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};

function normalizeDigit(raw: string): string {
  const t = raw.trim().toLowerCase();
  if (t === "pound") return "#";
  if (t === "star") return "*";
  if (SPOKEN_DIGIT[t]) return SPOKEN_DIGIT[t]!;
  return t;
}

const REPEAT_LABEL_RE =
  /^(?:(?:at\s+)?any\s*time\s+to\s+)?(?:repeat|hear\s+(?:this|the)\s+menu|listen\s+again)\b/i;

function pushOption(
  out: MenuOption[],
  seen: Set<string>,
  digitRaw: string,
  labelRaw: string,
): void {
  const digit = normalizeDigit(digitRaw);
  let label = labelRaw.trim().replace(/\s+/g, " ");
  // Strip trailing timeout narration that followed the last option label.
  label = label
    .replace(/\s*we(?:'ve| have)\s+lost\s+you\b[\s\S]*$/i, "")
    .replace(/\s*(?:press\s+any\s+key|we\s+need\s+an\s+answer|signal\s+lost)\b[\s\S]*$/i, "")
    .replace(/[.\s]+$/g, "")
    .trim();
  if (!digit || seen.has(digit)) return;
  if (!label) label = `option ${digit}`;
  if (REPEAT_LABEL_RE.test(label)) return;
  if (/^any\s+key\b/i.test(label)) return;
  seen.add(digit);
  out.push({ digit, label });
}

export function extractMenuOptions(text: string): MenuOption[] {
  // "Press any key" is a timeout cue — strip so bare-press doesn't treat it as a digit.
  const scrubbed = text.replace(PRESS_ANY_KEY_RE, " ");
  const out: MenuOption[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;

  const forTo = new RegExp(OPTION_RE.source, OPTION_RE.flags);
  while ((m = forTo.exec(scrubbed)) !== null) {
    pushOption(out, seen, m[1] ?? "", m[2] ?? "");
  }

  const bare = new RegExp(BARE_PRESS_RE.source, BARE_PRESS_RE.flags);
  while ((m = bare.exec(scrubbed)) !== null) {
    pushOption(out, seen, m[1] ?? "", m[2] ?? "");
  }

  const spoken = new RegExp(SPOKEN_OPTION_RE.source, SPOKEN_OPTION_RE.flags);
  while ((m = spoken.exec(scrubbed)) !== null) {
    const digit = SPOKEN_DIGIT[(m[1] ?? "").toLowerCase()] ?? "";
    pushOption(out, seen, digit, m[2] ?? "");
  }

  return out;
}

export function extractRepeatDigit(text: string): string | null {
  const m = REPEAT_RE.exec(text);
  return m?.[1] ? normalizeDigit(m[1]) : null;
}

/**
 * Merge consecutive prompt fragments (mid-menu silence splits) into one menu.
 */
export function mergePromptTexts(earlier: string, later: string): string {
  const a = earlier.trim();
  const b = later.trim();
  if (!a) return b;
  if (!b) return a;
  if (b.toLowerCase().includes(a.toLowerCase())) return b;
  if (a.toLowerCase().includes(b.toLowerCase())) return a;
  return `${a} ${b}`.replace(/\s+/g, " ").trim();
}

/** Finished IVR utterance — do not keep waiting for more prompt_end slices. */
export function promptLooksFinished(text: string): boolean {
  const t = text.trim();
  if (/\bgoodbye\b/i.test(t) || /\bthank you for calling\b/i.test(t)) {
    return true;
  }
  if (t.length < 48) return false;
  if (TIMEOUT_CUE_RE.test(t)) return true;
  if (
    /\b(do you copy|are you (still )?there|please (make a )?selection|make your selection|what is it)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/\bpress\b/i.test(t) && /[.?!]["']?\s*$/.test(t)) return true;
  return false;
}

export function analyzeIvrMenuPrompt(text: string): MenuAnalysis {
  const options = extractMenuOptions(text);
  const speechOptions = extractSpeechOptions(text);
  const speechPrompt = looksLikeSpeechPrompt(text) || speechOptions.length > 0;
  const repeatDigit = extractRepeatDigit(text);
  const timeoutCue = TIMEOUT_CUE_RE.test(text);
  // Drop repeat digit from branch options if a loose match slipped through.
  const branchOptions =
    repeatDigit == null
      ? options
      : options.filter((o) => o.digit !== repeatDigit);
  const englishDigit =
    branchOptions.find((o) => ENGLISH_LABEL_RE.test(o.label))?.digit ?? null;
  const looksLikeLanguageMenu =
    LANG_HINT_RE.test(text) ||
    branchOptions.some((o) =>
      /\b(english|spanish|french|mandarin|chinese|korean|vietnamese|arabic|portuguese|german|hindi)\b/i.test(
        o.label,
      ),
    );

  const digits = branchOptions
    .map((o) => o.digit)
    .filter((d) => /^\d$/.test(d))
    .map(Number)
    .sort((a, b) => a - b);

  const startsMidMenu =
    digits.length > 0 &&
    digits[0]! >= 3 &&
    !branchOptions.some((o) => o.digit === "1" || o.digit === "2");

  // "One for X. Press 2 for Y" / only option 2 heard — missing early option.
  const missingEarlyOption =
    digits.length > 0 &&
    digits[0]! === 2 &&
    !branchOptions.some((o) => o.digit === "1");

  const languageMissingEnglish =
    looksLikeLanguageMenu && englishDigit === null && branchOptions.length > 0;

  const thinLanguageMenu =
    looksLikeLanguageMenu &&
    branchOptions.length > 0 &&
    branchOptions.length < 3;

  // Timeout / "press any key" menus are complete even if mid-list heuristics fire.
  // Speech prompts are never "incomplete DTMF mid-list".
  const looksIncomplete =
    !timeoutCue &&
    !speechPrompt &&
    (startsMidMenu ||
      missingEarlyOption ||
      languageMissingEnglish ||
      (thinLanguageMenu && repeatDigit !== null) ||
      /\bpress\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine)\s+for\s*$/i.test(
        text.trim(),
      ));

  return {
    options: branchOptions,
    speechOptions,
    speechPrompt,
    repeatDigit,
    englishDigit,
    looksLikeLanguageMenu,
    looksIncomplete,
    looksFinished:
      promptLooksFinished(text) ||
      timeoutCue ||
      (speechPrompt && (speechOptions.length > 0 || text.trim().length > 40)),
    timeoutCue,
  };
}

export type MenuAction =
  | { kind: "wait"; rationale: string }
  | { kind: "repeat"; digit: string; rationale: string }
  | { kind: "choose"; digit: string; rationale: string }
  | { kind: "say"; phrase: string; key: string; rationale: string };

/**
 * Prefer an untried branch digit for adaptive exploration.
 */
export function pickUntriedOption(
  options: MenuOption[],
  alreadyTried: ReadonlySet<string>,
): MenuOption | null {
  if (options.length === 0) return null;
  const untried = options.find((o) => !alreadyTried.has(o.digit));
  return untried ?? options[0] ?? null;
}

/**
 * Decide whether to wait, repeat, choose a digit, or speak a phrase.
 * Never presses digits on a speech-only prompt.
 */
export function decideMenuAction(
  analysis: MenuAnalysis,
  preferredLanguage = "en",
  alreadyTriedDigits: ReadonlySet<string> = new Set(),
): MenuAction {
  if (analysis.looksIncomplete) {
    if (analysis.repeatDigit) {
      return {
        kind: "repeat",
        digit: analysis.repeatDigit,
        rationale: `Heard a truncated menu; pressing ${analysis.repeatDigit} to repeat for a complete prompt.`,
      };
    }
    return {
      kind: "wait",
      rationale:
        "Menu looks incomplete (mid-list or missing early options); waiting for the rest or a loop.",
    };
  }

  // Directed speech takes priority over DTMF guessing.
  if (analysis.speechOptions.length > 0) {
    const untried = analysis.speechOptions.find(
      (o) => !alreadyTriedDigits.has(o.key),
    );
    const pick = untried ?? analysis.speechOptions[0]!;
    return {
      kind: "say",
      phrase: pick.phrase,
      key: pick.key,
      rationale: untried
        ? `Speech menu: say "${pick.phrase}".`
        : `Speech menu: retry say "${pick.phrase}".`,
    };
  }

  if (analysis.speechPrompt && analysis.options.length === 0) {
    // Open-ended speech — defer to LLM speech planner (never hard-code a phrase).
    return {
      kind: "wait",
      rationale:
        "Open speech prompt; defer to LLM speech planner (domain-aware say).",
    };
  }

  if (
    preferredLanguage.toLowerCase().startsWith("en") &&
    analysis.englishDigit
  ) {
    return {
      kind: "choose",
      digit: analysis.englishDigit,
      rationale: `Language menu: prefer English (digit ${analysis.englishDigit}).`,
    };
  }

  if (analysis.options.length > 0 && !analysis.speechPrompt) {
    const pick = pickUntriedOption(analysis.options, alreadyTriedDigits);
    if (pick) {
      const exploring =
        alreadyTriedDigits.size > 0 && !alreadyTriedDigits.has(pick.digit);
      return {
        kind: "choose",
        digit: pick.digit,
        rationale: exploring
          ? `Branch discovery: explore untried option ${pick.digit} (${pick.label}).`
          : analysis.timeoutCue
            ? `Timeout cue heard; pressing ${pick.digit} (${pick.label}) immediately.`
            : `Explore first heard option ${pick.digit} (${pick.label}).`,
      };
    }
  }

  // Finished prompt with a repeat cue but no branch option we parsed: replay once
  // so a clearer menu can arrive — but only when incomplete was already ruled out
  // and the utterance is clearly done (avoids indefinite idle).
  if (analysis.looksFinished && analysis.repeatDigit && !analysis.speechPrompt) {
    return {
      kind: "repeat",
      digit: analysis.repeatDigit,
      rationale: `Complete prompt with no branch option parsed; pressing repeat (${analysis.repeatDigit}).`,
    };
  }

  // Finished prompt and still nothing to press — caller should fall through to
  // the planner rather than wait forever (orchestrator treats this specially).
  if (analysis.looksFinished || analysis.timeoutCue) {
    return {
      kind: "wait",
      rationale: analysis.speechPrompt
        ? "Finished speech prompt with no phrase yet; planner should decide rather than wait."
        : "Finished prompt with no clear DTMF options; planner should decide rather than wait.",
    };
  }

  return {
    kind: "wait",
    rationale: "No clear DTMF options yet; waiting for more prompt audio.",
  };
}

/** True when wait would idle forever on a finished utterance — advance instead. */
export function shouldAdvanceDespiteWait(analysis: MenuAnalysis): boolean {
  return (
    !analysis.looksIncomplete &&
    (analysis.looksFinished || analysis.timeoutCue) &&
    analysis.options.length === 0 &&
    analysis.speechOptions.length === 0
  );
}
