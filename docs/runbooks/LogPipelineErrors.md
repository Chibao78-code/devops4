# LogPipelineErrors

Alert rule: `observability/prometheus/rules/` (search `alert: LogPipelineErrors`). Template: plan section 8.4.

## Meaning

For 5 minutes Loki refused log lines (limits, too many labels, too old or in the future), or Alloy dropped entries or got a non-2xx answer from Loki (`status_code=-1`: no answer at all), or Loki or Alloy cannot be scraped. Label `reason` says which.

**Impact on buyers:** Logs of the services are missing in Loki: investigations of incidents lack data. Metrics and alerts are not affected.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Telemetry usage](http://localhost:3001/d/flashmart-telemetry-usage?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Lines refused by Loki per reason:

   ```promql
   sum by (reason) (rate(loki_discarded_samples_total[5m]))
   ```

2. Alloy drops and failed pushes:

   ```promql
   sum by (reason) (rate(loki_write_dropped_entries_total[5m])) or sum by (status_code) (rate(loki_write_request_duration_seconds_count{status_code!~"2.."}[5m]))
   ```

3. Are both scraped?

   ```promql
   up{job=~"loki|alloy"}
   ```

4. Lines per service still arriving:

   ```logql
   sum by (service) (count_over_time({env="local"} [5m]))
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| `rate_limited`, `stream_limit` | A service logs far too much or with new labels: find it on the Telemetry usage dashboard, lower its log level or fix the labels (`docs/telemetry-policy.md`). |
| `too_far_in_future`, `greater_than_max_sample_age` | Clock of the host wrong, or a service writes its own timestamps: check NTP. |
| `status_code=-1` or `down` | Loki is down or unreachable: restart Loki; Alloy retries and keeps its position. |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
