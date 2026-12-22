# CheckoutErrorBudgetBurnSlow

Alert rule: `observability/prometheus/rules/` (search `alert: CheckoutErrorBudgetBurnSlow`). Template: plan section 8.4.

## Meaning

Checkout burns its error budget 6 times too fast over 6 hours and still over the last 30 minutes (5% of the 30 day budget in 6 hours).

**Impact on buyers:** A share of orders fails or is slow for hours; at this pace the budget is gone in 5 days.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[SLO](http://localhost:3001/d/flashmart-slo?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Burn rate over the slow windows:

   ```promql
   slo:burn_rate:ratio_rate6h{slo=~"checkout_.+"}
   ```

2. 5xx of POST /api/orders over the last hour:

   ```promql
   sum by (status_code) (increase(http_server_request_duration_seconds_count{service="api", route="/api/orders", status_code=~"5.."}[1h]))
   ```

3. p95 of POST /api/orders:

   ```promql
   service_method_route:http_request_duration_seconds:p95_5m{service="api", route="/api/orders"}
   ```

4. Errors of the order flow:

   ```logql
   {env="local", service="api"} | json | level="error" | http_route="/api/orders"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Intermittent provider errors | See `PaymentProviderDegraded.md`. |
| Slow queries | Look at `service_query:flashmart_db_query_duration_seconds:p95_5m` on the Dependencies dashboard. |
| Budget policy | Apply `docs/slo.md` section 5. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
