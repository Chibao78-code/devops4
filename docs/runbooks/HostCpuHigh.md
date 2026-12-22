# HostCpuHigh

Alert rule: `observability/prometheus/rules/` (search `alert: HostCpuHigh`). Template: plan section 8.4.

## Meaning

CPU of a host is above 90% for 15 minutes.

**Impact on buyers:** Requests slow down; on a t4g instance the CPU credits run out and the instance is throttled.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Infrastructure](http://localhost:3001/d/flashmart-infrastructure?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. CPU busy:

   ```promql
   instance:node_cpu_utilisation:rate5m
   ```

2. Containers by CPU:

   ```promql
   topk(5, name:container_cpu_usage_seconds:rate5m)
   ```

3. Process CPU of the services:

   ```promql
   service:process_cpu_seconds:rate5m
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Load test or flash sale | Expected during GD-1; otherwise find the source of the traffic. |
| One service spins | Restart it and profile. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
