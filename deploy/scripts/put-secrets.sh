#!/usr/bin/env bash
# S5-06: write the lab secrets to SSM Parameter Store as SecureString (architecture.md 9.5), and the
# chaos switch of staging as a String (D63).
# The owner runs it from Ubuntu WSL after `aws login` (docs/setup/aws.md). Values are read from stdin
# without echo and are never printed, logged or passed on a command line.
#
# Usage:
#   deploy/scripts/put-secrets.sh                 # every parameter, one prompt each
#   deploy/scripts/put-secrets.sh jwt_secret ...  # only the named parameters
#   deploy/scripts/put-secrets.sh --list          # print the parameter names and exit
# Piped stdin works too: one value per line, in the order of --list (or of the names given).
#
# An empty answer for a machine secret (marked "generated") stores a random 48-character value; for an
# optional one (Grafana GitHub sign-in) it leaves the parameter unchanged.
# /flashmart/staging/chaos_enabled (D63) is the game day chaos switch, not a secret: a String, "true"
# or "false", empty answer "false". Flip it for a game day with one command and a redeploy
# (deploy-staging.sh reads it at every deploy; docs/gamedays/GD-2.md):
#   aws ssm put-parameter --region ap-southeast-1 --name /flashmart/staging/chaos_enabled \
#     --type String --value true --overwrite
#   deploy/scripts/deploy-staging.sh <tag running now>
# /flashmart/staging/origin_verify_secret is created by Terraform (CloudFront, S5-07), and
# deployed_tag / previous_tag by deploy-staging.sh, so they are not asked here.
# Needs: AWS CLI v2, jq, openssl. Region: AWS_REGION (default ap-southeast-1).
set -euo pipefail

REGION="${AWS_REGION:-ap-southeast-1}"

# name|description|mode   mode: generate = empty answer generates a value, required = must be typed,
#                        optional = empty answer skips the parameter, flag = true or false (String,
#                        not encrypted), empty answer false
PARAMETERS=(
  "/flashmart/staging/postgres_password|PostgreSQL password|generate"
  "/flashmart/staging/jwt_secret|JWT secret for admin login (at least 32 characters)|generate"
  "/flashmart/staging/payment_hmac_secret|HMAC secret of payment callbacks|generate"
  "/flashmart/staging/admin_password_hash|Hash of the seeded admin password (npm run admin:hash -w @flashmart/api)|required"
  "/flashmart/staging/chaos_token|Token of the chaos endpoints|generate"
  "/flashmart/staging/revalidate_token|Token of the web revalidate endpoint (I-08)|generate"
  "/flashmart/staging/backup_healthchecks_ping_url|healthchecks.io ping URL of the daily pg_dump (S5-16)|required"
  "/flashmart/staging/chaos_enabled|Chaos switches for game days, true or false (D63)|flag"
  "/flashmart/monitoring/telegram_bot_token|Telegram bot token of Alertmanager|required"
  "/flashmart/monitoring/telegram_chat_id|Telegram chat id of Alertmanager|required"
  "/flashmart/monitoring/grafana_admin_password|Grafana admin password|generate"
  "/flashmart/monitoring/healthchecks_ping_url|healthchecks.io ping URL of the watchdog|required"
  "/flashmart/monitoring/grafana_github_client_id|Client id of the GitHub OAuth app of Grafana (S5-14)|optional"
  "/flashmart/monitoring/grafana_github_client_secret|Client secret of the GitHub OAuth app of Grafana|optional"
  "/flashmart/monitoring/grafana_github_admins|JSON list of GitHub logins with the Grafana Admin role, e.g. [\"owner\"]|optional"
  "/flashmart/monitoring/grafana_github_editors|JSON list of GitHub logins with the Editor role|optional"
  "/flashmart/monitoring/grafana_github_viewers|JSON list of GitHub logins with the Viewer role|optional"
)

die() {
  printf 'put-secrets: %s\n' "$*" >&2
  exit 1
}

for tool in aws jq openssl; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed"
done

if [ "${1:-}" = "--list" ]; then
  for entry in "${PARAMETERS[@]}"; do printf '%s\n' "${entry%%|*}"; done
  exit 0
fi

selected=()
if [ "$#" -eq 0 ]; then
  selected=("${PARAMETERS[@]}")
else
  for want in "$@"; do
    found=""
    for entry in "${PARAMETERS[@]}"; do
      name="${entry%%|*}"
      if [ "$want" = "$name" ] || [ "$want" = "${name##*/}" ]; then
        selected+=("$entry")
        found=1
      fi
    done
    [ -n "$found" ] || die "unknown parameter: $want (see --list)"
  done
fi

random_secret() {
  # 48 characters from [A-Za-z0-9]; no quote, no "$", safe in the host .env.
  local value=""
  while [ "${#value}" -lt 48 ]; do
    value+=$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9')
  done
  printf '%s' "${value:0:48}"
}

interactive=""
[ -t 0 ] && interactive=1

written=0
for entry in "${selected[@]}"; do
  IFS='|' read -r name description mode <<<"$entry"
  hint=""
  [ "$mode" = "generate" ] && hint=" [empty = generated]"
  [ "$mode" = "optional" ] && hint=" [empty = skip]"
  [ "$mode" = "flag" ] && hint=" [true or false, empty = false]"
  [ -n "$interactive" ] && printf '%s\n  %s%s: ' "$name" "$description" "$hint" >&2

  value=""
  IFS= read -rs value || true
  [ -n "$interactive" ] && printf '\n' >&2

  if [ -z "$value" ]; then
    if [ "$mode" = "optional" ]; then
      printf 'skipped %s\n' "$name" >&2
      continue
    fi
    if [ "$mode" = "flag" ]; then
      value=false
    else
      [ "$mode" = "generate" ] || die "$name is required"
      value=$(random_secret)
    fi
  fi
  if [ "$mode" = "flag" ] && [ "$value" != "true" ] && [ "$value" != "false" ]; then
    die "$name must be true or false"
  fi
  type=SecureString
  [ "$mode" = "flag" ] && type=String
  # The host bootstrap writes values as KEY='value' (modules/host/bootstrap.sh.tftpl).
  case "$value" in
    *"'"* | *$'\n'* | *$'\r'*) die "$name must not contain a single quote or a line break" ;;
  esac
  if [ "${name##*/}" = "jwt_secret" ] && [ "${#value}" -lt 32 ]; then
    die "$name must be at least 32 characters"
  fi

  # The value goes through the environment of jq and stdin of the AWS CLI, never through argv.
  NAME="$name" VALUE="$value" TYPE="$type" jq -n '{Name: env.NAME, Value: env.VALUE, Type: env.TYPE, Overwrite: true}' |
    aws ssm put-parameter --region "$REGION" --cli-input-json file:///dev/stdin --output text --query Version >/dev/null
  unset value
  written=$((written + 1))
  printf 'stored %s\n' "$name" >&2
done

printf 'put-secrets: %d parameter(s) written in %s\n' "$written" "$REGION" >&2
