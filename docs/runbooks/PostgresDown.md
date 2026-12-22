# PostgresDown

Alert rule: `observability/prometheus/rules/` (search `alert: PostgresDown`). Template: plan section 8.4.

## Meaning

postgres_exporter cannot reach PostgreSQL (`pg_up == 0`) for 1 minute.

**Impact on buyers:** Product lists not in the cache, orders, payments and admin changes fail. While it fires, the application alerts it explains (layer=app: SLO burn rates, checkout, jobs, probes) are inhibited, so this is the one message to act on.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[Dependencies](http://localhost:3001/d/flashmart-dependencies?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Exporter view:

   ```promql
   pg_up
   ```

2. Is the exporter itself up?

   ```promql
   up{job="postgres"}
   ```

3. Database errors of the services:

   ```logql
   {env="local", service=~"api|worker"} | json | event="db.pool_error" or err_type=~".*ECONNREFUSED.*"
   ```

4. Readiness of the api (fails when PostgreSQL does not answer within 500 ms):

   ```powershell
   curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:9402/readyz
   ```

5. The server itself (local portable instance):

   ```powershell
   pg_ctl status -D <data dir>
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Server stopped or crashed | Start it (`docker compose ... up -d postgres`, or `pg_ctl start` for the portable instance); read its log for the reason (disk full, OOM). |
| Disk full | See `HostDiskWillFillSoon.md`; free space, then start PostgreSQL. |
| Data lost or corrupted | Restore from the daily `pg_dump` (`docs/runbooks/restore.md`, RPO and RTO). |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
