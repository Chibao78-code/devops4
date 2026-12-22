# PostgresConnectionsNearLimit

Alert rule: `observability/prometheus/rules/` (search `alert: PostgresConnectionsNearLimit`). Template: plan section 8.4.

## Meaning

More than 80% of `max_connections` of PostgreSQL are in use for 5 minutes.

**Impact on buyers:** Soon new connections are refused: orders and job processing fail.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Dependencies](http://localhost:3001/d/flashmart-dependencies?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Connections per max_connections:

   ```promql
   env:pg_connections_per_max_connections:ratio
   ```

2. Connections per database:

   ```promql
   pg_stat_database_numbackends
   ```

3. Pool state of api and worker (waiting = requests queueing for a connection):

   ```promql
   flashmart_db_pool_connections
   ```

4. Pool errors:

   ```logql
   {env="local", service=~"api|worker"} | json | event="db.pool_error"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Connection leak (connections grow without traffic) | Restart the leaking service, then find the leak. |
| Too many replicas or a too large pool | Lower the pool size per process or add PgBouncer. |
| Long transactions holding connections (GD-1) | Find them in `pg_stat_activity`, end them, fix the code. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
