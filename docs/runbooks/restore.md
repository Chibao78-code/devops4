# Restore (staging database, monitoring host, logs)

Backups are defined in architecture.md section 9.7 and built in S5-15 and S5-16 (`deploy/terraform/envs/lab/storage.tf`, `deploy/scripts/backup-postgres.sh`). Every AWS command below is run by the owner from Ubuntu WSL after `aws login`; the agents never call AWS.

## Objectives

| Data                         | Backup                                                                                                   | RPO (data that may be lost)                                                             | RTO (time to restore)                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Staging PostgreSQL           | `pg_dump -Fc` every day at 22:00 Asia/Ho_Chi_Minh to `s3://flashmart-backup-<account id>/postgres/`, 7 days | 24 hours (everything since the last dump)                                               | 30 minutes: 15 for a new host (cloud-init), 15 for the restore and checks   |
| Metrics (Prometheus, 30 days) | DLM snapshot of the monitoring root volume every day at 15:00 UTC (22:00 Vietnam), 3 kept               | 24 hours                                                                                | 30 minutes: volume from snapshot, swap the root volume, start               |
| Logs (Loki)                  | None needed: chunks and index are in `s3://flashmart-loki-<account id>`, 7 days                         | The lines Alloy and the Loki WAL held when the host died (seconds to a few minutes)     | 15 minutes: a new monitoring host reads the same bucket                     |
| Dashboards, alerts, infra    | Git                                                                                                      | 0                                                                                       | One `terraform apply` and cloud-init                                        |

Staging holds test data only. The RPO of 24 hours is accepted for the lab; a shorter RPO would need WAL archiving (out of scope).

## Check that backups run

- healthchecks.io: the `BACKUP_HEALTHCHECKS_PING_URL` check (period 1 day, grace 2 hours) gets `/start` and then success or `/fail` from every run. A missing run alerts by itself, so a stopped timer or a full disk is noticed.
- On the host (SSM session): `systemctl list-timers flashmart-backup-postgres.timer` and `journalctl -u flashmart-backup-postgres.service -n 50`.
- Dumps: `aws s3 ls s3://flashmart-backup-<account id>/postgres/`.
- Snapshots: `aws ec2 describe-snapshots --owner-ids self --filters Name=tag:SnapshotCreator,Values=dlm --query 'Snapshots[].[StartTime,SnapshotId,State]' --output table`.

## Restore the staging database from a dump

The staging role may only write to `postgres/` (least privilege, architecture.md 9.3), so the owner creates a presigned URL valid for 15 minutes and the host downloads with it.

1. Pick the dump (normally the newest):

   ```bash
   aws s3 ls s3://flashmart-backup-<account id>/postgres/ | sort | tail -n 3
   url=$(aws s3 presign s3://flashmart-backup-<account id>/postgres/<file>.dump --expires-in 900)
   ```

2. Open a session on staging: `aws ssm start-session --target <staging instance id>` (output `staging_instance_id` of `envs/lab`), then `sudo -i`.
3. Stop the writers so no order changes during the restore: `flashmart-compose stop api worker payment-mock web`.
4. Download and restore. `--clean --if-exists` drops and recreates every object of the dump; `--single-transaction` makes a failed restore leave the old data in place:

   ```bash
   curl -fsS -o /var/tmp/restore.dump "<url from step 1>"
   flashmart-compose exec -T postgres sh -c 'exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --single-transaction' </var/tmp/restore.dump
   rm -f /var/tmp/restore.dump
   ```

5. Start the apps and wait for health: `flashmart-compose up -d --wait`. The `migrate` service runs the migrations of the running tag first; migrations only add (architecture.md 10.2), so a newer image accepts an older dump.
6. Check: `flashmart-compose ps` shows every service healthy, then the Business and SLO dashboards in Grafana, one order through `https://<cloudfront domain>/`.
7. Invalidate the CDN so cached pages show the restored prices and stock: `aws cloudfront create-invalidation --distribution-id <id> --paths '/*'`.

## Rebuild the staging host

If the host itself is lost (or after `terraform destroy`, S5-13): `terraform -chdir=deploy/terraform/envs/lab apply` creates a new instance. The Elastic IP and CloudFront stay, Parameter Store keeps the secrets, and cloud-init starts Compose with an empty database. Then restore the newest dump as above and run `deploy/scripts/deploy-staging.sh <deployed_tag>` so the host runs the last deployed images.

## Restore the monitoring host from a snapshot

1. Find the newest snapshot (command above).
2. Replace the root volume from it while the host runs: `aws ec2 create-replace-root-volume-task --instance-id <monitoring instance id> --snapshot-id <snap>`. EC2 restarts the instance on the restored volume and keeps the instance id, IAM role, private IP and tags, so scrape targets and the Loki endpoint do not change. Follow it with `aws ec2 describe-replace-root-volume-tasks`.
3. Check in Grafana (port forwarding, docs/setup/aws.md) that the metrics of the last 30 days are back, and that Prometheus targets are up.

A brand new monitoring host from `terraform apply` is also acceptable: it loses only metrics history; logs are in S3 and dashboards and alerts are in Git.

## Logs

Nothing to restore: a new monitoring host with `observability/loki/loki.s3.yaml` reads the same bucket. Logs older than 7 days are deleted by design (S3 lifecycle and Loki retention).

## Drill

Restore the newest dump into staging once per sprint (game day or after S5-13) and record the measured RTO in the sprint report. An untested backup does not count.
