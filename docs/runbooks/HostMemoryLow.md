# HostMemoryLow

Alert rule: `observability/prometheus/rules/` (search `alert: HostMemoryLow`). Template: plan section 8.4.

## Meaning

Less than 10% of the memory of a host is available for 10 minutes.

**Impact on buyers:** The kernel may kill a container (OOM): a service restarts and its requests fail.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Infrastructure](http://localhost:3001/d/flashmart-infrastructure?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Memory in use:

   ```promql
   instance:node_memory_utilisation:ratio
   ```

2. Containers by working set:

   ```promql
   topk(5, sum by (name) (container_memory_working_set_bytes{name!=""}))
   ```

3. OOM kills or restarts:

   ```promql
   name:container_start_time_seconds:changes10m > 0
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| A container grows without end (leak) | Restart it, take a heap snapshot, fix the leak. |
| Limits too high for the instance | Lower the Compose memory limits or use a bigger instance. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
