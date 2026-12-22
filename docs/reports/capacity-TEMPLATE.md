# Báo cáo capacity YYYY-MM-DD (S6-08)

<!--
Sao chép thành docs/reports/capacity-YYYY-MM-DD.md sau GD-1. Acceptance S6-08: có số request/giây tối đa trước khi vi
phạm SLO và tên thành phần nghẽn đầu tiên. Mọi giờ là giờ Việt Nam. Xoá các chú thích này khi xong.
-->

## 1. Môi trường và cách đo

| Mục | Giá trị |
|---|---|
| Môi trường | staging (t4g.medium, Ubuntu 24.04 arm64) / local |
| Tag image | `sha-xxxxxxx` |
| Máy chạy k6 và đường đi | ví dụ: laptop -> CloudFront -> Caddy -> api |
| Lệnh | `k6 run -e BASE_URL=... -e START_RATE=5 -e STEP_RATE=5 -e STEPS=10 loadtest/capacity.js` |
| Cấu hình đặc biệt cho lần đo | `RATE_LIMIT_ORDERS_PER_IP=...` (mọi VU chung một IP), `DB_POOL_MAX=...` |
| File kết quả | `loadtest/results/capacity-<run id>.json` (không commit; chép bảng vào đây) |
| SLO dùng làm ngưỡng | `loadtest/lib/thresholds.js`: browse p95 < 250 ms, lỗi browse < 0,5%, lỗi đặt hàng < 1% |

## 2. Kết quả từng bậc

Chép từ phần "capacity steps" k6 in ra cuối bài chạy.

| Bậc | Mục tiêu (iteration/s) | Đo được (request/s) | Browse p95 (ms) | Lỗi browse | Lỗi đặt hàng | SLO |
|---|---|---|---|---|---|---|
| 1 | | | | | | ok |
| ... | | | | | | |
| N | | | | | | vỡ |

- **Capacity** (bậc tốt cuối cùng): ... request/s, tương đương ... đơn/phút.
- Bậc vỡ SLO đầu tiên: ... (SLO nào vỡ trước: ...).

## 3. Nút thắt đầu tiên

| Thành phần | Dấu hiệu tại bậc vỡ | Nguồn |
|---|---|---|
| Pool PostgreSQL của api | `flashmart_db_pool_connections{state="waiting"}` > 0 | `flashmart-dependencies` |
| Khoá dòng `inventory` | p95 `flashmart_db_query_duration_seconds{query="reserve_stock"}` | `flashmart-dependencies` |
| CPU api / host | `rate(process_cpu_seconds_total{service="api"}[1m])`, `node_cpu_seconds_total` | `flashmart-infrastructure` |
| Event loop api | `nodejs_eventloop_lag_p99_seconds{service="api"}` | `flashmart-service-overview` |
| Redis | `flashmart_redis_command_duration_seconds` p95, `redis_connected_clients` | `flashmart-dependencies` |
| Caddy / CloudFront | `caddy_http_request_duration_seconds`, lỗi 5xx ở edge | `flashmart-service-overview` |

- **Thành phần nghẽn đầu tiên**: ... (lý do, số liệu).

## 4. Khoảng dư

- Traffic thường (k6 `baseline`): khoảng 5 request/s.
- Khoảng dư = capacity / traffic thường = ... lần.
- Đỉnh flash sale (GD-1, 10 lần baseline): ... request/s, so với capacity: còn dư / thiếu ...

## 5. Đề xuất

| Việc | Tác động dự kiến | Cách kiểm chứng (chạy lại capacity) |
|---|---|---|
| | | |
