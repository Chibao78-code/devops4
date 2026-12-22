#!/usr/bin/env bash
# S5-09: roll staging back to /flashmart/staging/previous_tag (architecture.md 10.2). It runs the same
# steps as deploy-staging.sh (origin secret check, pull, migrations, up, /readyz, invalidation /*), so
# afterwards deployed_tag is the old tag and previous_tag the one rolled back from. Migrations only add,
# so the older image works with the newer schema.
# Usage: deploy/scripts/rollback-staging.sh   (owner, Ubuntu WSL, after `aws login`)
set -euo pipefail

REGION="${AWS_REGION:-ap-southeast-1}"

PREVIOUS=$(aws ssm get-parameter --region "$REGION" --name /flashmart/staging/previous_tag \
  --query Parameter.Value --output text 2>/dev/null || true)
if [ -z "$PREVIOUS" ] || [ "$PREVIOUS" = "None" ]; then
  printf 'rollback-staging: /flashmart/staging/previous_tag is not set; nothing to roll back to\n' >&2
  exit 1
fi

printf 'rollback-staging: rolling back to %s\n' "$PREVIOUS" >&2
# Counted as a rollback in the DORA metrics (change failure rate, plan 13.1).
DEPLOY_KIND=rollback exec "$(dirname "$0")/deploy-staging.sh" "$PREVIOUS"
