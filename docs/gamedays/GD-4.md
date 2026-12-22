# GD-4: CDN hiển thị giá cũ do mất quyền invalidation (S6-04)

Quy trình chung: plan mục 8.1. Postmortem: `docs/postmortems/TEMPLATE.md`. Mọi giờ ghi theo giờ Việt Nam. Chỉ chạy trên
staging (cần CloudFront và IAM thật).

## 1. Giả thuyết

"Nếu gỡ quyền `cloudfront:CreateInvalidation` của host rồi đổi giá một sản phẩm, thì job `cdn-invalidation` thất bại
(log AccessDenied), `CdnContentStale` sẽ bắn trong 10 phút, và dashboard Business cùng Logs cho thấy CloudFront
vẫn trả giá cũ trong khi origin đã có giá mới."

## 2. Chuẩn bị

- [ ] freshness-exporter chạy trên monitoring host (S5-11), `flashmart_cdn_stale_seconds` có dữ liệu.
- [ ] Chọn một sản phẩm thường (không phải flash sale), ghi giá hiện tại.
- [ ] `terraform plan` sạch trên `deploy/terraform/envs/lab` (không thay đổi nào khác ngoài biến của game day).
- [ ] Mở sẵn: `flashmart-business`, `flashmart-logs`, `flashmart-service-overview` (worker).

## 3. Gây sự cố (T0 = lúc lưu giá mới trong trang admin)

```bash
cd deploy/terraform/envs/lab
terraform apply -var allow_cdn_invalidation=false
# rồi đổi giá sản phẩm đã chọn trong trang admin (PATCH /api/admin/products/:id)
```

## 4. Khôi phục (T2)

```bash
terraform apply -var allow_cdn_invalidation=true
# chạy lại invalidation: đổi giá thêm một lần (hoặc lưu lại cùng giá) để worker xếp job cdn-invalidation mới
```

- Thứ tự xoá cache đúng (architecture.md mục 6): Redis của api, rồi cache trang Next.js (revalidate), rồi CloudFront.
- T3: `flashmart_cdn_stale_seconds` về 0 và trang sản phẩm qua CloudFront hiện giá mới.

## 5. Theo dõi gì

| Câu hỏi | Nơi xem |
|---|---|
| Job thất bại | `increase(flashmart_queue_job_duration_seconds_count{queue="cdn-invalidation", status="failed"}[10m])` |
| Lỗi IAM | LogQL `{service="worker"} \| json \| queue="cdn-invalidation" \|= "AccessDenied"` |
| CDN cũ bao lâu | `flashmart_cdn_stale_seconds` |
| Ba lớp cache | Redis (`flashmart_cache_requests_total`), Next.js (`revalidate`), CloudFront (`x-cache` của response) |

## 6. Alert dự kiến

| Alert | Khi nào |
|---|---|
| `CdnContentStale` (warning) | `flashmart_cdn_stale_seconds > 300` |
| `JobsFailing` (warning) | chỉ khi hơn 5 job thất bại hẳn trong 10 phút (một lần đổi giá thường không đủ: đây là lỗ hổng phát hiện) |

## 7. Timeline

| Mốc | Giờ (hh:mm:ss) | Việc / bằng chứng |
|---|---|---|
| T0 gây sự cố | | giờ lưu giá mới |
| T1 alert tới Telegram | | tên alert |
| Bước điều tra 1 | | |
| Bước điều tra 2 | | |
| T2 khắc phục | | `terraform apply ... =true`, invalidation lại |
| T3 ổn định | | |

- MTTD = T1 − T0 = ...
- MTTR = T3 − T0 = ...

## 8. Sau game day

- Postmortem trong 24 giờ (`docs/postmortems/YYYY-MM-DD-gd4-cdn-stale.md`).
- Action item theo plan 8.2: alert riêng khi job invalidation thất bại (một lần là đủ). Chưa có nhánh chuẩn bị sẵn.
