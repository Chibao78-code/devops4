# GD-2: Cổng thanh toán chậm (S6-02)

Quy trình chung: plan mục 8.1. Postmortem: `docs/postmortems/TEMPLATE.md`. Mọi giờ ghi theo giờ Việt Nam.

## 1. Giả thuyết

"Nếu payment-mock trễ 8 giây và lỗi 30% (bản 1 cố ý để timeout gọi cổng thanh toán là 10 giây), thì
`PaymentProviderDegraded` sẽ bắn trong 3 phút và `CheckoutLatencyHigh` trong 12 phút, và dashboard Service overview
(panel outgoing calls) cho thấy nguyên nhân là `create_session` tới payment-mock chậm."

## 2. Chuẩn bị

- [ ] Phân vai IC và người ghi timeline; k6 `baseline` chạy ổn định ít nhất 10 phút, không alert nào đang bắn.
- [ ] payment-mock chạy với `CHAOS_ENABLED=true` và `CHAOS_TOKEN` (local: `.env`; staging: bật công tắc chaos ở mục
      "Bật chaos trên staging" bên dưới). Kiểm tra: `chaos.ps1 -Service payment-mock list` trả danh sách công tắc.
- [ ] Token chỉ nằm trong biến môi trường của cửa sổ dòng lệnh, không dán vào chat hay ghi chú.

### Bật chaos trên staging (TL quyết định D63)

`CHAOS_ENABLED` của staging lấy từ tham số SSM `/flashmart/staging/chaos_enabled` (String, `true` hoặc `false`;
không có tham số nghĩa là `false`). `deploy-staging.sh` đọc tham số này ở mỗi lần deploy, nên bật hay tắt chỉ cần
một lệnh và một lần deploy lại đúng tag đang chạy, không sửa Terraform (chạy trong Ubuntu WSL sau `aws login`):

```bash
TAG=$(aws ssm get-parameter --region ap-southeast-1 --name /flashmart/staging/deployed_tag \
  --query Parameter.Value --output text)
aws ssm put-parameter --region ap-southeast-1 --name /flashmart/staging/chaos_enabled \
  --type String --value true --overwrite
deploy/scripts/deploy-staging.sh "$TAG"     # log ghi chaos_enabled=true
```

Sau game day: chạy lại hai lệnh cuối với `--value false`, rồi kiểm tra `flashmart_chaos_fault_enabled` bằng 0 và
`chaos.sh list` trả 404. Lần đầu (máy mới) cloud-init ghi `CHAOS_ENABLED='false'` khi tham số chưa có;
`deploy/scripts/put-secrets.sh chaos_enabled` tạo tham số với giá trị mặc định `false`.
- [ ] Mở sẵn: `flashmart-service-overview`, `flashmart-slo`, `flashmart-business`, `flashmart-logs`.

## 3. Gây sự cố (T0 = lúc lệnh enable trả về)

Local (PowerShell, token trong `$env:CHAOS_TOKEN`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy/scripts/chaos.ps1 -Service payment-mock enable payment_latency_ms=8000 payment_error_rate=0.3
```

Staging (Ubuntu WSL): mở SSM port forwarding cổng 9404 sang 19404 trong một cửa sổ khác (lệnh ở đầu
`deploy/scripts/chaos.sh`), đọc token từ `/flashmart/staging/chaos_token` vào `CHAOS_TOKEN`, rồi:

```bash
deploy/scripts/chaos.sh --url http://127.0.0.1:19404 enable payment_latency_ms=8000 payment_error_rate=0.3
```

## 4. Khôi phục (T2)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy/scripts/chaos.ps1 -Service payment-mock disable
```

```bash
deploy/scripts/chaos.sh --url http://127.0.0.1:19404 disable
```

- Đơn kẹt `pending_payment` tự hết hạn sau 15 phút (worker, S1-07) và trả tồn kho.
- T3: p95 `POST /api/orders` dưới 1 s và tỉ lệ lỗi `create_session` dưới 5% trong 10 phút.

## 5. Theo dõi gì

| Câu hỏi | Nơi xem |
|---|---|
| Lúc bật công tắc | `flashmart_chaos_fault_enabled{service="payment-mock"}` (annotation trên dashboard), log `event="chaos.toggled"` |
| Gọi cổng thanh toán | `service_target_operation:flashmart_http_client_request_duration_seconds:p95_5m{target="payment-mock"}` và `..._errors_per_requests:ratio_rate5m` |
| Latency đặt hàng | p95 `POST /api/orders` (khoảng 8 s khi trễ 8 s, tới 10 s là timeout 504) |
| Đơn kẹt | `flashmart_orders_pending_stuck`, `rate(flashmart_checkout_rejected_total[5m])` |
| Log | LogQL `{service="api"} \| json \| event="payment.session_failed"` (trường `timed_out`) |

## 6. Alert dự kiến

| Alert | Khi nào |
|---|---|
| `PaymentProviderDegraded` (warning) | lỗi `create_session` > 20% hoặc p95 > 3 s, trong 2 phút |
| `CheckoutLatencyHigh` (warning) | p95 `POST /api/orders` > 1 s trong 10 phút |
| `CheckoutErrorBudgetBurnFast` (critical) | 502/504 làm burn rate 1h > 14,4 trong 2 phút |
| `OrdersStuckPendingPayment` (warning) | chỉ khi game day kéo dài hơn 20 phút |

## 7. Timeline

| Mốc | Giờ (hh:mm:ss) | Việc / bằng chứng |
|---|---|---|
| T0 gây sự cố | | output của lệnh enable, log `chaos.toggled` |
| T1 alert tới Telegram | | tên alert |
| Bước điều tra 1 | | |
| Bước điều tra 2 | | |
| T2 khắc phục | | lệnh disable |
| T3 ổn định | | |

- MTTD = T1 − T0 = ...
- MTTR = T3 − T0 = ...

## 8. Sau game day

- Postmortem trong 24 giờ (`docs/postmortems/YYYY-MM-DD-gd2-payment-slow.md`).
- Action item đã chuẩn bị: nhánh `fix/gd2-payment-resilience` (timeout 2 s, retry có idempotency key, circuit breaker,
  thông báo lỗi thân thiện). Chạy lại GD-2 sau khi merge và so p95, tỉ lệ đơn lỗi (S6-06).
