# ADR-0008: Terraform, state trên S3 với `use_lockfile`

- **Trạng thái:** Đã chấp nhận (TL, theo D40)
- **Ngày:** 2026-12-22
- **Liên quan:** S5-03, `deploy/terraform/bootstrap/`, `deploy/terraform/envs/lab/backend.tf`, plan.md mục 11

## Bối cảnh

Hạ tầng AWS của lab (VPC, hai EC2, CloudFront, IAM, S3, Budgets) phải dựng lại được nhiều lần (S5-13: destroy rồi dựng lại) và review được trong PR. State của Terraform chứa giá trị bí mật `X-Origin-Verify` (architecture.md mục 9.4), nên không được nằm trong repo hay trên máy cá nhân. Chỉ có một người chạy `apply` (owner), nhưng vẫn cần khoá để hai lệnh chạy cùng lúc không ghi đè state. Từ Terraform 1.10, backend S3 khoá bằng file `.tflock` trong chính bucket (`use_lockfile = true`), không cần bảng DynamoDB ([HashiCorp](https://developer.hashicorp.com/terraform/language/backend/s3)).

## Quyết định

- Terraform `1.17.3`, provider `hashicorp/aws` `6.75.0`, pin chính xác, có `.terraform.lock.hcl`.
- Root module `bootstrap/` (state local, chạy một lần) tạo bucket `flashmart-tfstate-<account id>`: versioning, SSE-S3, chặn mọi truy cập public, policy từ chối request không dùng TLS. Budgets (S5-02) cũng nằm ở đây để có trước mọi tài nguyên khác.
- Root module `envs/lab/` dùng backend S3 với `use_lockfile = true`; tên bucket truyền lúc `init` (`-backend-config`).
- Code chia module dùng lại: `network`, `host`, `cdn`, `private-bucket`.
- CI (`terraform.yml`) chỉ chạy `fmt -check` và `validate` với `init -backend=false`, không có credential AWS.

## Hệ quả

- **Tốt:** dựng lại toàn bộ lab bằng một lệnh; state có version nên một `apply` hỏng có thể quay về bản trước; không tốn tiền DynamoDB.
- **Đánh đổi:** state bootstrap nằm trên máy owner (chỉ chứa bucket và budget, mất thì `import` lại được). Ai đọc được bucket state thì đọc được secret `X-Origin-Verify`.
- **Việc tiếp theo:** plan chạy trên CI bằng OIDC role chỉ đọc (sau bản 1).

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| S3 + bảng DynamoDB để khoá | Cách cũ, nhiều tài liệu | Thêm một tài nguyên; HashiCorp đã đánh dấu deprecated | `use_lockfile` đủ và đơn giản hơn |
| HCP Terraform (Terraform Cloud) | Có UI, khoá, lịch sử run | Thêm tài khoản và credential AWS lưu ở bên thứ ba | Lab một người, không cần |
| State local trong repo | Không cần gì | Lộ secret trên repo public, không khoá | Không an toàn |
| AWS CloudFormation / CDK | Không cần quản lý state | Ít dùng ở nơi khác; CDK thêm một ngôn ngữ build | Terraform phổ biến hơn trong JD DevOps |
