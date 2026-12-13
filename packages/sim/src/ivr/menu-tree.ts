import { readFile } from "node:fs/promises";
import type { PromptType } from "@magellan/core";

export interface IvrNode {
  id: string;
  prompt: string;
  promptType: PromptType;
  terminal: boolean;
  transitions: Record<string, string>;
}

export interface IvrMenuTree {
  rootId: string;
  nodes: Record<string, IvrNode>;
}

export async function loadIvrMenuTree(path: string): Promise<IvrMenuTree> {
  const raw = await readFile(path, "utf8");
  const parsed = JSON.parse(raw) as IvrMenuTree;
  if (!parsed.rootId || !parsed.nodes?.[parsed.rootId]) {
    throw new Error(`Invalid IVR tree at ${path}: missing root`);
  }
  return parsed;
}

export class ScriptedIvrSession {
  private currentId: string;

  constructor(private readonly tree: IvrMenuTree) {
    this.currentId = tree.rootId;
  }

  current(): IvrNode {
    const node = this.tree.nodes[this.currentId];
    if (!node) throw new Error(`IVR node missing: ${this.currentId}`);
    return node;
  }

  /** Advance on a digit (or short burst). Unknown digits go to invalid if present. */
  applyDigits(digits: string): IvrNode {
    const key = digits.length === 1 ? digits : digits[0] ?? "";
    return this.applyInput(key);
  }

  /** Advance on a spoken phrase (case-insensitive). Tries phrase and say:phrase keys. */
  applySpeech(text: string): IvrNode {
    const phrase = text.trim().toLowerCase().replace(/\s+/g, " ");
    const from = this.current();
    const keys = [phrase, `say:${phrase}`, text.trim()];
    for (const key of keys) {
      if (from.transitions[key]) return this.applyInput(key);
    }
    // Fuzzy: match transition keys contained in the phrase or vice versa.
    for (const [k, nextId] of Object.entries(from.transitions)) {
      const nk = k.replace(/^say:/i, "").toLowerCase();
      if (phrase.includes(nk) || nk.includes(phrase)) {
        this.currentId = nextId;
        return this.current();
      }
    }
    return this.applyInput(phrase);
  }

  private applyInput(key: string): IvrNode {
    const from = this.current();
    const nextId = from.transitions[key] ?? this.tree.nodes.invalid?.id;
    if (!nextId) {
      return {
        id: "dead_end",
        prompt: "No route for that input. Ending call.",
        promptType: "terminal",
        terminal: true,
        transitions: {},
      };
    }
    this.currentId = nextId;
    return this.current();
  }

  reset(): void {
    this.currentId = this.tree.rootId;
  }
}
