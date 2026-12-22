terraform {
  required_version = "= 1.17.3"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.75.0"
    }
  }

  # No backend block: this root keeps a local state file (git-ignored) because it creates the bucket
  # that holds the state of envs/lab. Its resources are few and can be imported again if the file is lost
  # (docs/setup/aws.md).
}
