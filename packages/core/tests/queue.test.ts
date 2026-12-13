import { describe, expect, it } from "vitest";
import { InMemoryMessageQueue } from "../src/queue/memory-queue.js";
import { makeEnvelope } from "../src/queue/envelope.js";

describe("InMemoryMessageQueue", () => {
  it("publishes and drains by runId", async () => {
    const q = new InMemoryMessageQueue();
    await q.publish(
      makeEnvelope({
        runId: "r1",
        sessionId: "s1",
        direction: "command",
        name: "dial",
        payload: { destinationE164: "+15551234567" },
      }),
    );
    await q.publish(
      makeEnvelope({
        runId: "r2",
        sessionId: "s1",
        direction: "event",
        name: "call_state",
        payload: { state: "connected" },
      }),
    );
    const r1 = await q.drain("r1");
    expect(r1).toHaveLength(1);
    expect(r1[0]?.name).toBe("dial");
  });

  it("notifies run subscribers only", async () => {
    const q = new InMemoryMessageQueue();
    const seen: string[] = [];
    q.subscribeRun("r1", (m) => {
      seen.push(m.runId);
    });
    await q.publish(
      makeEnvelope({
        runId: "r1",
        sessionId: "s1",
        direction: "event",
        name: "digit_sent",
        payload: { digits: "1", stepId: "st1", clientTs: new Date().toISOString() },
      }),
    );
    await q.publish(
      makeEnvelope({
        runId: "r2",
        sessionId: "s1",
        direction: "event",
        name: "digit_sent",
        payload: { digits: "2", stepId: "st2", clientTs: new Date().toISOString() },
      }),
    );
    expect(seen).toEqual(["r1"]);
  });
});
