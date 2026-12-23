# Dựng lab trên AWS (Sprint 5)

Tài liệu cho owner. Mọi lệnh AWS dưới đây do owner tự chạy từ Ubuntu WSL; agent của team không bao giờ gọi AWS. Thứ tự là bắt buộc: làm sai thứ tự thì máy sẽ khởi động thiếu secret hoặc kéo image không tồn tại.

Kiến trúc: architecture.md mục 2.2 và 9. Quyết định: ADR 0008 đến 0013. Khôi phục dữ liệu: [docs/runbooks/restore.md](../runbooks/restore.md).

## 0. Công cụ trên Ubuntu WSL

| Công cụ | Phiên bản | Ghi chú |
| --- | --- | --- |
| AWS CLI v2 | `2.44.2` (tối thiểu 2.32 để có `aws login`) | docs/versions.md |
| Session Manager plugin | bản mới nhất | Cần cho `aws ssm start-session` và port forwarding |
| Terraform | `1.17.3` | Đúng bản đã pin trong `versions.tf` |
| `jq`, `openssl`, `curl` | bản của Ubuntu 24.04 | `sudo apt-get install -y jq openssl curl` |

## 1. Bảo mật tài khoản (S5-01)

1. Đăng nhập root một lần: bật MFA cho root, rồi không dùng root nữa.
2. Tạo IAM user quản trị (ví dụ `flashmart-admin`) với `AdministratorAccess`, bật MFA. Không tạo access key.
3. Trong Billing, bật "IAM user and role access to Billing information" để user quản trị xem được Budgets.
4. Trên WSL: `aws configure set region ap-southeast-1`, rồi `aws login` (mở trình duyệt, đăng nhập bằng user quản trị và MFA; CLI nhận credential ngắn hạn). Kiểm tra: `aws sts get-caller-identity`.
5. Billing, mục Credits: ghi lại hạn dùng của credit.

## 2. Bootstrap: budget và bucket state (S5-02, S5-03)

```bash
cd deploy/terraform/bootstrap
cp terraform.tfvars.example terraform.tfvars   # sửa alert_email
terraform init
terraform plan -out bootstrap.plan
terraform apply bootstrap.plan
terraform output backend_init_command          # lệnh init cho envs/lab ở bước 5
```

- Budget 40 USD/tháng, báo ở 50, 80, 100 % thực chi và 100 % dự báo, **không tính credit**. Cost Anomaly Detection gửi e-mail.
- Nghiệm thu S5-02: đặt `budget_limit_usd = 1`, apply, chờ e-mail báo vượt ngưỡng, đặt lại `40`, apply.
- Nếu tài khoản đã có một cost anomaly monitor loại AWS services (AWS chỉ cho một monitor loại này), apply báo lỗi trùng: điền ARN của nó vào `existing_anomaly_monitor_arn` (`aws ce get-anomaly-monitors`) rồi apply lại.
- State của bootstrap nằm trên máy (`terraform.tfstate`): giữ lại, không commit.

## 3. Secret (S5-06)

Chuẩn bị trước:

- Telegram: bot token và chat id (docs/setup/alert-channels.md).
- healthchecks.io: hai check. `watchdog` (đã có ở Sprint 4) và `backup-postgres` (period 1 ngày, grace 2 giờ).
- Hash mật khẩu admin: `Get-Content pw.txt | npm.cmd run admin:hash -w @flashmart/api --silent` trên Windows, hoặc lệnh tương đương trong WSL.

```bash
deploy/scripts/put-secrets.sh --list   # xem danh sách
deploy/scripts/put-secrets.sh          # hỏi từng giá trị, không hiện ra màn hình
```

Để trống ở secret máy (mật khẩu PostgreSQL, JWT, HMAC, chaos, revalidate, mật khẩu Grafana) thì script tự sinh 48 ký tự. Năm tham số Grafana GitHub (bước 8) là tuỳ chọn, để trống thì bỏ qua. `origin_verify_secret`, `cloudfront_distribution_id`, tên bucket và địa chỉ Loki do Terraform tạo ở bước 5.

## 4. Image trên GHCR (S5-08)

1. Merge vào `main`: `images.yml` đẩy `ghcr.io/chibao78-code/flashmart-{api,worker,payment-mock,web,freshness-exporter}:sha-xxxxxxx`. Tạo tag release (ví dụ `v0.7.0`, [owner-guide.md](../owner-guide.md) phần 2): tag này là `repo_ref` ở bước 5.
2. Lần đầu, trên GitHub: Profile, Packages, mở từng package trong năm package, Package settings, Change visibility, **Public**. Máy staging kéo image không cần đăng nhập.
3. Ghi lại tag `sha-xxxxxxx` của commit muốn chạy.

## 5. Dựng lab (S5-04, S5-05, S5-07, S5-12, S5-15, S5-16)

```bash
cd deploy/terraform/envs/lab
cp terraform.tfvars.example terraform.tfvars
#   repo_ref  = "v0.7.0"        tag Git có deploy/compose/hosts/ (cấu hình máy lúc boot)
#   image_tag = "sha-xxxxxxx"   image cho lần boot đầu
terraform init -backend-config="bucket=flashmart-tfstate-<account id>"
terraform plan -out lab.plan       # đọc kỹ: khoảng 60 tài nguyên, không có NAT Gateway hay Load Balancer
terraform apply lab.plan           # CloudFront mất 5 đến 15 phút
terraform output
```

cloud-init trên mỗi máy cài Docker, đợi đủ tham số trong Parameter Store (tối đa 30 phút), ghi `/opt/flashmart/.env`, clone repo tại `repo_ref` rồi chạy Compose. Theo dõi:

```bash
aws ssm start-session --target "$(terraform output -raw staging_instance_id)"
sudo tail -f /var/log/flashmart-bootstrap.log
```

## 6. Deploy đầu tiên và kiểm tra (S5-09)

```bash
deploy/scripts/deploy-staging.sh sha-xxxxxxx   # ghi deployed_tag, invalidation /*
```

- Mở `https://<cloudfront_domain_name>/`. Gọi thẳng `http://<staging_public_dns>/` phải không vào được (SG chỉ nhận CloudFront).
- Grafana qua port forwarding, rồi mở `http://localhost:3001`:

  ```bash
  aws ssm start-session --target "$(terraform -chdir=deploy/terraform/envs/lab output -raw monitoring_instance_id)" \
    --document-name AWS-StartPortForwardingSession --parameters '{"portNumber":["3001"],"localPortNumber":["3001"]}'
  ```

  Prometheus: cổng `9090`, Alertmanager: `9093`, cùng cách.
- Tuỳ chọn, probe một trang sản phẩm: `aws ssm put-parameter --name /flashmart/monitoring/probe_product_path --type String --value /products/<id>`, rồi làm mới `.env` của monitoring host (mục 9).
- Rollback: `deploy/scripts/rollback-staging.sh`.

## 7. Bật và tắt máy (S5-12)

- EventBridge Scheduler tắt cả hai máy lúc 23:00 giờ Việt Nam mỗi ngày. Bật lại khi làm việc:
  `aws ec2 start-instances --instance-ids <staging id> <monitoring id>`
- Elastic IP của staging vẫn tính phí khi máy tắt (khoảng 3.7 USD/tháng); IP public của monitoring chỉ tính khi chạy.

## 8. Grafana đăng nhập bằng GitHub (S5-14, tuỳ chọn)

1. GitHub, Settings, Developer settings, OAuth Apps, New: Homepage `http://localhost:3001`, callback `http://localhost:3001/login/github`.
2. `deploy/scripts/put-secrets.sh /flashmart/monitoring/grafana_github_client_id /flashmart/monitoring/grafana_github_client_secret /flashmart/monitoring/grafana_github_admins /flashmart/monitoring/grafana_github_editors /flashmart/monitoring/grafana_github_viewers`. Danh sách là JSON, ví dụ `["Chibao78-code"]`. Ai không có trong danh sách nào thì không đăng nhập được.
3. Làm mới `.env` của monitoring host (mục 9).

## 9. Làm mới `.env` sau khi đổi tham số

`.env` của máy chỉ được ghi lúc boot đầu. Sau khi đổi secret hoặc thêm tham số, chạy lại bootstrap trên máy đó (cài lại các gói đã có thì bỏ qua, clone lại repo tại `repo_ref`, Compose up với `deployed_tag`):

```bash
aws ssm start-session --target <instance id>
sudo rm /opt/flashmart/bootstrap.done && sudo /usr/local/sbin/flashmart-bootstrap
sudo flashmart-compose up -d --wait --force-recreate   # container đọc lại file cấu hình vừa clone
```

## 10. Game day GD-4

Gỡ quyền invalidation của staging: `terraform apply -var allow_cdn_invalidation=false` (trong `envs/lab`). Trả lại: apply không có biến đó.

## 11. Destroy và dựng lại (S5-13)

```bash
cd deploy/terraform/envs/lab
time terraform destroy              # bucket backup không rỗng thì destroy dừng; thêm -var backup_force_destroy=true nếu chấp nhận mất dump
time terraform apply                # dựng lại; ghi thời gian
deploy/scripts/deploy-staging.sh "$(aws ssm get-parameter --name /flashmart/staging/deployed_tag --query Parameter.Value --output text)"
```

- Thời gian dự kiến: destroy 10 đến 20 phút (CloudFront phải tắt trước khi xoá), apply 15 đến 25 phút, cloud-init khoảng 10 phút. Ghi số đo thật vào báo cáo sprint.
- Giữ lại qua destroy: bucket state và budget (bootstrap), secret do `put-secrets.sh` ghi, `deployed_tag`, `previous_tag`.
- Đổi sau khi dựng lại: tên miền CloudFront mới, giá trị `X-Origin-Verify` mới, Elastic IP mới. Database staging trống: khôi phục theo restore.md nếu cần.

## 12. Chi phí dự kiến mỗi tháng

| Hạng mục | Ước tính |
| --- | --- |
| 2 × `t4g.medium`, khoảng 220 giờ mỗi máy (tắt lúc 23:00, bật khi làm việc) | ~19 USD |
| Elastic IP staging (tính cả khi máy tắt) | ~3.7 USD |
| IPv4 public của monitoring (khi chạy) | ~1.1 USD |
| EBS gp3 2 × 30 GB | ~6 USD |
| CloudFront (free tier, 1.000 path invalidation miễn phí) | 0 |
| S3, snapshot EBS (3 bản), SSM, EventBridge Scheduler | ~2 USD |
| **Tổng** | **~32 USD/tháng** (chạy 24/7: ~75 USD) |

Nguồn: plan.md mục 9. Budget báo ở 20, 32 và 40 USD thực chi; nếu chạm 80 % trước ngày 20 của tháng thì tắt hoặc destroy lab khi không dùng.
