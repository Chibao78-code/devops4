# BrowseErrorBudgetBurnSlow

Alert rule: `observability/prometheus/rules/` (search `alert: BrowseErrorBudgetBurnSlow`). Template: plan section 8.4.

## Meaning

Browsing burns its error budget 6 times too fast over 6 hours and still over the last 30 minutes: 5% of the 30 day budget is gone in 6 hours. A slow leak rather than an outage.

**Impact on buyers:** Some buyers see errors or slow pages for hours; at this pace the budget is gone in 5 days.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[SLO](http://localhost:3001/d/flashmart-slo?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Burn rate over the slow windows:

   ```promql
   slo:burn_rate:ratio_rate6h{slo=~"browse_.+"}
   ```

2. Error ratio over 6 hours per SLO:

   ```promql
   slo:sli_error:ratio_rate6h{slo=~"browse_.+"}
   ```

3. Routes with 5xx over the last hour:

   ```promql
   sum by (route, status_code) (increase(http_server_request_duration_seconds_count{service="api", route=~"/api/public/.+", status_code=~"5.."}[1h]))
   ```

4. Error lines of the api, grouped by message:

   ```logql
   sum by (msg) (count_over_time({env="local", service="api"} | json | level="error" [1h]))
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| One route or product fails | Find the request ids in the Logs dashboard, fix the bug, deploy. |
| Latency creeps up (latency SLO) | Compare p95 with the deploy annotations, PostgreSQL query durations (Dependencies dashboard) and the cache hit ratio. |
| Budget policy | Check the budget left on the SLO dashboard and apply `docs/slo.md` section 5. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
