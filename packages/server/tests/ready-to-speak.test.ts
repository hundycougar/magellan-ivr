import { describe, expect, it } from "vitest";
import { heuristicReadyToSpeak } from "../src/planner/ready-to-speak.js";

const base = {
  recentTranscript: [] as string[],
  silenceMs: 1_500,
  silenceThresholdMs: 1_200,
  alreadySpokeForThisPrompt: false,
  awaitingReprompt: false,
};

describe("heuristicReadyToSpeak", () => {
  it("rejects privacy / preamble", () => {
    const r = heuristicReadyToSpeak({
      ...base,
      promptText:
        "Thank you for calling American Airlines. Your call may be recorded and monitored in accordance with our privacy policy.",
    });
    expect(r?.ready).toBe("no");
    expect(r?.promptKindHint).toBe("preamble");
  });

  it("rejects travel-agent advisory without ask", () => {
    const r = heuristicReadyToSpeak({
      ...base,
      promptText:
        "If you didn't book your travel directly with American, please contact your travel agent. Thank you again for calling American Airlines. One moment while we pull up your account details.",
    });
    expect(r?.ready).toBe("no");
  });

  it("allows open-intent ask after silence", () => {
    const r = heuristicReadyToSpeak({
      ...base,
      promptText:
        "In a few words, tell me what you're calling about. You can also say things like change flight, book a new reservation, or flight status.",
    });
    expect(r?.ready).toBe("yes");
  });

  it("waits on didn't-catch without full re-ask", () => {
    const r = heuristicReadyToSpeak({
      ...base,
      awaitingReprompt: true,
      promptText: "I didn't catch that.",
    });
    expect(r?.ready).toBe("wait");
  });

  it("allows speak after didn't-catch + full re-ask", () => {
    const r = heuristicReadyToSpeak({
      ...base,
      awaitingReprompt: true,
      promptText:
        "I didn't catch that. In a few words, tell me what you're calling about. You can also say things like change flight.",
    });
    expect(r?.ready).toBe("yes");
  });

  it("blocks second speak on same prompt", () => {
    const r = heuristicReadyToSpeak({
      ...base,
      alreadySpokeForThisPrompt: true,
      promptText:
        "In a few words, tell me what you're calling about. Say things like change flight.",
    });
    expect(r?.ready).toBe("no");
  });

  it("waits when silence is still short on an ask", () => {
    const r = heuristicReadyToSpeak({
      ...base,
      silenceMs: 100,
      promptText:
        "In a few words, tell me what you're calling about. You can also say things like change flight.",
    });
    expect(r?.ready).toBe("wait");
  });
});
