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
  description = "Image tag for the first boot, before deploy-staging.sh writes /flashmart/staging/deployed_tag: a tag images.yml pushed (sha-xxxxxxx of a commit on main, or a release version such as 0.7.0)."
  type        = string

  # images.yml publishes only sha-<7 hex> and semver tags (chaos-image.yml adds sha-<7 hex>-<variant>);
  # anything else, such as main or latest, does not exist in GHCR and the first compose pull fails.
  validation {
    condition     = can(regex("^(sha-[0-9a-f]{7}(-[a-z]+)?|[0-9]+\\.[0-9]+(\\.[0-9]+)?)$", var.image_tag))
    error_message = "image_tag must be a tag images.yml pushes: sha-xxxxxxx (git rev-parse --short=7 '<tag>^{commit}') or a version such as 0.7.0."
  }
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