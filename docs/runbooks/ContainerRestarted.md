# ContainerRestarted

Alert rule: `observability/prometheus/rules/` (search `alert: ContainerRestarted`). Template: plan section 8.4.

## Meaning

A container got a new start time in the last 10 minutes: it crashed, was killed for memory, or failed its health check and was restarted.

**Impact on buyers:** Requests in flight failed; repeated restarts mean an outage (ServiceDown then fires).

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Infrastructure](http://localhost:3001/d/flashmart-infrastructure?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Restarts per container:

   ```promql
   name:container_start_time_seconds:changes10m > 0
   ```

2. Memory before the restart (OOM?):

   ```promql
   name:container_memory_working_set_per_limit:ratio
   ```

3. The last lines before the restart:

   ```logql
   {env="staging", container=~".*api.*"} | json | level=~"error|fatal" or event=~"process.crashed|shutdown.started"
   ```

4. On the host:

   ```powershell
   docker inspect --format "{{.State.OOMKilled}} {{.RestartCount}}" <container>
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| OOM killed | See `ContainerMemoryNearLimit.md`. |
| Crash at start (config) | Fix the configuration; read `config.invalid` in Loki. |
| Health check too strict | Check the HEALTHCHECK timing of the image. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
