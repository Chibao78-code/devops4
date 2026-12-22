# BUG-007: api: `flashmart_payment_callbacks_total{result="invalid_signature"}` không được khởi tạo bằng 0, nên đợt chữ ký sai đầu tiên sau khi api khởi động không làm `PaymentSignatureInvalidSpike` bắn

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã kiểm (22/12/2026, đợt 4, stack Docker: api vừa khởi động có `flashmart_payment_callbacks_total{result="invalid_signature"} 0`; đợt đầu 8 callback chữ ký sai làm `PaymentSignatureInvalidSpike` firing sau 28 giây; `wave-4-docker.md` mục 5) |
| Severity | S2: alert bảo mật (S4-13) bỏ sót đúng đợt tấn công đầu tiên sau mỗi lần deploy hoặc khởi động lại api |
| Priority đề xuất | P2 |
| Task, AC | S4-13 ("chữ ký callback sai tăng đột biến"), S1-06; architecture.md mục 7.2 (counter có label cố định được khởi tạo) |
| Test case phát hiện | Bước 3 đợt 3, diễn tập S4-13 (`docs/qa/reports/sprints-2-4.md` mục 4) |
| Test tái hiện tự động | Không có: cần Prometheus đang scrape. `promtool test rules` không thấy lỗi vì chuỗi test bắt đầu từ 0 |
| Người báo, ngày | tester, 22/12/2026 |

## Tóm tắt

`apps/api/src/metrics.ts` khởi tạo bằng 0 các label của `flashmart_admin_login_attempts_total`, `flashmart_ratelimit_errors_total`, `flashmart_admin_actions_total` (dòng 91, 98, 105), nhưng không khởi tạo `flashmart_payment_callbacks_total` (dòng 55). Series `result="invalid_signature"` chỉ xuất hiện ở lần tăng đầu tiên, với giá trị đã là N. Prometheus thấy mẫu đầu tiên là N, nên `increase(...[5m])` bằng 0 và `PaymentSignatureInvalidSpike` (`> 5`) không bắn. Chỉ đợt thứ hai mới được tính. Cùng kiểu: `result="duplicate"` (`PaymentCallbackDuplicates`), `flashmart_checkout_rejected_total{reason}`, `flashmart_orders_closed_total{reason}`.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `4a26338`
- Instance `tester`; api 4100/9502, Caddy 8180/9280 (`deploy/caddy/Caddyfile`); Prometheus 3.17.0 127.0.0.1:39090 với `observability/prometheus/prometheus.yml` và rule của repo (scrape 15 s)
- Khác mặc định: không

## Điều kiện trước

api vừa khởi động (hoặc chưa nhận callback chữ ký sai nào), Prometheus đang scrape job `api`.

## Bước tái hiện

```powershell
'{"session_id":"qa","order_id":"00000000-0000-4000-8000-000000000000","provider_txn_id":"qa-bad-sig","status":"succeeded","amount_vnd":1}' | Set-Content -NoNewline "$env:TEMP\cb.json"
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
1..8 | % { curl.exe -s -o NUL -w '%{http_code} ' -X POST -H 'content-type: application/json' -H "X-Timestamp: $ts" -H ('X-Signature: sha256=' + ('0'*64)) --data-binary "@$env:TEMP\cb.json" http://127.0.0.1:8180/api/payments/callback }
# đợi 60 s, rồi trong Prometheus:
#   increase(flashmart_payment_callbacks_total{result="invalid_signature"}[5m])
#   min_over_time(flashmart_payment_callbacks_total{result="invalid_signature"}[10m])
```

## Kết quả thực tế

8 lần `401`, log `payment.callback.invalid_signature` 8 dòng. Sau 60 s: `increase(...[5m]) = 0`, `min_over_time(...) = 8` (mẫu đầu tiên đã là 8), alert không pending, không firing. Gửi thêm 8 callback sai (07:09:47 UTC): `increase = 8.56`, `PaymentSignatureInvalidSpike` firing lúc 07:10:18. Trên `/metrics` của api trước đợt đầu không có dòng `flashmart_payment_callbacks_total{result="invalid_signature"}`.

## Kết quả mong đợi

Đợt 8 callback chữ ký sai trong 5 phút (> 5) làm `PaymentSignatureInvalidSpike` bắn, kể cả khi đó là đợt đầu tiên sau khi api khởi động (plan S4-13). Cách sửa thường gặp: `for (const result of ['processed','duplicate','invalid_signature']) paymentCallbacks.inc({ result }, 0)`, như đã làm cho `adminLoginAttempts`.

## Ghi chú

`AdminLoginFailuresHigh` bắn đúng ngay đợt đầu (15 lần sai, 07:08:48) vì counter đó đã được khởi tạo: đối chứng cho nguyên nhân.
