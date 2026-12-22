# SyntheticCheckoutStale

Alert rule: `observability/prometheus/rules/` (search `alert: SyntheticCheckoutStale`). Template: plan section 8.4.

## Meaning

Prometheus has received no result of the synthetic checkout (k6 `loadtest/synthetic-checkout.js`, run by `loadtest/synthetic-runner.sh` every 5 minutes, pushed by remote write) for 15 minutes, so 3 runs in a row are missing (TL decision D51). `SyntheticCheckoutFailing` cannot fire while no result arrives.

**Impact on buyers:** None by itself. Nothing watches the purchase journey end to end any more, so a broken checkout may go unnoticed until buyers complain or an SLO alert fires.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours.

## Dashboard to open first

[SLO](http://localhost:3001/d/flashmart-slo?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging. The synthetic panels stop at the last run.

## Diagnosis

1. When the last result arrived:

   ```promql
   time() - timestamp(last_over_time(k6_flashmart_synthetic_checkout_consecutive_failures[1h]))
   ```

2. Remote write requests received by Prometheus:

   ```promql
   sum(rate(prometheus_http_requests_total{handler="/api/v1/write"}[5m]))
   ```

3. Logs of the runner (local: `docker compose -f deploy/compose/compose.yaml logs synthetic-checkout`; monitoring host: the same through `flashmart-compose`):

   ```logql
   {env="local", container=~".*synthetic-checkout.*"}
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| The `synthetic-checkout` container is stopped or restarting | Start it again (`docker compose ... up -d synthetic-checkout`); read its last log lines first. |
| k6 cannot reach Prometheus (remote write refused) | Check that Prometheus runs with `--web.enable-remote-write-receiver` and that the runner points at it. |
| A run hangs (k6 never ends) | Restart the container; if it repeats, check `SYNTHETIC_BASE_URL` and the gateway. |
| The synthetic check is not meant to run here (a developer machine without the observability profile) | Expected: silence the alert for the session in Alertmanager. |

## Escalation

Escalate to the on-call developer of the observability stack when the runner cannot be restarted within 1 hour. Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.