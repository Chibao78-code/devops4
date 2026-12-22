# Watchdog

Alert rule: `observability/prometheus/rules/` (search `alert: Watchdog`). Template: plan section 8.4.

## Meaning

Always firing on purpose (`vector(1)`). Alertmanager sends it every minute to healthchecks.io and nowhere else. It proves the whole chain (Prometheus evaluates rules, Alertmanager routes, the network reaches the outside) works.

**Impact on buyers:** None while it fires. If healthchecks.io reports the check down, the chain is broken: no alert reaches you.

## Severity and response time

none: never sent to people. It goes to healthchecks.io every minute.

## Dashboard to open first

[Meta-monitoring](http://localhost:3001/d/flashmart-meta-monitoring?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Is it firing in Prometheus?

   ```promql
   ALERTS{alertname="Watchdog"}
   ```

2. Is Alertmanager sending webhooks?

   ```promql
   rate(alertmanager_notifications_total{integration="webhook"}[5m])
   ```

3. Webhook failures:

   ```promql
   rate(alertmanager_notifications_failed_total{integration="webhook"}[5m])
   ```

4. Alertmanager log:

   ```logql
   {env="local", service="alertmanager"} |= "webhook"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| healthchecks.io says down: Prometheus or Alertmanager stopped | Start them; the next ping sets the check up again. |
| Outgoing network of the monitoring host broken | Fix the network; every Telegram message fails too. |
| Ping URL wrong after a change | Check `HEALTHCHECKS_PING_URL` (`npm run check:alerting`). |

## Escalation

The heartbeat missing is a critical incident of the monitoring itself (SEV2 in `docs/incident-policy.md`): until it is back, nobody would hear about an outage.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
