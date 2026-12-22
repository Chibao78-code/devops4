# Architecture Decision Records

Mỗi file ghi một quyết định kiến trúc: bối cảnh, quyết định, hệ quả, các phương án đã cân nhắc. Mẫu: [template.md](template.md). Danh sách dự kiến: plan.md mục 11.

| ADR | Quyết định | Trạng thái | Sprint |
|---|---|---|---|
| [0001](0001-docker-compose-on-ec2.md) | Docker Compose trên EC2 cho bản 1, chưa dùng Kubernetes | Đã chấp nhận | 0 |
| [0002](0002-monorepo-npm-workspaces.md) | Monorepo với npm workspaces | Đã chấp nhận | 0 |
| [0003](0003-metrics-prometheus-client-pull.md) | Metrics bằng Prometheus client cho Node.js (`@prometheus-io/client`, mô hình pull); tracing để sau | Đã chấp nhận | 0 |
| [0004](0004-postgresql-orders-inventory.md) | PostgreSQL cho đơn hàng và tồn kho | Đã chấp nhận | 0 |
| [0005](0005-caddy-gateway.md) | Caddy làm cổng vào và origin proxy | Đã chấp nhận | 0 |
| 0006 | Thu log bằng Alloy vào Loki | Dự kiến | 3 |
| 0007 | Alertmanager gửi Telegram; Watchdog qua healthchecks.io | Dự kiến | 4 |
| [0008](0008-terraform-state-s3-use-lockfile.md) | Terraform, state trên S3 với `use_lockfile` | Đã chấp nhận | 5 |
| [0009](0009-cloudfront-origin-secret-header.md) | CloudFront làm CDN, origin kiểm tra header bí mật | Đã chấp nhận | 5 |
| [0010](0010-no-admin-ports-ssm-only.md) | Không mở cổng quản trị ra Internet; truy cập qua SSM | Đã chấp nhận | 5 |
| [0011](0011-graviton-arm64-multi-arch-images.md) | EC2 Graviton (arm64) và image multi-arch | Đã chấp nhận | 5 |
| [0012](0012-loki-storage-s3.md) | Loki lưu dữ liệu trên S3 | Đã chấp nhận | 5 |
| [0013](0013-single-monitoring-host.md) | Monitoring chạy một máy (chưa HA) | Đã chấp nhận | 5 |
