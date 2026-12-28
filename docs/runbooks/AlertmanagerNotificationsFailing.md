# AlertmanagerNotificationsFailing

Alert rule: `observability/prometheus/rules/` (search `alert: AlertmanagerNotificationsFailing`). Template: plan section 8.4.

## Meaning

Alertmanager has failed to deliver notifications through an integration (usually Telegram) for 5 minutes. The route depends on the `integration` label (TL decision D86):

- `integration="telegram"` (and any integration other than `webhook`): the alert goes to the `/fail` URL of healthchecks.io instead of Telegram, so healthchecks.io notifies you through its own channel.
- `integration="webhook"`: the webhook is healthchecks.io itself (the Watchdog heartbeat and `/fail`), so the alert goes to Telegram instead of the failing webhook. The Watchdog heartbeat stops reaching healthchecks.io too, so healthchecks.io may also report `alertmanager-watchdog` down after about 6 minutes.

**Impact on buyers:** Other alerts may not reach anyone: you are blind to incidents.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[Meta-monitoring](http://localhost:3001/d/flashmart-meta-monitoring?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Failures per integration and reason:

   ```promql
   sum by (integration, reason) (rate(alertmanager_notifications_failed_total[5m]))
   ```

2. Alertmanager log (the error of the integration):

   ```logql
   {env="local", service="alertmanager"} |= "level=ERROR"
   ```

3. Check the channel credentials (prints lengths only):

   ```powershell
   npm.cmd run check:alerting
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Bot token revoked or wrong (`authError`, `clientError`) | Create a new token with BotFather, update `TELEGRAM_BOT_TOKEN`, restart Alertmanager. |
| Chat id wrong or bot removed from the group | Add the bot again, find the chat id (`npm run check:alerting -- --find-chat`). |
| Telegram unreachable (network, `requestError`) | Check the outgoing network of the monitoring host. |
| healthchecks.io failing (`integration="webhook"`: wrong or deleted check, `HEALTHCHECKS_PING_URL` wrong, healthchecks.io down) | Open the check `alertmanager-watchdog` on healthchecks.io and compare its ping URL with `HEALTHCHECKS_PING_URL`; `npm.cmd run check:alerting` sends it a "log" signal and prints lengths only. Fix the variable and restart Alertmanager. When healthchecks.io itself is down (its status page), wait: Telegram still gets every other alert. |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
