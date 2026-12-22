# PrometheusTooManySeries

Alert rule: `observability/prometheus/rules/` (search `alert: PrometheusTooManySeries`). Template: plan section 8.4.

## Meaning

The number of series in the Prometheus head grew by more than 50% within an hour, for 10 minutes.

**Impact on buyers:** More memory and disk for Prometheus; a label with unbounded values (game day GD-5, `user_id`) can make it run out of memory.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Meta-monitoring](http://localhost:3001/d/flashmart-meta-monitoring?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Head series now and an hour ago:

   ```promql
   prometheus_tsdb_head_series / (prometheus_tsdb_head_series offset 1h)
   ```

2. Series per job (which one grew):

   ```promql
   env_job:scrape_samples_post_metric_relabeling:sum
   ```

3. Series added per target at the last scrape:

   ```promql
   topk(5, scrape_series_added)
   ```

4. Metric names with the most series (costly, run once):

   ```promql
   topk(10, count by (__name__) ({__name__=~".+"}))
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| A release added a label with many values (GD-5) | Roll back; the `sample_limit` of the job protects Prometheus meanwhile (`ScrapeSampleLimitHit.md`). |
| Many new targets (expected) | Raise the budget in `docs/telemetry-policy.md` and the limits. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
