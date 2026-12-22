# RedisDown

Alert rule: `observability/prometheus/rules/` (search `alert: RedisDown`). Template: plan section 8.4.

## Meaning

redis_exporter cannot reach Redis (`redis_up == 0`) for 1 minute.

**Impact on buyers:** The job queue stops (no e-mails, no expiry, no CDN invalidation), the product cache falls back to PostgreSQL (more load, slower pages), and the rate limiter fails open (no protection against abuse).

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[Dependencies](http://localhost:3001/d/flashmart-dependencies?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Exporter view:

   ```promql
   redis_up
   ```

2. Cache errors in the api:

   ```promql
   service_cache_result:flashmart_cache_requests:rate5m{result="error"}
   ```

3. Rate limiter failing open:

   ```promql
   service_limiter:flashmart_ratelimit_errors:rate5m
   ```

4. Redis errors in the logs:

   ```logql
   {env="local", service=~"api|worker"} | json | event=~"redis.error|ratelimit.error|cache.read_failed"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Server stopped | Start it; the worker reconnects and reconciles the expiry jobs at startup (D7). |
| Out of memory (maxmemory reached) | Check `env:redis_memory_used_per_max:ratio`; raise the limit or clear the cache keys. |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
