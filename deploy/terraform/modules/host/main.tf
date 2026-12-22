# S5-05: one EC2 host (architecture.md 9.2 and 9.3). t4g.medium running Ubuntu 24.04 LTS arm64, encrypted
# gp3 root volume, IMDSv2 only, no SSH key (administration through SSM Session Manager, ADR 0010).
# cloud-init installs Docker Engine and the Compose plugin, writes the .env from Parameter Store, clones
# the repository at a tag and starts Compose. Extra permissions (CloudFront invalidation, backup and Loki
# buckets, EC2 discovery) are attached by the caller to the role this module outputs.

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

# Canonical publishes the current AMI id in a public parameter, so no AMI id is hard-coded.
data "aws_ssm_parameter" "ami" {
  name = var.ami_ssm_parameter
}

locals {
  role_name = "flashmart-${var.name}-host"
  ssm_path  = "/flashmart/${var.ssm_scope}"
  ssm_arn   = "arn:${data.aws_partition.current.partition}:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter${local.ssm_path}"

  host_tags = merge(var.tags, {
    Name = "flashmart-${var.name}"
    Role = var.role_tag
    Env  = var.env_tag
  })

  static_env = join("", [for k in sort(keys(var.env_vars)) : "${k}='${var.env_vars[k]}'\n"])

  bootstrap = templatefile("${path.module}/bootstrap.sh.tftpl", {
    region                 = data.aws_region.current.region
    ssm_path               = local.ssm_path
    repo_url               = var.repo_url
    repo_ref               = var.repo_ref
    image_tag              = var.image_tag
    compose_files          = join(" ", var.compose_files)
    compose_profiles       = join(" ", var.compose_profiles)
    docker_version         = var.docker_version
    compose_plugin_version = var.compose_plugin_version
    aws_cli_version        = var.aws_cli_version
    timers                 = join(" ", [for t in var.timers : t.name])
    required_parameters    = join(" ", var.required_parameters)
    parameter_defaults     = join(" ", [for k in sort(keys(var.parameter_defaults)) : "${k}=${var.parameter_defaults[k]}"])
  })

  # Each timer runs its command once a day; Persistent=true catches up after the nightly stop.
  unit_files = flatten([for t in var.timers : [
    {
      name        = "flashmart-${t.name}.service"
      content_b64 = base64encode("[Unit]\nDescription=flashmart ${t.name}\nAfter=docker.service\nRequires=docker.service\n\n[Service]\nType=oneshot\nWorkingDirectory=/opt/flashmart/repo\nExecStart=${t.command}\n")
    },
    {
      name        = "flashmart-${t.name}.timer"
      content_b64 = base64encode("[Unit]\nDescription=flashmart ${t.name} schedule\n\n[Timer]\nOnCalendar=${t.on_calendar}\nPersistent=true\nRandomizedDelaySec=60\n\n[Install]\nWantedBy=timers.target\n")
    },
  ]])

  user_data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
    bootstrap_b64  = base64encode(local.bootstrap)
    static_env_b64 = base64encode(local.static_env)
    unit_files     = local.unit_files
  })
}

# ---------------------------------------------------------------------------------------------------
# IAM (architecture.md 9.3)
# ---------------------------------------------------------------------------------------------------

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = local.role_name
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# Read only this host's scope. SecureString values use the AWS managed key aws/ssm; Decrypt is limited to
# calls made through Parameter Store.
data "aws_iam_policy_document" "parameters" {
  statement {
    sid       = "ReadOwnParameters"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"]
    resources = [local.ssm_arn, "${local.ssm_arn}/*"]
  }

  statement {
    sid       = "DecryptThroughParameterStore"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${data.aws_region.current.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "parameters" {
  name   = "read-${var.ssm_scope}-parameters"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.parameters.json
}

resource "aws_iam_instance_profile" "this" {
  name = local.role_name
  role = aws_iam_role.this.name
}

# ---------------------------------------------------------------------------------------------------
# Instance
# ---------------------------------------------------------------------------------------------------

resource "aws_instance" "this" {
  ami                         = data.aws_ssm_parameter.ami.insecure_value
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = var.security_group_ids
  iam_instance_profile        = aws_iam_instance_profile.this.name
  associate_public_ip_address = true # no NAT gateway: the host pulls images and packages directly
  user_data                   = local.user_data
  user_data_replace_on_change = true

  # I-07: IMDSv2 only. Hop limit 2 lets containers on the Docker bridge network (one extra hop) reach the
  # metadata service, so the worker gets role credentials for CreateInvalidation (GD-4).
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
    instance_metadata_tags      = "disabled"
  }

  root_block_device {
    volume_type           = "gp3"
    volume_size           = var.root_volume_size_gb
    encrypted             = true
    delete_on_termination = true
    tags                  = merge(local.host_tags, { Name = "flashmart-${var.name}-root" })
  }

  tags = local.host_tags

  lifecycle {
    # A newer Ubuntu image must not replace a running host; rebuild (S5-13) picks up the current AMI.
    ignore_changes = [ami]
  }
}

resource "aws_eip" "this" {
  count  = var.elastic_ip ? 1 : 0
  domain = "vpc"

  tags = { Name = "flashmart-${var.name}" }
}

resource "aws_eip_association" "this" {
  count         = var.elastic_ip ? 1 : 0
  instance_id   = aws_instance.this.id
  allocation_id = aws_eip.this[0].id
}
