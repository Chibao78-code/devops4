#!/usr/bin/env bash
# Game day switches (architecture.md section 8, plan 8.1): list, enable and disable the chaos faults
# of one service through /internal/chaos on its internal port. chaos.ps1 is the same for Windows.
#
# Usage:
#   deploy/scripts/chaos.sh [--service api|payment-mock|web] [--url URL] list
#   deploy/scripts/chaos.sh [--service ...] enable <fault>=<value> [<fault>=<value> ...]
#   deploy/scripts/chaos.sh [--service ...] disable [<fault> ...]     # no fault: every fault off
# Examples (GD-2, then the end of the game day):
#   deploy/scripts/chaos.sh --service payment-mock enable payment_latency_ms=8000 payment_error_rate=0.3
#   deploy/scripts/chaos.sh --service payment-mock disable
#
# The token comes from the environment variable CHAOS_TOKEN only. It is never printed, and it is
# passed to curl on stdin, so it does not show in the process list either. The service must run
# with CHAOS_ENABLED=true outside production; otherwise the endpoint answers 404.
#
# Local: the internal ports of architecture.md 3.4 (api 9402, payment-mock 9404, web 9401), or --url
# (CHAOS_URL) for other ports, e.g. --url http://127.0.0.1:9802 for the dev-worker ports.
# Staging: the internal ports are not public. Forward one through SSM in another terminal
# (AWS CLI v2 and the Session Manager plugin, after `aws login`):
#   aws ssm start-session --region ap-southeast-1 --target <staging instance id> \
#     --document-name AWS-StartPortForwardingSession \
#     --parameters '{"portNumber":["9402"],"localPortNumber":["19402"]}'
# then read the token without echoing it and point the script at the forwarded port:
#   CHAOS_TOKEN=$(aws ssm get-parameter --region ap-southeast-1 --name /flashmart/staging/chaos_token \
#     --with-decryption --query Parameter.Value --output text)
#   export CHAOS_TOKEN
#   deploy/scripts/chaos.sh --url http://127.0.0.1:19402 enable redis_quota_after=500
# Only loopback URLs are accepted: the token never travels in plain HTTP to another machine.
# Needs: curl. Prints the JSON answer of the endpoint (fault values, never the token).
set -euo pipefail

die() {
  printf 'chaos: %s\n' "$*" >&2
  exit 1
}

usage() {
  sed -n '4,7p' "$0" | sed 's/^# \{0,3\}//' >&2
  exit 2
}

service=api
url="${CHAOS_URL:-}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --service)
      [ "$#" -ge 2 ] || usage
      service="$2"
      shift 2
      ;;
    --url)
      [ "$#" -ge 2 ] || usage
      url="$2"
      shift 2
      ;;
    -h | --help) usage ;;
    --*) die "unknown option $1" ;;
    *) break ;;
  esac
done
[ "$#" -ge 1 ] || usage
action="$1"
shift

if [ -z "$url" ]; then
  case "$service" in
    api) url=http://127.0.0.1:9402 ;;
    payment-mock) url=http://127.0.0.1:9404 ;;
    web) url=http://127.0.0.1:9401 ;;
    *) die "unknown service $service (api, payment-mock or web)" ;;
  esac
fi
url="${url%/}"
[[ "$url" =~ ^http://(127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}$ ]] ||
  die "only a loopback URL such as http://127.0.0.1:9402 is accepted (got $url)"
[ -n "${CHAOS_TOKEN:-}" ] || die "CHAOS_TOKEN is not set (see the header of $0)"
# The token is written into a curl config line: no quotes, backslashes or spaces (not printed).
[[ "$CHAOS_TOKEN" =~ ^[A-Za-z0-9._~+/=-]+$ ]] || die "CHAOS_TOKEN contains characters a token never has"

# One request to the endpoint; the token goes to curl through a config on stdin.
call() {
  local method="$1" body="${2:-}" answer status
  local args=(--silent --show-error --max-time 10 --config - --request "$method"
    --write-out '\n%{http_code}' "$url/internal/chaos")
  if [ -n "$body" ]; then
    args+=(--header 'content-type: application/json' --data "$body")
  fi
  answer=$(printf 'header = "Authorization: Bearer %s"\n' "$CHAOS_TOKEN" | curl "${args[@]}") ||
    die "cannot reach $url (is the service running, or the SSM port forwarding open?)"
  status="${answer##*$'\n'}"
  answer="${answer%$'\n'*}"
  case "$status" in
    200) printf '%s\n' "$answer" ;;
    401) die "401: CHAOS_TOKEN is not the token of this service" ;;
    404) die "404: chaos is disabled on this service (CHAOS_ENABLED=true, APP_ENV not production)" ;;
    *) die "$status: $answer" ;;
  esac
}

fault_name='^[a-z][a-z0-9_]{0,63}$'
number='^-?[0-9]+(\.[0-9]+)?$'

case "$action" in
  list)
    [ "$#" -eq 0 ] || usage
    call GET
    ;;
  enable)
    [ "$#" -ge 1 ] || usage
    body=''
    for pair in "$@"; do
      name="${pair%%=*}"
      value="${pair#*=}"
      [[ "$pair" == *=* && "$name" =~ $fault_name && "$value" =~ $number ]] ||
        die "expected <fault>=<number>, got $pair"
      body="${body:+$body,}\"$name\":$value"
    done
    call PUT "{$body}"
    ;;
  disable)
    if [ "$#" -eq 0 ]; then
      call DELETE
    else
      body=''
      for name in "$@"; do
        [[ "$name" =~ $fault_name ]] || die "invalid fault name $name"
        # Every fault of the services is off at 0 (FaultDefinition.off, apps/*/src).
        body="${body:+$body,}\"$name\":0"
      done
      call PUT "{$body}"
    fi
    ;;
  *) usage ;;
esac
