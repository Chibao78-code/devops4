# InventoryOversold

Alert rule: `observability/prometheus/rules/` (search `alert: InventoryOversold`). Template: plan section 8.4.

## Meaning

For one SKU, the units of pending and paid orders exceed the initial stock (gauge of the worker, refreshed every 30 seconds). This is the oversell of game day GD-3.

**Impact on buyers:** Buyers paid, or are paying, for goods that do not exist: refunds, complaints, loss of trust. Never inhibited.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[Business](http://localhost:3001/d/flashmart-business?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Which SKU and by how many units:

   ```promql
   flashmart_inventory_oversold_units > 0
   ```

2. Stock left of that SKU:

   ```promql
   flashmart_inventory_available_units{sku="FM-0001"}
   ```

3. Did a deploy start just before? (deploy annotation, or):

   ```promql
   changes(flashmart_build_info[30m]) > 0
   ```

4. Orders created for the product in the window:

   ```logql
   {env="local", service="api"} | json | event="order.created"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| A bad release (GD-3 image `...-oversell`) | Roll back at once (`deploy/scripts/rollback-staging.sh`). |
| Stock changed by an admin during the sale | Find the change: `{service="api"} | json | event="admin.product.updated"`. |
| Clean up | List the oversold orders in PostgreSQL, cancel the newest unpaid ones, refund the paid ones; write a postmortem. Version 1 has no `CHECK (available >= 0)` on purpose (game day GD-3). |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
