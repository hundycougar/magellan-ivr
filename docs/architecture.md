# Magellan architecture

## Overview

Magellan is a Node/TypeScript monorepo that explores remote IVRs through Amazon Connect:

1. **Dial** via Streams softphone (`mic` / `acxd-conference`) or `StartOutboundVoiceContact` (`acxd-direct`).  
2. **Hear** customer audio (KVS media streaming → Transcribe).  
3. **Act** — speak (mic Polly inject or Connect MessageParticipant) or send DTMF.  
4. **Map** — graph nodes (prompts) and edges (digits / speech intents); merge into per-number knowledge.  
5. **Plan / crawl** — classify IVR, build a testing plan, explore remaining branches one call at a time.

```text
  Web UI ──REST/SSE──► Server orchestrator
                           │
           ┌───────────────┼────────────────┐
           ▼               ▼                ▼
        Desktop         Hearing           Speech
      (Streams CCP)   (KVS→Transcribe)  (mic / Speak flow)
           │               │                │
           └───────────────┴── Amazon Connect ──┘
```

## Speech backends

| Backend | Path | Mid-call DTMF |
| --- | --- | --- |
| `mic` | Softphone + local Polly → virtual mic | Softphone `sendDigits` |
| `acxd-conference` | Softphone + conference Magellan-Speak DID/QC | Softphone `sendDigits` |
| `acxd-direct` | SOVC → Magellan-Speak-Outbound MessageParticipant loop | **None** |

`acxd-direct` / conference require `MAGELLAN_ACXD_SPEECH_WIRED=1` and Speak flow / queue IDs. Outbound TTS uses contact attributes `magellanSayPhrase` / `magellanPendingSay` (MessageParticipant, Polly Neural).

## Magellan-Speak-Outbound loop (`acxd-direct`)

1. Enable media streaming + copy `magellanMediaStreamArn` / start fragment into attributes.  
2. Set TTS voice (Joanna / Neural).  
3. Loop: if `magellanHangup=1` disconnect; if `magellanPendingSay=1` MessageParticipant plays phrase then clear pending; else Wait ~2s.

IVR recording + Contact Lens (RealTime + AutomatedInteraction) can be enabled on Speak flows — they cost extra; leave off when not needed for audit.

## Results model

Results are **number-centric**: merged call-flow graph, prompts library, intents, testing plan, exploration status, and learning log. Individual runs drill down from the log.

## Simulation

`MAGELLAN_MODE=simulation` uses `@magellan/sim` fake IVR trees — no AWS. Prefer this for CI and local UI work.
