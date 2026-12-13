#!/usr/bin/env bash
# Magellan IVR deploy / verify / teardown / dry-run
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ACTION="${1:-}"
shift || true

REGION="${MAGELLAN_DEPLOY_REGION:-${AWS_REGION:-us-east-1}}"
PREFIX="${MAGELLAN_DEPLOY_PREFIX:-Magellan}"
STACK="${MAGELLAN_DEPLOY_STACK_NAME:-magellan-ivr}"
INSTANCE_ID="${CONNECT_INSTANCE_ID:-}"
ALIAS="${CONNECT_INSTANCE_ALIAS:-your-alias}"
CREATE_BUCKET="${MAGELLAN_DEPLOY_CREATE_BUCKET:-false}"
PURGE_CONNECT=0
DRY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --stack) STACK="$2"; shift 2 ;;
    --instance-id) INSTANCE_ID="$2"; shift 2 ;;
    --alias) ALIAS="$2"; shift 2 ;;
    --create-bucket) CREATE_BUCKET=true; shift ;;
    --purge-connect) PURGE_CONNECT=1; shift ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

export AWS_REGION="$REGION"
CFN="$ROOT/deploy/cloudformation/magellan.yaml"

need_instance() {
  if [[ -z "$INSTANCE_ID" ]]; then
    echo "CONNECT_INSTANCE_ID / --instance-id required for this action" >&2
    exit 2
  fi
}

cfn_deploy() {
  local extra=()
  if [[ "$DRY" == "1" ]]; then
    aws cloudformation validate-template --template-body "file://$CFN" --region "$REGION" >/dev/null
    echo "[dry-run] validated $CFN"
    echo "[dry-run] would deploy stack=$STACK region=$REGION prefix=$PREFIX instance=$INSTANCE_ID alias=$ALIAS"
    return 0
  fi
  need_instance
  aws cloudformation deploy \
    --template-file "$CFN" \
    --stack-name "$STACK" \
    --region "$REGION" \
    --capabilities CAPABILITY_NAMED_IAM \
    --parameter-overrides \
      "Prefix=$PREFIX" \
      "InstanceId=$INSTANCE_ID" \
      "InstanceAlias=$ALIAS" \
      "CreateArtifactsBucket=$CREATE_BUCKET"
}

upsert_connect() {
  if [[ "$DRY" == "1" ]]; then
    echo "[dry-run] would upsert Connect flows/queue under prefix=$PREFIX"
    ls "$ROOT/deploy/flows"
    return 0
  fi
  need_instance
  bash "$ROOT/deploy/scripts/upsert-connect-resources.sh" \
    --region "$REGION" \
    --instance-id "$INSTANCE_ID" \
    --prefix "$PREFIX" \
    --alias "$ALIAS"
}

verify() {
  echo "== AWS identity =="
  aws sts get-caller-identity --region "$REGION" || true
  echo "== Stack =="
  aws cloudformation describe-stacks --stack-name "$STACK" --region "$REGION" \
    --query 'Stacks[0].{Status:StackStatus,Outputs:Outputs}' --output table 2>/dev/null \
    || echo "(stack not found — run deploy first)"
  if [[ -n "$INSTANCE_ID" ]]; then
    echo "== Connect flows matching $PREFIX =="
    aws connect list-contact-flows --instance-id "$INSTANCE_ID" --region "$REGION" \
      --query "ContactFlowSummaryList[?starts_with(Name, '$PREFIX')].[Name,Id,Type]" --output table \
      || true
  fi
  if curl -sf "http://127.0.0.1:${PORT:-8787}/api/health" >/dev/null 2>&1; then
    echo "== Local Magellan health =="
    curl -sS "http://127.0.0.1:${PORT:-8787}/api/health"
    echo
  else
    echo "(local Magellan server not running on :${PORT:-8787} — skip health)"
  fi
}

teardown() {
  if [[ "$DRY" == "1" ]]; then
    echo "[dry-run] would delete stack $STACK"
    [[ "$PURGE_CONNECT" == "1" ]] && echo "[dry-run] would purge Connect resources tagged magellan:prefix=$PREFIX"
    return 0
  fi
  aws cloudformation delete-stack --stack-name "$STACK" --region "$REGION"
  aws cloudformation wait stack-delete-complete --stack-name "$STACK" --region "$REGION" || true
  if [[ "$PURGE_CONNECT" == "1" ]]; then
    echo "WARNING: --purge-connect deletes Magellan-named flows/queues; implement carefully for shared instances."
    need_instance
    bash "$ROOT/deploy/scripts/upsert-connect-resources.sh" \
      --region "$REGION" --instance-id "$INSTANCE_ID" --prefix "$PREFIX" --purge || true
  fi
}

case "$ACTION" in
  dry-run)
    DRY=1
    cfn_deploy
    upsert_connect
    ;;
  deploy)
    cfn_deploy
    upsert_connect
    verify
    ;;
  verify)
    verify
    ;;
  teardown)
    teardown
    ;;
  *)
    cat <<EOF
Usage: $0 {dry-run|deploy|verify|teardown} [options]

Options:
  --region REGION
  --instance-id UUID
  --alias ALIAS
  --prefix PREFIX          (default Magellan)
  --stack NAME             (default magellan-ivr)
  --create-bucket
  --purge-connect          (teardown only; destructive)
EOF
    exit 2
    ;;
esac
