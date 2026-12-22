# PaymentSignatureInvalidSpike

Alert rule: `observability/prometheus/rules/` (search `alert: PaymentSignatureInvalidSpike`). Template: plan section 8.4.

## Meaning

The api refused more than 5 payment callbacks in 5 minutes for a wrong signature or a timestamp out of the 300 second window (D1). Normal is 0.

**Impact on buyers:** Either someone forges callbacks to mark orders paid (they are refused, so no money is lost), or the api and the provider use different `PAYMENT_HMAC_SECRET` values and real payments are not confirmed.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Business](http://localhost:3001/d/flashmart-business?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Invalid signatures and the other results:

   ```promql
   env_result:flashmart_payment_callbacks:rate5m
   ```

2. Refused callbacks (reason, no secret):

   ```logql
   {env="local", service="api"} | json | event="payment.callback.invalid_signature"
   ```

3. Does the provider see its callbacks refused?

   ```logql
   {env="local", service="payment-mock"} | json | event=~"payment.callback.(attempt_failed|gave_up)"
   ```

4. Paid orders still arriving?

   ```promql
   env:flashmart_orders_paid:rate5m
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Secrets differ after a rotation or deploy | Set the same `PAYMENT_HMAC_SECRET` on api and provider; the provider retries the callbacks. |
| Clock skew (timestamp rejected) | Check NTP on both hosts. |
| Forged callbacks from outside | They are refused; find the source in the Caddy log and block it; rotate the secret if it may have leaked. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
