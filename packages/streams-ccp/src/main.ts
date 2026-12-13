/**
 * Magellan Streams CCP desktop for Connect instance your-alias (us-east-1).
 *
 * Confirmed CCP path (Streams docs / AWS upgrade guide): 
 *   https://your-alias.my.connect.aws/ccp-v2/
 *
 * Implements dial (agent.connect per-run E.164), early_media + connected
 * call_state, sendDigits with configurable gapAfterMs, mute, hangup.
 * Bridges to Magellan server over WebSocket (/ws/desktop).
 */

export {};

import {
  mapOutboundContactPhase,
  resolveGapAfterMs,
} from "./call-state";
import { chooseHangupAction, isBenignHangupError } from "./hangup";
// Bundle locally — jsDelivr path amazon-connect-streams.min.js 404s;
// the npm package ships release/connect-streams-min.js. Instance
// /connect/static/connect-streams-min.js redirects to login.
import streamsSdkUrl from "amazon-connect-streams/release/connect-streams-min.js?url";

declare global {
  interface Window {
    connect?: {
      core: {
        initCCP: (container: HTMLElement, options: Record<string, unknown>) => void;
        getFrameMediaDevices?: () => Promise<
          Array<{ deviceId: string; kind: string; label: string }>
        >;
      };
      agent: (cb: (agent: ConnectAgent) => void) => void;
      contact: (cb: (contact: ConnectContact) => void) => void;
      Endpoint: {
        byPhoneNumber: (e164: string) => unknown;
      };
      EndpointType?: { PHONE_NUMBER?: string; QUEUE?: string; AGENT?: string };
      ConnectionType?: {
        INBOUND?: string;
        OUTBOUND?: string;
        MONITORING?: string;
        AGENT?: string;
      };
      ContactType?: { VOICE?: string };
      AgentStateType?: { ROUTABLE?: string };
    };
  }
}

interface ConnectEndpoint {
  endpointARN?: string;
  name?: string;
  type?: string;
  phoneNumber?: string;
  queue?: string;
}

interface ConnectAgent {
  connect: (
    endpoint: unknown,
    opts?: {
      queueARN?: string;
      success?: () => void;
      failure?: (e: unknown) => void;
    },
  ) => void;
  getContacts: () => ConnectContact[];
  getAllQueueARNs?: () => string[];
  getEndpoints?: (
    queueARNs: string | string[],
    callbacks: {
      success?: (data: { endpoints?: ConnectEndpoint[] }) => void;
      failure?: (e: unknown) => void;
    },
  ) => void;
  getConfiguration?: () => {
    username?: string;
    softphoneEnabled?: boolean;
    routingProfile?: { name?: string; defaultOutboundQueue?: { name?: string; queueARN?: string } };
  };
  getState?: () => { name?: string; type?: string };
  mute?: () => void;
  unmute?: () => void;
  setMicrophoneDevice?: (deviceId: string) => void;
  onLocalMediaStreamCreated?: (cb: () => void) => void;
  onRefresh?: (cb: (agent: ConnectAgent) => void) => void;
  onStateChange?: (cb: (evt: { newState?: { name?: string } }) => void) => void;
}

interface ConnectContact {
  getContactId: () => string;
  getType?: () => string;
  isInbound?: () => boolean;
  getStatus?: () => { type?: string };
  getAgentConnection: () => ConnectConnection | null;
  getConnections?: () => ConnectConnection[];
  getInitialConnection?: () => ConnectConnection | null;
  addConnection?: (
    endpoint: unknown,
    opts?: { success?: () => void; failure?: (e: unknown) => void },
  ) => void;
  conferenceConnections?: (opts?: {
    success?: () => void;
    failure?: (e: unknown) => void;
  }) => void;
  isMultiPartyConferenceEnabled?: () => boolean;
  onConnecting: (cb: () => void) => void;
  onConnected: (cb: () => void) => void;
  onEnded: (cb: () => void) => void;
  onMissed?: (cb: () => void) => void;
  onRefresh?: (cb: () => void) => void;
  clear: (opts?: { success?: () => void; failure?: (e: unknown) => void }) => void;
}

interface ConnectConnection {
  getConnectionId: () => string;
  getStatus?: () => { type?: string };
  getType?: () => string;
  isActive?: () => boolean;
  getEndpoint?: () => { phoneNumber?: string; name?: string; type?: string };
  sendDigits: (
    digits: string,
    opts?: { success?: () => void; failure?: (e: unknown) => void },
  ) => void;
  destroy?: (opts?: {
    success?: () => void;
    failure?: (e: unknown) => void;
  }) => void;
  mute?: () => void;
  unmute?: () => void;
}

type BridgeServerMessage =
  | {
      type: "command";
      commandId: string;
      runId: string;
      name:
        | "dial"
        | "send_digits"
        | "say"
        | "conference_speak"
        | "hangup"
        | "mute"
        | "unmute";
      payload: Record<string, unknown>;
    }
  | {
      type: "config";
      timing: { toneGapAfterMs: number };
      connect: { ccpUrl: string; region: string; approvedOrigin: string };
    }
  | { type: "ping" };

const DEFAULT_CCP = "https://your-alias.my.connect.aws/ccp-v2/";
const DEFAULT_GAP_MS = 400;

const logEl = document.getElementById("log")!;
const statusEl = document.getElementById("status")!;
const ccpUrlInput = document.getElementById("ccpUrl") as HTMLInputElement;
const bridgeUrlInput = document.getElementById("bridgeUrl") as HTMLInputElement;
const gapInput = document.getElementById("gapMs") as HTMLInputElement;
const connectBtn = document.getElementById("connectBtn")!;
const originHint = document.getElementById("originHint")!;

let agent: ConnectAgent | null = null;
let activeContact: ConnectContact | null = null;
let ws: WebSocket | null = null;
let currentRunId = "system";
let pendingDialRunId: string | null = null;
let configuredGapMs = Number(localStorage.getItem("magellan.gapMs") ?? DEFAULT_GAP_MS);
let agentUser = "streams-ccp";

function log(line: string): void {
  logEl.textContent += `${new Date().toISOString()} ${line}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function loadStreamsSdk(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.connect) {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = streamsSdkUrl;
    s.onload = () => resolve();
    s.onerror = () =>
      reject(new Error("Failed to load amazon-connect-streams"));
    document.head.appendChild(s);
  });
}

function sendEvent(
  name: string,
  payload: Record<string, unknown>,
  runId = currentRunId,
): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(
    JSON.stringify({
      type: "event",
      runId,
      name,
      contactId: activeContact?.getContactId() ?? null,
      payload,
    }),
  );
}

function sendAck(
  runId: string,
  commandId: string,
  ok: boolean,
  detail?: string,
): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: "command_ack", runId, commandId, ok, detail }));
}

function sendError(
  runId: string | undefined,
  code: string,
  message: string,
  retryable: boolean,
): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: "error", runId, code, message, retryable }));
}

function isOutboundContact(contact: ConnectContact): boolean {
  if (typeof contact.isInbound === "function") {
    try {
      return !contact.isInbound();
    } catch {
      // fall through
    }
  }
  const t = contact.getType?.()?.toLowerCase?.() ?? "";
  return t.includes("outbound") || pendingDialRunId !== null;
}

function wireContact(contact: ConnectContact, runId: string): void {
  activeContact = contact;
  currentRunId = runId;
  const outbound = isOutboundContact(contact);

  contact.onConnecting(() => {
    const state = mapOutboundContactPhase({
      phase: "connecting",
      isOutbound: outbound,
    });
    setStatus(`call_state=${state}`);
    sendEvent(
      "call_state",
      {
        state,
        contactId: contact.getContactId(),
        detail: outbound ? "outbound early media / connecting" : "connecting",
      },
      runId,
    );
    tryMute();
  });

  contact.onConnected(() => {
    const conn = contact.getAgentConnection();
    setStatus("call_state=connected");
    sendEvent(
      "call_state",
      {
        state: "connected",
        contactId: contact.getContactId(),
        connectionId: conn?.getConnectionId(),
      },
      runId,
    );
    tryMute();
  });

  contact.onEnded(() => {
    setStatus("call_state=ended");
    sendEvent(
      "call_state",
      { state: "ended", contactId: contact.getContactId() },
      runId,
    );
    if (activeContact?.getContactId() === contact.getContactId()) {
      activeContact = null;
    }
    if (pendingDialRunId === runId) pendingDialRunId = null;
  });

  contact.onMissed?.(() => {
    sendEvent(
      "call_state",
      {
        state: "error",
        contactId: contact.getContactId(),
        detail: "missed",
      },
      runId,
    );
    sendError(runId, "contact_missed", "Contact missed", true);
  });

  contact.onRefresh?.(() => {
    const st = contact.getStatus?.()?.type;
    if (st) log(`contact refresh status=${st}`);
  });
}

function tryMute(): void {
  try {
    activeContact?.getAgentConnection()?.mute?.();
    agent?.mute?.();
  } catch {
    // best-effort; DTMF path should keep mic muted
  }
}

function getSoftphoneConnection(): ConnectConnection {
  const conn = activeContact?.getAgentConnection();
  if (!conn) {
    throw new Error(
      "No agent softphone connection. Wait for early_media/connected, and confirm softphone (not desk phone).",
    );
  }
  return conn;
}

async function handleCommand(msg: Extract<BridgeServerMessage, { type: "command" }>): Promise<void> {
  if (!agent || !window.connect) {
    throw new Error("CCP agent not ready. Log into CCP and go Available.");
  }
  currentRunId = msg.runId;

  if (msg.name === "dial") {
    const destinationE164 = String(msg.payload.destinationE164 ?? "");
    if (!destinationE164.startsWith("+")) {
      throw new Error(`destinationE164 must be E.164 (got ${destinationE164})`);
    }
    const queueArn = msg.payload.queueArn
      ? String(msg.payload.queueArn)
      : agent.getConfiguration?.()?.routingProfile?.defaultOutboundQueue?.queueARN;

    pendingDialRunId = msg.runId;
    const state = mapOutboundContactPhase({
      phase: "dial_requested",
      isOutbound: true,
    });
    setStatus(`dialing ${destinationE164}`);
    sendEvent(
      "call_state",
      { state, detail: `dialing ${destinationE164}` },
      msg.runId,
    );

    const endpoint = window.connect.Endpoint.byPhoneNumber(destinationE164);
    await new Promise<void>((resolve, reject) => {
      agent!.connect(endpoint, {
        queueARN: queueArn,
        success: () => {
          log(`agent.connect accepted ${destinationE164}`);
          resolve();
        },
        failure: (e) => {
          pendingDialRunId = null;
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      });
    });
    sendAck(msg.runId, msg.commandId, true, "dial_accepted");
    return;
  }

  if (msg.name === "send_digits") {
    const digits = String(msg.payload.digits ?? "");
    const stepId = String(msg.payload.stepId ?? "");
    if (!digits) throw new Error("send_digits requires digits");
    const conn = getSoftphoneConnection();
    const gap = resolveGapAfterMs(msg.payload.gapAfterMs, configuredGapMs);

    await new Promise<void>((resolve, reject) => {
      conn.sendDigits(digits, {
        success: () => resolve(),
        failure: (e) =>
          reject(e instanceof Error ? e : new Error(String(e))),
      });
    });

    sendEvent(
      "digit_sent",
      {
        digits,
        stepId,
        clientTs: new Date().toISOString(),
        gapAfterMs: gap,
      },
      msg.runId,
    );
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    sendAck(msg.runId, msg.commandId, true, `digits=${digits}`);
    return;
  }

  if (msg.name === "say") {
    const text = String(msg.payload.text ?? "");
    const stepId = String(msg.payload.stepId ?? "");
    const prefer = String(msg.payload.preferVirtualMic ?? "MagellanTTS");
    // Unmute so TTS on the virtual mic is transmitted.
    try {
      activeContact?.getAgentConnection()?.unmute?.();
      agent.unmute?.();
    } catch {
      // ignore
    }
    await preferMicrophoneLabel(prefer);
    sendEvent(
      "say_started",
      { text, stepId, clientTs: new Date().toISOString() },
      msg.runId,
    );
    // Audio is played server-side into the MagellanTTS null sink; CCP only
    // needs the mic pointed at that monitor source.
    sendEvent(
      "say_finished",
      { text, stepId, clientTs: new Date().toISOString() },
      msg.runId,
    );
    sendAck(msg.runId, msg.commandId, true, `say_prep=${text.slice(0, 40)}`);
    return;
  }

  if (msg.name === "conference_speak") {
    await handleConferenceSpeak(msg);
    return;
  }

  if (msg.name === "hangup") {
    await hangupActiveContact(msg.runId, msg.commandId);
    return;
  }

  if (msg.name === "mute") {
    tryMute();
    sendAck(msg.runId, msg.commandId, true, "muted");
    return;
  }

  if (msg.name === "unmute") {
    try {
      activeContact?.getAgentConnection()?.unmute?.();
      agent.unmute?.();
    } catch {
      // ignore
    }
    sendAck(msg.runId, msg.commandId, true, "unmuted");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function findThirdPartyConnection(
  contact: ConnectContact,
): ConnectConnection | null {
  const agentConnId = contact.getAgentConnection()?.getConnectionId?.();
  const initialId = contact.getInitialConnection?.()?.getConnectionId?.();
  const conns = contact.getConnections?.() ?? [];
  for (const c of conns) {
    const id = c.getConnectionId?.();
    if (!id) continue;
    if (agentConnId && id === agentConnId) continue;
    if (initialId && id === initialId) continue;
    const type = String(c.getType?.() ?? "").toLowerCase();
    // Prefer explicit third-party / outbound legs when typed.
    if (
      type.includes("outbound") ||
      type.includes("third") ||
      !type ||
      type === "undefined"
    ) {
      return c;
    }
  }
  // Fallback: any non-agent non-initial connection.
  for (const c of conns) {
    const id = c.getConnectionId?.();
    if (!id) continue;
    if (agentConnId && id === agentConnId) continue;
    if (initialId && id === initialId) continue;
    return c;
  }
  return null;
}

async function waitForThirdPartyConnected(
  contact: ConnectContact,
  timeoutMs: number,
): Promise<ConnectConnection> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const third = findThirdPartyConnection(contact);
    const status = String(third?.getStatus?.()?.type ?? "").toLowerCase();
    if (
      third &&
      (status.includes("connected") ||
        status === "connected" ||
        third.isActive?.())
    ) {
      return third;
    }
    // Connecting is progress; keep waiting.
    await sleep(400);
  }
  throw new Error(
    `conference_speak: third-party connection not connected within ${timeoutMs}ms`,
  );
}

async function resolveSpeakEndpoint(payload: Record<string, unknown>): Promise<{
  endpoint: unknown;
  source: string;
}> {
  const qcArn = String(payload.speakQuickConnectArn ?? "").trim();
  const e164 = String(payload.speakEndpointE164 ?? "").trim();
  // Prefer Magellan-Speak-QC (QUEUE / flow-backed) over phone DID loop.
  const preferNames = [
    "Magellan-Speak-QC",
    "Magellan-Speak-Phone-QC",
  ];

  if (agent?.getEndpoints && agent.getAllQueueARNs) {
    const queueArns = agent.getAllQueueARNs();
    const endpoints = await new Promise<ConnectEndpoint[]>((resolve, reject) => {
      agent!.getEndpoints!(queueArns, {
        success: (data) => resolve(data.endpoints ?? []),
        failure: (e) =>
          reject(e instanceof Error ? e : new Error(String(e))),
      });
    });
    log(
      `conference_speak getEndpoints count=${endpoints.length} names=${endpoints
        .map((e) => e.name)
        .filter(Boolean)
        .slice(0, 12)
        .join(",")}`,
    );

    const byArn = qcArn
      ? endpoints.find((e) => e.endpointARN === qcArn)
      : undefined;
    if (byArn) {
      return {
        endpoint: byArn,
        source: `qc-arn:${byArn.name || qcArn}`,
      };
    }

    for (const name of preferNames) {
      const hit = endpoints.find(
        (e) => String(e.name ?? "").toLowerCase() === name.toLowerCase(),
      );
      if (hit) {
        return {
          endpoint: hit,
          source: `qc-name:${hit.name}`,
        };
      }
    }

    // Any Magellan Speak QC
    const magellan = endpoints.find((e) =>
      String(e.name ?? "")
        .toLowerCase()
        .includes("magellan-speak"),
    );
    if (magellan) {
      return {
        endpoint: magellan,
        source: `qc-fuzzy:${magellan.name}`,
      };
    }
  }

  if (e164.startsWith("+") && window.connect?.Endpoint?.byPhoneNumber) {
    return {
      endpoint: window.connect.Endpoint.byPhoneNumber(e164),
      source: `did:${e164}`,
    };
  }

  throw new Error(
    "conference_speak: no Magellan-Speak QC in agent endpoints and no speakEndpointE164; " +
      "confirm Magellan-Speak-QC is on BasicQueue / routing profile",
  );
}

async function conferenceWithRetry(
  contact: ConnectContact,
  attempts = 5,
): Promise<void> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await new Promise<void>((resolve, reject) => {
        contact.conferenceConnections!({
          success: () => resolve(),
          failure: (e) =>
            reject(e instanceof Error ? e : new Error(String(e))),
        });
      });
      return;
    } catch (err) {
      lastErr = err;
      const msg = String(err);
      log(`conference_speak conference attempt ${i + 1}/${attempts} failed: ${msg}`);
      if (!/InvalidState|invalid contact state/i.test(msg)) throw err;
      await sleep(800);
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error(String(lastErr ?? "conferenceConnections failed"));
}

async function handleConferenceSpeak(
  msg: Extract<BridgeServerMessage, { type: "command" }>,
): Promise<void> {
  const contact = activeContact;
  if (!contact) {
    throw new Error("conference_speak requires an active contact");
  }
  if (!contact.addConnection || !contact.conferenceConnections) {
    throw new Error("Streams contact missing addConnection/conferenceConnections");
  }
  if (!agent) {
    throw new Error("conference_speak requires CCP agent");
  }

  const text = String(msg.payload.text ?? "");
  const stepId = String(msg.payload.stepId ?? "");
  const resolved = await resolveSpeakEndpoint(msg.payload);
  const multiparty = contact.isMultiPartyConferenceEnabled?.();
  log(
    `conference_speak start step=${stepId} source=${resolved.source} multiparty=${String(multiparty)} text=${text.slice(0, 60)}`,
  );
  sendEvent(
    "say_started",
    {
      text,
      stepId,
      backend: "acxd-conference",
      source: resolved.source,
      clientTs: new Date().toISOString(),
    },
    msg.runId,
  );

  // Mute agent mic so remote IVR hears Speak leg TTS, not agent noise.
  tryMute();

  const beforeIds = new Set(
    (contact.getConnections?.() ?? []).map((c) => c.getConnectionId()),
  );

  await new Promise<void>((resolve, reject) => {
    contact.addConnection!(resolved.endpoint, {
      success: () => resolve(),
      failure: (e) =>
        reject(e instanceof Error ? e : new Error(String(e))),
    });
  });
  log(`conference_speak addConnection accepted via ${resolved.source}`);

  // Join as soon as the third leg is up so Magellan Speak TTS mixes before Exit.
  const third = await waitForThirdPartyConnected(contact, 25_000);
  log(
    `conference_speak third party connected id=${third.getConnectionId()} status=${third.getStatus?.()?.type}`,
  );

  await conferenceWithRetry(contact);
  log("conference_speak conferenceConnections joined");

  // Magellan-Speak-Inbound / QueueTransfer→Inbound speaks then disconnects.
  const holdMs = Math.min(25_000, 5_000 + Math.ceil(text.length * 80));
  await sleep(holdMs);

  // Drop third-party leg if still up.
  const still = findThirdPartyConnection(contact);
  if (still?.destroy) {
    const stillId = still.getConnectionId();
    if (!beforeIds.has(stillId)) {
      await new Promise<void>((resolve) => {
        still.destroy!({
          success: () => resolve(),
          failure: () => resolve(),
        });
      });
      log(`conference_speak destroyed third party ${stillId}`);
    }
  }

  try {
    activeContact?.getAgentConnection()?.unmute?.();
    agent?.unmute?.();
  } catch {
    // ignore
  }

  sendEvent(
    "say_finished",
    {
      text,
      stepId,
      backend: "acxd-conference",
      source: resolved.source,
      clientTs: new Date().toISOString(),
    },
    msg.runId,
  );
  sendAck(
    msg.runId,
    msg.commandId,
    true,
    `conference_speak=${resolved.source} holdMs=${holdMs}`,
  );
}

async function preferMicrophoneLabel(labelHint: string): Promise<void> {
  if (!agent || !window.connect?.core?.getFrameMediaDevices) return;
  try {
    const devices = await window.connect.core.getFrameMediaDevices();
    const inputs = (devices ?? []).filter(
      (d: { kind?: string }) => d.kind === "audioinput",
    );
    const match = inputs.find((d: { label?: string }) =>
      String(d.label ?? "")
        .toLowerCase()
        .includes(labelHint.toLowerCase()),
    );
    if (!match?.deviceId) {
      log(`say: no mic matching "${labelHint}" (pick MagellanTTS in CCP once)`);
      return;
    }
    const apply = () => {
      try {
        agent?.setMicrophoneDevice?.(match.deviceId);
        log(`say: setMicrophoneDevice → ${match.label ?? match.deviceId}`);
      } catch (err) {
        log(`say: setMicrophoneDevice failed: ${String(err)}`);
      }
    };
    apply();
    agent.onLocalMediaStreamCreated?.(() => apply());
  } catch (err) {
    log(`say: getFrameMediaDevices failed: ${String(err)}`);
  }
}

async function hangupActiveContact(
  runId: string,
  commandId: string,
): Promise<void> {
  const contact = activeContact;
  const conn = contact?.getAgentConnection() ?? null;
  const action = chooseHangupAction({
    hasContact: Boolean(contact),
    contactStatusType: contact?.getStatus?.()?.type,
    connectionStatusType: conn?.getStatus?.()?.type,
  });

  if (action.kind === "noop") {
    sendAck(runId, commandId, true, action.reason);
    return;
  }

  try {
    if (action.kind === "destroy_connection") {
      if (!conn?.destroy) {
        throw new Error(
          "No agent connection.destroy() while contact is live/talking",
        );
      }
      log(`hangup via connection.destroy (${action.reason})`);
      await new Promise<void>((resolve, reject) => {
        conn.destroy!({
          success: () => resolve(),
          failure: (e) =>
            reject(e instanceof Error ? e : new Error(String(e))),
        });
      });
      // After the live leg ends, clear ACW if still present.
      const after = activeContact;
      const afterStatus = normalizeMaybe(after?.getStatus?.()?.type);
      if (
        after &&
        (afterStatus === "ENDED" ||
          afterStatus === "ACW" ||
          afterStatus === "")
      ) {
        try {
          await new Promise<void>((resolve, reject) => {
            after.clear({
              success: () => resolve(),
              failure: (e) =>
                reject(e instanceof Error ? e : new Error(String(e))),
            });
          });
        } catch (clearErr) {
          if (!isBenignHangupError(clearErr)) {
            log(`post-destroy clear skipped: ${String(clearErr)}`);
          }
        }
      }
      sendAck(runId, commandId, true, `destroy_connection:${action.reason}`);
      return;
    }

    log(`hangup via contact.clear (${action.reason})`);
    await new Promise<void>((resolve, reject) => {
      contact!.clear({
        success: () => resolve(),
        failure: (e) =>
          reject(e instanceof Error ? e : new Error(String(e))),
      });
    });
    sendAck(runId, commandId, true, `clear_contact:${action.reason}`);
  } catch (err) {
    if (isBenignHangupError(err) || !activeContact) {
      sendAck(runId, commandId, true, "already_ended");
      return;
    }
    throw err;
  }
}

function normalizeMaybe(raw: string | null | undefined): string {
  return (raw ?? "").trim().toUpperCase();
}

function refreshAgentStatus(): void {
  if (!agent) return;
  const st = agent.getState?.();
  const cfg = agent.getConfiguration?.();
  agentUser = cfg?.username ?? agentUser;
  const softphone = cfg?.softphoneEnabled;
  setStatus(
    `agent=${agentUser} state=${st?.name ?? "?"} softphone=${softphone ?? "?"} gapMs=${configuredGapMs}`,
  );
  if (softphone === false) {
    log("WARNING: softphoneEnabled=false. sendDigits requires softphone.");
  }
}

connectBtn.addEventListener("click", async () => {
  try {
    await loadStreamsSdk();
    const container = document.getElementById("ccp")!;
    const ccpUrl =
      ccpUrlInput.value.trim() ||
      localStorage.getItem("magellan.ccpUrl") ||
      DEFAULT_CCP;
    ccpUrlInput.value = ccpUrl;
    localStorage.setItem("magellan.ccpUrl", ccpUrl);

    configuredGapMs = Number(gapInput.value || configuredGapMs || DEFAULT_GAP_MS);
    localStorage.setItem("magellan.gapMs", String(configuredGapMs));

    window.connect!.core.initCCP(container, {
      ccpUrl,
      region: "us-east-1",
      loginPopup: true,
      loginPopupAutoClose: true,
      softphone: {
        allowFramedSoftphone: true,
        allowEarlyGum: true,
        disableRingtone: false,
      },
      pageOptions: {
        enableAudioDeviceSettings: true,
        enablePhoneTypeSettings: true,
      },
    });

    window.connect!.agent((a) => {
      agent = a;
      refreshAgentStatus();
      log("agent ready");
      a.onRefresh?.(() => refreshAgentStatus());
      a.onStateChange?.((evt) => {
        log(`agent state → ${evt.newState?.name ?? "?"}`);
        refreshAgentStatus();
      });
      // Re-hello with real username once known
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "hello",
            sessionId: crypto.randomUUID(),
            agentUser,
          }),
        );
      }
    });

    window.connect!.contact((c) => {
      const runId = pendingDialRunId ?? currentRunId;
      wireContact(c, runId);
      log(`contact ${c.getContactId()} type=${c.getType?.() ?? "?"}`);
    });

    const bridgeUrl = bridgeUrlInput.value.trim();
    localStorage.setItem("magellan.bridgeUrl", bridgeUrl);
    ws = new WebSocket(bridgeUrl);
    ws.onopen = () => {
      log("bridge connected");
      ws?.send(
        JSON.stringify({
          type: "hello",
          sessionId: crypto.randomUUID(),
          agentUser,
        }),
      );
    };
    ws.onmessage = (ev) => {
      void (async () => {
        try {
          const msg = JSON.parse(String(ev.data)) as BridgeServerMessage;
          if (msg.type === "config") {
            if (msg.timing?.toneGapAfterMs != null) {
              configuredGapMs = msg.timing.toneGapAfterMs;
              gapInput.value = String(configuredGapMs);
              localStorage.setItem("magellan.gapMs", String(configuredGapMs));
            }
            if (msg.connect?.ccpUrl && !ccpUrlInput.value) {
              ccpUrlInput.value = msg.connect.ccpUrl;
            }
            log(
              `config gapMs=${configuredGapMs} approvedOrigin=${msg.connect?.approvedOrigin ?? "?"}`,
            );
            refreshAgentStatus();
            return;
          }
          if (msg.type === "ping") {
            return;
          }
          if (msg.type === "command") {
            log(`cmd ${msg.name} run=${msg.runId.slice(0, 8)}`);
            try {
              await handleCommand(msg);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              log(`command error ${message}`);
              sendAck(msg.runId, msg.commandId, false, message);
              sendError(msg.runId, "command_failed", message, true);
            }
          }
        } catch (err) {
          log(`bridge message error ${String(err)}`);
        }
      })();
    };
    ws.onclose = () => {
      log("bridge closed");
      setStatus("bridge disconnected");
    };
    ws.onerror = () => log("bridge socket error");
  } catch (err) {
    log(String(err));
  }
});

// Defaults on load
ccpUrlInput.value =
  localStorage.getItem("magellan.ccpUrl") || DEFAULT_CCP;
bridgeUrlInput.value =
  localStorage.getItem("magellan.bridgeUrl") || "ws://127.0.0.1:8787/ws/desktop";
gapInput.value = String(configuredGapMs);
originHint.textContent = window.location.origin;

log(
  `Ready. CCP default ${DEFAULT_CCP}. Add approved origin ${window.location.origin} on your-alias, softphone agent Available, then Connect.`,
);
setStatus("idle");
