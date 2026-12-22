# BrowseErrorBudgetBurnFast

Alert rule: `observability/prometheus/rules/` (search `alert: BrowseErrorBudgetBurnFast`). Template: plan section 8.4.

## Meaning

Browsing (`GET /api/public/*` without 5xx, or `GET /api/public/products/:id` under 250 ms) fails 14.4 times faster than the 30 day error budget allows, both over the last hour and the last 5 minutes. 2% of the monthly budget is gone in an hour. The label `slo` says whether it is availability or latency.

**Impact on buyers:** Buyers see errors or slow product pages right now; at this pace the monthly budget is gone in about 2 days.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[SLO](http://localhost:3001/d/flashmart-slo?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Burn rate per SLO and window:

   ```promql
   slo:burn_rate:ratio_rate5m{slo=~"browse_.+"}
   ```

2. Which routes return 5xx:

   ```promql
   sum by (route, status_code) (rate(http_server_request_duration_seconds_count{service="api", route=~"/api/public/.+", status_code=~"5.."}[5m]))
   ```

3. p95 of the product route (latency SLO):

   ```promql
   service_method_route:http_request_duration_seconds:p95_5m{service="api", route="/api/public/products/:id"}
   ```

4. Cache hits fell (Redis problem means every read goes to PostgreSQL)?

   ```promql
   service_cache:flashmart_cache_hits_per_requests:ratio_rate5m
   ```

5. api errors of the last minutes:

   ```logql
   {env="local", service="api"} | json | level="error"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| A deploy just happened (annotation on the dashboard) | Roll back: `deploy/scripts/rollback-staging.sh`. |
| PostgreSQL or Redis slow or down | See `PostgresDown.md`, `RedisDown.md`, `PostgresConnectionsNearLimit.md`. |
| Traffic spike (flash sale, game day GD-1) | Check the CDN cache hit ratio and the api CPU; scale or shed load; product pages should come from the CDN. |
| Chaos switch left on | `flashmart_chaos_fault_enabled == 1` on the dashboards: switch it off. |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
