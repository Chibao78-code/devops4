# NodeExporterDown

Alert rule: `observability/prometheus/rules/` (search `alert: NodeExporterDown`). Template: plan section 8.4.

## Meaning

Prometheus cannot scrape node_exporter of a host for 2 minutes. On staging this usually means the EC2 instance is down or unreachable. Not in the catalogue of plan section 6: it exists as the source of the third inhibition rule (container alerts of the same env are inhibited while it fires).

**Impact on buyers:** If the host is down, every service on it is down too (ServiceDown fires for each).

## Severity and response time

critical: acknowledge within 15 minutes, any time. Telegram repeats it every hour until it resolves. Not acknowledged after 15 minutes: escalate (below).

## Dashboard to open first

[Infrastructure](http://localhost:3001/d/flashmart-infrastructure?var-env=local) (Grafana, local or through the port forward of staging). Change `var-env` to `staging` on staging.

## Diagnosis

1. Targets of the host:

   ```promql
   up{instance=~"app.*"}
   ```

2. Only node_exporter, or everything on the host?

   ```promql
   count by (job) (up == 0)
   ```

3. State of the instance (from your machine):

   ```powershell
   aws ec2 describe-instance-status --instance-ids <id> --include-all-instances
   ```

Queries use `env="local"`; use `env="staging"` on staging. PromQL in Grafana Explore (datasource Prometheus) or http://localhost:9090; LogQL in Explore with datasource Loki.

## Fixes by cause

| Cause | What to do |
|---|---|
| Instance stopped or impaired | Start or reboot it; check the system log in the EC2 console. |
| Only node_exporter stopped | Restart the container: `docker compose ... up -d node-exporter`. |
| Security group or network change | Revert the Terraform change (`deploy/terraform`). |

## Escalation

Follow `docs/incident-policy.md`: open an incident (SEV1 when buyers cannot browse or pay, SEV2 otherwise) in the Telegram incident group, name an incident commander. Nobody acknowledges within 15 minutes: the on-call escalates to the owner (product owner / CTO) with an @mention in the Telegram incident group (D52).

## History

Postmortems that involved this alert (`docs/postmortems/`): none yet.
