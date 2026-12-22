# The lab environment: one staging host and one monitoring host behind CloudFront
# (architecture.md sections 2.2 and 9).

module "network" {
  source = "../../modules/network"

  env               = "lab"
  availability_zone = var.availability_zone
}

# S5-05: hosts. Secrets are not here: cloud-init reads /flashmart/<scope>/* from Parameter Store
# (written by deploy/scripts/put-secrets.sh). env_vars holds only non-secret settings.
module "staging" {
  source = "../../modules/host"

  name               = "staging"
  ssm_scope          = "staging"
  role_tag           = "app"
  env_tag            = "staging"
  subnet_id          = module.network.public_subnet_id
  security_group_ids = module.network.staging_security_group_ids
  elastic_ip         = true

  repo_url         = var.repo_url
  repo_ref         = var.repo_ref
  image_tag        = var.image_tag
  compose_files    = ["deploy/compose/compose.yaml", "deploy/compose/hosts/staging.yaml"]
  compose_profiles = ["app"]

  env_vars = {
    APP_ENV               = "staging"
    AWS_REGION            = var.region
    LOG_LEVEL             = "info"
    CLIENT_IP_HEADER      = "cloudfront-viewer-address"
    CDN_INVALIDATION_MODE = "cloudfront"
  }

  required_parameters = [
    "postgres_password", "jwt_secret", "payment_hmac_secret", "admin_password_hash", "chaos_token",
    "revalidate_token", "backup_healthchecks_ping_url", "origin_verify_secret", "cloudfront_distribution_id",
    "backup_bucket", "loki_push_url",
  ]

  # D63: the chaos switch of the game days. Owner flips it with aws ssm put-parameter and a redeploy
  # (docs/gamedays/GD-2.md, staging chaos section); missing means off.
  parameter_defaults = { chaos_enabled = "false" }

  # S5-16: 22:00 Vietnam time, before the 23:00 stop; Persistent=true runs a missed backup at next boot.
  timers = [{
    name        = "backup-postgres"
    on_calendar = "*-*-* 22:00:00 Asia/Ho_Chi_Minh"
    command     = "/opt/flashmart/repo/deploy/scripts/backup-postgres.sh"
  }]
}

module "monitoring" {
  source = "../../modules/host"

  name               = "monitoring"
  ssm_scope          = "monitoring"
  role_tag           = "monitoring"
  env_tag            = "lab"
  subnet_id          = module.network.public_subnet_id
  security_group_ids = [module.network.monitoring_security_group_id]

  repo_url         = var.repo_url
  repo_ref         = var.repo_ref
  image_tag        = var.image_tag
  compose_files    = ["deploy/compose/compose.yaml", "deploy/compose/hosts/monitoring.yaml"]
  compose_profiles = ["observability"]

  env_vars = {
    # The env label of the synthetic check and of every series is the measured environment.
    APP_ENV    = "staging"
    AWS_REGION = var.region
    # compose.yaml requires it while parsing; no database runs on this host.
    POSTGRES_PASSWORD = "not-used-on-the-monitoring-host"
  }

  required_parameters = [
    "telegram_bot_token", "telegram_chat_id", "grafana_admin_password", "healthchecks_ping_url",
    "cloudfront_domain", "synthetic_base_url", "loki_s3_bucket", "freshness_origin_base_url",
  ]

  # S5-16: the DLM policy in storage.tf snapshots volumes with this tag (Prometheus data, D50).
  tags = { Snapshot = "daily" }
}

# architecture.md 9.3: Prometheus on the monitoring host discovers staging with ec2_sd_configs.
# DescribeInstances does not support resource-level permissions, so the resource is "*" (read only).
data "aws_iam_policy_document" "monitoring_discovery" {
  statement {
    sid       = "PrometheusEc2Discovery"
    actions   = ["ec2:DescribeInstances"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "monitoring_discovery" {
  name   = "prometheus-ec2-discovery"
  role   = module.monitoring.role_name
  policy = data.aws_iam_policy_document.monitoring_discovery.json
}

# Alloy on staging pushes logs to Loki on the monitoring host over the VPC (security group monitoring).
resource "aws_ssm_parameter" "loki_push_url" {
  name  = "/flashmart/staging/loki_push_url"
  type  = "String"
  value = "http://${module.monitoring.private_ip}:3100"
}

# Plan 13.1: the staging services send spans to Tempo on the monitoring host (security group monitoring,
# TCP 4318). Not required: without it tracing stays off (OTEL_EXPORTER_OTLP_ENDPOINT unset).
resource "aws_ssm_parameter" "otel_exporter_otlp_endpoint" {
  name  = "/flashmart/staging/otel_exporter_otlp_endpoint"
  type  = "String"
  value = "http://${module.monitoring.private_ip}:4318"
}

# S5-11: the freshness-exporter on the monitoring host reads origin prices from the api of the staging host
# (security group staging-internal, TCP 4000; architecture.md 9.1). FRESHNESS_ORIGIN_BASE_URL in its .env.
resource "aws_ssm_parameter" "freshness_origin_base_url" {
  name  = "/flashmart/monitoring/freshness_origin_base_url"
  type  = "String"
  value = "http://${module.staging.private_ip}:4000"
}
