# CdnContentStale

Alert rule: `observability/prometheus/rules/` (search `alert: CdnContentStale`). Template: plan section 8.4.

## Meaning

The content CloudFront serves for an object differs from the origin for more than 5 minutes (freshness-exporter, S5-11). The alert exists and is tested; it has data once the exporter runs on the monitoring host.

**Impact on buyers:** Buyers see an old price or stock; they may order at a price that is no longer valid.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Business](http://localhost:3001/d/flashmart-business?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Stale seconds per object:

   ```promql
   flashmart_cdn_stale_seconds > 300
   ```

2. Probe success of the exporter:

   ```promql
   flashmart_cdn_probe_success
   ```

3. Failed CDN invalidations:

   ```logql
   {env="staging", service="worker"} | json | event="cdn.invalidation.failed"
   ```

4. Recent price changes by admins:

   ```logql
   {env="staging", service="api"} | json | event="admin.product.updated"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Invalidation failed (GD-4) | Restore the permission, create the invalidation again: Redis, then Next.js revalidate, then CloudFront (architecture.md section 6). |
| Invalidation not requested | Check that the admin change enqueued `cdn-invalidation` (`job.enqueue_failed`). |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
