output "vpc_id" {
  description = "VPC id."
  value       = aws_vpc.this.id
}

output "public_subnet_id" {
  description = "Id of the public subnet both hosts use."
  value       = aws_subnet.public.id
}

output "staging_security_group_ids" {
  description = "Security groups of the staging host: staging-edge and staging-internal."
  value       = [aws_security_group.staging_edge.id, aws_security_group.staging_internal.id]
}

output "monitoring_security_group_id" {
  description = "Security group of the monitoring host."
  value       = aws_security_group.monitoring.id
}
