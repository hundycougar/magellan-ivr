import { normalizePromptText } from "@magellan/core";

/**
 * Near-duplicate / growing-ASR match: prefix, containment, or high token overlap.
 * Used to collapse truncated partial finals into one graph node.
 */
export function promptsNearDuplicate(a: string, b: string): boolean {
  const na = normalizePromptText(a);
  const nb = normalizePromptText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.startsWith(nb) || nb.startsWith(na)) return true;
  if (na.includes(nb) || nb.includes(na)) return true;

  const ta = new Set(na.split(" ").filter(Boolean));
  const tb = new Set(nb.split(" ").filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return false;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  const jaccard = inter / union;
  const coverage = inter / Math.min(ta.size, tb.size);
  return jaccard >= 0.72 || coverage >= 0.9;
}

/** Prefer the longer (more complete) prompt text when merging ASR growth. */
export function preferRicherPromptText(a: string, b: string): string {
  const na = a.trim();
  const nb = b.trim();
  if (!na) return nb;
  if (!nb) return na;
  if (promptsNearDuplicate(na, nb)) {
    return nb.length >= na.length ? nb : na;
  }
  return nb;
}
