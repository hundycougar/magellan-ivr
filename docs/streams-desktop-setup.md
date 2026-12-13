# Streams desktop setup

Use this when Magellan speech backend is `mic` or `acxd-conference`.

## Prerequisites

- Amazon Connect instance with outbound calling enabled  
- Agent user + routing profile that can place outbound calls  
- Approved origin matching `CONNECT_APPROVED_ORIGIN` (default `http://localhost:5174`)  
- CCP URL: `https://<alias>.my.connect.aws/ccp-v2/`

## Steps

1. AWS Console → Amazon Connect → your region → your instance → **Approved origins** → add the Magellan Streams origin.  
2. Ensure the agent’s queue presents a valid outbound caller ID.  
3. Copy `.env.example` → `.env.local` and set `CONNECT_INSTANCE_ID`, `CONNECT_CCP_URL`, and AWS credentials/profile.  
4. Start Magellan server + Streams CCP + web UI.  
5. Open the Streams page, log into CCP, wait until Magellan reports `desktopReady`.  
6. Start a run from the web UI.

## Media streaming (hearing)

Outbound whisper / customer queue flows must enable **media streaming** for the customer audio leg so Magellan can resolve the KVS stream (see `docs/deploy.md`). Keep instance-specific flow backups outside git.
