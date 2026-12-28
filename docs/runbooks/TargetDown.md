# TargetDown

Alert rule: `observability/prometheus/rules/` (search `alert: TargetDown`). Template: plan section 8.4.

## Meaning

Prometheus has not scraped a target for 5 minutes (`up == 0`), and the target is neither an app service (that is `ServiceDown`) nor node_exporter (`NodeExporterDown`): postgres-exporter, redis-exporter, cAdvisor, blackbox_exporter, freshness-exporter, or Prometheus, Grafana, Alertmanager, Caddy. Loki and Alloy down are `LogPipelineErrors` (reason `down`), and a target refused for its `sample_limit` is `ScrapeSampleLimitHit` instead (TL decision D85). While `NodeExporterDown` fires for the same env, this alert is inhibited for the jobs of the staging host (cAdvisor, postgres, redis, Caddy); the targets of the monitoring host still alert.

**Impact on buyers:** Usually none directly: the metrics of the target are missing, so its dashboards are empty and the alerts built on them cannot fire. postgres-exporter or redis-exporter down means `PostgresDown` and `RedisDown` are blind, while PostgreSQL or Redis may still be fine. blackbox_exporter down means `ProbeFailed` is blind. Caddy down is the exception: buyers cannot reach the shop, and `ProbeFailed` and the SLO alerts follow.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert. Treat it as urgent at once when the job is `postgres` or `redis` (database or Redis alerts are blind) or `caddy`.

## Dashboard to open first

[Meta-monitoring](http://localhost:3001/d/flashmart-meta-monitoring?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Which targets are down, per job:

   ```promql
   up{job!~"web|api|worker|payment-mock|node|loki|alloy"} == 0
   ```

2. Why the scrape fails: the targets page, column Error (`connection refused`: the process is gone; `context deadline exceeded`: it hangs or is overloaded; `server returned HTTP status 500`: it runs but fails, an exporter that cannot reach its database often answers so):

   ```powershell
   Start-Process http://localhost:9090/targets
   ```

3. Is the service behind an exporter fine? postgres-exporter and redis-exporter report it themselves while they run (`pg_up`, `redis_up`); when they are down, ask the server directly:

   ```powershell
   docker compose -f deploy/compose/compose.yaml exec postgres pg_isready -U flashmart -d flashmart
   docker compose -f deploy/compose/compose.yaml exec redis redis-cli ping
   ```

4. The exporter container: state, restarts and last lines of its log:

   ```powershell
   docker compose -f deploy/compose/compose.yaml --profile observability ps postgres-exporter redis-exporter cadvisor blackbox
   docker compose -f deploy/compose/compose.yaml --profile observability logs --tail 100 postgres-exporter
   ```

   ```logql
   {env="local", service="postgres-exporter"}
   ```

5. Scrape it yourself (Compose publishes postgres-exporter on 127.0.0.1:9187 and redis-exporter on 127.0.0.1:9121; on staging run it on the app host):

   ```powershell
   curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:9187/metrics
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Exporter stopped or crashed | Start it again: `docker compose -f deploy/compose/compose.yaml --profile observability up -d postgres-exporter` (or the service of the job); read its log for the reason first. |
| Exporter runs but answers 500 or times out | Read its log (wrong `DATA_SOURCE_*` or `REDIS_ADDR`, database refusing connections); fix the setting, then `docker compose ... up -d <service>`. Check `PostgresConnectionsNearLimit` when PostgreSQL refuses connections. |
| Killed for memory, restarting | See `ContainerRestarted.md` and `ContainerMemoryNearLimit.md`. |
| The target address changed | Compare the target files (`observability/prometheus/file_sd/<mode>/<job>.json`, or the EC2 tags on staging) with the running service. |
| Caddy down | Buyers are affected: start it (`docker compose ... up -d caddy`) and follow `ProbeFailed.md`. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
