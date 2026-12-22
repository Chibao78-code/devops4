# S5-04: VPC with one public subnet and an internet gateway, no NAT gateway (architecture.md section 9.1).
# Security groups: staging-edge (port 80 from CloudFront only), staging-internal (scrape ports from the
# monitoring host), monitoring (Loki push from staging). No rule opens port 22 or any admin port to the
# Internet: administration goes through SSM Session Manager (ADR 0010).

resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = "flashmart-${var.env}" }
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "flashmart-${var.env}" }
}

resource "aws_subnet" "public" {
  vpc_id            = aws_vpc.this.id
  cidr_block        = var.public_subnet_cidr
  availability_zone = var.availability_zone

  # Hosts get a public IPv4 address explicitly (aws_instance), not from the subnet default.
  map_public_ip_on_launch = false

  tags = { Name = "flashmart-${var.env}-public" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this.id
  }

  tags = { Name = "flashmart-${var.env}-public" }
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

# The default security group of a new VPC allows all traffic between its members. Terraform takes it
# over and removes every rule, so nothing can use it by accident.
resource "aws_default_security_group" "this" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "flashmart-${var.env}-default-unused" }
}

# CloudFront origin-facing addresses. AWS counts this prefix list as about 55 rules against the default
# quota of 60 rules per security group, which is why staging has two groups (architecture.md 9.1).
data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

resource "aws_security_group" "staging_edge" {
  name        = "staging-edge"
  description = "Caddy on port 80, from CloudFront origin-facing addresses only"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "staging-edge" }
}

resource "aws_vpc_security_group_ingress_rule" "edge_http_from_cloudfront" {
  security_group_id = aws_security_group.staging_edge.id
  description       = "HTTP from CloudFront to Caddy (published 80:8080)"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
}

resource "aws_vpc_security_group_egress_rule" "edge_all" {
  security_group_id = aws_security_group.staging_edge.id
  description       = "All outbound: images, Telegram, AWS APIs"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_security_group" "staging_internal" {
  name        = "staging-internal"
  description = "Scrape and API ports of the staging host, from the monitoring host only"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "staging-internal" }
}

locals {
  # Port ranges the monitoring host reaches on staging (architecture.md 9.1 and 3.4):
  # api app port (freshness-exporter), cAdvisor, node_exporter, redis_exporter, Caddy metrics,
  # postgres_exporter, internal ports of web, api, worker, payment-mock, and Alloy.
  staging_internal_ports = {
    api          = { from = 4000, to = 4000 }
    cadvisor     = { from = 8080, to = 8080 }
    node         = { from = 9100, to = 9100 }
    redis        = { from = 9121, to = 9121 }
    caddy        = { from = 9180, to = 9180 }
    postgres     = { from = 9187, to = 9187 }
    app-internal = { from = 9401, to = 9404 }
    alloy        = { from = 12345, to = 12345 }
  }
}

resource "aws_vpc_security_group_ingress_rule" "internal_from_monitoring" {
  for_each = local.staging_internal_ports

  security_group_id            = aws_security_group.staging_internal.id
  description                  = "${each.key} from the monitoring host"
  ip_protocol                  = "tcp"
  from_port                    = each.value.from
  to_port                      = each.value.to
  referenced_security_group_id = aws_security_group.monitoring.id
}

resource "aws_vpc_security_group_egress_rule" "internal_all" {
  security_group_id = aws_security_group.staging_internal.id
  description       = "All outbound"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_security_group" "monitoring" {
  name        = "monitoring"
  description = "Loki push from the staging host; nothing from the Internet"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "monitoring" }
}

resource "aws_vpc_security_group_ingress_rule" "loki_from_staging" {
  security_group_id            = aws_security_group.monitoring.id
  description                  = "Loki push API from Alloy on staging"
  ip_protocol                  = "tcp"
  from_port                    = 3100
  to_port                      = 3100
  referenced_security_group_id = aws_security_group.staging_internal.id
}

# Plan 13.1: spans of api, worker and payment-mock over OTLP/HTTP to Tempo on the monitoring host.
resource "aws_vpc_security_group_ingress_rule" "tempo_from_staging" {
  security_group_id            = aws_security_group.monitoring.id
  description                  = "Tempo OTLP/HTTP from the staging services"
  ip_protocol                  = "tcp"
  from_port                    = 4318
  to_port                      = 4318
  referenced_security_group_id = aws_security_group.staging_internal.id
}

resource "aws_vpc_security_group_egress_rule" "monitoring_all" {
  security_group_id = aws_security_group.monitoring.id
  description       = "All outbound: scrape staging, CloudFront probes, Telegram, healthchecks.io, AWS APIs"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}
