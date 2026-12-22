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
  compose_files    = ["deploy/compose/compose.yaml", "deploy/compose/compose.staging.yaml"]
  compose_profiles = ["app"]

  env_vars = {
    APP_ENV               = "staging"
    AWS_REGION            = var.region
    LOG_LEVEL             = "info"
    CLIENT_IP_HEADER      = "cloudfront-viewer-address"
    CDN_INVALIDATION_MODE = "cloudfront"
  }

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

  repo_url      = var.repo_url
  repo_ref      = var.repo_ref
  image_tag     = var.image_tag
  compose_files = ["deploy/compose/compose.monitoring.yaml"]

  env_vars = {
    AWS_REGION = var.region
  }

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
