variable "region" {
  description = "AWS region of the lab (architecture.md section 2.2)."
  type        = string
  default     = "ap-southeast-1"
}

variable "availability_zone" {
  description = "Availability zone of the public subnet and both hosts."
  type        = string
  default     = "ap-southeast-1a"
}
