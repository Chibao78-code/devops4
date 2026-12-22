# PaymentProviderDegraded

Alert rule: `observability/prometheus/rules/` (search `alert: PaymentProviderDegraded`). Template: plan section 8.4.

## Meaning

Calls of the api to the payment provider (payment-mock, `create_session`) fail or time out more than 20% of the time, or their p95 is above 3 seconds, over 5 minutes.

**Impact on buyers:** Checkout fails (502 `payment_provider_error`, 504 `payment_provider_timeout`) or waits up to the 10 second timeout of version 1 (game day GD-2). Inhibited while payment-mock is down (ServiceDown).

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Dependencies](http://localhost:3001/d/flashmart-dependencies?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Outcome of the calls:

   ```promql
   service_target_operation_outcome:flashmart_http_client_requests:rate5m{service="api", operation="create_session"}
   ```

2. p95 of the calls:

   ```promql
   service_target_operation:flashmart_http_client_request_duration_seconds:p95_5m{service="api", operation="create_session"}
   ```

3. Chaos switch on payment-mock?

   ```promql
   flashmart_chaos_fault_enabled{service="payment-mock"} == 1
   ```

4. Failed session creations:

   ```logql
   {env="local", service="api"} | json | event="payment.session_failed"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Chaos left on (GD-2) | Switch the fault off on payment-mock. |
| Provider really down | Show the friendly error page; tell buyers through the status channel (`docs/incident-policy.md`). |
| Network between api and provider | Compare with probe results and the provider status page. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
