# S5-15 and S5-16: log storage and backups (architecture.md 9.7).
# - Loki bucket: chunks and index of Loki on the monitoring host, expired after 7 days by S3 lifecycle.
#   Only the monitoring host role has an IAM policy for it.
# - Backup bucket: daily pg_dump of staging under postgres/, kept 7 days. The staging role may only
#   write there; restores use a presigned URL made by the owner (docs/runbooks/restore.md).
# - DLM: daily EBS snapshot of the monitoring host root volume (Prometheus data), 3 kept.

locals {
  account_id = data.aws_caller_identity.current.account_id
}

module "loki_bucket" {
  source = "../../modules/private-bucket"

  name            = "flashmart-loki-${local.account_id}"
  expiration_days = 7
  # Logs are disposable: destroy (S5-13) may delete a bucket that still holds them.
  force_destroy = true
}

module "backup_bucket" {
  source = "../../modules/private-bucket"

  name              = "flashmart-backup-${local.account_id}"
  expiration_days   = 7
  expiration_prefix = "postgres/"
  force_destroy     = var.backup_force_destroy
}

# Bucket names reach the hosts through Parameter Store, like the other settings (LOKI_S3_BUCKET,
# BACKUP_BUCKET in the host .env).
resource "aws_ssm_parameter" "loki_s3_bucket" {
  name  = "/flashmart/monitoring/loki_s3_bucket"
  type  = "String"
  value = module.loki_bucket.id
}

resource "aws_ssm_parameter" "backup_bucket" {
  name  = "/flashmart/staging/backup_bucket"
  type  = "String"
  value = module.backup_bucket.id
}

data "aws_iam_policy_document" "monitoring_loki" {
  statement {
    sid       = "LokiListBucket"
    actions   = ["s3:ListBucket"]
    resources = [module.loki_bucket.arn]
  }

  statement {
    sid       = "LokiObjects"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${module.loki_bucket.arn}/*"]
  }
}

resource "aws_iam_role_policy" "monitoring_loki" {
  name   = "loki-bucket-read-write"
  role   = module.monitoring.role_name
  policy = data.aws_iam_policy_document.monitoring_loki.json
}

data "aws_iam_policy_document" "staging_backup" {
  statement {
    sid       = "WritePostgresDumps"
    actions   = ["s3:PutObject"]
    resources = ["${module.backup_bucket.arn}/postgres/*"]
  }
}

resource "aws_iam_role_policy" "staging_backup" {
  name   = "backup-write-postgres"
  role   = module.staging.role_name
  policy = data.aws_iam_policy_document.staging_backup.json
}

# --- DLM -------------------------------------------------------------------------------------------

data "aws_iam_policy_document" "dlm_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["dlm.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "dlm" {
  name               = "flashmart-dlm"
  assume_role_policy = data.aws_iam_policy_document.dlm_assume.json
}

resource "aws_iam_role_policy_attachment" "dlm" {
  role       = aws_iam_role.dlm.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSDataLifecycleManagerServiceRole"
}

resource "aws_dlm_lifecycle_policy" "monitoring_daily" {
  description        = "flashmart daily snapshot of the monitoring host volume keep 3"
  execution_role_arn = aws_iam_role.dlm.arn
  state              = "ENABLED"

  policy_details {
    resource_types = ["VOLUME"]
    target_tags    = { Snapshot = "daily" }

    schedule {
      name      = "daily-keep-3"
      copy_tags = true

      # 15:00 UTC is 22:00 in Vietnam, before the 23:00 stop (scheduler.tf).
      create_rule {
        interval      = 24
        interval_unit = "HOURS"
        times         = ["15:00"]
      }

      retain_rule {
        count = 3
      }

      tags_to_add = { SnapshotCreator = "dlm" }
    }
  }
}
