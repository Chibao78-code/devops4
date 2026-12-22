#!/usr/bin/env bash
# S5-16: daily pg_dump of the staging database to S3 (architecture.md 9.7, docs/runbooks/restore.md).
# Runs ON the staging host from the systemd timer flashmart-backup-postgres (deploy/terraform/envs/lab),
# as root, in the repository checkout. Reads from the host .env (written at first boot from Parameter
# Store): BACKUP_BUCKET, BACKUP_HEALTHCHECKS_PING_URL, AWS_REGION. The dump goes to
# s3://$BACKUP_BUCKET/postgres/flashmart-<UTC time>.dump (custom format, pg_restore); S3 lifecycle
# deletes it after 7 days. healthchecks.io gets /start, then success or /fail, so a missing or failed
# backup alerts by itself.
set -euo pipefail

ENV_FILE="${FLASHMART_ENV_FILE:-/opt/flashmart/.env}"

# Values are stored as KEY='value' (modules/host/bootstrap.sh.tftpl); read one without sourcing the file.
env_value() {
  sed -n "s/^$1='\(.*\)'\$/\1/p" "$ENV_FILE" | tail -n 1
}

BUCKET=$(env_value BACKUP_BUCKET)
PING_URL=$(env_value BACKUP_HEALTHCHECKS_PING_URL)
REGION=$(env_value AWS_REGION)
REGION="${REGION:-ap-southeast-1}"
[ -n "$BUCKET" ] || {
  echo "backup-postgres: BACKUP_BUCKET is missing in $ENV_FILE" >&2
  exit 1
}

ping_hc() {
  # Best effort: a healthchecks.io outage must not fail the backup itself.
  [ -n "$PING_URL" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "$PING_URL$1" || echo "backup-postgres: heartbeat $1 failed" >&2
}

dump=$(mktemp /var/tmp/flashmart-pgdump.XXXXXX)
cleanup() { rm -f "$dump"; }
trap cleanup EXIT
trap 'ping_hc /fail' ERR

ping_hc /start
key="postgres/flashmart-$(date -u +%Y%m%dT%H%M%SZ).dump"

# pg_dump runs inside the postgres container over the local socket; POSTGRES_USER and POSTGRES_DB are
# the container's own variables. Dump to a file first so a failed dump never reaches S3.
# shellcheck disable=SC2016 # expanded by sh inside the container
flashmart-compose exec -T postgres sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$dump"
[ -s "$dump" ] || {
  echo "backup-postgres: empty dump" >&2
  false
}

aws s3 cp --region "$REGION" --only-show-errors "$dump" "s3://$BUCKET/$key"
echo "backup-postgres: uploaded s3://$BUCKET/$key ($(stat -c %s "$dump") bytes)"
ping_hc ""
