provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "flashmart"
      ManagedBy = "terraform"
      Stack     = "bootstrap"
    }
  }
}
