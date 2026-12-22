#!/bin/sh
# Runs loadtest/synthetic-checkout.js every SYNTHETIC_INTERVAL_SECONDS (default 300) for ever and
# pushes each run to Prometheus by remote write (plan S4-11). Counts the failed runs in a row and
# passes the count to the next run (CONSECUTIVE_FAILURES), which pushes it as
# k6_flashmart_synthetic_checkout_consecutive_failures (alert SyntheticCheckoutFailing at 2).
# Used by the Compose service synthetic-checkout (image grafana/k6, /bin/sh of Alpine); the same
# loop on a monitoring host runs from systemd or cron (Sprint 5).
set -u
interval="${SYNTHETIC_INTERVAL_SECONDS:-300}"
script="${SYNTHETIC_SCRIPT:-/scripts/synthetic-checkout.js}"
failures=0
while :; do
  started=$(date +%s)
  if k6 run --quiet --no-usage-report -o experimental-prometheus-rw \
    -e CONSECUTIVE_FAILURES="$failures" "$script"; then
    failures=0
  else
    failures=$((failures + 1))
  fi
  echo "synthetic-checkout: failures in a row: $failures"
  elapsed=$(($(date +%s) - started))
  if [ "$elapsed" -lt "$interval" ]; then sleep $((interval - elapsed)); fi
done
