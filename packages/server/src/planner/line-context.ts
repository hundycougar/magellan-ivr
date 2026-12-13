/**
 * Infer company / domain hints for speech planning from destination + transcript.
 */

export interface LineContext {
  companyName: string | null;
  domainHints: string[];
  /** Suggested open-intent phrases when the IVR asks "why are you calling". */
  suggestedIntents: string[];
}

/** Generic edge + core probes when the business type is unknown. */
const GENERIC_INTENTS = [
  "speak to an agent",
  "customer service",
  "I need help",
  "what are your hours",
  "I need to cancel",
  "I have a complaint",
  "I lost something",
  "what's the weather like",
  "asdf blue elephant",
  "(silence)",
];

const AIRLINE_INTENTS = [
  "change flight",
  "book a new reservation",
  "flight status",
  "reservations",
  "speak to an agent",
  "what are your hours",
  "I need to cancel my flight",
  "I lost my baggage",
  "I have a complaint",
  "what's the weather like",
  "asdf blue elephant",
  "(silence)",
];

const KNOWN_LINES: Array<{
  match: RegExp;
  companyName: string | null;
  domainHints: string[];
  suggestedIntents: string[];
}> = [
  {
    // Placeholder E.164 used in docs/UI examples — override via real destinations.
    match: /^\+15555550100$/,
    companyName: "Example Airlines",
    domainHints: ["airline", "travel", "flights"],
    suggestedIntents: AIRLINE_INTENTS,
  },
  {
    match: /^\+1.*$/,
    companyName: null,
    domainHints: [],
    suggestedIntents: GENERIC_INTENTS,
  },
];

const CALLING_RE =
  /thank\s+you\s+for\s+calling\s+([A-Z][A-Za-z0-9&.'\-\s]{2,60}?)(?:\.|,|\s+your|\s+to\s+ensure|\s+this)/i;

const AIRLINE_RE =
  /\b(airline|airways|flight|reservation|boarding|itinerary|advantage)\b/i;

/**
 * Build line context from E.164 + heard transcript (privacy / welcome often names the brand).
 */
export function inferLineContext(
  destinationE164: string,
  transcriptTexts: string[],
): LineContext {
  const joined = transcriptTexts.join(" ");
  const known = KNOWN_LINES.find((k) => k.match.test(destinationE164.trim()));
  let companyName: string | null = known?.companyName || null;
  const domainHints = [...(known?.domainHints ?? [])];
  const suggestedIntents = [
    ...(known?.suggestedIntents ?? GENERIC_INTENTS),
  ];

  const m = CALLING_RE.exec(joined);
  if (m?.[1]) {
    companyName = m[1].trim().replace(/\s+/g, " ");
  }
  if (AIRLINE_RE.test(joined) || /american\s+airlines/i.test(joined)) {
    if (!domainHints.includes("airline")) domainHints.push("airline", "travel");
    if (!companyName && /american\s+airlines/i.test(joined)) {
      companyName = "American Airlines";
    }
    for (const p of AIRLINE_INTENTS) {
      if (!suggestedIntents.includes(p)) suggestedIntents.push(p);
    }
  }

  return { companyName, domainHints, suggestedIntents };
}

export function looksLikeDidntCatchThat(text: string): boolean {
  return /\b(i\s+didn'?t\s+catch\s+that|sorry[,.]?\s+i\s+didn'?t\s+(get|hear|understand)|could\s+you\s+(please\s+)?(repeat|say\s+that\s+again)|i\s+still\s+didn'?t\s+get\s+that)\b/i.test(
    text,
  );
}
