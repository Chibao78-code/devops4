# S5-03: state in the bucket made by deploy/terraform/bootstrap, locked with an S3 lock file
# (<key>.tflock, Terraform 1.10 and later) instead of a DynamoDB table.
# The bucket name holds the account id, so it is passed at init time (partial configuration):
#   terraform -chdir=deploy/terraform/envs/lab init -backend-config="bucket=flashmart-tfstate-<account id>"
# CI and local checks run init -backend=false and never touch this backend.
terraform {
  backend "s3" {
    key          = "lab/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }
}
