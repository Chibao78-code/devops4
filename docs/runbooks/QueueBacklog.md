# QueueBacklog

Alert rule: `observability/prometheus/rules/` (search `alert: QueueBacklog`). Template: plan section 8.4.

## Meaning

The oldest job ready to run in a queue has waited more than 5 minutes (only jobs in the wait state count, D32; retries and delayed jobs do not).

**Impact on buyers:** Confirmation e-mails, order expiry, CDN invalidation or revalidation run late: buyers see an old price or stock, or wait for their e-mail.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Service overview (worker)](http://localhost:3001/d/flashmart-service-overview?var-env=local&var-service=worker) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Age of the oldest waiting job per queue:

   ```promql
   flashmart_queue_oldest_waiting_seconds
   ```

2. Jobs per state:

   ```promql
   flashmart_queue_jobs
   ```

3. Is the worker processing at all?

   ```promql
   service_queue_status:flashmart_queue_job_attempts:rate5m
   ```

4. Stalled jobs or worker errors:

   ```logql
   {env="local", service="worker"} | json | event=~"job.stalled|worker.error|queue.error|redis.error"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Worker down | See `ServiceDown.md`. |
| A slow dependency (Mailpit or SMTP for email, CloudFront for invalidation) | Check `job.failed` events of that queue; fix the dependency. |
| Too much work (flash sale) | Scale the worker or raise its concurrency for that queue. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
