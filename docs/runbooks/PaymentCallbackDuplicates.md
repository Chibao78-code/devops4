# PaymentCallbackDuplicates

Alert rule: `observability/prometheus/rules/` (search `alert: PaymentCallbackDuplicates`). Template: plan section 8.4.

## Meaning

The provider sent the same payment callback more than once and the api recorded it once (idempotency works).

**Impact on buyers:** None for buyers. A growing rate can hide a provider retry problem or a slow api answer.

## Severity and response time

info: no message is sent; it shows on the dashboards and in the Alertmanager UI. No response needed.

## Dashboard to open first

[Business](http://localhost:3001/d/flashmart-business?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Duplicates per second:

   ```promql
   env_result:flashmart_payment_callbacks:rate5m{result="duplicate"}
   ```

2. Callback attempts that failed at the provider (they cause retries):

   ```logql
   {env="local", service="payment-mock"} | json | event="payment.callback.attempt_failed"
   ```

3. Duplicates in the api log:

   ```logql
   {env="local", service="api"} | json | event="payment.callback.duplicate"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| The api answers callbacks slowly | Check the p95 of `POST /api/payments/callback`; the provider retries when the answer is late. |
| Nothing wrong | No action. |

## Escalation

No escalation. Mention it in the weekly review if the rate grows.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
