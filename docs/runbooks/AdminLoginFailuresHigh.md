# AdminLoginFailuresHigh

Alert rule: `observability/prometheus/rules/` (search `alert: AdminLoginFailuresHigh`). Template: plan section 8.4.

## Meaning

More than 10 admin logins failed or were rate limited within 5 minutes (both count, D24).

**Impact on buyers:** Someone may be guessing the admin password. A successful guess lets them change prices and stock.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Business](http://localhost:3001/d/flashmart-business?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Login attempts by result:

   ```promql
   env_result:flashmart_admin_login_attempts:rate5m
   ```

2. Failed and rate limited logins (actor username, no password):

   ```logql
   {env="local", service="api"} | json | event=~"admin.login.(failed|rate_limited)"
   ```

3. Did one succeed after the failures?

   ```logql
   {env="local", service="api"} | json | event="admin.login.succeeded"
   ```

4. Admin changes since (audit log):

   ```logql
   {env="local", service="api"} | json | event=~"admin.product.updated|admin.flash_sale.created"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Brute force from outside | The login rate limit per IP holds them; block the source at the security group or CloudFront if it persists; rotate the admin password (`npm run admin:hash`). |
| A success after many failures | Treat as compromised: rotate the password and `JWT_SECRET` (logs everyone out), review the audit log, revert changes. |
| An admin forgot the password | Reset it; no security action. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
