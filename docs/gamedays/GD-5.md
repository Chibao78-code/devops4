# GD-5: Bùng nổ cardinality (S6-09, game day nhỏ, nửa ngày)

Quy trình chung: plan mục 8.1. Postmortem: `docs/postmortems/TEMPLATE.md`. Mọi giờ ghi theo giờ Việt Nam.

## 1. Giả thuyết

"Nếu deploy image `...-cardinality` (metric `http_server_request_duration_seconds` có thêm label `user_id` lấy từ
`customer_ref`) trong khi nhiều khách đặt hàng, thì số series của api tăng vọt, `sample_limit: 3000` của job `api` bỏ
cả lần scrape để bảo vệ Prometheus, `ScrapeSampleLimitHit` sẽ bắn trong 5 phút, và dashboard Meta-monitoring cho
thấy target api vượt giới hạn."

## 2. Chuẩn bị

- [ ] Image game day: owner tạo nhánh `chaos/gd5-cardinality` từ `main`, rồi
      `gh workflow run chaos-image.yml --ref chaos/gd5-cardinality -f variant=cardinality` (ghi tag
      `sha-xxxxxxx-cardinality`). Ghi tag đang chạy để rollback.
- [ ] Staging chạy với `CHAOS_ENABLED=true` (biến thể chỉ có tác dụng khi chaos bật và không phải production):
      `/flashmart/staging/chaos_enabled` = `true`, xem [GD-2 mục "Bật chaos trên staging"](GD-2.md#bật-chaos-trên-staging-tl-quyết-định-d63).
      Lần deploy image game day ở mục 3 đọc giá trị này, nên đặt tham số trước khi deploy.
- [ ] Ghi số "trước": `prometheus_tsdb_head_series`, `scrape_samples_scraped{job="api"}`.
- [ ] Mở sẵn: `flashmart-meta-monitoring`, `flashmart-telemetry-usage`, `flashmart-service-overview`.

## 3. Gây sự cố (T0 = lúc container api mới sẵn sàng)

Mỗi `customer_ref` khác nhau là một bộ series mới (12 bucket + sum + count cho mỗi route và status). k6 dùng một
`customer_ref` cho mỗi VU, nên `flash-sale` (tới 300 VU đặt hàng) và đổi `RUN_ID` mỗi lần chạy là đủ để vượt 3000.

```bash
deploy/scripts/deploy-staging.sh sha-xxxxxxx-cardinality
k6 run -e BASE_URL=https://<cloudfront domain> -e RUN_ID=gd5a loadtest/flash-sale.js
```

Local (không cần image: chạy api bằng `npm run dev -w @flashmart/api`, đọc `.env`, với `CHAOS_VARIANT=cardinality` và
`CHAOS_ENABLED=true`; Compose không chuyển `CHAOS_VARIANT` vào container), rồi:

```powershell
k6 run -e BASE_URL=http://127.0.0.1:8080 -e RUN_ID=gd5a loadtest/flash-sale.js
```

## 4. Khôi phục (T2)

```bash
deploy/scripts/rollback-staging.sh
```

Hoặc tắt riêng label (series cũ còn trong process tới khi api restart):

```bash
deploy/scripts/chaos.sh --url http://127.0.0.1:19402 disable http_user_id_label
```

- Local: xoá `CHAOS_VARIANT` khỏi `.env` và restart api (`npm run dev` tự restart khi code đổi, không khi `.env` đổi).
- T3: `scrape_samples_scraped{job="api"}` dưới 3000, `up{job="api"}` = 1 và alert RESOLVED.

## 5. Theo dõi gì

| Câu hỏi | Nơi xem |
|---|---|
| Series của api | `scrape_samples_scraped{job="api"}`, `scrape_samples_post_metric_relabeling{job="api"}` |
| Gần giới hạn | `instance:scrape_samples_per_sample_limit:ratio` (> 1 là vượt) |
| Cả Prometheus | `prometheus_tsdb_head_series`, `prometheus_target_scrapes_exceeded_sample_limit_total` |
| Label nào | `topk(5, count by (__name__) ({job="api"}))` trước khi bị bỏ; `count(count by (user_id) (http_server_request_duration_seconds_count))` |
| Hệ quả | `up{job="api"}` = 0 khi scrape bị bỏ: mọi alert dựa trên metric api mù trong lúc này |

## 6. Alert dự kiến

| Alert | Khi nào |
|---|---|
| `ScrapeSampleLimitHit` (warning) | target vượt `sample_limit` |
| `PrometheusTooManySeries` (warning) | head series > 1,5 lần một giờ trước, trong 10 phút |
| Có thể | `ServiceDown` của api nếu dựa trên `up` (ghi lại: đây là cảnh báo sai nguyên nhân) |

## 7. Timeline

| Mốc | Giờ (hh:mm:ss) | Việc / bằng chứng |
|---|---|---|
| T0 gây sự cố | | deploy xong |
| T1 alert tới Telegram | | tên alert |
| Bước điều tra 1 | | |
| Bước điều tra 2 | | |
| T2 khắc phục | | rollback |
| T3 ổn định | | |

- MTTD = T1 − T0 = ...
- MTTR = T3 − T0 = ...

## 8. Sau game day

- Postmortem trong 24 giờ (`docs/postmortems/YYYY-MM-DD-gd5-cardinality.md`).
- Action item đã chuẩn bị: nhánh `fix/gd5-forbidden-labels` (kiểm tra CI thất bại khi metric khai báo label bị cấm như
  `user_id`). Sau khi merge, bản lỗi bị chặn ngay ở CI.
