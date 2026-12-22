# Kịch bản video demo (S7-02)

Video 3-5 phút cho portfolio, link từ README. Câu chuyện: một đợt flash sale, cổng thanh toán chậm, alert tới
Telegram, điều tra bằng dashboard, log và trace, khắc phục, rồi postmortem.

- **Ngôn ngữ:** lời thoại bằng tiếng Anh (README và postmortem là tiếng Anh, người xem là nhà tuyển dụng); phụ đề
  tiếng Việt nếu muốn.
- **Môi trường:** quay trên staging khi đã có (CloudFront, Telegram thật). Chưa có AWS thì quay trên stack local
  (Docker Desktop, `--profile app --profile observability`) với nhóm Telegram thật; khi đó cảnh 1 bỏ phần CloudFront.
- **Thời lượng mục tiêu:** khoảng 4 phút 30 giây. Mỗi cảnh ghi rõ thời gian, thứ hiện trên màn hình và lệnh.

## Chuẩn bị trước khi quay (không quay)

1. Stack chạy và có dữ liệu ít nhất 30 phút: k6 `baseline.js` chạy nền, synthetic checkout đang chạy.
2. `CHAOS_ENABLED=true` cho payment-mock (staging: tham số SSM `/flashmart/staging/chaos_enabled`, D63), `CHAOS_TOKEN`
   có trong biến môi trường của cửa sổ PowerShell, không hiện trên màn hình.
3. Mở sẵn các tab: shop, Grafana (Service overview, Business, SLO, Logs), Alertmanager, Telegram (nhóm
   `FlashMart Incidents`), runbook `PaymentProviderDegraded.md` trên GitHub.
4. Tắt thông báo khác trên máy, phóng to chữ terminal, ẩn biến môi trường và URL có token.
5. Thử trước toàn bộ một lần: alert `PaymentProviderDegraded` cần khoảng 5 phút để bắn, nên cảnh 4 quay nối sau một
   đoạn chờ đã cắt.

## Các cảnh

| # | Thời gian | Trên màn hình | Lệnh hoặc thao tác | Lời thoại (ý chính) |
|---|---|---|---|---|
| 1 | 0:00-0:30 | Sơ đồ Mermaid trong README, rồi trang shop | Cuộn README tới "Architecture"; mở shop qua CloudFront (hoặc `http://127.0.0.1:8080`) | FlashMart is a small flash-sale shop built to be observed: metrics, logs, traces, SLO alerts, game days. Everything is code: Terraform, Compose, dashboards, alert rules with unit tests |
| 2 | 0:30-1:00 | Mua một đơn trong trình duyệt, trang thanh toán, e-mail trong Mailpit | Thao tác tay | One purchase goes through Caddy, the api, the payment provider and the worker that sends the confirmation |
| 3 | 1:00-1:40 | Terminal chạy k6, dashboard Service overview và Business đang tăng | `k6 run -e BASE_URL=<url> loadtest/flash-sale.js` | The flash sale starts: traffic goes to ten times the baseline. Stock is limited to 100 and never goes below zero thanks to a conditional update |
| 4 | 1:40-2:10 | Terminal, rồi Telegram nhận tin FIRING | `powershell -NoProfile -ExecutionPolicy Bypass -File deploy/scripts/chaos.ps1 -Service payment-mock enable payment_latency_ms=8000 payment_error_rate=0.3`; cắt đoạn chờ | Now the payment provider slows down, as in game day GD-2. A few minutes later the on-call gets one Telegram message, with a runbook and a dashboard link |
| 5 | 2:10-2:50 | Tin Telegram, bấm link dashboard; panel latency và lỗi của payment-mock; dashboard SLO, burn rate tăng | Bấm link trong tin | The alert is on a symptom: payment sessions slow or failing. The SLO dashboard shows how fast the error budget burns |
| 6 | 2:50-3:20 | Dashboard Logs, lọc một `request_id`; mở trace trong Tempo | LogQL `{env="staging", service="api"} \| json \| event="order.created"` rồi lọc `request_id` | One order followed across Caddy, api, payment-mock and worker by its request id, and the same request as a trace |
| 7 | 3:20-3:50 | Runbook trên GitHub, rồi terminal tắt chaos; Telegram nhận RESOLVED | `... chaos.ps1 -Service payment-mock disable` | The runbook says what to check and how to mitigate. The fault is removed and the RESOLVED message arrives |
| 8 | 3:50-4:30 | Postmortem GD-2 (`docs/postmortems/`), mục timeline và action items; branch `fix/gd2-payment-resilience` | Cuộn file | Every game day ends with a blameless postmortem: timeline, MTTD, MTTR, and an action item. Here: a 2 second payment timeout, an idempotent retry and a circuit breaker, measured again after the fix |
| 9 | 4:30-4:45 | Kết: README phần Status và link repo | | What runs, what it costs per month, and where to find the code |

## Sau khi quay

- Cắt các đoạn chờ alert, giữ đồng hồ thật trên màn hình (cho thấy MTTD thật).
- Kiểm tra không lộ token, `.env`, chat ID hay URL ping của healthchecks.io trong khung hình.
- Đưa video lên (YouTube chế độ unlisted hoặc GitHub release), thêm link vào README phần "Status" và mục 14 của
  plan đánh dấu xong.
- Số dùng cho CV (MTTD, MTTR của cảnh 4-7) ghi vào postmortem GD-2 và [learning/interview.md](learning/interview.md).
