# ScrapeSampleLimitHit

Alert rule: `observability/prometheus/rules/` (search `alert: ScrapeSampleLimitHit`). Template: plan section 8.4.

## Meaning

A target exposed more samples than the `sample_limit` of its job: Prometheus refuses the whole scrape (`up == 0`) and stores nothing of it (S2-08).

**Impact on buyers:** The metrics of that target are missing; its dashboards are empty and its alerts cannot fire (ServiceDown may fire for it).

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Meta-monitoring](http://localhost:3001/d/flashmart-meta-monitoring?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Samples per limit of each target:

   ```promql
   instance:scrape_samples_per_sample_limit:ratio > 1
   ```

2. Refused scrapes:

   ```promql
   env:prometheus_target_scrapes_exceeded_sample_limit:rate5m
   ```

3. The error on the targets page:

   ```powershell
   http://localhost:9090/targets (error "sample limit exceeded")
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| A release added a label with many values (GD-5) | Roll back. As a stop-gap, drop the label with `metric_relabel_configs` of the job. |
| The target grew for good reasons | Measure it and raise `sample_limit` of the job in `prometheus.yml` (2 to 3 times the real value). |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
