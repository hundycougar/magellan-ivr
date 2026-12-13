import { Decoder } from "ebml";
import { Transform } from "node:stream";

const FROM_CUSTOMER = "AUDIO_FROM_CUSTOMER";
const TO_CUSTOMER = "AUDIO_TO_CUSTOMER";
/** EBML header magic — GetMedia chunks are self-contained MKV documents. */
export const EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

/**
 * Find the first EBML header in a buffer. Returns -1 if not found.
 * Used to skip non-MKV preamble / mid-cluster garbage before decoding.
 */
export function findEbmlMagicOffset(buf: Uint8Array): number {
  for (let i = 0; i <= buf.length - EBML_MAGIC.length; i += 1) {
    if (
      buf[i] === EBML_MAGIC[0] &&
      buf[i + 1] === EBML_MAGIC[1] &&
      buf[i + 2] === EBML_MAGIC[2] &&
      buf[i + 3] === EBML_MAGIC[3]
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Streaming extractor: Connect live-media MKV → PCM bytes for AUDIO_FROM_CUSTOMER.
 *
 * Track numbers are resolved from TrackName tags when present. If tags are
 * missing, falls back to track 2 (Connect convention: 1=TO_CUSTOMER, 2=FROM_CUSTOMER).
 * Emits even-length PCM only (16-bit sample aligned).
 */
export class FromCustomerPcmExtractor extends Transform {
  private readonly decoder = new Decoder();
  private trackByNumber = new Map<number, string>();
  private currentTrackNumber: number | null = null;
  private fromCustomerTrack: number | null = null;
  private fallbackWarned = false;
  private synced = false;
  private preSync = Buffer.alloc(0);
  private oddCarry: Buffer | null = null;

  constructor() {
    super();
    this.decoder.on("data", (chunk: unknown) => this.onEbml(chunk));
    this.decoder.on("error", (err: Error) => this.destroy(err));
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    try {
      let buf: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!this.synced) {
        const merged = Buffer.concat([this.preSync, buf]);
        const offset = findEbmlMagicOffset(merged);
        if (offset < 0) {
          // Keep a short tail in case magic straddles chunks.
          this.preSync = merged.subarray(
            Math.max(0, merged.length - (EBML_MAGIC.length - 1)),
          );
          callback();
          return;
        }
        this.synced = true;
        this.preSync = Buffer.alloc(0);
        buf = merged.subarray(offset);
      }
      this.decoder.write(buf);
      callback();
    } catch (err) {
      callback(err instanceof Error ? err : new Error(String(err)));
    }
  }

  override _flush(callback: (error?: Error | null) => void): void {
    try {
      this.decoder.end();
      this.oddCarry = null;
      callback();
    } catch (err) {
      callback(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private onEbml(chunk: unknown): void {
    if (!Array.isArray(chunk) || chunk.length < 2) return;
    const kind = chunk[0];
    const data = chunk[1] as {
      name?: string;
      value?: unknown;
      track?: number;
      payload?: Uint8Array;
    };

    if (kind === "tag" && data.name === "TrackNumber") {
      const n = Number(data.value);
      if (Number.isFinite(n)) this.currentTrackNumber = n;
      return;
    }

    if (kind === "tag" && data.name === "Name" && this.currentTrackNumber != null) {
      const name = String(data.value ?? "");
      this.trackByNumber.set(this.currentTrackNumber, name);
      if (name.includes(FROM_CUSTOMER) || name === FROM_CUSTOMER) {
        this.fromCustomerTrack = this.currentTrackNumber;
      }
      if (name.includes(TO_CUSTOMER)) {
        // ignore; documented for clarity
      }
      return;
    }

    if (kind === "tag" && (data.name === "SimpleBlock" || data.name === "Block")) {
      const track = data.track;
      const payload = data.payload;
      if (track == null || !payload?.byteLength) return;

      const selected = this.resolveFromCustomerTrack();
      if (selected == null) {
        if (!this.fallbackWarned) {
          this.fallbackWarned = true;
          // Keep going with track 2 once we decide; first blocks may arrive before TrackEntry.
        }
        // Prefer track 2 before TrackName is known (Connect stereo MKV).
        if (track !== 2) return;
      } else if (track !== selected) {
        return;
      }

      this.pushAlignedPcm(Buffer.from(payload));
    }
  }

  private pushAlignedPcm(payload: Buffer): void {
    let pcm = payload;
    if (this.oddCarry) {
      pcm = Buffer.concat([this.oddCarry, pcm]);
      this.oddCarry = null;
    }
    if (pcm.length % 2 === 1) {
      this.oddCarry = pcm.subarray(pcm.length - 1);
      pcm = pcm.subarray(0, pcm.length - 1);
    }
    if (pcm.length) this.push(pcm);
  }

  private resolveFromCustomerTrack(): number | null {
    if (this.fromCustomerTrack != null) return this.fromCustomerTrack;
    for (const [num, name] of this.trackByNumber) {
      if (name.includes(FROM_CUSTOMER)) {
        this.fromCustomerTrack = num;
        return num;
      }
    }
    // Known Connect layout when tags are absent.
    if (this.trackByNumber.size === 0) return 2;
    return this.fromCustomerTrack;
  }
}

/** Convert an async iterable of MKV chunk bytes into PCM Uint8Array chunks. */
export async function* extractFromCustomerPcm(
  mkvChunks: AsyncIterable<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const extractor = new FromCustomerPcmExtractor();
  const queue: Uint8Array[] = [];
  let done = false;
  let error: Error | null = null;
  let wake: (() => void) | null = null;

  const notify = () => {
    wake?.();
    wake = null;
  };

  extractor.on("data", (buf: Buffer) => {
    queue.push(new Uint8Array(buf));
    notify();
  });
  extractor.on("error", (err: Error) => {
    error = err;
    done = true;
    notify();
  });
  extractor.on("end", () => {
    done = true;
    notify();
  });

  const writer = (async () => {
    try {
      for await (const chunk of mkvChunks) {
        if (signal?.aborted) break;
        if (!extractor.write(Buffer.from(chunk))) {
          await new Promise<void>((resolve) => extractor.once("drain", resolve));
        }
      }
    } finally {
      extractor.end();
    }
  })().catch((err: unknown) => {
    error = err instanceof Error ? err : new Error(String(err));
    done = true;
    notify();
  });

  try {
    while (!done || queue.length > 0) {
      if (signal?.aborted) break;
      if (error) throw error;
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      yield queue.shift()!;
    }
    if (error) throw error;
  } finally {
    signal?.throwIfAborted?.();
    await writer;
  }
}
