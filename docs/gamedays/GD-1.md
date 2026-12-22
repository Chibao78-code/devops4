# GD-1: Flash sale quá tải (S6-01)

Quy trình chung: plan mục 8.1. Postmortem: `docs/postmortems/TEMPLATE.md`. Báo cáo capacity sau game day:
`docs/reports/capacity-TEMPLATE.md` (S6-08). Mọi giờ ghi theo giờ Việt Nam.

## 1. Giả thuyết

"Nếu traffic tăng gấp 10 baseline trong 1 phút lúc mở sale (k6 `flash-sale`, 70% vào sản phẩm flash sale), thì
`CheckoutLatencyHigh` hoặc `CheckoutErrorBudgetBurnFast` sẽ bắn trong 12 phút, và dashboard Service overview cùng
Dependencies cho thấy nguyên nhân là tranh chấp khoá trên dòng `inventory` của sản phẩm hot và pool kết nối
PostgreSQL của api đầy."

## 2. Chuẩn bị

- [ ] Chốt khung giờ, phân vai: incident commander (IC), người gây sự cố và ghi timeline.
- [ ] Trạng thái ổn định: dashboard bình thường, không alert nào đang bắn, k6 `baseline` đang chạy ít nhất 10 phút.
- [ ] Đặt lại tồn kho flash sale về 100 (`npm run db:seed` trên local; trên staging xem docs/qa/test-strategy.md 4.3).
- [ ] Mở sẵn: Grafana `flashmart-service-overview`, `flashmart-dependencies`, `flashmart-slo`, `flashmart-business`.
- [ ] Ghi lại p95 `POST /api/orders` và `flashmart_db_pool_connections{state="waiting"}` trước khi bắt đầu (số "trước").

## 3. Gây sự cố (T0 = lúc k6 bắt đầu tăng tải, tức `BEFORE` sau khi chạy lệnh)

Local (PowerShell, gateway 8080):

```powershell
k6 run -e BASE_URL=http://127.0.0.1:8080 -e BEFORE=1m -e RAMP=1m -e HOLD=5m -e RAMP_DOWN=2m loadtest/flash-sale.js
```

Staging (Ubuntu WSL, qua CloudFront):

```bash
k6 run -e BASE_URL=https://<cloudfront domain> loadtest/flash-sale.js
```

## 4. Khôi phục (T2)

- k6 tự giảm về baseline sau `HOLD` + `RAMP_DOWN`; dừng sớm bằng Ctrl+C.
- Nếu pool vẫn đầy sau khi tải giảm: restart api (`docker compose ... restart api` trên local; trên staging
  `flashmart-compose restart api` qua SSM).
- T3: p95 `POST /api/orders` dưới 1 s và burn rate dưới 1 trong 10 phút liền.

## 5. Theo dõi gì

| Câu hỏi | Nơi xem |
|---|---|
| Latency đặt hàng | `service_method_route:http_request_duration_seconds:p95_5m{service="api", route="/api/orders"}` |
| Pool kết nối | `flashmart_db_pool_connections{service="api"}` (state `waiting` > 0 là đang chờ) |
| Truy vấn chậm | `histogram_quantile(0.95, sum by (le, query) (rate(flashmart_db_query_duration_seconds_bucket{query="reserve_stock"}[1m])))` |
| Hết hàng có đúng không | `rate(flashmart_checkout_rejected_total{reason="out_of_stock"}[1m])`, `flashmart_inventory_oversold_units` phải luôn 0 |
| Log | LogQL `{service="api"} \| json \| event="checkout.rejected"` và `{service="api"} \| json \| http_status_code >= 500` |

## 6. Alert dự kiến

| Alert | Khi nào | Ghi chú |
|---|---|---|
| `CheckoutLatencyHigh` (warning) | p95 > 1 s trong 10 phút | Có thể không bắn nếu `HOLD` ngắn hơn 10 phút: ghi lại, đó cũng là một phát hiện |
| `CheckoutErrorBudgetBurnFast` (critical) | burn rate 1h > 14,4 trong 2 phút | Chỉ khi có 5xx (pool timeout 5 s) |
| `PostgresConnectionsNearLimit` (warning) | > 80% `max_connections` trong 5 phút | Ít khả năng: pool của api giới hạn 10 |
| Không được bắn | `InventoryOversold` | Nếu bắn: lỗi nghiêm trọng, dừng game day |

## 7. Timeline

| Mốc | Giờ (hh:mm:ss) | Việc / bằng chứng |
|---|---|---|
| T0 gây sự cố | | k6 bắt đầu `RAMP` |
| T1 alert tới Telegram | | tên alert |
| Bước điều tra 1 | | |
| Bước điều tra 2 | | |
| T2 khắc phục | | |
| T3 ổn định | | |

- MTTD = T1 − T0 = ...
- MTTR = T3 − T0 = ...

## 8. Sau game day

- Postmortem trong 24 giờ (`docs/postmortems/YYYY-MM-DD-gd1-flash-sale.md`).
- Chạy `loadtest/capacity.js` và điền `docs/reports/capacity-YYYY-MM-DD.md` (S6-08).
- Action item đã chuẩn bị: nhánh `fix/gd1-redis-stock-gate` (chặn sớm bằng Redis, database vẫn là nguồn sự thật, bật bằng
  cờ cấu hình). Chạy lại GD-1 sau khi merge để so p95 trước/sau (S6-06).
