output "staging_instance_id" {
  description = "Instance id of the staging host (SSM send-command target)."
  value       = module.staging.instance_id
}

output "staging_public_dns" {
  description = "Public DNS name of the staging Elastic IP (CloudFront origin)."
  value       = module.staging.public_dns
}

output "monitoring_instance_id" {
  description = "Instance id of the monitoring host (SSM port forwarding target)."
  value       = module.monitoring.instance_id
}

output "cloudfront_domain_name" {
  description = "Public URL host of staging (https://<name>/)."
  value       = module.cdn.domain_name
}

output "cloudfront_distribution_id" {
  description = "Distribution id for deploy-staging.sh invalidations."
  value       = module.cdn.distribution_id
}
