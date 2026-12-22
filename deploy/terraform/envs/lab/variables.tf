variable "region" {
  description = "AWS region of the lab (architecture.md section 2.2)."
  type        = string
  default     = "ap-southeast-1"
}

variable "availability_zone" {
  description = "Availability zone of the public subnet and both hosts."
  type        = string
  default     = "ap-southeast-1a"
}

variable "repo_url" {
  description = "Public HTTPS URL of the repository the hosts clone at first boot."
  type        = string
  default     = "https://github.com/Chibao78-code/devops4.git"
}

variable "repo_ref" {
  description = "Git tag the hosts check out at first boot (configs and Compose files)."
  type        = string
}

variable "image_tag" {
  description = "Image tag for the first boot, before deploy-staging.sh writes /flashmart/staging/deployed_tag."
  type        = string
  default     = "main"
}

variable "allow_cdn_invalidation" {
  description = "Let the staging host call cloudfront:CreateInvalidation; false removes it for game day GD-4."
  type        = bool
  default     = true
}

variable "backup_force_destroy" {
  description = "Let terraform destroy delete the backup bucket while it still holds dumps (S5-13 full teardown)."
  type        = bool
  default     = false
}