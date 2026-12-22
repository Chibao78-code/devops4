variable "name" {
  description = "Name of the environment behind the distribution (staging)."
  type        = string
}

variable "origin_domain_name" {
  description = "Public DNS name of the staging Elastic IP."
  type        = string
}

variable "origin_verify_secret" {
  description = "Value of the X-Origin-Verify header CloudFront adds; Caddy rejects requests without it."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.origin_verify_secret) >= 32
    error_message = "origin_verify_secret must be at least 32 characters (architecture.md 10.2)."
  }
}

variable "price_class" {
  description = "CloudFront price class; PriceClass_200 includes the Asia edge locations near Vietnam."
  type        = string
  default     = "PriceClass_200"
}
