# OrdersStuckPendingPayment

Alert rule: `observability/prometheus/rules/` (search `alert: OrdersStuckPendingPayment`). Template: plan section 8.4.

## Meaning

Orders are still `pending_payment` 20 minutes after they were created (they should expire after 15 minutes or be paid), for 10 minutes.

**Impact on buyers:** Their stock is held: other buyers see the product sold out. The payment of those buyers may be lost.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Business](http://localhost:3001/d/flashmart-business?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. How many orders are stuck:

   ```promql
   flashmart_orders_pending_stuck
   ```

2. Is the order-expiry queue moving?

   ```promql
   flashmart_queue_jobs{queue="order-expiry"}
   ```

3. Expiry jobs failing:

   ```promql
   service_queue_status:flashmart_queue_job_attempts:rate5m{queue="order-expiry"}
   ```

4. Callbacks given up by the provider:

   ```logql
   {env="local", service="payment-mock"} | json | event=~"payment.callback.(gave_up|dropped|abandoned)"
   ```

5. Worker errors:

   ```logql
   {env="local", service="worker"} | json | event=~"job.failed|worker.error|queue.error"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Worker down or queue stuck | See `ServiceDown.md` (worker) and `QueueBacklog.md`; at startup the worker reconciles the missing expiry jobs (D7). |
| Redis lost the delayed jobs | Restart the worker: the startup reconciliation recreates them. |
| Callbacks lost (GD-2) | Check the provider; paid orders without callback need a manual check with the provider. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
