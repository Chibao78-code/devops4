variable "region" {
  description = "AWS region of the lab (architecture.md section 2.2)."
  type        = string
  default     = "ap-southeast-1"
}

variable "alert_email" {
  description = "E-mail address that receives the budget and cost anomaly alerts (the owner's, never committed)."
  type        = string

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.alert_email))
    error_message = "alert_email must be an e-mail address."
  }
}

variable "budget_limit_usd" {
  description = "Monthly budget in USD (plan.md section 9). Set 1 for the S5-02 acceptance test, then back to 40."
  type        = number
  default     = 40

  validation {
    condition     = var.budget_limit_usd > 0
    error_message = "budget_limit_usd must be greater than 0."
  }
}

variable "budget_actual_thresholds" {
  description = "Percentages of the budget at which actual cost sends an e-mail."
  type        = list(number)
  default     = [50, 80, 100]
}

variable "anomaly_threshold_usd" {
  description = "Minimum total impact (USD) of a cost anomaly that sends an e-mail."
  type        = number
  default     = 5
}

variable "existing_anomaly_monitor_arn" {
  description = "ARN of an AWS-services anomaly monitor that already exists in the account; empty creates one."
  type        = string
  default     = ""
}
