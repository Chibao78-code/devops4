output "distribution_id" {
  description = "CloudFront distribution id (CLOUDFRONT_DISTRIBUTION_ID, invalidations)."
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_arn" {
  description = "CloudFront distribution ARN (IAM resource of cloudfront:CreateInvalidation)."
  value       = aws_cloudfront_distribution.this.arn
}

output "domain_name" {
  description = "dxxxx.cloudfront.net name of the distribution."
  value       = aws_cloudfront_distribution.this.domain_name
}
