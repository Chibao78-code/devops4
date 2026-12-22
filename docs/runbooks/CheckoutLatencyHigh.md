# CheckoutLatencyHigh

Alert rule: `observability/prometheus/rules/` (search `alert: CheckoutLatencyHigh`). Template: plan section 8.4.

## Meaning

The 95th percentile of `POST /api/orders` stayed above 1 second for 10 minutes, with at least 0.5 orders per second.

**Impact on buyers:** Buyers wait more than a second to place an order; during a flash sale they retry or leave.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Service overview (api)](http://localhost:3001/d/flashmart-service-overview?var-env=local&var-service=api) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. p95 and traffic of the route:

   ```promql
   service_method_route:http_request_duration_seconds:p95_5m{service="api", method="POST", route="/api/orders"}
   ```

2. Time spent calling the payment provider:

   ```promql
   service_target_operation:flashmart_http_client_request_duration_seconds:p95_5m{service="api", operation="create_session"}
   ```

3. Slowest database queries:

   ```promql
   topk(5, service_query:flashmart_db_query_duration_seconds:p95_5m{service="api"})
   ```

4. Slow orders in the access log (duration in ms):

   ```logql
   {env="local", service="api"} | json | http_route="/api/orders" | http_duration_ms > 1000
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Provider slow (GD-2) | See `PaymentProviderDegraded.md`. |
| Lock contention on a hot product (GD-1) | Pool waiting and query p95 rise together; reduce load or move the stock check to Redis (game day action item). |
| CPU of the api saturated | Check `service:process_cpu_seconds:rate5m`; scale out. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
