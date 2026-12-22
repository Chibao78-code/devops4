# S5-02: cost guard rails, created by the first apply before any lab resource exists (plan.md section 9).

# Monthly cost budget for the whole account (not only tagged resources: an untagged resource costs money too).
resource "aws_budgets_budget" "monthly" {
  name         = "flashmart-monthly"
  budget_type  = "COST"
  limit_amount = format("%.1f", var.budget_limit_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  # Credits are NOT subtracted: while the 200 USD credit pays the bill the net cost stays 0 and a budget
  # that counts credits would never alert (plan.md section 9). Refunds are left out for the same reason.
  cost_types {
    include_credit  = false
    include_refund  = false
    include_support = true
    include_tax     = true
  }

  dynamic "notification" {
    for_each = toset(var.budget_actual_thresholds)

    content {
      comparison_operator        = "GREATER_THAN"
      notification_type          = "ACTUAL"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      subscriber_email_addresses = [var.alert_email]
    }
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    notification_type          = "FORECASTED"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    subscriber_email_addresses = [var.alert_email]
  }
}

# Cost Anomaly Detection: one AWS-services monitor and a daily e-mail when an anomaly costs more than
# anomaly_threshold_usd. An account may already have a services monitor (AWS creates one for some new
# accounts, and only one of this kind is allowed): then pass its ARN in existing_anomaly_monitor_arn.
resource "aws_ce_anomaly_monitor" "services" {
  count = var.existing_anomaly_monitor_arn == "" ? 1 : 0

  name              = "flashmart-services"
  monitor_type      = "DIMENSIONAL"
  monitor_dimension = "SERVICE"
}

locals {
  anomaly_monitor_arn = var.existing_anomaly_monitor_arn != "" ? var.existing_anomaly_monitor_arn : aws_ce_anomaly_monitor.services[0].arn
}

resource "aws_ce_anomaly_subscription" "daily" {
  name             = "flashmart-daily"
  frequency        = "DAILY"
  monitor_arn_list = [local.anomaly_monitor_arn]

  subscriber {
    type    = "EMAIL"
    address = var.alert_email
  }

  threshold_expression {
    dimension {
      key           = "ANOMALY_TOTAL_IMPACT_ABSOLUTE"
      match_options = ["GREATER_THAN_OR_EQUAL"]
      values        = [format("%.1f", var.anomaly_threshold_usd)]
    }
  }
}
