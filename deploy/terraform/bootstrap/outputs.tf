output "state_bucket" {
  description = "Bucket for the envs/lab state; pass it to terraform init -backend-config."
  value       = module.state_bucket.id
}

output "backend_init_command" {
  description = "The init command of envs/lab (docs/setup/aws.md)."
  value       = "terraform -chdir=deploy/terraform/envs/lab init -backend-config=\"bucket=${module.state_bucket.id}\""
}
