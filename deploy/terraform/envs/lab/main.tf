# The lab environment: one staging host and one monitoring host behind CloudFront
# (architecture.md sections 2.2 and 9).

module "network" {
  source = "../../modules/network"

  env               = "lab"
  availability_zone = var.availability_zone
}
