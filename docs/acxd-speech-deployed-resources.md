# Magellan Speak — resource checklist (template)

Fill this after running `./deploy/scripts/deploy.sh deploy` on **your** instance. Do not commit filled copies with real account IDs.

| Resource | Name pattern | Id (after deploy) |
| --- | --- | --- |
| Queue | `<prefix>-Speak-Queue` | |
| Inbound flow | `<prefix>-Speak-Inbound` | |
| Outbound flow | `<prefix>-Speak-Outbound` | |
| Queue flow | `<prefix>-Speak-QueueFlow` | |
| Queue transfer | `<prefix>-Speak-QueueTransfer` | |
| Queue QC | `<prefix>-Speak-QC` | |
| Phone QC | `<prefix>-Speak-Phone-QC` | |
| Speak DID (optional) | E.164 | |
| SOVC queue (outbound) | often BasicQueue or Speak queue | |
| IAM role | `<stack>-MagellanRuntimeRole-*` | |

### Flow behavior (shipped templates)

All Speak flows start with **UpdateContactRecordingAndAnalyticsBehavior** (Agent+Customer voice, IVR recording, Contact Lens RealTime + AutomatedInteraction — edit templates to disable).

- **Inbound:** default `magellanSayPhrase` → Joanna Neural → MessageParticipant → disconnect  
- **Outbound:** media streaming → attribute copy → voice → loop on `magellanHangup` / `magellanPendingSay`  
- **QueueTransfer / QueueFlow:** recording → hold / transfer helpers  

See `deploy/flows/` and `docs/deploy.md`.
