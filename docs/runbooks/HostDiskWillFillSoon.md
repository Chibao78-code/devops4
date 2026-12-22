# HostDiskWillFillSoon

Alert rule: `observability/prometheus/rules/` (search `alert: HostDiskWillFillSoon`). Template: plan section 8.4.

## Meaning

At the pace of the last hour, a disk has no space left within 4 hours (linear forecast), for 15 minutes. One alert per disk (labels `env`, `instance`, `device`, D72): a device mounted at several paths fires once; step 1 shows its mount points.

**Impact on buyers:** When full, PostgreSQL stops, Docker cannot write logs, Prometheus and Loki stop storing data.

## Severity and response time

warning: look at it within 4 hours during working time; Telegram repeats it every 4 hours. It becomes urgent when it turns into a critical alert or an SLO alert.

## Dashboard to open first

[Infrastructure](http://localhost:3001/d/flashmart-infrastructure?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Free space per mount point:

   ```promql
   instance_mountpoint:node_filesystem_avail_bytes:ratio
   ```

2. Forecast in hours until full:

   ```promql
   node_filesystem_avail_bytes / (-deriv(node_filesystem_avail_bytes[1h]) > 0) / 3600
   ```

3. Log volume per service (a chatty service fills Docker logs):

   ```logql
   sum by (service) (bytes_over_time({env="staging"} [1h]))
   ```

4. On the host:

   ```powershell
   df -h; sudo du -xh /var/lib/docker --max-depth=2 | sort -h | tail
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Docker logs or images | `docker system prune` of unused images; the Docker log limit is 3 x 10 MB per container (S3-05). |
| Prometheus or Loki data | Check retention (Prometheus 30 days and at most 20 GB on the monitoring host, D50; Loki 7 days); lower it or grow the EBS volume. |
| Backups kept on the host | Move them to S3 (architecture.md section 9.7). |

## Escalation

Escalate to the on-call developer of the service when the cause is not found within 1 hour, or at once when it starts to hurt buyers (an SLO alert or a critical alert follows). Policy: `docs/incident-policy.md`.

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
