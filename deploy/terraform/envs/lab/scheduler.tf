# S5-12: stop both hosts every night at 23:00 Vietnam time so a forgotten lab does not run all night.
# Starting is manual (docs/setup/aws.md). Role flashmart-scheduler may only stop these two instances
# (architecture.md 9.3).

data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    # Only schedules of this account may use the role (confused deputy protection).
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "flashmart-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "scheduler_stop" {
  statement {
    sid       = "StopLabHosts"
    actions   = ["ec2:StopInstances"]
    resources = [module.staging.instance_arn, module.monitoring.instance_arn]
  }
}

resource "aws_iam_role_policy" "scheduler_stop" {
  name   = "stop-lab-hosts"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler_stop.json
}

resource "aws_scheduler_schedule" "stop_hosts" {
  name                         = "flashmart-stop-hosts-nightly"
  description                  = "Stop the staging and monitoring hosts at 23:00 Asia/Ho_Chi_Minh"
  schedule_expression          = "cron(0 23 * * ? *)"
  schedule_expression_timezone = "Asia/Ho_Chi_Minh"

  flexible_time_window {
    mode = "OFF"
  }

  # Universal target: EventBridge Scheduler calls EC2 StopInstances directly, no Lambda.
  target {
    arn      = "arn:aws:scheduler:::aws-sdk:ec2:stopInstances"
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ InstanceIds = [module.staging.instance_id, module.monitoring.instance_id] })

    retry_policy {
      maximum_retry_attempts       = 3
      maximum_event_age_in_seconds = 3600
    }
  }
}
