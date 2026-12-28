# CheckoutErrorBudgetBurnFast

Alert rule: `observability/prometheus/rules/` (search `alert: CheckoutErrorBudgetBurnFast`). Template: plan section 8.4.

## Meaning

`POST /api/orders` fails (5xx) or takes more than 1 second 14.4 times faster than the error budget allows, over the last hour and the last 5 minutes. 409 out of stock and 429 rate limited are not errors. The label `slo` says availability or latency.

**Impact on buyers:** Buyers cannot order, or wait too long while ordering: direct loss of sales. At this pace the monthly budget is gone in about 2 days.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[SLO](http://localhost:3001/d/flashmart-slo?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Burn rate per SLO and window:

   ```promql
   slo:burn_rate:ratio_rate5m{slo=~"checkout_.+"}
   ```

2. Status codes of POST /api/orders:

   ```promql
   sum by (status_code) (rate(http_server_request_duration_seconds_count{service="api", route="/api/orders", method="POST"}[5m]))
   ```

3. Payment provider calls failing or slow (session creation is inside the request):

   ```promql
   service_target_operation:flashmart_http_client_errors_per_requests:ratio_rate5m{operation="create_session"}
   ```

4. Database pool waiting (lock contention on hot stock rows, GD-1); a request that waits more than 5 seconds for a connection gets 503 `database_busy` and logs `db.pool_exhausted` (D80):

   ```promql
   flashmart_db_pool_connections{service="api", state="waiting"}
   ```

5. Failed orders in the logs:

   ```logql
   {env="local", service="api"} | json | event=~"payment.session_failed|checkout.rejected|db.pool_exhausted" or level="error"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Payment provider slow or failing (GD-2) | See `PaymentProviderDegraded.md`; the 10 s timeout of version 1 makes the order wait. |
| Database contention or pool exhausted (GD-1; 503 `database_busy`, `db.pool_exhausted` in the logs) | See `PostgresConnectionsNearLimit.md`; reduce the load on the hot product. |
| A deploy just happened | Roll back. |
| PostgreSQL down | This alert is inhibited by PostgresDown; follow `PostgresDown.md`. |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
