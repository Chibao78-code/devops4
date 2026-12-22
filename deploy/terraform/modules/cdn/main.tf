# S5-07: CloudFront in front of the staging host (architecture.md 9.4).
# Behaviours are evaluated in list order, so /api/public/* must come before /api/*.
# Managed policy ids are fixed by AWS:
# https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html
# https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-origin-request-policies.html

locals {
  origin_id = "staging"

  cache_policy = {
    caching_optimized        = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized
    caching_disabled         = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled
    use_origin_cache_control = "83da9c7e-98b4-4e11-a168-04f0df8e2c65" # UseOriginCacheControlHeaders
  }

  # Managed-AllViewerAndCloudFrontHeaders-2022-06: every viewer header, cookie and query string
  # (Authorization of the admin, x-request-id) plus the CloudFront headers (CloudFront-Viewer-Address).
  all_viewer_and_cloudfront_headers = "33f36d7e-f396-46d9-90e0-52428a34d9dc"

  all_methods     = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
  read_methods    = ["GET", "HEAD", "OPTIONS"]
  cached_methods  = ["GET", "HEAD"]
  dynamic_paths   = ["/api/*", "/pay/*", "/checkout*", "/orders/*", "/admin*"]
  error_ttl_codes = [500, 501, 502, 503, 504]
}

# Only the two headers the origin needs, outside the cache key: x-request-id (architecture.md 7.4) and
# CloudFront-Viewer-Address (api rate limit by client IP, CLIENT_IP_HEADER).
resource "aws_cloudfront_origin_request_policy" "request_id_and_viewer_address" {
  name    = "flashmart-${var.name}-request-id-viewer-address"
  comment = "x-request-id and CloudFront-Viewer-Address to the origin"

  headers_config {
    header_behavior = "whitelist"
    headers {
      items = ["x-request-id", "CloudFront-Viewer-Address"]
    }
  }

  cookies_config {
    cookie_behavior = "none"
  }

  query_strings_config {
    query_string_behavior = "none"
  }
}

resource "aws_cloudfront_distribution" "this" {
  enabled         = true
  comment         = "flashmart ${var.name}"
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = var.price_class

  origin {
    origin_id   = local.origin_id
    domain_name = var.origin_domain_name

    # The origin leg is plain HTTP (accepted for the lab, ADR 0009); the security group only admits
    # CloudFront and Caddy rejects requests without the secret header.
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "http-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }

    custom_header {
      name  = "X-Origin-Verify"
      value = var.origin_verify_secret
    }
  }

  ordered_cache_behavior {
    path_pattern           = "/_next/static/*"
    target_origin_id       = local.origin_id
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = local.cached_methods
    cached_methods         = local.cached_methods
    compress               = true
    cache_policy_id        = local.cache_policy.caching_optimized
  }

  ordered_cache_behavior {
    path_pattern             = "/api/public/*"
    target_origin_id         = local.origin_id
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = local.read_methods
    cached_methods           = local.cached_methods
    compress                 = true
    cache_policy_id          = local.cache_policy.use_origin_cache_control
    origin_request_policy_id = aws_cloudfront_origin_request_policy.request_id_and_viewer_address.id
  }

  dynamic "ordered_cache_behavior" {
    for_each = local.dynamic_paths

    content {
      path_pattern             = ordered_cache_behavior.value
      target_origin_id         = local.origin_id
      viewer_protocol_policy   = "redirect-to-https"
      allowed_methods          = local.all_methods
      cached_methods           = local.cached_methods
      compress                 = true
      cache_policy_id          = local.cache_policy.caching_disabled
      origin_request_policy_id = local.all_viewer_and_cloudfront_headers
    }
  }

  default_cache_behavior {
    target_origin_id         = local.origin_id
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = local.all_methods
    cached_methods           = local.cached_methods
    compress                 = true
    cache_policy_id          = local.cache_policy.use_origin_cache_control
    origin_request_policy_id = aws_cloudfront_origin_request_policy.request_id_and_viewer_address.id
  }

  # 5xx responses are not cached (CloudFront caches them 10 seconds by default).
  dynamic "custom_error_response" {
    for_each = local.error_ttl_codes

    content {
      error_code            = custom_error_response.value
      error_caching_min_ttl = 0
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }

  tags = { Name = "flashmart-${var.name}" }
}
