import { describe, expect, it } from "vitest";
import {
  analyzeIvrMenuPrompt,
  decideMenuAction,
  extractMenuOptions,
  extractRepeatDigit,
  mergePromptTexts,
} from "../src/planner/menu-prompt.js";

describe("menu-prompt", () => {
  it("extracts press-for options and repeat digit", () => {
    const text =
      "Press 1 for English. Press 2 for Spanish. Press 3 for Mandarin. Press 7 to repeat this menu.";
    expect(extractMenuOptions(text)).toEqual([
      { digit: "1", label: "English" },
      { digit: "2", label: "Spanish" },
      { digit: "3", label: "Mandarin" },
    ]);
    expect(extractRepeatDigit(text)).toBe("7");
  });

  it("flags mid-menu slices as incomplete and prefers repeat", () => {
    const partial =
      "Press 4 for Mandarin. Press 5 for Korean. Press 7 to repeat this menu.";
    const analysis = analyzeIvrMenuPrompt(partial);
    expect(analysis.looksIncomplete).toBe(true);
    expect(analysis.englishDigit).toBeNull();
    expect(analysis.repeatDigit).toBe("7");
    const action = decideMenuAction(analysis, "en");
    expect(action.kind).toBe("repeat");
    if (action.kind === "repeat") {
      expect(action.digit).toBe("7");
      expect(action.rationale).toMatch(/truncated|repeat/i);
    }
  });

  it("waits when incomplete with no repeat cue", () => {
    const partial = "Press 4 for Mandarin. Press 5 for Korean.";
    const action = decideMenuAction(analyzeIvrMenuPrompt(partial), "en");
    expect(action.kind).toBe("wait");
  });

  it("prefers English on a complete language menu", () => {
    const normalized =
      "Press 1 for English. Press 2 for Spanish. Press 3 for French. Press 4 for Mandarin. Press 7 to repeat this menu.";
    const analysis = analyzeIvrMenuPrompt(normalized);
    expect(analysis.looksIncomplete).toBe(false);
    expect(analysis.englishDigit).toBe("1");
    expect(decideMenuAction(analysis, "en")).toMatchObject({
      kind: "choose",
      digit: "1",
    });
  });

  it("merges consecutive prompt slices into one menu", () => {
    const merged = mergePromptTexts(
      "Press 4 for Mandarin.",
      "Press 1 for English. Press 2 for Spanish. Press 7 to repeat this menu.",
    );
    expect(merged).toContain("Press 1 for English");
    expect(merged).toContain("Press 4 for Mandarin");
    const analysis = analyzeIvrMenuPrompt(merged);
    expect(analysis.englishDigit).toBe("1");
    expect(analysis.looksIncomplete).toBe(false);
  });

  it("parses ASR spoken-digit options and waits when only option 2 is heard", () => {
    const spoken =
      "One for the front door. Press 2 for membership desk.";
    const withSpoken = analyzeIvrMenuPrompt(spoken);
    expect(withSpoken.options).toEqual(
      expect.arrayContaining([
        { digit: "1", label: expect.stringMatching(/front door/i) },
        { digit: "2", label: expect.stringMatching(/membership/i) },
      ]),
    );
    expect(withSpoken.looksIncomplete).toBe(false);

    const onlyTwo = analyzeIvrMenuPrompt(
      "Press 2 for membership desk.",
    );
    expect(onlyTwo.looksIncomplete).toBe(true);
    expect(decideMenuAction(onlyTwo, "en").kind).toBe("wait");
  });

  it("parses Twilio distress signal: Press one + Press 0 any time to repeat", () => {
    const text =
      "Patching through now. This is the distress signal powered by Twilio, the platform for conversations. If you can hear this, you're the closest hero we've got. Press one to accept the mission. Press 0 any time to repeat. Hero, do you copy?";
    const analysis = analyzeIvrMenuPrompt(text);
    expect(extractMenuOptions(text)).toEqual([
      { digit: "1", label: "accept the mission" },
    ]);
    expect(extractRepeatDigit(text)).toBe("0");
    expect(analysis.options).toEqual([
      { digit: "1", label: "accept the mission" },
    ]);
    expect(analysis.repeatDigit).toBe("0");
    expect(analysis.looksIncomplete).toBe(false);
    expect(analysis.looksFinished).toBe(true);
    expect(decideMenuAction(analysis, "en")).toMatchObject({
      kind: "choose",
      digit: "1",
    });

    // ASR typo variant from the live run (Twillo).
    const asrTypo =
      "Patching through now. This is the distress signal powered by Twillo, the platform for conversations. If you can hear this, you're the closest hero we've got. Press one to accept the mission. Press 0 any time to repeat. Hero, do you copy?";
    expect(decideMenuAction(analyzeIvrMenuPrompt(asrTypo), "en")).toMatchObject(
      {
        kind: "choose",
        digit: "1",
      },
    );
  });

  it("parses Nebula bare Press N. menus and treats Press any key as timeout cue", () => {
    const text =
      "A time traveler called Nebula, the first call nebula's on the roof. The Mind reaper is charging. You've got one move before he notices you. What is it? Press one. Find the device, no Mind reaper, no stolen memories. Press 2. Go straight to nebula, End it at the source. Press 3. Block his way out. With the portal obstructed, he's got nowhere to go. We've lost you. Press any key. We need an answer.";
    const options = extractMenuOptions(text);
    expect(options.map((o) => o.digit)).toEqual(["1", "2", "3"]);
    expect(options[0]?.label).toMatch(/find the device/i);
    expect(options[1]?.label).toMatch(/nebula/i);
    expect(options[2]?.label).toMatch(/block his way out/i);
    expect(options.some((o) => /any key/i.test(o.label))).toBe(false);

    const analysis = analyzeIvrMenuPrompt(text);
    expect(analysis.timeoutCue).toBe(true);
    expect(analysis.looksFinished).toBe(true);
    expect(analysis.looksIncomplete).toBe(false);
    expect(analysis.options.map((o) => o.digit)).toEqual(["1", "2", "3"]);
    expect(decideMenuAction(analysis, "en")).toMatchObject({
      kind: "choose",
      digit: "1",
    });
    expect(decideMenuAction(analysis, "en", new Set(["1"]))).toMatchObject({
      kind: "choose",
      digit: "2",
    });
    expect(
      decideMenuAction(analysis, "en", new Set(["1", "2"])),
    ).toMatchObject({
      kind: "choose",
      digit: "3",
    });
  });
});
