# CheckoutSuccessRateLow

Alert rule: `observability/prometheus/rules/` (search `alert: CheckoutSuccessRateLow`). Template: plan section 8.4.

## Meaning

Over 30 minutes, fewer than 80% of the payments completed at the gateway (succeeded or failed, counted by payment-mock) became paid orders, with at least 20 payments. Orders that buyers abandon never reach the gateway and do not count (TL decision D59, BUG-008), so the k6 `baseline` scenario, which pays only every third order on purpose, does not fire it.

**Impact on buyers:** Buyers try to pay but their order does not become paid: the gateway declines the payments, or the api never confirms them (callbacks lost, rejected or failing).

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Business](http://localhost:3001/d/flashmart-business?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Paid orders per payment completed at the gateway over 30 minutes (the alert's value), and paid per created for comparison:

   ```promql
   env:flashmart_orders_paid_per_payment_completed:ratio_rate30m
   env:flashmart_orders_paid_per_created:ratio_rate30m
   ```

2. Sessions completed at the provider by status:

   ```promql
   env_status:flashmart_payment_sessions_completed:rate5m
   ```

3. Callbacks by result:

   ```promql
   env_result:flashmart_payment_callbacks:rate5m
   ```

4. Failed payments in the logs:

   ```logql
   {env="local", service=~"api|payment-mock"} | json | event=~"order.payment_failed|payment.callback.(gave_up|rejected|invalid_signature)"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Many `failed` sessions in step 2 | The gateway declines payments: chaos fault of payment-mock or a real provider problem. See `PaymentProviderDegraded.md`. |
| `succeeded` sessions but few `processed` callbacks in step 3 | Callbacks do not reach the api or fail there: check the callback logs and `OrdersStuckPendingPayment.md`. |
| Callbacks rejected (signature) | See `PaymentSignatureInvalidSpike.md`. |
| Provider failing | See `PaymentProviderDegraded.md`. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
