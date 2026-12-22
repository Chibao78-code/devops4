output "instance_id" {
  description = "EC2 instance id."
  value       = aws_instance.this.id
}

output "instance_arn" {
  description = "EC2 instance ARN (for the scheduler role)."
  value       = aws_instance.this.arn
}

output "private_ip" {
  description = "Private IPv4 address inside the VPC."
  value       = aws_instance.this.private_ip
}

output "role_name" {
  description = "IAM role of the host; callers attach extra least-privilege policies to it."
  value       = aws_iam_role.this.name
}

output "role_arn" {
  description = "IAM role ARN of the host."
  value       = aws_iam_role.this.arn
}

output "public_dns" {
  description = "Public DNS name: the Elastic IP's name when elastic_ip is true (CloudFront origin)."
  value       = var.elastic_ip ? aws_eip.this[0].public_dns : aws_instance.this.public_dns
}

output "public_ip" {
  description = "Public IPv4 address (Elastic IP when elastic_ip is true)."
  value       = var.elastic_ip ? aws_eip.this[0].public_ip : aws_instance.this.public_ip
}
