# SyntheticCheckoutFailing

Alert rule: `observability/prometheus/rules/` (search `alert: SyntheticCheckoutFailing`). Template: plan section 8.4.

## Meaning

The synthetic checkout (k6 `loadtest/synthetic-checkout.js`, one purchase every 5 minutes: product list, product, order, payment page, payment, order paid) failed twice in a row. The gauge counts consecutive failed journeys.

**Impact on buyers:** A real buyer would fail at the same step: the purchase journey is broken end to end, even if each service looks healthy.

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[SLO](http://localhost:3001/d/flashmart-slo?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Consecutive failures and the step that failed:

   ```promql
   k6_flashmart_synthetic_checkout_consecutive_failures
   ```

2. Failures per step over the last hour:

   ```promql
   sum by (step) (increase(k6_flashmart_synthetic_step_failures_total[1h]))
   ```

3. Journeys by result:

   ```promql
   sum by (result) (increase(k6_flashmart_synthetic_checkouts_total[1h]))
   ```

4. The failed request (k6 prints the x-request-id of a failed step; then search it):

   ```logql
   {env="local"} | request_id="<id from the k6 log>"
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| A service is down | See `ServiceDown.md` and `ProbeFailed.md`. |
| Payment step fails | See `PaymentProviderDegraded.md`, `PaymentSignatureInvalidSpike.md`. |
| Synthetic product out of stock or seed missing | Run `npm run db:seed` (local) or restock the product the script uses. |
| The synthetic runner itself is broken | Check the `synthetic-checkout` container logs; restart it. |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
