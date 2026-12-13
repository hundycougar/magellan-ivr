import {
  DescribeContactCommand,
  GetContactAttributesCommand,
  ConnectClient,
} from "@aws-sdk/client-connect";
import {
  DescribeStreamCommand,
  GetDataEndpointCommand,
  KinesisVideoClient,
  ListStreamsCommand,
} from "@aws-sdk/client-kinesis-video";
import {
  GetMediaCommand,
  KinesisVideoMediaClient,
} from "@aws-sdk/client-kinesis-video-media";
import {
  KinesisVideoArchivedMediaClient,
  ListFragmentsCommand,
} from "@aws-sdk/client-kinesis-video-archived-media";
import type {
  KvsHearingConfig,
  MagellanKvsClient,
  ResolvedKvsStream,
} from "./types.js";

/** Flow JSONPath media attrs — NOT automatically returned by GetContactAttributes. */
export const MEDIA_STREAM_ARN_ATTR = "MediaStreams.Customer.Audio.StreamARN";
export const MEDIA_STREAM_FRAGMENT_ATTR =
  "MediaStreams.Customer.Audio.StartFragmentNumber";

/**
 * Custom contact attributes Magellan looks for after a Connect flow
 * "Set contact attributes" copies MediaStreams.* (recommended).
 */
export const MAGELLAN_STREAM_ARN_ATTR = "magellanMediaStreamArn";
export const MAGELLAN_STREAM_FRAGMENT_ATTR = "magellanMediaStartFragment";

export function streamNameForContact(
  prefix: string,
  contactId: string,
): string {
  return `${prefix}${contactId}`;
}

/** Parse `arn:…:stream/<name>/<creationEpoch>` → stream name. */
export function streamNameFromArn(streamArn: string): string | null {
  const marker = ":stream/";
  const idx = streamArn.indexOf(marker);
  if (idx < 0) return null;
  const rest = streamArn.slice(idx + marker.length);
  const name = rest.includes("/") ? rest.slice(0, rest.lastIndexOf("/")) : rest;
  return name || null;
}

export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    if (signal?.aborted) {
      clearTimeout(timer);
      reject(new Error("aborted"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function logResolve(contactId: string, message: string): void {
  console.info(`[hearing:kvs] contact=${contactId} ${message}`);
}

export interface ConnectStreamLookup {
  send: ConnectClient["send"];
}

function streamFromAttributeMap(
  map: Record<string, string>,
): ResolvedKvsStream | null {
  const streamArn =
    map[MAGELLAN_STREAM_ARN_ATTR] ??
    map[MEDIA_STREAM_ARN_ATTR] ??
    map["$.MediaStreams.Customer.Audio.StreamARN"] ??
    map.mediaStreamArn;
  const fragment =
    map[MAGELLAN_STREAM_FRAGMENT_ATTR] ??
    map[MEDIA_STREAM_FRAGMENT_ATTR] ??
    map["$.MediaStreams.Customer.Audio.StartFragmentNumber"] ??
    map.mediaStartFragment;
  if (!streamArn) return null;
  const streamName = streamNameFromArn(streamArn);
  if (!streamName) return null;
  return {
    streamName,
    streamArn,
    startFragmentNumber: fragment || undefined,
  };
}

/**
 * Connect assigns a pooled KVS stream on Start media streaming.
 * MediaStreams.* JSONPaths are available inside the flow; GetContactAttributes
 * only returns them if the flow copies them into contact attributes.
 * DescribeContact.Recordings often appears only after disconnect.
 */
export async function lookupAssignedMediaStream(
  connect: ConnectStreamLookup,
  instanceId: string,
  contactId: string,
): Promise<ResolvedKvsStream | null> {
  try {
    const attrs = await connect.send(
      new GetContactAttributesCommand({
        InstanceId: instanceId,
        InitialContactId: contactId,
      }),
    );
    const map = attrs.Attributes ?? {};
    const fromAttrs = streamFromAttributeMap(map);
    if (fromAttrs) {
      logResolve(
        contactId,
        `hit GetContactAttributes stream=${fromAttrs.streamName}`,
      );
      return fromAttrs;
    }
    logResolve(
      contactId,
      `GetContactAttributes empty keys=${Object.keys(map).join(",") || "(none)"}`,
    );
  } catch (err) {
    logResolve(
      contactId,
      `GetContactAttributes err=${err instanceof Error ? err.message : String(err)}`,
    );
  }

  try {
    const described = await connect.send(
      new DescribeContactCommand({
        InstanceId: instanceId,
        ContactId: contactId,
      }),
    );
    const recordings = described.Contact?.Recordings ?? [];
    logResolve(contactId, `DescribeContact recordings=${recordings.length}`);
    for (const rec of recordings) {
      if (rec.StorageType !== "KINESIS_VIDEO_STREAM" || !rec.Location) continue;
      if (rec.ParticipantType && rec.ParticipantType !== "CUSTOMER") continue;
      const streamName = streamNameFromArn(rec.Location);
      if (!streamName) continue;
      logResolve(contactId, `hit Recordings stream=${streamName}`);
      return {
        streamName,
        streamArn: rec.Location,
        startFragmentNumber: rec.FragmentStartNumber ?? undefined,
      };
    }
  } catch (err) {
    logResolve(
      contactId,
      `DescribeContact err=${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return null;
}

/**
 * During a live call, find which pooled stream is receiving fragments.
 * Needed because MediaStreams ARN is not in GetContactAttributes unless the
 * flow copies it, and Recordings often appear only after hangup.
 */
export async function discoverStreamByRecentFragments(
  kinesisVideo: Pick<KinesisVideoClient, "send">,
  config: Pick<KvsHearingConfig, "streamPrefix" | "region">,
  sinceMs: number,
  signal?: AbortSignal,
): Promise<ResolvedKvsStream | null> {
  if (signal?.aborted) throw new Error("aborted");

  const listed = await kinesisVideo.send(
    new ListStreamsCommand({
      StreamNameCondition: {
        ComparisonOperator: "BEGINS_WITH",
        ComparisonValue: config.streamPrefix,
      },
      MaxResults: 50,
    }),
  );
  const candidates = (listed.StreamInfoList ?? []).filter(
    (s) => s.StreamName && s.StreamARN,
  );
  if (candidates.length === 0) return null;

  const start = new Date(Math.max(0, sinceMs - 5_000));
  const end = new Date();

  // Parallelism cap — pool is ~50 streams on your-alias.
  const concurrency = 8;
  for (let i = 0; i < candidates.length; i += concurrency) {
    if (signal?.aborted) throw new Error("aborted");
    const batch = candidates.slice(i, i + concurrency);
    const hits = await Promise.all(
      batch.map(async (s) => {
        try {
          const ep = await kinesisVideo.send(
            new GetDataEndpointCommand({
              APIName: "LIST_FRAGMENTS",
              StreamARN: s.StreamARN!,
            }),
          );
          if (!ep.DataEndpoint) return null;
          const archived = new KinesisVideoArchivedMediaClient({
            region: config.region,
            endpoint: ep.DataEndpoint,
          });
          const frags = await archived.send(
            new ListFragmentsCommand({
              StreamARN: s.StreamARN!,
              MaxResults: 5,
              FragmentSelector: {
                FragmentSelectorType: "PRODUCER_TIMESTAMP",
                TimestampRange: {
                  StartTimestamp: start,
                  EndTimestamp: end,
                },
              },
            }),
          );
          const list = frags.Fragments ?? [];
          if (list.length === 0) return null;
          const first = [...list].sort((a, b) =>
            String(a.FragmentNumber ?? "").localeCompare(
              String(b.FragmentNumber ?? ""),
            ),
          )[0];
          return {
            streamName: s.StreamName!,
            streamArn: s.StreamARN!,
            startFragmentNumber: first?.FragmentNumber,
            fragmentCount: list.length,
          };
        } catch {
          return null;
        }
      }),
    );
    const hit = hits.find(Boolean);
    if (hit) {
      logResolve(
        "pool",
        `ListFragments hit stream=${hit.streamName} frags=${hit.fragmentCount}`,
      );
      return {
        streamName: hit.streamName,
        streamArn: hit.streamArn,
        startFragmentNumber: hit.startFragmentNumber,
      };
    }
  }
  return null;
}

export type GetMediaStartSelector = {
  StartSelectorType:
    | "FRAGMENT_NUMBER"
    | "SERVER_TIMESTAMP"
    | "EARLIEST"
    | "NOW";
  AfterFragmentNumber?: string;
  StartTimestamp?: Date;
};

/**
 * Choose GetMedia start. Prefer SERVER_TIMESTAMP at call start so early IVR is
 * included without AfterFragmentNumber=N-1 (that can start mid-cluster and feed
 * garbage into Transcribe → event-stream "Invalid checksum").
 *
 * Connect samples pass StartFragmentNumber as AfterFragmentNumber as-is
 * (exclusive: start after that fragment). Use that when no sinceMs.
 * Retries may pass preferLiveTip to attach at NOW.
 */
export function buildGetMediaStartSelector(input: {
  startFragmentNumber?: string;
  sinceMs?: number;
  preferLiveTip?: boolean;
}): GetMediaStartSelector {
  if (input.preferLiveTip) {
    return { StartSelectorType: "NOW" };
  }
  if (input.sinceMs !== undefined && Number.isFinite(input.sinceMs)) {
    return {
      StartSelectorType: "SERVER_TIMESTAMP",
      // Slightly before dial/early_media so the first spoken fragment is included.
      StartTimestamp: new Date(Math.max(0, input.sinceMs - 2_000)),
    };
  }
  if (input.startFragmentNumber) {
    return {
      StartSelectorType: "FRAGMENT_NUMBER",
      // Connect realtime-transcription uses StartFragmentNumber as-is.
      AfterFragmentNumber: input.startFragmentNumber,
    };
  }
  return { StartSelectorType: "EARLIEST" };
}

/**
 * Resolve the Connect live-media KVS stream for a contact, retrying until it
 * appears (Start media streaming may lag dial / early media).
 *
 * Polls GetContactAttributes every resolveRetryMs (~250ms). Expensive pool
 * ListFragments / legacy DescribeStream run less often so attrs win quickly.
 */
export async function resolveContactStream(
  kinesisVideo: Pick<KinesisVideoClient, "send">,
  config: Pick<
    KvsHearingConfig,
    | "streamPrefix"
    | "resolveTimeoutMs"
    | "resolveRetryMs"
    | "connectInstanceId"
    | "region"
  >,
  contactId: string,
  signal?: AbortSignal,
  connect?: ConnectStreamLookup,
  options?: { sinceMs?: number },
): Promise<ResolvedKvsStream> {
  const legacyName = streamNameForContact(config.streamPrefix, contactId);
  const deadline = Date.now() + config.resolveTimeoutMs;
  const sinceMs = options?.sinceMs ?? Date.now();
  let lastError: unknown;
  let attempt = 0;
  /** Run ListFragments / legacy about once per second when retry is 250ms. */
  const heavyEvery = Math.max(
    1,
    Math.round(1_000 / Math.max(1, config.resolveRetryMs)),
  );
  const hasConnectLookup = Boolean(connect && config.connectInstanceId);

  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("aborted while resolving KVS stream");
    attempt += 1;

    if (hasConnectLookup) {
      try {
        const assigned = await lookupAssignedMediaStream(
          connect!,
          config.connectInstanceId,
          contactId,
        );
        if (assigned) return assigned;
      } catch (err) {
        lastError = err;
      }
    }

    // Fast-poll attrs when Connect is configured; otherwise run discovery every try.
    const runHeavy =
      !hasConnectLookup || attempt === 1 || attempt % heavyEvery === 0;
    if (runHeavy) {
      // Live discovery: which pooled stream has fragments since dial.
      try {
        const pooled = await discoverStreamByRecentFragments(
          kinesisVideo,
          config,
          sinceMs,
          signal,
        );
        if (pooled) return pooled;
        logResolve(
          contactId,
          `attempt=${attempt} ListFragments: no recent pool hit`,
        );
      } catch (err) {
        lastError = err;
        logResolve(
          contactId,
          `ListFragments err=${err instanceof Error ? err.message : String(err)}`,
        );
      }

      try {
        const described = await kinesisVideo.send(
          new DescribeStreamCommand({ StreamName: legacyName }),
        );
        const streamArn = described.StreamInfo?.StreamARN;
        if (streamArn) {
          logResolve(contactId, `legacy DescribeStream hit ${legacyName}`);
          return { streamName: legacyName, streamArn };
        }
      } catch (err) {
        lastError = err;
        try {
          const listed = await kinesisVideo.send(
            new ListStreamsCommand({
              StreamNameCondition: {
                ComparisonOperator: "BEGINS_WITH",
                ComparisonValue: legacyName,
              },
              MaxResults: 5,
            }),
          );
          const hit = listed.StreamInfoList?.find(
            (s) => s.StreamName === legacyName && s.StreamARN,
          );
          if (hit?.StreamARN && hit.StreamName) {
            return { streamName: hit.StreamName, streamArn: hit.StreamARN };
          }
        } catch (listErr) {
          lastError = listErr;
        }
      }
    } else if (attempt === 2 || attempt % heavyEvery === 2) {
      logResolve(
        contactId,
        `attempt=${attempt} waiting for magellanMediaStreamArn attrs (fast poll)`,
      );
    }
    await sleep(config.resolveRetryMs, signal);
  }

  const detail =
    lastError instanceof Error ? lastError.message : String(lastError ?? "");
  throw new Error(
    `KVS stream not available for contact ${contactId} within ${config.resolveTimeoutMs}ms (checked GetContactAttributes, DescribeContact.Recordings, pool ListFragments, legacy ${legacyName}). ${detail} Prefer Set contact attributes from $.MediaStreams.Customer.Audio.* after Start media streaming.`,
  );
}

export function createAwsKvsClient(config: KvsHearingConfig): MagellanKvsClient {
  const control = new KinesisVideoClient({ region: config.region });
  const connect = new ConnectClient({ region: config.region });

  return {
    async resolveStream(
      contactId: string,
      signal?: AbortSignal,
      sinceMs?: number,
    ): Promise<ResolvedKvsStream> {
      return resolveContactStream(
        control,
        config,
        contactId,
        signal,
        connect,
        { sinceMs: sinceMs ?? Date.now() },
      );
    },

    async *getMediaChunks(
      stream: ResolvedKvsStream,
      signal: AbortSignal,
      options?: { sinceMs?: number; preferLiveTip?: boolean },
    ): AsyncIterable<Uint8Array> {
      const endpoint = await control.send(
        new GetDataEndpointCommand({
          APIName: "GET_MEDIA",
          StreamARN: stream.streamArn,
        }),
      );
      if (!endpoint.DataEndpoint) {
        throw new Error(`GetDataEndpoint returned empty for ${stream.streamName}`);
      }

      const media = new KinesisVideoMediaClient({
        region: config.region,
        endpoint: endpoint.DataEndpoint,
      });

      const startSelector = buildGetMediaStartSelector({
        startFragmentNumber: stream.startFragmentNumber,
        sinceMs: options?.sinceMs,
        preferLiveTip: options?.preferLiveTip,
      });
      logResolve(
        stream.streamName,
        `GetMedia StartSelectorType=${startSelector.StartSelectorType}` +
          (startSelector.AfterFragmentNumber
            ? ` AfterFragmentNumber=${startSelector.AfterFragmentNumber}`
            : "") +
          (startSelector.StartTimestamp
            ? ` StartTimestamp=${startSelector.StartTimestamp.toISOString()}`
            : ""),
      );

      const out = await media.send(
        new GetMediaCommand({
          StreamARN: stream.streamArn,
          StartSelector: startSelector,
        }),
      );

      const payload = out.Payload;
      if (!payload) {
        throw new Error(`GetMedia returned no Payload for ${stream.streamName}`);
      }

      const iterable = payload as AsyncIterable<Uint8Array>;
      for await (const chunk of iterable) {
        if (signal.aborted) break;
        if (chunk?.byteLength) {
          yield chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        }
      }
    },
  };
}
