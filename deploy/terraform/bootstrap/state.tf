# S5-03: the bucket that holds the Terraform state of envs/lab. The state contains the X-Origin-Verify
# secret (architecture.md section 9.4), so the bucket is private, encrypted, TLS-only and versioned
# (a bad apply can be rolled back to an older state version). Locking uses an S3 lock file
# (use_lockfile in envs/lab/backend.tf), so there is no DynamoDB table.

data "aws_caller_identity" "current" {}

locals {
  # The account id makes the globally unique name predictable without a random suffix.
  state_bucket_name = "flashmart-tfstate-${data.aws_caller_identity.current.account_id}"
}

module "state_bucket" {
  source = "../modules/private-bucket"

  name                       = local.state_bucket_name
  versioning                 = true
  noncurrent_expiration_days = 90
}
