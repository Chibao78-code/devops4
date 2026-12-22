variable "name" {
  description = "Globally unique bucket name."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.name))
    error_message = "S3 bucket names are 3-63 characters of lowercase letters, digits, dots and hyphens."
  }
}

variable "versioning" {
  description = "Keep every version of each object (the Terraform state bucket needs it)."
  type        = bool
  default     = false
}

variable "expiration_days" {
  description = "Delete current objects under expiration_prefix after this many days; 0 keeps them."
  type        = number
  default     = 0

  validation {
    condition     = var.expiration_days >= 0 && floor(var.expiration_days) == var.expiration_days
    error_message = "expiration_days must be a whole number, 0 or more."
  }
}

variable "expiration_prefix" {
  description = "Key prefix the expiry rule applies to; an empty string means the whole bucket."
  type        = string
  default     = ""
}

variable "noncurrent_expiration_days" {
  description = "Delete old object versions after this many days (versioned buckets only); 0 keeps them."
  type        = number
  default     = 0
}

variable "force_destroy" {
  description = "Allow terraform destroy to delete a bucket that still holds objects."
  type        = bool
  default     = false
}
