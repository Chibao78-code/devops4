# S5-07: CloudFront in front of staging (architecture.md 9.4).
# The X-Origin-Verify value is generated here, so it is in the Terraform state; the state bucket is
# private and encrypted (S5-03). The staging host reads it from Parameter Store like every other secret.

resource "random_password" "origin_verify" {
  length  = 48
  special = false
}

resource "aws_ssm_parameter" "origin_verify_secret" {
  name        = "/flashmart/staging/origin_verify_secret"
  description = "X-Origin-Verify header value CloudFront sends to the staging Caddy"
  type        = "SecureString"
  value       = random_password.origin_verify.result
}

module "cdn" {
  source = "../../modules/cdn"

  name                 = "staging"
  origin_domain_name   = module.staging.public_dns
  origin_verify_secret = random_password.origin_verify.result
}

# Not a secret; the worker reads it as CLOUDFRONT_DISTRIBUTION_ID (the host bootstrap maps names).
resource "aws_ssm_parameter" "cloudfront_distribution_id" {
  name        = "/flashmart/staging/cloudfront_distribution_id"
  description = "CloudFront distribution in front of staging"
  type        = "String"
  value       = module.cdn.distribution_id
}

# GD-4 (plan section 8): set allow_cdn_invalidation = false and apply to remove the permission during
# the game day; the worker then retries invalidations until it is restored.
data "aws_iam_policy_document" "staging_cdn_invalidation" {
  statement {
    sid       = "InvalidateStagingDistribution"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [module.cdn.distribution_arn]
  }
}

resource "aws_iam_role_policy" "staging_cdn_invalidation" {
  count = var.allow_cdn_invalidation ? 1 : 0

  name   = "cloudfront-create-invalidation"
  role   = module.staging.role_name
  policy = data.aws_iam_policy_document.staging_cdn_invalidation.json
}

# The monitoring host probes and runs the synthetic check through CloudFront (S5-10, D51).
resource "aws_ssm_parameter" "cloudfront_domain" {
  name  = "/flashmart/monitoring/cloudfront_domain"
  type  = "String"
  value = module.cdn.domain_name
}

resource "aws_ssm_parameter" "synthetic_base_url" {
  name  = "/flashmart/monitoring/synthetic_base_url"
  type  = "String"
  value = "https://${module.cdn.domain_name}"
}