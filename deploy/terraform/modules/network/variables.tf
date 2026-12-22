variable "env" {
  description = "Environment name used in resource names."
  type        = string
}

variable "vpc_cidr" {
  description = "VPC address range (architecture.md section 2.2)."
  type        = string
  default     = "10.40.0.0/16"
}

variable "public_subnet_cidr" {
  description = "Address range of the single public subnet."
  type        = string
  default     = "10.40.1.0/24"
}

variable "availability_zone" {
  description = "Availability zone of the subnet (must offer t4g.medium)."
  type        = string
}
