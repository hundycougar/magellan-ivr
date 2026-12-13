# Deploy Magellan Connect resources

Idempotent, parameterized deploy for a **stranger’s** Amazon Connect instance. Nothing here hard-codes a personal account.

## Prerequisites

- AWS CLI v2 configured (`aws sts get-caller-identity` works)  
- Permissions to manage CloudFormation, IAM, Connect, S3 (optional), and (if used) Kinesis Video / Transcribe / Bedrock  
- An existing Connect **instance** (alias + id)  
- Optional: a claimed phone number to associate with Magellan-Speak-Inbound  
- Node 20+ (for flow upsert helper)

## Parameters

| Name | Env / flag | Example |
| --- | --- | --- |
| Region | `MAGELLAN_DEPLOY_REGION` / `--region` | `us-east-1` |
| Instance id | `CONNECT_INSTANCE_ID` / `--instance-id` | UUID |
| Instance alias | `CONNECT_INSTANCE_ALIAS` / `--alias` | `your-alias` |
| Naming prefix | `MAGELLAN_DEPLOY_PREFIX` / `--prefix` | `Magellan` |
| Stack name | `MAGELLAN_DEPLOY_STACK_NAME` | `magellan-ivr` |
| Outbound caller ID | `MAGELLAN_ACXD_OUTBOUND_CALLER_ID` | `+15555550111` |
| Speak DID (optional) | `MAGELLAN_ACXD_SPEAK_ENDPOINT_E164` | `+15555550122` |

## What gets created

**CloudFormation** (`deploy/cloudformation/magellan.yaml`):

- IAM role/policy for Magellan runtime (Connect, KVS, Transcribe, Bedrock invoke, optional S3)  
- Optional S3 bucket for call-recording copies (instance storage remains Connect-managed)  
- SSM parameters under `/magellan/<prefix>/…` for flow/queue IDs after upsert  

**AWS CLI upsert** (`deploy/scripts/upsert-connect-resources.sh`):

- Contact flows from `deploy/flows/*.json` (Inbound, Outbound, QueueFlow, QueueTransfer) with recording + Contact Lens toggles  
- Standard queue `<prefix>-Speak-Queue`  
- Queue + phone quick connects (if DID provided)  
- Optional phone number association to Inbound flow  

## Commands

```bash
# Validate templates / print plan (no AWS writes)
./deploy/scripts/deploy.sh dry-run

# Create/update stack + upsert Connect resources
./deploy/scripts/deploy.sh deploy \
  --region us-east-1 \
  --instance-id "$CONNECT_INSTANCE_ID" \
  --alias your-alias \
  --prefix Magellan

# Smoke: describe stack outputs, list Magellan flows, optional health curl
./deploy/scripts/deploy.sh verify

# Delete CFN stack (Connect flows/queues are left unless --purge-connect)
./deploy/scripts/deploy.sh teardown
```

Or: `make deploy` / `make verify` / `make teardown` / `make dry-run`.

## After deploy

1. Copy stack/SSM outputs into `.env.local` (`MAGELLAN_ACXD_SPEAK_FLOW_ID`, queue id, QC ARN, etc.).  
2. Set `MAGELLAN_ACXD_SPEECH_WIRED=1` only after a manual CCP/SOVC smoke.  
3. Approve Streams origin if using `mic`.  
4. Run `pnpm --filter @magellan/server dev` with `MAGELLAN_MODE=real`.

## Teardown notes

`teardown` removes the CloudFormation stack and IAM/S3 it owns. Connect flows, queues, and phone associations are **not** deleted by default (safe for shared instances). Pass `--purge-connect` to attempt deletion of resources tagged `magellan:prefix=<prefix>`.

## Cost

Contact Lens analytics and IVR recording on Speak flows incur Connect add-on charges. Disable analytics in flow templates before deploy if you only need mapping.
