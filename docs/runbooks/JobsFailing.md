# JobsFailing

Alert rule: `observability/prometheus/rules/` (search `alert: JobsFailing`). Template: plan section 8.4.

## Meaning

More than 5 jobs of one queue used all their attempts and failed for good within 10 minutes.

**Impact on buyers:** Those effects are lost until someone retries them: e-mails not sent, CDN not invalidated (old price shown), orders not expired.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Service overview (worker)](http://localhost:3001/d/flashmart-service-overview?var-env=local&var-service=worker) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Failed jobs per queue over 10 minutes:

   ```promql
   sum by (queue) (increase(flashmart_queue_job_duration_seconds_count{status="failed"}[10m]))
   ```

2. Failed jobs and their error:

   ```logql
   {env="local", service="worker"} | json | event="job.failed"
   ```

3. CDN invalidation failures (GD-4, AccessDenied):

   ```logql
   {env="local", service="worker"} | json | event="cdn.invalidation.failed"
   ```

4. E-mail failures:

   ```logql
   {env="local", service="worker"} | json | event="email.failed"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| cdn-invalidation AccessDenied (GD-4) | Restore the IAM permission `cloudfront:CreateInvalidation`, then retry the failed jobs. |
| email: SMTP down | Restart Mailpit (local) or fix the SMTP settings; retry. |
| A bug in the job | Fix, deploy, retry the failed jobs from the queue. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
