variable "name" {
  description = "Host name: staging or monitoring. Gives the IAM role flashmart-<name>-host (architecture.md 9.3)."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,30}$", var.name))
    error_message = "name is 2-31 lowercase letters, digits or hyphens."
  }
}

variable "ssm_scope" {
  description = "Parameter Store scope the host may read: /flashmart/<ssm_scope>/* (architecture.md 9.5)."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]*$", var.ssm_scope))
    error_message = "ssm_scope is lowercase letters, digits or hyphens."
  }
}

variable "role_tag" {
  description = "Value of the Role tag; Prometheus finds the staging host by Role=app (architecture.md 9.6)."
  type        = string
}

variable "env_tag" {
  description = "Value of the Env tag; Prometheus finds the staging host by Env=staging (architecture.md 9.6)."
  type        = string
}

variable "instance_type" {
  description = "EC2 instance type (Graviton, arm64)."
  type        = string
  default     = "t4g.medium"
}

variable "ami_ssm_parameter" {
  description = "Canonical public SSM parameter holding the current Ubuntu 24.04 LTS arm64 AMI id."
  type        = string
  default     = "/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id"
}

variable "root_volume_size_gb" {
  description = "Size of the encrypted gp3 root volume (30 GB holds 30 days of Prometheus data, D50)."
  type        = number
  default     = 30
}

variable "subnet_id" {
  description = "Public subnet of the host."
  type        = string
}

variable "security_group_ids" {
  description = "Security groups attached to the host."
  type        = list(string)
}

variable "elastic_ip" {
  description = "Give the host an Elastic IP so its public DNS name survives stop and start (the CloudFront origin)."
  type        = bool
  default     = false
}

variable "repo_url" {
  description = "HTTPS URL of the public Git repository cloned at first boot."
  type        = string
}

variable "repo_ref" {
  description = "Git tag (or branch) checked out at first boot."
  type        = string
}

variable "image_tag" {
  description = "IMAGE_TAG used at first boot when /flashmart/<ssm_scope>/deployed_tag does not exist yet (a tag images.yml pushed)."
  type        = string
}

variable "compose_files" {
  description = "Compose files, relative to the repository root, passed with -f in this order."
  type        = list(string)
}

variable "compose_profiles" {
  description = "Compose profiles started on the host."
  type        = list(string)
  default     = []
}

variable "env_vars" {
  description = "Non-secret settings written to the host .env. Secrets come from Parameter Store, never from here."
  type        = map(string)
  default     = {}

  validation {
    condition     = alltrue([for k, v in var.env_vars : can(regex("^[A-Z][A-Z0-9_]*$", k)) && !strcontains(v, "'") && !strcontains(v, "\n")])
    error_message = "env_vars keys are UPPER_SNAKE_CASE; values must not contain a single quote or a newline."
  }
}

variable "docker_version" {
  description = "Apt version of docker-ce and docker-ce-cli from download.docker.com (docs/versions.md)."
  type        = string
  default     = "5:29.10.2-1~ubuntu.24.04~noble"
}

variable "compose_plugin_version" {
  description = "Apt version of docker-compose-plugin from download.docker.com (docs/versions.md)."
  type        = string
  default     = "5.8.1-1~ubuntu.24.04~noble"
}

variable "aws_cli_version" {
  description = "AWS CLI v2 version installed at first boot (docs/versions.md)."
  type        = string
  default     = "2.44.2"
}

variable "tags" {
  description = "Extra tags for the instance and its root volume (for example the DLM snapshot selector)."
  type        = map(string)
  default     = {}
}

variable "timers" {
  description = "Daily jobs installed as systemd timers: name, OnCalendar expression and the command (run as root in the repository)."
  type = list(object({
    name        = string
    on_calendar = string
    command     = string
  }))
  default = []

  validation {
    condition     = alltrue([for t in var.timers : can(regex("^[a-z][a-z0-9-]*$", t.name))])
    error_message = "Timer names are lowercase letters, digits and hyphens."
  }
}
variable "required_parameters" {
  description = "Names under /flashmart/<ssm_scope>/ that must exist before the first boot writes the .env; the bootstrap waits up to 30 minutes for them."
  type        = list(string)
  default     = []
}

variable "parameter_defaults" {
  description = "Values for names under /flashmart/<ssm_scope>/ that may be missing: the first boot writes the default to the .env when Parameter Store has no such parameter (D63: chaos_enabled = \"false\")."
  type        = map(string)
  default     = {}

  validation {
    condition = alltrue([
      for k, v in var.parameter_defaults : can(regex("^[a-z0-9_]+$", k)) && can(regex("^[A-Za-z0-9._:/-]*$", v))
    ])
    error_message = "parameter_defaults: names are lower-case words with underscores; values have no spaces or quotes."
  }
}
