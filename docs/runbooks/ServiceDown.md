# ServiceDown

Alert rule: `observability/prometheus/rules/` (search `alert: ServiceDown`). Template: plan section 8.4.

## Meaning

Prometheus could not scrape one of web, api, worker or payment-mock on its internal port (94xx) for 2 minutes. The process crashed, hangs, or its port is not reachable.

**Impact on buyers:** api down: nobody can browse or order. web down: pages fail through the gateway. worker down: payments are not confirmed by e-mail, orders do not expire, the CDN is not invalidated. payment-mock down: checkout fails at the payment step. Error and latency alerts of the same service are inhibited while this fires.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[Service overview (api)](http://localhost:3001/d/flashmart-service-overview?var-env=local&var-service=api) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Which target is down and why (the error column of the targets page, http://localhost:9090/targets):

   ```promql
   up{job=~"web|api|worker|payment-mock"} == 0
   ```

2. Did it restart recently or flap?

   ```promql
   changes(up{job="api"}[30m])
   ```

3. Last lines of the service before it stopped (crash, shutdown, config error):

   ```logql
   {env="local", service="api"} | json | level=~"error|fatal" or event=~"process.crashed|shutdown.started|config.invalid"
   ```

4. Health endpoints on the internal port (local ports of architecture 3.4):

   ```powershell
   curl.exe -s http://127.0.0.1:9402/healthz; curl.exe -s http://127.0.0.1:9402/readyz
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Process crashed (`process.crashed`, exit in the container logs) | Restart it: `docker compose -f deploy/compose/compose.yaml --profile app up -d <service>`; read the stack trace in Loki; roll back the last deploy if it started with it (`deploy/scripts/rollback-staging.sh`). |
| Process hangs (port open, scrape times out) | Take a heap or CPU profile if possible, then restart it. Check the event loop lag on the Service overview dashboard. |
| Config error at start (`config.invalid`) | Fix the variable in `.env` or SSM Parameter Store, restart. |
| Network or port problem only (service works through Caddy) | Check the target address in `observability/prometheus/file_sd/<mode>/<job>.json` and the container port mapping. |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
