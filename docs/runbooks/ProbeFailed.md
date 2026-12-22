# ProbeFailed

Alert rule: `observability/prometheus/rules/` (search `alert: ProbeFailed`). Template: plan section 8.4.

## Meaning

blackbox_exporter failed to get a 2xx answer for 3 minutes from a main URL through the gateway (home page, `/api/public/products`) or from the `/healthz` of a service on its internal port.

**Impact on buyers:** A buyer opening that URL gets an error or nothing. A failing `/healthz` means the process is not alive even if its metrics port answered earlier.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[SLO](http://localhost:3001/d/flashmart-slo?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Which probes fail:

   ```promql
   probe_success == 0
   ```

2. HTTP status and duration of the failing probe:

   ```promql
   probe_http_status_code{instance=~".+"} and on (instance) probe_success == 0
   ```

3. Does the gateway answer at all?

   ```promql
   up{job="caddy"}
   ```

4. Gateway errors in the same minutes:

   ```logql
   {env="local", service="caddy"} | json | status >= 500
   ```

5. The probe by hand (module and target as in prometheus.yml):

   ```powershell
   curl.exe -s "http://127.0.0.1:9115/probe?module=http_2xx&target=http://caddy:8080/&debug=true"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| The service behind the URL is down | See `ServiceDown.md` for that service. |
| Caddy is down or misrouted | Restart Caddy; validate the Caddyfile (`npm run check:gateway`). |
| The api answers 5xx (`/api/public/products`) | Check PostgreSQL and Redis (`PostgresDown.md`, `RedisDown.md`); this alert is inhibited while PostgresDown fires. |
| Only blackbox_exporter fails (`up{job="blackbox"}` or every probe at once) | Restart blackbox_exporter; the services are probably fine. |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
