# Magellan IVR

Open-source **Amazon Connect IVR dialer and mapper**. Magellan dials a destination, **hears** the far-party IVR (Kinesis Video Streams → Amazon Transcribe), **speaks** (Polly / Connect MessageParticipant) or sends DTMF, builds a menu graph, classifies the IVR, proposes a testing plan, and crawls branches one call at a time.

Simulation mode runs end-to-end with **no AWS credentials**.

## Quickstart (simulation)

```bash
# Node 20+ and pnpm 9+
pnpm install
pnpm build
pnpm test

# API + orchestrator
pnpm --filter @magellan/server dev

# Web UI (another terminal)
pnpm --filter @magellan/web dev
```

Open http://localhost:5173 → **Start** → leave destination as the example placeholder → **Speech discovery** or **Adaptive** → watch **Live**, then **Results** (per-number knowledge).

Copy `.env.example` to `.env.local` when you move beyond simulation.

## Real mode (your Connect instance)

1. Deploy Connect resources (flows, queue, IAM) — see **[docs/deploy.md](docs/deploy.md)**.  
2. Fill `.env.local` from `.env.example` (`CONNECT_INSTANCE_ID`, CCP URL, Speak flow / queue IDs, AWS credentials or profile).  
3. Approve the Streams CCP origin (`CONNECT_APPROVED_ORIGIN`, default `http://localhost:5174`) on your instance.  
4. `MAGELLAN_MODE=real` and choose a speech backend:

| Backend | Needs softphone | Mid-call DTMF | Typical use |
| --- | --- | --- | --- |
| `mic` (default) | Yes (Streams CCP) | Yes | Digit menus + mic TTS |
| `acxd-conference` | Yes | Yes | Softphone + Speak conference leg |
| `acxd-direct` | No | **No** | Speech-only / SOVC automation |

```bash
export MAGELLAN_MODE=real
export AWS_REGION=us-east-1
# …plus Connect + Magellan IDs from deploy output / .env.local
pnpm --filter @magellan/server dev
pnpm --filter @magellan/streams-ccp dev   # if using mic / conference
pnpm --filter @magellan/web dev
```

One-shot SOVC speak (no UI):

```bash
node scripts/acxd-direct-sovc.mjs --phrase "reservations" --dest +15555550100
```

## Packages

| Package | Role |
| --- | --- |
| `@magellan/core` | Types, config, store interfaces |
| `@magellan/server` | Orchestrator, REST/SSE API, adapters |
| `@magellan/web` | Operator UI (Start / Live / Results / History) |
| `@magellan/streams-ccp` | Softphone CCP page |
| `@magellan/sim` | Fake IVR for simulation |

## Deploy / verify / teardown

```bash
# Parameterized CloudFormation + Connect flow upsert (dry-run first)
./deploy/scripts/deploy.sh dry-run
./deploy/scripts/deploy.sh deploy
./deploy/scripts/deploy.sh verify
./deploy/scripts/deploy.sh teardown
```

Details: [docs/deploy.md](docs/deploy.md). Architecture: [docs/architecture.md](docs/architecture.md).

## Safety

- **Never commit** `.env`, `.env.local`, API keys, or `data/` run artifacts (gitignored).  
- Example destination in docs/UI defaults is `+15555550100` (placeholder). Point real runs at numbers you are authorized to call.  
- Contact Lens + IVR recording on Speak flows incur extra cost — enable only where needed.

## License

No license file is included in this snapshot. Add one before redistributing if required by your organization.
