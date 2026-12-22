provider "aws" {
  region = var.region

  # S5-02: every resource carries Project=flashmart, so Cost Explorer can group the bill by tag.
  default_tags {
    tags = {
      Project   = "flashmart"
      ManagedBy = "terraform"
      Stack     = "lab"
    }
  }
}
