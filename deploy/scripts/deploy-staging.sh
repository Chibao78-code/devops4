#!/usr/bin/env bash
# S5-09: deploy an image tag to the staging host (architecture.md 10.2). Run by the owner from Ubuntu
# WSL after `aws login`:
#   deploy/scripts/deploy-staging.sh sha-1a2b3c4      # a tag pushed by .github/workflows/images.yml
# Steps:
#   1. stop unless /flashmart/staging/origin_verify_secret holds at least 32 characters (an empty value
#      silently turns off the X-Origin-Verify check of Caddy, S1-10 BR-G33);
#   2. SSM send-command on the staging host: set IMAGE_TAG and CHAOS_ENABLED (from
#      /flashmart/staging/chaos_enabled, D63; missing means false), docker compose pull, run the
#      migrations, docker compose up, wait until /readyz of every service answers;
#   3. CloudFront invalidation /* (cached HTML points to /_next/static files of the old build);
#   4. store deployed_tag and previous_tag in Parameter Store.
# On the host, after step 2, the DORA metrics of the deploy are written for node_exporter's textfile
# collector (deploy/scripts/lib/deploy-metrics.sh, dashboard flashmart-dora, plan 13.1).
# Environment: AWS_REGION (default ap-southeast-1), STAGING_INSTANCE_ID (default: the running instance
# tagged Role=app, Env=staging), DEPLOY_TIMEOUT_SECONDS (default 900), DEPLOY_KIND (deploy, or rollback
# from rollback-staging.sh), COMMIT_TIMESTAMP (Unix seconds of the tag's commit; default: from the local
# git clone, which also gives the full commit SHA; without either the lead time of this deploy is unknown).
# Needs: AWS CLI v2, jq; git for the lead time.
set -euo pipefail

REGION="${AWS_REGION:-ap-southeast-1}"
KIND="${DEPLOY_KIND:-deploy}"
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
TIMEOUT="${DEPLOY_TIMEOUT_SECONDS:-900}"
PREFIX=/flashmart/staging

die() {
  printf 'deploy-staging: %s\n' "$*" >&2
  exit 1
}
log() { printf 'deploy-staging: %s\n' "$*" >&2; }

[ "$#" -eq 1 ] || die "usage: $0 <image tag, for example sha-1a2b3c4>"
TAG="$1"
[[ "$TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || die "invalid image tag: $TAG"
case "$KIND" in deploy | rollback) ;; *) die "DEPLOY_KIND must be deploy or rollback" ;; esac

# DORA lead time (plan 13.1): the commit of a sha-<commit>[-variant] tag and its commit time.
COMMIT=unknown
COMMIT_TS="${COMMIT_TIMESTAMP:-}"
if [[ "$TAG" =~ ^sha-([0-9a-f]{7,40}) ]]; then
  COMMIT="${BASH_REMATCH[1]}"
  if command -v git >/dev/null 2>&1 &&
    full=$(git -C "$SCRIPT_DIR" rev-parse --verify --quiet "$COMMIT^{commit}" 2>/dev/null); then
    COMMIT="$full"
    [ -n "$COMMIT_TS" ] || COMMIT_TS=$(git -C "$SCRIPT_DIR" show -s --format=%ct "$full")
  fi
fi
[[ -z "$COMMIT_TS" || "$COMMIT_TS" =~ ^[0-9]{9,11}$ ]] || die "COMMIT_TIMESTAMP must be Unix seconds"
[ -n "$COMMIT_TS" ] || log "commit time of $TAG unknown: this deploy gets no lead time (set COMMIT_TIMESTAMP)"

for tool in aws jq; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed"
done

get_param() { # name [--with-decryption]; prints the value, or nothing when the parameter does not exist
  aws ssm get-parameter --region "$REGION" --name "$PREFIX/$1" "${@:2}" \
    --query Parameter.Value --output text 2>/dev/null || true
}

# 1. The origin secret must be set before anything changes. The value is only measured, never printed.
secret=$(get_param origin_verify_secret --with-decryption)
if [ "${#secret}" -lt 32 ]; then
  die "$PREFIX/origin_verify_secret is empty or shorter than 32 characters; run terraform apply first"
fi
unset secret

DISTRIBUTION_ID=$(get_param cloudfront_distribution_id)
[ -n "$DISTRIBUTION_ID" ] || die "$PREFIX/cloudfront_distribution_id is missing; run terraform apply first"
CURRENT_TAG=$(get_param deployed_tag)

# D63: the game day chaos switch is read at every deploy, so flipping it needs a redeploy and no
# Terraform change (docs/gamedays). Only true or false: anything else would stop every service at start.
CHAOS_ENABLED=$(get_param chaos_enabled)
case "$CHAOS_ENABLED" in
  '' | None) CHAOS_ENABLED=false ;;
  true | false) ;;
  *) die "$PREFIX/chaos_enabled must be true or false" ;;
esac

INSTANCE_ID="${STAGING_INSTANCE_ID:-}"
if [ -z "$INSTANCE_ID" ]; then
  INSTANCE_ID=$(aws ec2 describe-instances --region "$REGION" \
    --filters Name=tag:Role,Values=app Name=tag:Env,Values=staging Name=instance-state-name,Values=running \
    --query 'Reservations[].Instances[].InstanceId' --output text)
fi
[[ "$INSTANCE_ID" =~ ^i-[0-9a-f]+$ ]] || die "no single running staging instance found (got: '${INSTANCE_ID}'); start it or set STAGING_INSTANCE_ID"

log "$KIND of $TAG to $INSTANCE_ID (running now: ${CURRENT_TAG:-none}, chaos_enabled=$CHAOS_ENABLED, commit $COMMIT)"

# 2. Commands run as root on the host; flashmart-compose is the wrapper written at first boot
# (deploy/terraform/modules/host/bootstrap.sh.tftpl). The tag is validated above.
# AWS-RunShellScript runs the commands with `sh -c <script file>`, which is dash on Ubuntu 24.04: POSIX
# sh only (dash rejects `set -o pipefail` and stops before the first command).
read -r -d '' REMOTE <<EOF || true
set -eu
ENV_FILE=/opt/flashmart/.env
TAG=$(printf '%q' "$TAG")
CHAOS=$CHAOS_ENABLED
grep -Eq "^ORIGIN_VERIFY_SECRET='.{32,}'\$" "\$ENV_FILE" || { echo "ORIGIN_VERIFY_SECRET missing in \$ENV_FILE" >&2; exit 1; }
set_env() { # KEY VALUE; both validated above (no quote, no slash)
  if grep -q "^\$1=" "\$ENV_FILE"; then
    sed -i "s/^\$1=.*/\$1='\$2'/" "\$ENV_FILE"
  else
    printf "%s='%s'\n" "\$1" "\$2" >>"\$ENV_FILE"
  fi
}
set_env IMAGE_TAG "\$TAG"
set_env CHAOS_ENABLED "\$CHAOS"
flashmart-compose pull --quiet
flashmart-compose run --rm migrate
flashmart-compose up -d --wait --remove-orphans
for port in 9401 9402 9403 9404; do
  ok=""
  for _ in \$(seq 1 60); do
    if curl -fsS -m 3 -o /dev/null "http://127.0.0.1:\$port/readyz"; then ok=1; break; fi
    sleep 2
  done
  [ -n "\$ok" ] || { echo "readyz on port \$port did not answer" >&2; exit 1; }
done
# DORA metrics (plan 13.1): a failure here is reported but does not fail the deploy.
$(cat "$SCRIPT_DIR/lib/deploy-metrics.sh")
write_deploy_metrics /var/lib/flashmart/textfile "$KIND" "$TAG" "$COMMIT" "$COMMIT_TS" "\$(date +%s)" ||
  echo "deploy metrics not written" >&2
echo "ready: \$TAG"
EOF

COMMAND_ID=$(aws ssm send-command --region "$REGION" --instance-ids "$INSTANCE_ID" \
  --document-name AWS-RunShellScript --comment "flashmart deploy $TAG" --timeout-seconds 60 \
  --parameters "$(jq -n --arg script "$REMOTE" --arg timeout "$TIMEOUT" \
    '{commands: [$script], executionTimeout: [$timeout]}')" \
  --query Command.CommandId --output text)
log "SSM command $COMMAND_ID"

deadline=$((SECONDS + TIMEOUT + 60))
status=Pending
while :; do
  sleep 10
  status=$(aws ssm get-command-invocation --region "$REGION" --command-id "$COMMAND_ID" \
    --instance-id "$INSTANCE_ID" --query Status --output text 2>/dev/null || echo Pending)
  case "$status" in
    Pending | InProgress | Delayed) ;;
    *) break ;;
  esac
  [ "$SECONDS" -lt "$deadline" ] || die "timed out waiting for SSM command $COMMAND_ID"
done

aws ssm get-command-invocation --region "$REGION" --command-id "$COMMAND_ID" --instance-id "$INSTANCE_ID" \
  --query '[StandardOutputContent, StandardErrorContent]' --output text >&2 || true
[ "$status" = Success ] || die "deploy of $TAG failed on the host (status $status); staging may run a mix, run rollback-staging.sh"

# 3. Invalidate everything: one wildcard path counts as one of the 1000 free paths per month.
INVALIDATION_ID=$(aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION_ID" \
  --invalidation-batch "$(jq -n --arg ref "flashmart-deploy-$TAG-$(date +%s)" \
    '{Paths: {Quantity: 1, Items: ["/*"]}, CallerReference: $ref}')" \
  --query Invalidation.Id --output text)
log "CloudFront invalidation $INVALIDATION_ID (/*)"

# 4. Remember what runs now and what ran before (rollback-staging.sh deploys previous_tag).
if [ -n "$CURRENT_TAG" ] && [ "$CURRENT_TAG" != "None" ] && [ "$CURRENT_TAG" != "$TAG" ]; then
  aws ssm put-parameter --region "$REGION" --name "$PREFIX/previous_tag" --type String \
    --value "$CURRENT_TAG" --overwrite >/dev/null
fi
aws ssm put-parameter --region "$REGION" --name "$PREFIX/deployed_tag" --type String \
  --value "$TAG" --overwrite >/dev/null
log "done: deployed_tag=$TAG previous_tag=${CURRENT_TAG:-unchanged}"
