import type { QueueEnvelope } from "../types/messages.js";

export type QueueHandler = (message: QueueEnvelope) => void | Promise<void>;

/**
 * Command/event transport keyed by runId (FIFO group equivalent).
 * In-memory for simulation; SQS adapter plugs in behind the same interface.
 */
export interface MessageQueue {
  publish(message: QueueEnvelope): Promise<void>;
  subscribe(handler: QueueHandler): () => void;
  /** Subscribe to a single runId projection (UI live feed). */
  subscribeRun(runId: string, handler: QueueHandler): () => void;
  drain(runId?: string): Promise<QueueEnvelope[]>;
  clear(): Promise<void>;
}
