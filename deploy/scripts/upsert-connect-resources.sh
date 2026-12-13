#!/usr/bin/env bash
# Create or update Magellan Speak Connect flows + queue (idempotent by name).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REGION=us-east-1
INSTANCE_ID=
PREFIX=Magellan
ALIAS=your-alias
PURGE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --instance-id) INSTANCE_ID="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --alias) ALIAS="$2"; shift 2 ;;
    --purge) PURGE=1; shift ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$INSTANCE_ID" ]]; then
  echo "--instance-id required" >&2
  exit 2
fi

export AWS_REGION="$REGION"

find_flow_id() {
  local name="$1" type="$2"
  aws connect list-contact-flows --instance-id "$INSTANCE_ID" --contact-flow-types "$type" \
    --query "ContactFlowSummaryList[?Name=='$name'].Id | [0]" --output text 2>/dev/null || true
}

upsert_flow() {
  local file="$1"
  local name type desc content_json
  name="$(python3 -c "import json;print(json.load(open('$file'))['Name'])")"
  type="$(python3 -c "import json;print(json.load(open('$file'))['Type'])")"
  desc="$(python3 -c "import json;print(json.load(open('$file')).get('Description',''))")"
  # Prefix the published name
  local pub_name="${PREFIX}-${name#Magellan-}"
  content_json="$(python3 -c "import json;print(json.dumps(json.load(open('$file'))['Content']))")"
  local existing
  existing="$(find_flow_id "$pub_name" "$type")"
  if [[ "$existing" == "None" || -z "$existing" ]]; then
    echo "Creating flow $pub_name ($type)"
    local out id
    out="$(aws connect create-contact-flow \
      --instance-id "$INSTANCE_ID" \
      --name "$pub_name" \
      --type "$type" \
      --description "$desc" \
      --content "$content_json" \
      --tags "magellan:prefix=$PREFIX")"
    id="$(python3 -c "import json,sys;print(json.load(sys.stdin)['ContactFlowId'])" <<<"$out")"
  else
    echo "Updating flow $pub_name ($existing)"
    aws connect update-contact-flow-content \
      --instance-id "$INSTANCE_ID" \
      --contact-flow-id "$existing" \
      --content "$content_json" >/dev/null
    id="$existing"
  fi
  # Publish
  aws connect update-contact-flow-metadata \
    --instance-id "$INSTANCE_ID" \
    --contact-flow-id "$id" \
    --name "$pub_name" \
    --description "$desc" >/dev/null 2>&1 || true
  # Store in SSM
  aws ssm put-parameter \
    --name "/magellan/$PREFIX/flow/${name}" \
    --type String --value "$id" --overwrite >/dev/null
  echo "  -> $id"
}

find_queue_id() {
  local name="$1"
  aws connect list-queues --instance-id "$INSTANCE_ID" --queue-types STANDARD \
    --query "QueueSummaryList[?Name=='$name'].Id | [0]" --output text 2>/dev/null || true
}

upsert_queue() {
  local qname="${PREFIX}-Speak-Queue"
  local existing hours
  existing="$(find_queue_id "$qname")"
  hours="$(aws connect list-hours-of-operations --instance-id "$INSTANCE_ID" \
    --query 'HoursOfOperationSummaryList[0].Id' --output text)"
  if [[ "$existing" == "None" || -z "$existing" ]]; then
    echo "Creating queue $qname"
    local out
    out="$(aws connect create-queue \
      --instance-id "$INSTANCE_ID" \
      --name "$qname" \
      --hours-of-operation-id "$hours" \
      --tags "magellan:prefix=$PREFIX")"
    existing="$(python3 -c "import json,sys;print(json.load(sys.stdin)['QueueId'])" <<<"$out")"
  else
    echo "Queue exists $qname ($existing)"
  fi
  aws ssm put-parameter --name "/magellan/$PREFIX/queue/Speak-Queue" \
    --type String --value "$existing" --overwrite >/dev/null
  echo "  -> $existing"
}

if [[ "$PURGE" == "1" ]]; then
  echo "Purge mode: listing Magellan-tagged resources (manual delete may still be required)."
  aws connect list-contact-flows --instance-id "$INSTANCE_ID" \
    --query "ContactFlowSummaryList[?starts_with(Name, '$PREFIX')].[Name,Id]" --output table || true
  exit 0
fi

echo "Upserting Magellan Connect resources on instance $INSTANCE_ID ($ALIAS) prefix=$PREFIX"
for f in "$ROOT"/deploy/flows/Magellan-Speak-*.json; do
  upsert_flow "$f"
done
upsert_queue
echo "Done. Wire IDs into .env.local from SSM /magellan/$PREFIX/…"
