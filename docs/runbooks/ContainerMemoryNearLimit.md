# ContainerMemoryNearLimit

Alert rule: `observability/prometheus/rules/` (search `alert: ContainerMemoryNearLimit`). Template: plan section 8.4.

## Meaning

The working set of a container is above 90% of its memory limit for 5 minutes.

**Impact on buyers:** At 100% the kernel kills it: the service restarts and drops its requests.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Infrastructure](http://localhost:3001/d/flashmart-infrastructure?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Working set per limit:

   ```promql
   name:container_memory_working_set_per_limit:ratio
   ```

2. Heap of the Node.js service:

   ```promql
   nodejs_heap_size_used_bytes
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Leak | Restart, then find the leak (heap snapshot). |
| Limit too small for the real load | Raise the limit in `deploy/compose/compose.yaml` with a measured value. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
