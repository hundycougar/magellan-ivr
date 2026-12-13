import type { QueueEnvelope } from "../types/messages.js";
import type { MessageQueue, QueueHandler } from "../interfaces/queue.js";

export class InMemoryMessageQueue implements MessageQueue {
  private readonly messages: QueueEnvelope[] = [];
  private readonly globalHandlers = new Set<QueueHandler>();
  private readonly runHandlers = new Map<string, Set<QueueHandler>>();

  async publish(message: QueueEnvelope): Promise<void> {
    this.messages.push(message);
    for (const handler of this.globalHandlers) {
      await handler(message);
    }
    const runSet = this.runHandlers.get(message.runId);
    if (runSet) {
      for (const handler of runSet) {
        await handler(message);
      }
    }
  }

  subscribe(handler: QueueHandler): () => void {
    this.globalHandlers.add(handler);
    return () => this.globalHandlers.delete(handler);
  }

  subscribeRun(runId: string, handler: QueueHandler): () => void {
    let set = this.runHandlers.get(runId);
    if (!set) {
      set = new Set();
      this.runHandlers.set(runId, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) this.runHandlers.delete(runId);
    };
  }

  async drain(runId?: string): Promise<QueueEnvelope[]> {
    if (!runId) return [...this.messages];
    return this.messages.filter((m) => m.runId === runId);
  }

  async clear(): Promise<void> {
    this.messages.length = 0;
  }
}
