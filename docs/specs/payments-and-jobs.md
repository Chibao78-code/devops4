# Đặc tả: Thanh toán và job nền (S1-05, S1-06, S1-07)

> Tác giả: BA-2. Trạng thái: TL đã trả lời các câu hỏi mở ngày 21/12/2026 (quyết định D1 → D8, mục 10); đã ghi thêm D9, D10 (mục 11), D32, D33, D35 và đối chiếu với code Sprint 1. Cập nhật: 21/12/2026 (agent `ba`).
> Hợp đồng máy đọc được: [payment-mock-openapi.yaml](payment-mock-openapi.yaml) (OpenAPI 3.1, có `components.schemas.PaymentCallback` và webhook `paymentCallback`).
> Nguồn: [plan.md](../plan.md) mục 5 (S1-05, S1-06, S1-07, S1-14), 6, 7, 8; [architecture.md](../architecture.md) mục 3 → 8, 11; [ADR 0004](../adr/0004-postgresql-orders-inventory.md); code đã có của `packages/telemetry` (S1-01).

## 1. Phạm vi

| Thuộc đặc tả này | Không thuộc (người phụ trách) |
|---|---|
| Service `payment-mock`: tạo phiên, trang thanh toán, endpoint hoàn tất cho k6, gửi callback, chaos | Đặt hàng `POST /api/orders`, rate limit, giữ tồn kho (BA-1) |
| Hợp đồng callback payment-mock → api và chữ ký HMAC | OpenAPI của `api`, kể cả mô tả endpoint `POST /api/payments/callback` (BA-1, tham chiếu schema `PaymentCallback` của file OpenAPI đi kèm) |
| Quy tắc xử lý callback ở api: chữ ký, idempotency, chuyển trạng thái, metric xác nhận thanh toán | Admin, đổi giá, flash sale, audit log `admin.*` (BA-1, S1-08, S1-14) |
| Các job của `worker` và metric hàng đợi | Trang web và endpoint revalidate bên trong web (BA-1, DEV-5). Đặc tả này chỉ nêu hợp đồng mà worker cần (mục 6.5) |
| Danh mục sự kiện log của thanh toán và job | Alert rule, dashboard, runbook (Sprint 2, 4) |

Ký hiệu: `BR-Pxx` quy tắc nghiệp vụ; `AC-S1-<task>-<nn>` tiêu chí chấp nhận; `A-xx` giả định (mục 9); `Q-xx` câu hỏi mở (mục 10); `I-xx` vấn đề phát hiện (mục 11).

## 2. Luồng tổng quan

```
Trình duyệt / k6         api                          payment-mock                 worker
  │ POST /api/orders      │                               │                           │
  │──────────────────────►│ commit đơn pending_payment    │                           │
  │                       │ add job order-expiry (delay tới expires_at) ─────────────►│ (chờ)
  │                       │ POST /sessions ──────────────►│ phiên open                │
  │                       │◄─────────── 201 pay_url ──────│                           │
  │◄──── pay_url ─────────│                               │                           │
  │ GET /pay/{id} (Caddy) ───────────────────────────────►│ trang HTML                │
  │ POST /pay/{id} hoặc POST /pay/{id}/complete ─────────►│ ghi kết quả, provider_txn_id
  │                       │                               │ chờ PAYMENT_CALLBACK_DELAY_MS
  │                       │◄── POST /api/payments/callback (ký HMAC, retry tới khi 2xx)
  │                       │ kiểm tra chữ ký, INSERT payments, UPDATE orders           │
  │                       │──── 200 ─────────────────────►│                           │
  │                       │ add job order-paid ──────────────────────────────────────►│ order-paid → add job email → SMTP Mailpit
  │                       │                                                           │ đến expires_at: order-expiry, đơn còn
  │                       │                                                           │ pending_payment → expired + trả tồn kho
  │ PATCH /api/admin/products/:id (BA-1)                                              │
  │──────────────────────►│ add job cdn-invalidation ────────────────────────────────►│ revalidate Next.js → CloudFront
  │                       │                                     mỗi 30 giây ──────────│ business-metrics
```

- Callback đi thẳng từ payment-mock tới api trên mạng nội bộ (architecture.md mục 2.1), không qua Caddy.
- `x-request-id` của request đặt hàng được api chuyển sang payment-mock khi tạo phiên (telemetry `instrumentedFetch` tự gắn). payment-mock gửi lại đúng mã này trong mọi callback của phiên, api đưa nó vào job, nên cả chuỗi phía server của một đơn có chung một `request_id` (plan mục 1.3, S3). Riêng request người mua bấm thanh toán có `request_id` riêng do Caddy sinh; sự kiện của request này mang `order_id` để nối lại (mục 7.3).

## 3. payment-mock (S1-05)

### 3.1 Cấu hình

Đọc bằng `loadConfig(baseEnv.extend(...))` của telemetry; sai thì dừng lúc khởi động. Tên biến mới là đề xuất cho DEV-4, cần thêm vào `.env.example` (I-08).

| Biến | Mặc định | Giới hạn | Ý nghĩa |
|---|---|---|---|
| `PORT` | `4002` | | Cổng app (architecture.md mục 3.4) |
| `INTERNAL_PORT` | `9404` | | `/metrics`, `/healthz`, `/readyz`, `/internal/chaos` |
| `PAYMENT_HMAC_SECRET` | bắt buộc | ít nhất 32 ký tự | Khoá ký callback, cùng giá trị với api (BR-P22) |
| `API_CALLBACK_URL` | `http://127.0.0.1:4000/api/payments/callback` | URL `http`/`https` | Trong Compose: `http://api:4000/api/payments/callback` |
| `PAYMENT_CALLBACK_DELAY_MS` | `1000` | 0 → 60000 | Chờ trước lần gửi đầu tiên |
| `PAYMENT_CALLBACK_TIMEOUT_MS` | `5000` | 1000 → 30000 | Timeout một lần gửi |
| `PAYMENT_CALLBACK_MAX_ATTEMPTS` | `8` | 1 → 20 | Tổng số lần gửi, tính cả lần đầu |
| `PAYMENT_CALLBACK_BACKOFF_BASE_MS` | `2000` | 100 → 60000 | Chờ trước lần gửi thứ 2 |
| `PAYMENT_CALLBACK_BACKOFF_MAX_MS` | `120000` | BASE → 600000 | Trần thời gian chờ giữa hai lần gửi |

`CHAOS_ENABLED`, `CHAOS_TOKEN` dùng như mọi service (mục 3.6).

### 3.2 Phiên thanh toán

Trường của một phiên (lưu trong bộ nhớ, A-01): `session_id`, `order_id`, `amount_vnd`, `return_url`, `expires_at`, `created_at`, `request_id`, `status`, `provider_txn_id`, `completed_at`, trạng thái gửi callback.

```
open ──(hoàn tất, status=succeeded)──► succeeded
open ──(hoàn tất, status=failed)─────► failed
open ──(now ≥ expires_at)────────────► expired   (suy ra khi đọc, không gửi callback)
```

`succeeded`, `failed`, `expired` là trạng thái cuối, không đổi nữa.

| Mã | Quy tắc |
|---|---|
| BR-P01 | `POST /sessions` chỉ dành cho api, gọi qua mạng nội bộ. Caddy chỉ chuyển `/pay/*` tới payment-mock và **không cắt** tiền tố `/pay` (`handle`, không dùng `handle_path`), nên `/sessions` không thể gọi từ trình duyệt. Endpoint này không có xác thực (A-02) |
| BR-P02 | Body tạo phiên: `order_id` (uuid); `amount_vnd` số nguyên 1 → 2147483647 (giới hạn kiểu `int` của `orders.total_vnd`); `return_url` là path cùng origin, bắt đầu bằng `/` nhưng không phải `//`, dài tối đa 512 ký tự (chặn open redirect); `expires_at` sau thời điểm hiện tại và không quá 1 giờ nữa. Sai thì trả 400 `validation_failed` kèm `problems`, không tạo phiên |
| BR-P03 | Idempotent theo `order_id`: đã có phiên `open`, chưa hết hạn, cùng `amount_vnd` thì trả `200` với chính phiên đó. Mọi trường hợp khác của một `order_id` đã có phiên (đã hoàn tất, đã hết hạn, khác số tiền) trả `409 session_conflict`. Mỗi đơn vì vậy có tối đa một phiên và một `provider_txn_id` (A-04) |
| BR-P04 | `session_id` là UUID v4 ngẫu nhiên (biết `session_id` là đủ quyền thanh toán, giống link thanh toán thật). `pay_url` là đường dẫn tương đối `/pay/{session_id}` để trình duyệt ở lại cùng origin (localhost:8080 hoặc CloudFront) |
| BR-P05 | Phiên lưu `x-request-id` của request `POST /sessions` (đã được middleware `requestContext` của telemetry kiểm tra) và dùng lại cho mọi callback của phiên (BR-P17) |
| BR-P06 | Hoàn tất phiên (form hoặc k6) chỉ thành công khi phiên `open` và `now < expires_at`. Đã hoàn tất: `409 session_already_completed`. Hết hạn: `410 session_expired` (phiên hết hạn cùng lúc với đơn, A-03). Không tồn tại: `404 session_not_found`. Hoàn tất thành công thì sinh `provider_txn_id = "txn_" + 32 ký tự hex ngẫu nhiên`, `completed_at = now` (UTC, mili giây), rồi lên lịch callback |
| BR-P07 | Phản hồi của bước hoàn tất trả ngay, không chờ callback. Ngay sau đó đơn có thể vẫn `pending_payment`; k6 và trang trạng thái đơn phải hỏi lại trạng thái |
| BR-P08 | Phiên ở trạng thái cuối được xoá khỏi bộ nhớ 1 giờ sau mốc muộn hơn giữa `expires_at` và lúc kết thúc việc gửi callback. Khởi động lại payment-mock làm mất mọi phiên và callback đang chờ (A-01) |
| BR-P09 | Số tiền hiển thị theo định dạng `vi-VN` (ví dụ `1.990.000 ₫`). Mọi giá trị động trong HTML phải được escape |

### 3.3 Endpoint

Chi tiết request, response, mã lỗi ở [payment-mock-openapi.yaml](payment-mock-openapi.yaml).

| Method và path | Ai gọi | Qua Caddy | Kết quả chính | Label `route` |
|---|---|---|---|---|
| `POST /sessions` | api | Không | 201 phiên mới, 200 phiên cũ (BR-P03) | `/sessions` |
| `GET /pay/{session_id}` | Trình duyệt | Có | 200 trang HTML | `/pay/:session_id` |
| `POST /pay/{session_id}` | Form HTML | Có | 303 về `return_url` | `/pay/:session_id` |
| `POST /pay/{session_id}/complete` | k6, test | Có | 200 JSON `CompletedSession` | `/pay/:session_id/complete` |

Mã lỗi JSON (`{"error": "<mã>", "message": "...", "problems": [...]}`, cùng kiểu với endpoint nội bộ của telemetry):

| Mã | HTTP | Khi nào |
|---|---|---|
| `validation_failed` | 400 | Body sai schema hoặc giới hạn (BR-P02) |
| `session_conflict` | 409 | `order_id` đã có phiên không dùng lại được (BR-P03) |
| `provider_unavailable` | 503 | Chaos `payment_error_rate` khi tạo phiên (BR-P52) |
| `session_not_found` | 404 | `session_id` không có trong bộ nhớ |
| `session_already_completed` | 409 | Phiên đã hoàn tất |
| `session_expired` | 410 | Phiên hết hạn trước khi hoàn tất |

### 3.4 Trang thanh toán

- HTML thuần, không JavaScript, không cookie. Mọi phản hồi dưới `/pay/*` có `Cache-Control: private, no-store` (architecture.md mục 6).
- Nội dung: dòng "FlashMart Pay (giả lập, không trừ tiền thật)", mã đơn, số tiền, hạn thanh toán (giờ `Asia/Ho_Chi_Minh`), hai nút "Thanh toán thành công" và "Thanh toán thất bại". Hai nút gửi form `POST /pay/{session_id}` với `status=succeeded` hoặc `status=failed`.
- Form thành công trả `303 See Other`, `Location: <return_url>` (mẫu Post/Redirect/Get).
- Trang lỗi (404, 409, 410, 400) hiển thị `x-request-id` để người dùng báo lại (architecture.md mục 7.4) và link về `return_url` nếu biết phiên.

### 3.5 Gửi callback và retry

| Mã | Quy tắc |
|---|---|
| BR-P10 | Khi phiên hoàn tất (`succeeded` hoặc `failed`) và không bị chaos drop (BR-P54), lần gửi đầu tiên chạy sau `PAYMENT_CALLBACK_DELAY_MS`. Callback chạy nền (timer trong process), không chặn request hoàn tất |
| BR-P11 | Body (`PaymentCallback`, mục 4.1) được `JSON.stringify` **một lần** lúc hoàn tất phiên. Mọi lần gửi, kể cả bản trùng do chaos, dùng đúng các byte đó |
| BR-P12 | Mỗi lần gửi: chờ `payment_latency_ms` (chaos, không tính vào timeout); xét `payment_error_rate` (BR-P52); tính `X-Timestamp` và `X-Signature` mới (mục 4.2); `POST API_CALLBACK_URL` với timeout `PAYMENT_CALLBACK_TIMEOUT_MS` |
| BR-P13 | Chỉ HTTP 2xx là thành công. Mọi kết quả khác là một lần gửi lỗi: mã khác 2xx (kể cả 4xx), lỗi mạng, timeout. Thành công thì dừng gửi |
| BR-P14 | Thời gian chờ trước lần gửi thứ `n+1` = `min(BASE × 2^(n−1), MAX)`. Mặc định: 2, 4, 8, 16, 32, 64, 120 giây; tối đa 8 lần gửi. Không có jitter (A-05). Lần thứ 8 vẫn lỗi thì bỏ cuộc, ghi `payment.callback.gave_up` |
| BR-P15 | Retry tự sinh callback trùng: nếu api đã commit nhưng phản hồi tới muộn hơn timeout hoặc kết nối đứt, lần gửi sau mang cùng `provider_txn_id`. Đây là hành vi đúng; api phải trả 200 mà không xử lý lại (mục 5) |
| BR-P16 | Callback của các phiên khác nhau chạy độc lập, không bảo đảm thứ tự giữa các phiên |
| BR-P17 | Việc gửi chạy trong `runWithRequestContext({ requestId })` với `request_id` của phiên (BR-P05): header `x-request-id` và log của payment-mock mang mã này |
| BR-P18 | Nhận SIGTERM (architecture.md mục 7.6, D83): trong lúc drain HTTP (tối đa 20 giây), request đang chạy được làm xong và có thể lên lịch callback như bình thường, nên người mua thanh toán đúng lúc deploy vẫn có đơn đã thanh toán. Khi server HTTP đã đóng: lần gửi đang chạy dở được làm xong; callback còn chờ delay hoặc chờ lần thử lại bị bỏ, không lần gửi nào bắt đầu nữa, và một dòng `payment.callback.abandoned` ghi số callback bị bỏ (`count`). Đơn tương ứng sẽ hết hạn sau 15 phút (A-01) |

Mốc thời gian với cấu hình mặc định, tính từ lúc hoàn tất phiên, nếu lần nào cũng lỗi:

| Lần gửi | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| Bắt đầu, khi lỗi trả về ngay | 1 s | 3 s | 7 s | 15 s | 31 s | 63 s | 127 s | 247 s |
| Bắt đầu, khi lần nào cũng timeout 5 s | 1 s | 8 s | 17 s | 30 s | 51 s | 88 s | 157 s | 282 s |

Lần gửi cuối bắt đầu chậm nhất khoảng 4 phút 42 giây sau khi thanh toán, nằm trong thời hạn 15 phút của đơn nếu người mua trả tiền trước phút thứ 10.

### 3.6 Chaos

**BR-P50.** Dùng lớp `Chaos` và internal server của telemetry (S1-01), nên hợp đồng giống mọi service (architecture.md mục 8):

- Chỉ bật khi `CHAOS_ENABLED=true` và `APP_ENV` khác `production`; khi đó `CHAOS_TOKEN` phải dài ít nhất 16 ký tự, nếu không service không khởi động. Khi tắt, `/internal/chaos` trả 404 và mọi công tắc giữ giá trị tắt.
- Endpoint `/internal/chaos` trên cổng 9404, header `Authorization: Bearer <CHAOS_TOKEN>`; thiếu hoặc sai token trả 401.
- `GET` trả `{"faults": {...}}` (giá trị hiện tại, `off`, `min`, `max`). `PUT` nhận object `{ "<tên>": <số> }`, áp dụng tất cả hoặc không gì cả; sai tên, không phải số, ngoài giới hạn trả 400 `invalid_faults` kèm `problems`. `DELETE` đưa mọi công tắc về giá trị tắt.
- Mỗi thay đổi ghi `chaos.toggled` (mức `warn`, trường `fault`, `previous`, `value`) và đặt `flashmart_chaos_fault_enabled{fault}` = 1 khi giá trị khác `off`.

| Công tắc | Kiểu | Tắt (mặc định) | Min | Max | Tác động |
|---|---|---|---|---|---|
| `payment_latency_ms` | number, mili giây | 0 | 0 | 30000 | Trễ thêm trước khi trả lời `POST /sessions` và trước mỗi lần gửi callback |
| `payment_error_rate` | number, xác suất | 0 | 0 | 1 | `POST /sessions` trả 503; một lần gửi callback bị coi là lỗi |
| `payment_duplicate_rate` | number, xác suất | 0 | 0 | 1 | Gửi thêm một bản callback trùng |
| `payment_drop_rate` | number, xác suất | 0 | 0 | 1 | Không gửi callback nào cho phiên |

| Mã | Quy tắc |
|---|---|
| BR-P51 | `payment_latency_ms` chỉ áp dụng cho `POST /sessions` và cho mỗi lần gửi callback. Trang `/pay/*` và endpoint hoàn tất không bị ảnh hưởng. Telemetry chỉ kiểm tra khoảng giá trị, nên số lẻ cũng được chấp nhận |
| BR-P52 | `payment_error_rate`: với `POST /sessions`, sau phần trễ, xác suất p trả `503 provider_unavailable` và không tạo phiên. Với callback, xác suất p cho mỗi lần gửi: không gửi request, ghi `payment.callback.attempt_failed` với `reason=chaos_error`, rồi retry theo BR-P14 |
| BR-P53 | `payment_duplicate_rate`: sau mỗi lần gửi nhận 2xx, xác suất p gửi ngay đúng một bản nữa (cùng body, `X-Timestamp` và chữ ký mới, `X-Callback-Attempt` tăng 1). Bản trùng không retry, không chịu trễ hay lỗi chaos (A-22) |
| BR-P54 | `payment_drop_rate`: quyết định một lần lúc hoàn tất phiên. Xác suất p không gửi callback nào, ghi `payment.callback.dropped` |
| BR-P55 | Mỗi quyết định ngẫu nhiên rút độc lập. Code nhận nguồn số ngẫu nhiên qua tham số để test đặt được kết quả |

Ví dụ GD-2 (plan mục 8.2): `PUT /internal/chaos` body `{"payment_latency_ms": 8000, "payment_error_rate": 0.3}`; kết thúc bằng `DELETE /internal/chaos`. Với timeout 10 giây của api, tạo phiên mất khoảng 8 giây và 30% lần tạo phiên lỗi; callback thành công chậm khoảng 9 giây hoặc hơn nếu phải retry.

### 3.7 Metrics, health, tắt máy

| Metric | Label | Ghi khi |
|---|---|---|
| `http_server_request_duration_seconds`, `http_server_active_requests` | `method`, `route`, `status_code` | Mọi request trên cổng 4002 (middleware `httpTelemetry`), `route` theo bảng mục 3.3 |
| `flashmart_http_client_request_duration_seconds` | `target="api"`, `operation="payment_callback"`, `outcome` | Mỗi lần gửi callback thật sự đi ra mạng (`instrumentedFetch`). Lần bị chaos chặn không đo. payment-mock là một nguồn của metric này (D4, architecture.md mục 7.2) |
| `flashmart_payment_sessions_completed_total` | `status` (`succeeded`, `failed`) | Mỗi phiên hoàn tất (form hoặc `POST /pay/{id}/complete`), đúng một lần mỗi phiên, kể cả khi chaos bỏ callback (BR-P54). Là mẫu số của SLI "Xác nhận thanh toán" (mục 5.4; D3) |
| `flashmart_chaos_fault_enabled`, `flashmart_build_info`, metrics mặc định của Node.js | | Telemetry |

Phía api, lời gọi tạo phiên đo bằng `flashmart_http_client_request_duration_seconds{target="payment-mock", operation="create_session"}`. Alert `PaymentProviderDegraded` (lỗi > 20% hoặc p95 > 3 giây) dựa vào đúng hai giá trị label này, nên DEV-3 phải dùng đúng tên.

Health: `/healthz` và `/readyz` trên cổng 9404. payment-mock không phụ thuộc PostgreSQL hay Redis, nên `/readyz` chỉ trả 503 khi đang tắt máy. Tắt máy theo architecture.md mục 7.6, cộng thêm BR-P18.

## 4. Hợp đồng callback và chữ ký

### 4.1 Request payment-mock gửi tới api

`POST {API_CALLBACK_URL}` (mặc định `/api/payments/callback` của api), `Content-Type: application/json`. Trong OpenAPI: webhook `paymentCallback`, body `#/components/schemas/PaymentCallback`.

| Header | Ví dụ | Quy tắc |
|---|---|---|
| `X-Timestamp` | `1799141413` | Giờ Unix tính bằng giây lúc ký lần gửi này. Thuộc phần được ký |
| `X-Signature` | `sha256=3841…bf63` | `sha256=` + 64 ký tự hex thường (mục 4.2) |
| `X-Callback-Attempt` | `2` | Số thứ tự lần gửi, bắt đầu từ 1. Không được ký: chỉ dùng để ghi log |
| `x-request-id` | `6f1c2a9e-…` | `request_id` của phiên (BR-P05, BR-P17) |
| `User-Agent` | `flashmart-payment-mock/0.1.0` | Theo `VERSION` |

| Trường body | Kiểu | Quy tắc |
|---|---|---|
| `provider_txn_id` | string `^txn_[0-9a-f]{32}$` | Khoá idempotency, lưu vào `payments.provider_txn_id` (UNIQUE) |
| `session_id` | uuid | Phiên sinh ra kết quả |
| `order_id` | uuid | Đơn truyền vào lúc tạo phiên |
| `status` | `succeeded` hoặc `failed` | Kết quả thanh toán |
| `amount_vnd` | integer 1 → 2147483647 | Số tiền của phiên |
| `completed_at` | date-time UTC, mili giây | Lúc payment-mock ghi nhận kết quả; mốc bắt đầu của `flashmart_payment_confirmation_seconds` |

Body không chứa dữ liệu cá nhân. Bên nhận bỏ qua trường lạ; bản 1 payment-mock gửi đúng 6 trường trên theo thứ tự trên.

### 4.2 Ký

| Mã | Quy tắc |
|---|---|
| BR-P20 | **Dùng `X-Timestamp` để chống replay.** Chỉ ký body thì ai bắt được một callback hợp lệ có thể gửi lại mãi mãi. Idempotency đã chặn việc xử lý lại, nhưng cửa sổ thời gian giới hạn giá trị của một callback bị lộ trong 5 phút và không phụ thuộc việc bảng `payments` còn giữ dòng cũ hay không |
| BR-P21 | Chuỗi được ký = byte ASCII của `X-Timestamp` + `.` + byte nguyên văn của body. Khoá = byte UTF-8 của chuỗi `PAYMENT_HMAC_SECRET`, dùng nguyên dạng, không giải mã base64. `X-Signature = "sha256=" + hex thường của HMAC-SHA256`. Timestamp nằm trong phần được ký, nên kẻ tấn công không thể gắn timestamp mới cho body cũ |
| BR-P22 | api và payment-mock dùng cùng một `PAYMENT_HMAC_SECRET` dài ít nhất 32 ký tự; thiếu hoặc ngắn hơn thì service không khởi động. Local đặt trong `.env`, staging lấy từ SSM `/flashmart/staging/payment_hmac_secret`. Không ghi khoá hay giá trị `X-Signature` vào log. Bản 1 không xoay vòng khoá (A-07) |

Ví dụ kiểm tra chéo (khoá giả, chỉ dùng cho tài liệu và unit test):

| Mục | Giá trị |
|---|---|
| Khoá | 32 chữ `a` (`aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`) |
| `X-Timestamp` | `1799141413` (2027-01-05T09:30:13Z) |
| Body (244 byte, một dòng, không xuống dòng cuối) | `{"provider_txn_id":"txn_0123456789abcdef0123456789abcdef","session_id":"3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b","order_id":"b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c","status":"succeeded","amount_vnd":1990000,"completed_at":"2027-01-05T09:30:12.345Z"}` |
| `X-Signature` đúng | `sha256=38410deeb240a2a4814236cb0755aacce5f07c8482099f079e647c36e9dcbf63` |
| HMAC chỉ trên body (sai, api phải từ chối) | `sha256=0924f62bd991ddeaea9affff1416dfd6c6289380d9f13510ad9d7c0b33c77b7f` |

Đã tính bằng `node:crypto` (`createHmac('sha256', key).update(ts + '.' + body).digest('hex')`).

### 4.3 api kiểm tra chữ ký

| Mã | Quy tắc |
|---|---|
| BR-P23 | Thứ tự kiểm tra ở `POST /api/payments/callback`: (1) đọc raw body tối đa 16 KiB, lớn hơn trả 413; (2) có `X-Timestamp` khớp `^[0-9]{1,12}$` và `X-Signature` khớp `^sha256=[0-9a-f]{64}$`; (3) `abs(now_giây − X-Timestamp) ≤ 300`, chấp nhận cả hai chiều để chịu được lệch đồng hồ (A-06); (4) tính lại HMAC trên raw body theo BR-P21 và so bằng `crypto.timingSafeEqual` (hai buffer cùng độ dài nhờ regex ở bước 2); (5) chỉ sau đó mới parse JSON |
| BR-P24 | Bước 2 → 4 sai thì trả 401 với body giống nhau `{"error":"invalid_signature"}` cho mọi lý do; lý do chỉ ghi vào log (`reason`: `missing_header`, `malformed_header`, `timestamp_out_of_window`, `signature_mismatch`). Không có đường lui: không chấp nhận chữ ký chỉ trên body, không ký lại JSON sau khi parse (thứ tự key và khoảng trắng sẽ khác) |
| BR-P25 | Callback bị gửi lại trong cửa sổ 300 giây vượt qua bước kiểm tra chữ ký và bị chặn ở bước idempotency (BR-P31): trả 200 `duplicate`, không xử lý lại |

Endpoint vẫn đi được từ Internet qua Caddy (`/api/*`) như webhook của cổng thanh toán thật; chữ ký là lớp bảo vệ (A-23). Chính vì vậy plan có alert `PaymentSignatureInvalidSpike` (S4-13).

## 5. Xử lý callback ở api (S1-06)

### 5.1 Các bước

| Mã | Quy tắc |
|---|---|
| BR-P30 | Sau chữ ký (mục 4.3): validate body theo `PaymentCallback` bằng zod, sai thì 400 `validation_failed`. Đọc đơn theo `order_id` (`status`, `total_vnd`); không có thì 404 `order_not_found`. Hai trường hợp này không ghi gì vào database |
| BR-P31 | Mở transaction. `INSERT INTO payments (order_id, provider_txn_id, status, amount_vnd, raw) ... ON CONFLICT (provider_txn_id) DO NOTHING RETURNING id`. Không có dòng trả về nghĩa là callback trùng: commit, trả `200 {"result":"duplicate"}`. Trùng được xác định **chỉ** bằng ràng buộc UNIQUE, không bằng câu `SELECT` trước đó, để đúng cả khi hai bản trùng tới cùng lúc |
| BR-P32 | `amount_vnd` khác `orders.total_vnd`: giữ dòng `payments` (để đối soát), không đổi đơn, commit, trả `200 {"result":"processed"}`, log `payment.callback.amount_mismatch` mức `error`. Đơn vẫn `pending_payment` và sẽ hết hạn (A-08) |
| BR-P33 | `status=succeeded`: `UPDATE orders SET status='paid', paid_at=now() WHERE id=$1 AND status='pending_payment' RETURNING paid_at`. Một dòng: commit, trả `200 processed`, rồi tạo job `order-paid` (BR-P38) |
| BR-P34 | `status=failed`: `UPDATE orders SET status='payment_failed', closed_at=now(), close_reason='payment_failed' WHERE id=$1 AND status='pending_payment'`; nếu một dòng thì **trong cùng transaction** cộng lại tồn kho của mọi `order_items` của đơn, giống đơn hết hạn (A-11, I-03). Commit, trả `200 processed` |
| BR-P35 | UPDATE ở BR-P33 hoặc BR-P34 không cập nhật dòng nào (đơn đã `expired`, `paid` hoặc `payment_failed`): giữ dòng `payments`, không đổi đơn, không động tới tồn kho, commit, trả `200 processed`, log `payment.callback.order_not_pending` mức `warn` kèm `order_status`. Trường hợp `succeeded` tới sau khi đơn `expired` là người mua đã trả tiền cho đơn đã huỷ; bản 1 chỉ ghi log (Q-01) |
| BR-P36 | Lỗi database hoặc timeout: rollback, trả 500, không tăng metric callback. payment-mock sẽ retry và lần sau xử lý như mới |
| BR-P37 | Metric và log ghi **sau khi commit**, để không đếm việc đã rollback |
| BR-P38 | Job `order-paid` tạo sau commit với `jobId = order_id` (mục 6.3). Tạo job lỗi (Redis lỗi) hoặc quá 1 giây (`ENQUEUE_TIMEOUT_MS` của `@flashmart/jobs`) thì vẫn trả 200 vì đơn đã `paid`; log `job.enqueue_failed` mức `error`, tăng `flashmart_queue_enqueue_failures_total{queue="order-paid"}` (D12); email của đơn đó có thể không được gửi (A-14) |

`payments.raw` lưu object `PaymentCallback` đã parse (không chứa dữ liệu cá nhân). `payments.status` lưu nguyên `status` cổng thanh toán báo; quyết định của api thể hiện ở trạng thái đơn.

### 5.2 Bảng quyết định

| # | Tình huống | HTTP | `payments` | Đơn hàng | Metric | Log |
|---|---|---|---|---|---|---|
| 1 | Body > 16 KiB | 413 | | | | (chỉ access log) |
| 2 | Thiếu hoặc sai header, timestamp lệch > 300 s, sai chữ ký | 401 | | | `flashmart_payment_callbacks_total{result="invalid_signature"}` +1 | `payment.callback.invalid_signature` |
| 3 | Chữ ký đúng, body sai schema | 400 | | | | `payment.callback.rejected` (`reason=invalid_body`) |
| 4 | Chữ ký đúng, không có đơn | 404 | | | | `payment.callback.rejected` (`reason=order_not_found`) |
| 5 | `provider_txn_id` đã có | 200 `duplicate` | Không ghi | Không đổi | `{result="duplicate"}` +1 | `payment.callback.duplicate` |
| 6 | Số tiền không khớp | 200 `processed` | Ghi | Không đổi | `{result="processed"}` +1 | `payment.callback.amount_mismatch` |
| 7 | `succeeded`, đơn `pending_payment` | 200 `processed` | Ghi | → `paid` | `{result="processed"}` +1; `flashmart_orders_paid_total` +1; `flashmart_revenue_vnd_total` += `total_vnd`; quan sát `flashmart_payment_confirmation_seconds` | `order.paid`; job `order-paid` |
| 8 | `failed`, đơn `pending_payment` | 200 `processed` | Ghi | → `payment_failed`, trả tồn kho | `{result="processed"}` +1; `flashmart_orders_closed_total{reason="payment_failed"}` +1 | `order.payment_failed` |
| 9 | Đơn không còn `pending_payment` | 200 `processed` | Ghi | Không đổi | `{result="processed"}` +1 | `payment.callback.order_not_pending` |
| 10 | Lỗi database | 500 | Rollback | Không đổi | | Error handler của api ghi `err` mức `error` |

Giá trị label `result` giữ đúng ba giá trị ở architecture.md mục 7.2. `processed` nghĩa là "lần đầu ghi nhận vào bảng `payments`"; các trường hợp 3 và 4 thấy được qua `http_server_request_duration_seconds{route="/api/payments/callback", status_code="400"|"404"}` (A-10, Q-02).

### 5.3 Đồng thời

- Hai bản trùng tới cùng lúc: `INSERT` thứ hai chờ ở unique index tới khi transaction đầu commit, rồi `ON CONFLICT DO NOTHING` không trả dòng nào, nên chỉ một bản được xử lý.
- Callback và job hết hạn cùng lúc: cả hai `UPDATE ... WHERE status='pending_payment'` trên cùng một dòng; PostgreSQL khoá dòng, bên tới sau đọc lại điều kiện trên bản ghi mới và không cập nhật được. Đơn chỉ vào một trạng thái cuối và tồn kho chỉ được trả tối đa một lần. Mức cô lập mặc định `READ COMMITTED` là đủ.
- Không giữ khoá trong lúc gọi mạng: job `order-paid` tạo sau commit.

### 5.4 `flashmart_payment_confirmation_seconds`

Histogram không label, nguồn api, dùng cho SLO "Xác nhận thanh toán: tỉ lệ thanh toán thành công được xác nhận trong 2 phút ≥ 99%" (plan mục 7).

| Mã | Quy tắc |
|---|---|
| BR-P40 | Quan sát đúng một lần cho mỗi đơn, ngay sau khi transaction chuyển `pending_payment → paid` (bảng 5.2, dòng 7) commit |
| BR-P41 | Giá trị = `paid_at − completed_at` tính bằng giây, trong đó `completed_at` lấy từ body callback (lúc cổng thanh toán ghi nhận thành công) và `paid_at` là giá trị câu `UPDATE` trả về. Âm (lệch đồng hồ) thì ghi 0. Như vậy số đo gồm độ trễ callback, trễ chaos, các lần retry và thời gian xử lý ở api (A-09) |
| BR-P42 | Không quan sát cho: callback `failed`, callback trùng, số tiền không khớp, đơn không còn `pending_payment` |
| BR-P43 | Bucket (giây): `1, 2, 5, 10, 30, 60, 120, 300, 600, 900`. Ngưỡng SLO 120 giây trùng một bucket (plan mục 7); 900 giây là thời hạn tối đa của đơn |

SLI (D3): `sum(rate(flashmart_payment_confirmation_seconds_bucket{le="120"}[30d])) / sum(rate(flashmart_payment_sessions_completed_total{status="succeeded"}[30d]))`. Tử số do api phát, mẫu số do payment-mock phát (mục 3.7); mỗi đơn có tối đa một phiên (BR-P03), nên hai bên đếm cùng một tập thanh toán.

Giới hạn: thanh toán thành công mà callback không bao giờ tới (chaos drop, hết lượt retry, payment-mock khởi động lại sau khi phiên hoàn tất), tới sau khi đơn hết hạn hoặc lệch số tiền nằm trong mẫu số mà không bao giờ vào tử số, nên làm SLI giảm, đúng với trải nghiệm của người mua. Ở rìa cửa sổ, tử số có thể tới sau mẫu số nên tỉ lệ có thể nhỉnh hơn 1 trong chốc lát; recording rule (S2-03) chặn ở 1 bằng `clamp_max`. Từng trường hợp vẫn tra được qua log `payment.callback.dropped`, `payment.callback.gave_up`, `payment.callback.order_not_pending`, `payment.callback.amount_mismatch` (I-02).

### 5.5 Metric nghiệp vụ khác ở api

| Metric | Thay đổi khi |
|---|---|
| `flashmart_payment_callbacks_total{result}` | Bảng 5.2 |
| `flashmart_orders_paid_total` | Dòng 7 |
| `flashmart_revenue_vnd_total` | Dòng 7, cộng `orders.total_vnd` |
| `flashmart_orders_closed_total{reason="payment_failed"}` | Dòng 8 (`reason="expired"` do worker tăng, mục 6.2) |
| `flashmart_db_query_duration_seconds{query}` | Tên truy vấn cố định: `payment_callback_order_lookup`, `payment_insert`, `order_mark_paid`, `order_mark_payment_failed`, `inventory_release` |

## 6. Job của worker (S1-07)

### 6.1 Quy ước chung

| Queue (BullMQ) | Bên tạo job | Khi nào chạy | `jobId` | Số lần thử | Backoff (exponential) | Concurrency |
|---|---|---|---|---|---|---|
| `order-expiry` | api khi tạo đơn (S1-04); worker khi đối soát (BR-P71) | Đúng `expires_at` (delayed) | `{order_id}` | 10 | 5 s → 1280 s, tổng chờ ~43 phút | 5 |
| `order-paid` | api sau khi đơn `paid` (BR-P38) | Ngay | `{order_id}` | 5 | 5 s → 40 s, tổng ~75 s | 5 |
| `email` | worker, job `order-paid` | Ngay | `order-confirmation-{order_id}` | 8 | 10 s → 640 s, tổng ~21 phút | 5 |
| `cdn-invalidation` | api khi admin đổi giá hoặc tồn kho, và khi tạo flash sale (S1-08, D5, D35) | Ngay; tạo flash sale thì có thêm hai job chạy đúng `starts_at` và `ends_at` (delayed) | Tự sinh | 5 | 10 s → 80 s, tổng ~2,5 phút | 1 |
| `business-metrics` | Job scheduler của worker | Mỗi 30 giây | Scheduler `business-metrics` | 1 | Không retry | 1 |

| Mã | Quy tắc |
|---|---|
| BR-P60 | Mỗi loại job một queue, tên queue như bảng trên. Tên queue là giá trị của label `queue`, nên chỉ có 5 giá trị |
| BR-P61 | Payload là JSON, validate bằng zod khi job bắt đầu. Sai schema thì ném `UnrecoverableError`: job `failed` ngay, không retry |
| BR-P62 | `jobId` tự đặt không chứa `:` và không chỉ gồm chữ số (quy định của BullMQ). Thêm job có `jobId` đang tồn tại (kể cả job `failed` còn giữ) thì BullMQ bỏ qua; muốn chạy lại phải gọi `retry()` trên job cũ ([BullMQ Job Ids](https://docs.bullmq.io/guide/jobs/job-ids)) |
| BR-P63 | Backoff `{ type: 'exponential', delay: D }`: lần retry thứ k chờ `D × 2^(k−1)`. Giữ job: `removeOnComplete: { age: 3600, count: 1000 }`, `removeOnFail: { age: 604800 }` (7 ngày, để điều tra và `retry()`) |
| BR-P64 | Payload có `request_id` (tuỳ chọn) thì job chạy trong `runWithRequestContext({ requestId })`, mọi log của job mang mã đó (architecture.md mục 7.4) |
| BR-P65 | Mỗi lần chạy (attempt) ghi đúng một dòng kết thúc: `job.completed` (kèm `result`) hoặc `job.failed` (kèm `will_retry`), và một quan sát `flashmart_queue_job_duration_seconds{queue, status}` với `status` là `completed`, `retried` (lỗi, còn lượt) hoặc `failed` (lỗi, hết lượt hoặc lỗi không retry). Alert `JobsFailing` đếm `status="failed"` |
| BR-P66 | Gọi ra ngoài luôn có timeout: SMTP kết nối 5 s, chào 5 s, socket 10 s; revalidate web 5 s; CloudFront 10 s; câu SQL `statement_timeout` 5 s |
| BR-P67 | Tắt máy: đóng worker BullMQ, chờ job đang chạy xong (architecture.md mục 7.6). Job bị ngắt giữa chừng được BullMQ chạy lại; mọi job phải chạy lại an toàn (idempotent) |
| BR-P68 | Bản 1 chạy một instance worker (A-19) |

### 6.2 `order-expiry`

Payload:

```json
{ "order_id": "b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c", "request_id": "6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77" }
```

| Trường | Kiểu | Bắt buộc |
|---|---|---|
| `order_id` | uuid | Có |
| `request_id` | string `^[A-Za-z0-9._:-]{1,128}$` | Không (request đặt hàng) |

| Mã | Quy tắc |
|---|---|
| BR-P70 | api tạo job sau khi commit đơn, `jobId = order_id`, `delay = max(0, expires_at − now)` mili giây, `expires_at = created_at + 15 phút` (architecture.md mục 5.2). Đây là hợp đồng BA-1 cần ghi ở S1-04 (I-14) |
| BR-P71 | Đối soát lúc worker khởi động: với mọi đơn `pending_payment`, thêm job `order-expiry` như BR-P70. Job còn tồn tại thì BullMQ bỏ qua (BR-P62), job bị mất (Redis bị xoá, api tạo job lỗi) thì được tạo lại; đơn đã quá hạn chạy ngay. Ghi một dòng `order.expiry.reconciled` (A-16) |
| BR-P72 | Xử lý trong một transaction: `UPDATE orders SET status='expired', closed_at=now(), close_reason='expired' WHERE id=$1 AND status='pending_payment'`; nếu cập nhật được một dòng thì `UPDATE inventory SET available = available + oi.quantity, updated_at = now() FROM order_items oi WHERE oi.order_id = $1 AND inventory.product_id = oi.product_id`; commit. Điều kiện chỉ là trạng thái (architecture.md mục 5.4): job delayed chính là đồng hồ (A-15) |
| BR-P73 | Kết quả: hết hạn được (`result=expired`): `flashmart_orders_closed_total{reason="expired"}` +1, log `order.expired`. Đơn đã `paid`, `payment_failed` hoặc `expired` (`result=not_pending`): không làm gì. Không có đơn (`result=order_not_found`, thường do reset database ở local): job vẫn `completed`, `job.completed` ghi mức `warn` |
| BR-P74 | Chạy lại job bao nhiêu lần cũng chỉ trả tồn kho một lần, nhờ điều kiện trạng thái trong cùng transaction |
| BR-P75 | Hết hạn không tạo job `cdn-invalidation`: tồn kho hiển thị được phép cũ tới 10 phút, đặt hàng luôn kiểm tra lại trong database (architecture.md mục 6, A-17) |

Thất bại hẳn (hết 10 lượt, ví dụ PostgreSQL tắt hơn 40 phút): đơn kẹt `pending_payment`, giữ tồn kho; `flashmart_orders_pending_stuck` lên và alert `OrdersStuckPendingPayment` bắn. Khắc phục theo runbook: `retry()` các job `failed` của queue `order-expiry` (I-11).

Truy vấn đo bằng `flashmart_db_query_duration_seconds{query="order_expire"}` và `{query="inventory_release"}`.

### 6.3 `order-paid`

Payload giống `order-expiry`: `order_id` (uuid, bắt buộc), `request_id` (tuỳ chọn, là `request_id` của callback, tức của request đặt hàng nhờ BR-P17).

| Mã | Quy tắc |
|---|---|
| BR-P76 | Đọc đơn, các dòng hàng (tên sản phẩm, số lượng, đơn giá) và `paid_at`. Đơn không ở trạng thái `paid` (`result=order_not_paid`) hoặc không tồn tại (`result=order_not_found`): job `completed`, không gửi email, `job.completed` mức `warn` |
| BR-P77 | Soạn email xác nhận rồi tạo job `email` với `jobId = order-confirmation-{order_id}`; chạy lại `order-paid` không tạo email thứ hai (`result=email_queued`) |
| BR-P78 | Nội dung email: tiêu đề `FlashMart: đơn hàng {order_id} đã thanh toán`; thân văn bản thuần gồm mã đơn, từng dòng hàng (`tên × số lượng: đơn giá`), tổng tiền định dạng `vi-VN`, giờ thanh toán theo `Asia/Ho_Chi_Minh`, và câu "Email giả lập, không có giao dịch thật". Câu chữ có thể đổi; các thông tin trên là bắt buộc |
| BR-P79 | Người nhận là địa chỉ cố định `EMAIL_TO` (mặc định `customer@flashmart.test`), người gửi `EMAIL_FROM` (mặc định `FlashMart <no-reply@flashmart.test>`). Mô hình dữ liệu không có email khách hàng; `.test` là tên miền dành riêng cho thử nghiệm (RFC 6761) (A-12, I-04) |

Thất bại hẳn (hết 5 lượt, ví dụ database hoặc Redis lỗi kéo dài): đơn vẫn `paid`, chỉ thiếu email. `job.failed` mức `error`, alert `JobsFailing` nếu nhiều.

### 6.4 `email`

| Trường | Kiểu | Bắt buộc | Ghi chú |
|---|---|---|---|
| `kind` | `order_confirmation` | Có | Bản 1 chỉ có một loại |
| `order_id` | uuid | Có | |
| `request_id` | string | Không | |
| `message_id` | string | Có | `<order-confirmation-{order_id}@flashmart.test>` |
| `to` | string (email) | Có | Không bao giờ ghi log |
| `subject` | string, tối đa 200 ký tự | Có | Không ghi log |
| `text` | string, tối đa 10 000 ký tự | Có | Không ghi log |

| Mã | Quy tắc |
|---|---|
| BR-P80 | Gửi SMTP tới `SMTP_HOST:SMTP_PORT` (mặc định `127.0.0.1:1025`; Compose `mailpit:1025`), không xác thực, không TLS (Mailpit ở local và staging). Header `Message-ID` lấy từ payload. Thành công khi máy chủ SMTP chấp nhận thư; log `email.sent` |
| BR-P81 | Mỗi lần gửi lỗi ghi `email.failed` với `will_retry` và `error_code` (ví dụ `ECONNREFUSED`, `ETIMEDOUT`, `smtp_550`). Hết 8 lượt thì thư bị bỏ; job `failed` còn giữ 7 ngày để `retry()` sau khi Mailpit chạy lại |
| BR-P82 | Gửi theo kiểu at-least-once: nếu SMTP đã nhận thư mà worker chết trước khi đánh dấu job xong, lần chạy lại gửi thư thứ hai cùng `Message-ID` (A-13) |

Kịch bản mở rộng "Mailpit sập làm hàng đợi dồn" (plan mục 8.2) thấy được qua `flashmart_queue_jobs{queue="email", state="delayed"}` tăng, `job.failed` với `will_retry=true`, rồi `status="failed"` khi hết lượt.

### 6.5 `cdn-invalidation`

Payload:

| Trường | Kiểu | Bắt buộc | Ghi chú |
|---|---|---|---|
| `product_id` | uuid | Có | |
| `reason` | `product_updated`, `flash_sale` hoặc `manual` | Có | `product_updated` cho `PATCH /api/admin/products/:id`; `flash_sale` cho ba job khi tạo flash sale: một job chạy ngay (D35) và hai job hẹn giờ (D5); `manual` khi chạy tay theo runbook |
| `requested_at` | date-time | Có | Lúc api commit thay đổi, kể cả job `flash_sale` chạy ngay (D35). Job `flash_sale` hẹn giờ: mốc giá đổi (`starts_at` hoặc `ends_at`), không phải lúc tạo sale, để `lag_ms` của `cdn.invalidation.succeeded` đo từ lúc giá đổi (S1-08 BR-A51). Cùng `product_id`, giá trị này tạo nên `CallerReference` (BR-P85) |
| `request_id` | string | Không | Request của admin |

| Mã | Quy tắc |
|---|---|
| BR-P83 | api tạo job sau khi commit thay đổi giá hoặc tồn kho và đã xoá Redis `product:{id}` (architecture.md mục 5.5). Không gộp job: mỗi lần đổi một job, `jobId` tự sinh. Tạo flash sale: sau commit và sau khi xoá Redis `product:{id}`, api tạo ba job `reason=flash_sale`: một job chạy ngay, để trang đang cache hiện ngay sale sắp tới (D35); một job `delay = max(0, starts_at − now)` và một job `delay = max(0, ends_at − now)` (D5, S1-08 BR-A43). Concurrency 1 nên các job chạy lần lượt |
| BR-P84 | Bước 1, cache phía server của Next.js: `POST {WEB_REVALIDATE_URL}` (mặc định `http://127.0.0.1:9401/internal/revalidate`; Compose `http://web:9401/internal/revalidate`), header `Authorization: Bearer <REVALIDATE_TOKEN>`, body `{"tags":["product:{id}"]}`, timeout 5 s. Chỉ HTTP 200 là thành công |
| BR-P85 | Bước 2 chỉ chạy khi bước 1 thành công. `CDN_INVALIDATION_MODE=log` (mặc định, local): chỉ ghi log danh sách path. `CDN_INVALIDATION_MODE=cloudfront` (staging): gọi `CreateInvalidation` trên `CLOUDFRONT_DISTRIBUTION_ID` với 4 path `/products/{id}`, `/api/public/products/{id}`, `/`, `/api/public/products`; `CallerReference = flashmart-cdn-{product_id}-{requested_at tính bằng epoch ms}` (D33). Giá trị này lấy từ chính thay đổi, không từ id của job BullMQ: mỗi thay đổi một giá trị, giữ nguyên qua mọi lần retry của job, và vẫn giữ nguyên khi job được tạo lại sau khi Redis mất dữ liệu (id job của BullMQ đếm lại từ 1, nên một thay đổi mới có thể trùng `CallerReference` của invalidation cũ). Credential lấy từ IAM role của máy qua IMDSv2 (I-07), không có access key |
| BR-P86 | Lỗi ở bất kỳ bước nào làm lần chạy đó lỗi và retry cả hai bước. Bước 1 chạy lại vô hại. Bước 2 dùng cùng `CallerReference` giữa các lần retry, nên nếu CloudFront đã nhận lần trước thì trả lại đúng invalidation cũ, không tạo thêm. Mọi lỗi đều retry, kể cả `AccessDenied` (A-18) |
| BR-P87 | Thành công khi CloudFront nhận yêu cầu (trạng thái `InProgress`); worker không chờ `Completed`. Việc nội dung trên CDN đã khớp origin do freshness-exporter đo (S5-11) |

Lý do thứ tự: nếu xoá CloudFront trước khi Next.js bỏ trang cũ, CloudFront lấy lại đúng trang cũ từ web (architecture.md mục 5.5). Vì vậy bước 1 phải ở chế độ không trả nội dung cũ.

Hợp đồng worker cần ở web (BA-1 và DEV-5 làm trong S1-09):

| Mục | Giá trị |
|---|---|
| Endpoint | `POST /internal/revalidate` trên cổng nội bộ 9401, không đi qua Caddy |
| Xác thực | `Authorization: Bearer <REVALIDATE_TOKEN>`; thiếu hoặc sai trả 401. Secret mới, ít nhất 16 ký tự (I-08) |
| Body | `{"tags": ["product:<uuid>"]}`, 1 → 10 tag, mỗi tag khớp `^product:[0-9a-f-]{36}$`; sai trả 400 |
| Xử lý | Với mỗi tag gọi `revalidateTag(tag, { expire: 0 })`: lần request sau phải chờ dữ liệu mới, không nhận bản cũ. Profile `'max'` sẽ trả bản cũ trong lúc tải lại nên không dùng được ([Next.js revalidateTag](https://nextjs.org/docs/app/api-reference/functions/revalidateTag)) |
| Phản hồi | 200 `{"revalidated": ["product:<uuid>"]}` |
| Điều kiện | Trang `/products/{id}` và dữ liệu sản phẩm phải được gắn tag `product:{id}` (`fetch(..., { next: { tags } })` hoặc `cacheTag`) |

Thất bại hẳn (GD-4: gỡ quyền `cloudfront:CreateInvalidation`): mỗi lần chạy ghi `cdn.invalidation.failed` với `step=cloudfront`, `error_code=AccessDenied`; sau 5 lượt job `failed`; alert `CdnContentStale` bắn khi nội dung lệch quá 5 phút. Khắc phục: trả lại quyền rồi `retry()` job `failed`, hoặc tạo job `reason=manual`.

### 6.6 `business-metrics`

| Mã | Quy tắc |
|---|---|
| BR-P88 | Worker gọi `upsertJobScheduler('business-metrics', { every: 30000 })` lúc khởi động (gọi lại nhiều lần không tạo thêm lịch). Payload `{}`. Không retry: lần chạy 30 giây sau thay cho retry |
| BR-P89 | Mỗi lần chạy, bằng hai câu truy vấn chỉ đọc (`query="business_metrics_inventory"`, `query="business_metrics_stuck_orders"`), đặt lại toàn bộ các gauge sau |

| Gauge | Label | Cách tính |
|---|---|---|
| `flashmart_inventory_available_units` | `sku` | `inventory.available` của từng sản phẩm |
| `flashmart_inventory_oversold_units` | `sku` | `max(0, đã_bán − inventory.initial)`, với `đã_bán` = tổng `order_items.quantity` của các đơn `pending_payment` hoặc `paid` (plan mục 6, alert `InventoryOversold`) |
| `flashmart_orders_pending_stuck` | | Số đơn `pending_payment` có `created_at < now() − 20 phút` (A-21) |

```sql
SELECT p.sku, i.available, i.initial,
       COALESCE(SUM(oi.quantity) FILTER (WHERE o.status IN ('pending_payment', 'paid')), 0) AS sold
FROM products p
JOIN inventory i ON i.product_id = p.id
LEFT JOIN order_items oi ON oi.product_id = p.id
LEFT JOIN orders o ON o.id = oi.order_id
GROUP BY p.sku, i.available, i.initial;
```

- So `đã_bán` với `initial` (thay vì chỉ xem `available < 0`) bắt được cả lỗi mất cập nhật của GD-3: hai request cùng đọc 1, cùng ghi 0, nên `available` không âm nhưng đã bán 2. Công thức chỉ đúng khi mọi thay đổi tồn kho của admin cộng hoặc trừ cả `initial` (I-05).
- Một series cho mỗi `sku`: 50 sản phẩm seed, bản 1 không có chức năng tạo sản phẩm, nên số series có giới hạn.
- Lỗi (database chậm, mất kết nối): giữ giá trị lần trước, `job.failed` mức `error`. Kiểm tra số liệu còn mới bằng `increase(flashmart_queue_job_duration_seconds_count{queue="business-metrics", status="completed"}[2m]) == 0`.
- `job.completed` của queue này ghi mức `debug` để không thêm 2 dòng log mỗi phút.

### 6.7 Metric hàng đợi

| Metric | Cách tính |
|---|---|
| `flashmart_queue_jobs{queue, state}` | `getJobCounts()` của từng queue, `state` ∈ `waiting`, `active`, `delayed`, `failed` |
| `flashmart_queue_oldest_waiting_seconds{queue}` | Số giây job cũ nhất trong danh sách `wait` (trạng thái `waiting` của BullMQ) đã sẵn sàng chạy; 0 nếu không có (D32). Job `delayed`, kể cả job đang chờ retry theo backoff, không được tính, và thời gian delay hay backoff không bao giờ tính là thời gian chờ. Mốc sẵn sàng: job chưa chạy lần nào là `timestamp + opts.delay`; job retry là `processedOn` của lần chạy trước cộng backoff đã chờ; job bị đưa lại vì worker dừng giữa chừng (stalled) là `processedOn`. Hai mốc sau là cận dưới, nên gauge có thể cao hơn thực tế đúng bằng thời gian một lần chạy, hoặc tới khoảng một phút với job stalled. Nhờ vậy job `order-expiry` không bị coi là đã chờ 15 phút, và `QueueBacklog` không bắn vì một backoff |
| `flashmart_queue_job_duration_seconds{queue, status}` | Thời gian xử lý một lần chạy (không gồm thời gian chờ), BR-P65. Bucket (giây): `0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60` |

Hai gauge đầu tính lúc Prometheus scrape (hàm `collect`, timeout 1 giây), không qua job, để vẫn đúng khi chính các job đang bị dồn (alert `QueueBacklog`) (A-20). Redis lỗi lúc scrape thì bỏ qua hai gauge này, không làm hỏng cả `/metrics`.

Worker cũng phát `flashmart_db_query_duration_seconds{query}`, `flashmart_db_pool_connections{state}`, `flashmart_orders_closed_total{reason="expired"}`, `flashmart_http_client_request_duration_seconds{target="web", operation="revalidate"}` (bước 1 của BR-P84) và metrics chung của telemetry.

## 7. Danh mục sự kiện log

### 7.1 Quy ước

| Mã | Quy tắc |
|---|---|
| BR-P90 | Mỗi sự kiện là một dòng JSON có trường `event` bằng tên sự kiện và `msg` cũng bằng tên đó, như `chaos.toggled` của telemetry. Trường chung do logger thêm: `level`, `time`, `service`, `env`, `version`, `request_id` (khi có) |
| BR-P91 | Sự kiện liên quan tới đơn luôn có `order_id`; tới phiên có `session_id`; tới giao dịch có `provider_txn_id`; tới job có `queue`, `job_id`, `attempt`. Thời lượng ghi `*_ms` số nguyên. Lỗi ghi `err` (`type`, `message`, `stack`) và `error_code` khi có |
| BR-P92 | Không ghi: `PAYMENT_HMAC_SECRET`, `CHAOS_TOKEN`, `REVALIDATE_TOKEN`, credential AWS, giá trị header `X-Signature`, raw body callback, địa chỉ người nhận, tiêu đề và nội dung email, `customer_ref`, địa chỉ IP. Redact của telemetry (`*.signature`, `*.token`, `*.email`...) là lớp dự phòng, không thay cho quy tắc này |
| BR-P93 | Mức log: `info` cho diễn biến bình thường; `warn` cho việc bất thường đã được xử lý hoặc sẽ retry; `error` cho việc cần người xem (mất dữ liệu, hết lượt retry, dữ liệu không khớp) |

### 7.2 Sự kiện

Cột "Trường bắt buộc" không nhắc lại trường chung ở BR-P90.

| Sự kiện | Service | Mức | Khi nào | Trường bắt buộc |
|---|---|---|---|---|
| `payment.session.created` | payment-mock | info | Tạo phiên hoặc trả lại phiên cũ | `order_id`, `session_id`, `amount_vnd`, `expires_at`, `reused` |
| `payment.session.completed` | payment-mock | info | Phiên hoàn tất | `order_id`, `session_id`, `provider_txn_id`, `status`, `callback` (`scheduled` hoặc `dropped`) |
| `payment.callback.delivered` | payment-mock | info | Một lần gửi nhận 2xx | `order_id`, `session_id`, `provider_txn_id`, `attempt`, `status_code`, `duration_ms`, `chaos_duplicate` |
| `payment.callback.attempt_failed` | payment-mock | warn | Một lần gửi lỗi | như trên trừ `chaos_duplicate`, thêm `reason` (`http_<mã>`, `timeout`, `network`, `chaos_error`), `next_attempt_in_ms` (`null` nếu hết lượt) |
| `payment.callback.gave_up` | payment-mock | error | Hết lượt gửi | `order_id`, `session_id`, `provider_txn_id`, `attempts` |
| `payment.callback.dropped` | payment-mock | warn | Chaos bỏ callback | `order_id`, `session_id`, `provider_txn_id` |
| `payment.callback.abandoned` | payment-mock | warn | Tắt máy, sau khi server HTTP đã đóng, còn callback chờ delay hoặc chờ lần thử lại (BR-P18) | `count` |
| `chaos.toggled` | mọi service | warn | Bật hoặc tắt công tắc (telemetry) | `fault`, `previous`, `value` |
| `payment.callback.invalid_signature` | api | warn | Bảng 5.2 dòng 2 | `reason`, `body_bytes` |
| `payment.callback.rejected` | api | error | Dòng 3, 4 | `reason` (`invalid_body`, `order_not_found`); `order_id`, `provider_txn_id` nếu đọc được |
| `payment.callback.duplicate` | api | info | Dòng 5 | `order_id`, `provider_txn_id`, `attempt` (từ `X-Callback-Attempt`, nếu có) |
| `payment.callback.amount_mismatch` | api | error | Dòng 6 | `order_id`, `provider_txn_id`, `expected_vnd`, `received_vnd` |
| `payment.callback.order_not_pending` | api | warn | Dòng 9 | `order_id`, `provider_txn_id`, `payment_status`, `order_status` |
| `order.paid` | api | info | Dòng 7 | `order_id`, `provider_txn_id`, `amount_vnd`, `confirmation_ms` |
| `order.payment_failed` | api | info | Dòng 8 | `order_id`, `provider_txn_id`, `units_released` |
| `job.enqueue_failed` | api | error | Tạo job lỗi | `queue`, `order_id` hoặc `product_id`, `err` |
| `job.completed` | worker | info (debug cho `business-metrics`, warn khi `result` là `order_not_found` hoặc `order_not_paid`) | Một lần chạy thành công | `queue`, `job_id`, `attempt`, `duration_ms`, `result` |
| `job.failed` | worker | warn nếu còn lượt, error nếu hết | Một lần chạy lỗi | `queue`, `job_id`, `attempt`, `max_attempts`, `will_retry`, `duration_ms`, `err` |
| `order.expired` | worker | info | BR-P73 | `order_id`, `units_released`, `lateness_ms` (`now − expires_at`) |
| `order.expiry.reconciled` | worker | info | BR-P71 | `pending_orders` |
| `email.sent` | worker | info | BR-P80 | `order_id`, `kind`, `message_id`, `attempt`, `duration_ms` |
| `email.failed` | worker | warn nếu còn lượt, error nếu hết | BR-P81 | `order_id`, `kind`, `attempt`, `will_retry`, `error_code`, `err` |
| `cdn.invalidation.succeeded` | worker | info | BR-P87 | `product_id`, `reason`, `mode`, `paths_count`, `invalidation_id` (chỉ `cloudfront`), `lag_ms` (`now − requested_at`) |
| `cdn.invalidation.failed` | worker | warn nếu còn lượt, error nếu hết | BR-P86 | `product_id`, `reason`, `step` (`nextjs_revalidate`, `cloudfront`), `attempt`, `will_retry`, `error_code`, `err` |

`error_code`: lỗi HTTP ghi `http_<mã>`, lỗi mạng ghi `err.code` của Node.js (`ECONNREFUSED`...), timeout ghi `timeout`, lỗi AWS ghi `name` của exception (`AccessDenied`), lỗi SMTP ghi `smtp_<mã>`.

Sự kiện audit `admin.*` (S1-14) do BA-1 đặc tả; nên dùng cùng quy ước `event` ở BR-P90 để một câu LogQL lọc được mọi sự kiện.

### 7.3 Truy vết bằng LogQL

```logql
# Chuỗi phía server của một đơn (đặt hàng → tạo phiên → callback → paid → email), plan mục 1.3
{service=~"api|worker|payment-mock"} | json | request_id = "6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77"

# Mọi sự kiện của một đơn, kể cả request người mua bấm thanh toán (request_id riêng)
{service=~"api|worker|payment-mock"} |= "b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c"

# Callback trùng (S1-06) và lần gửi gây ra chúng
{service="api"} | json | event = "payment.callback.duplicate"

# GD-4: invalidation bị từ chối quyền
{service="worker"} | json | event = "cdn.invalidation.failed" | error_code = "AccessDenied"
```

`err.message` của SMTP có thể chứa địa chỉ người nhận; địa chỉ này là địa chỉ `.test` cố định (BR-P79) và Alloy che thêm theo mẫu email (S3-04).

## 8. Tiêu chí chấp nhận

Test tự động được rút ngắn thời gian bằng cấu hình (`PAYMENT_CALLBACK_DELAY_MS`, `PAYMENT_CALLBACK_BACKOFF_BASE_MS`, delay của job, `expires_at` gần). "api giả" là HTTP server trong test ghi lại mọi request nhận được.

### 8.1 S1-05: payment-mock

**AC-S1-05-01** Tạo phiên (BR-P02, BR-P04, BR-P05)
- Given payment-mock chạy, chaos tắt
- When gọi `POST /sessions` với body hợp lệ và header `x-request-id: R`
- Then trả 201, body khớp schema `Session`, `status=open`, `pay_url=/pay/<session_id>`; log `payment.session.created` có `reused=false` và `request_id=R`

**AC-S1-05-02** Tạo phiên lặp lại (BR-P03)
- Given đã có phiên `open` cho đơn O với số tiền 1990000
- When gọi lại `POST /sessions` cho O với cùng số tiền; rồi với số tiền khác
- Then lần đầu trả 200 cùng `session_id`; lần sau trả 409 `session_conflict`

**AC-S1-05-03** Body sai (BR-P02)
- Given payment-mock chạy
- When lần lượt gửi `amount_vnd=0`, `return_url=https://evil.example/x`, `return_url=//evil.example`, `expires_at` đã qua, thiếu `order_id`
- Then mỗi lần trả 400 `validation_failed` có `problems`, không có phiên nào được tạo

**AC-S1-05-04** Trang thanh toán (BR-P06, mục 3.4)
- Given một phiên `open`, một phiên đã hoàn tất, một phiên đã hết hạn
- When `GET /pay/{id}` cho từng phiên và cho một UUID không tồn tại
- Then lần lượt trả 200, 409, 410, 404, đều là `text/html` và có `Cache-Control: private, no-store`; trang 200 có số tiền và hai nút; trang lỗi có `x-request-id`

**AC-S1-05-05** Hoàn tất bằng form (mục 3.4)
- Given một phiên `open` có `return_url=/orders/O`
- When gửi form `POST /pay/{id}` với `status=succeeded`
- Then trả 303 với `Location: /orders/O`; gửi lại form lần nữa trả trang 409

**AC-S1-05-06** Hoàn tất cho k6 và callback có chữ ký (BR-P06, BR-P10, BR-P11, BR-P17, BR-P21)
- Given phiên `open` tạo với `x-request-id: R`, `API_CALLBACK_URL` trỏ tới api giả, khoá K
- When `POST /pay/{id}/complete` với `{"status":"succeeded"}`
- Then trả ngay 200 khớp `CompletedSession`; `flashmart_payment_sessions_completed_total{status="succeeded"}` +1 (D3); sau `PAYMENT_CALLBACK_DELAY_MS` api giả nhận đúng một request có body khớp `PaymentCallback` (cùng `provider_txn_id`, `amount_vnd`, `completed_at` như phản hồi), `X-Timestamp` lệch giờ hệ thống không quá 5 giây, `X-Signature` bằng HMAC tính lại theo BR-P21 với K, `X-Callback-Attempt: 1`, `x-request-id: R`; log `payment.callback.delivered`

**AC-S1-05-07** Không hoàn tất hai lần, không hoàn tất khi hết hạn (BR-P06)
- Given một phiên đã hoàn tất và một phiên đã hết hạn
- When gọi `POST /pay/{id}/complete` cho từng phiên
- Then trả 409 `session_already_completed` và 410 `session_expired`; api giả không nhận thêm callback nào

**AC-S1-05-08** Retry khi api lỗi (BR-P13, BR-P14)
- Given api giả trả 500, rồi 500, rồi 200; `PAYMENT_CALLBACK_BACKOFF_BASE_MS=200`
- When hoàn tất một phiên
- Then api giả nhận đúng 3 request, khoảng cách khoảng 200 ms và 400 ms (sai số 150 ms); cả 3 có cùng body từng byte, `X-Callback-Attempt` lần lượt 1, 2, 3, chữ ký mỗi lần đều đúng với `X-Timestamp` của lần đó; log 2 dòng `payment.callback.attempt_failed` (`reason=http_500`) và 1 dòng `payment.callback.delivered`

**AC-S1-05-09** Bỏ cuộc sau số lần tối đa (BR-P14)
- Given api giả luôn trả 503 (một lần thử khác: không trả lời quá timeout); `PAYMENT_CALLBACK_MAX_ATTEMPTS=3`
- When hoàn tất một phiên
- Then api giả nhận đúng 3 request rồi không nhận thêm; log `payment.callback.gave_up` có `attempts=3`

**AC-S1-05-10** Callback sai chữ ký bị từ chối (BR-P23, BR-P24; kiểm chứng trên endpoint của api)
- Given api chạy với khoá K, có đơn O `pending_payment`
- When gửi tới `POST /api/payments/callback` lần lượt: chữ ký tạo bằng khoá khác; body bị sửa 1 byte sau khi ký; thiếu `X-Signature`; chữ ký chỉ trên body (giá trị ở bảng mục 4.2)
- Then mỗi lần trả 401 với body `{"error":"invalid_signature"}`; `flashmart_payment_callbacks_total{result="invalid_signature"}` tăng đúng 4; bảng `payments` không có dòng mới; O vẫn `pending_payment`; mỗi lần có log `payment.callback.invalid_signature` với `reason` tương ứng và không chứa giá trị chữ ký

**AC-S1-05-11** Chống replay bằng `X-Timestamp` (BR-P20, BR-P23)
- Given api chạy với khoá K
- When gửi callback ký đúng với `X-Timestamp = now − 301`; rồi một callback khác ký đúng với `X-Timestamp = now − 290`
- Then lần đầu 401, log `reason=timestamp_out_of_window`; lần sau qua bước chữ ký và được xử lý bình thường

**AC-S1-05-12** Ví dụ kiểm tra chéo (mục 4.2)
- Given khoá, timestamp và body ở bảng mục 4.2
- When hàm ký của payment-mock và hàm kiểm tra của api chạy trên các giá trị đó
- Then hàm ký ra đúng giá trị ở dòng "`X-Signature` đúng" của bảng; hàm kiểm tra chấp nhận giá trị đó và từ chối giá trị ở dòng "HMAC chỉ trên body"

**AC-S1-05-13** Endpoint chaos có token (mục 3.6)
- Given `CHAOS_ENABLED=true`, `CHAOS_TOKEN` dài 32 ký tự
- When `PUT /internal/chaos` trên cổng 9404 không có token, với token sai, với `{"payment_error_rate": 1.5}`, với `{"payment_error_rate": 0.5, "unknown_fault": 1}`
- Then lần lượt 401, 401, 400 `invalid_faults`, 400 `invalid_faults`; `GET` sau đó cho thấy mọi công tắc vẫn là 0. Với `CHAOS_ENABLED=false`, mọi method trên `/internal/chaos` trả 404

**AC-S1-05-14** Chaos trễ và lỗi khi tạo phiên (BR-P51, BR-P52; GD-2)
- Given chaos bật
- When `PUT /internal/chaos` `{"payment_latency_ms": 2000, "payment_error_rate": 1}` rồi gọi `POST /sessions`
- Then phản hồi tới sau ít nhất 2 giây với 503 `provider_unavailable`, không có phiên mới; `flashmart_chaos_fault_enabled{fault="payment_latency_ms"} 1` và `{fault="payment_error_rate"} 1`; có 2 dòng `chaos.toggled`. Sau `DELETE /internal/chaos`, `POST /sessions` trả 201 ngay và cả hai gauge về 0

**AC-S1-05-15** Chaos lỗi khi gửi callback (BR-P52)
- Given `payment_error_rate=1`, `PAYMENT_CALLBACK_MAX_ATTEMPTS=3`, backoff ngắn
- When hoàn tất một phiên
- Then api giả không nhận request nào; có 3 dòng `payment.callback.attempt_failed` với `reason=chaos_error`, rồi `payment.callback.gave_up`

**AC-S1-05-16** Chaos callback trùng và bỏ callback (BR-P53, BR-P54)
- Given `payment_duplicate_rate=1`
- When hoàn tất phiên A; rồi đặt `{"payment_duplicate_rate": 0, "payment_drop_rate": 1}` và hoàn tất phiên B
- Then api giả nhận đúng 2 request cho A với cùng body và `provider_txn_id`, `X-Callback-Attempt` 1 và 2, dòng log thứ hai có `chaos_duplicate=true`; không nhận request nào cho B trong `PAYMENT_CALLBACK_DELAY_MS` + 10 giây, phản hồi hoàn tất của B vẫn 200 và có log `payment.callback.dropped`; `flashmart_payment_sessions_completed_total{status="succeeded"}` vẫn tăng 1 cho B (D3: phiên bị bỏ callback vẫn nằm trong mẫu số của SLI)

### 8.2 S1-06: api nhận callback

Mọi callback trong mục này được ký đúng, trừ khi ghi khác.

**AC-S1-06-01** Thanh toán thành công (BR-P31, BR-P33, BR-P37, BR-P38)
- Given đơn O `pending_payment`, `total_vnd=1990000`
- When nhận callback `succeeded`, `amount_vnd=1990000`, `provider_txn_id=T`
- Then trả 200 `{"result":"processed"}`; O thành `paid`, có `paid_at`; bảng `payments` có đúng một dòng T; `flashmart_payment_callbacks_total{result="processed"}` +1, `flashmart_orders_paid_total` +1, `flashmart_revenue_vnd_total` +1990000; có job `order-paid` với `jobId=O`; log `order.paid`

**AC-S1-06-02** Cùng callback gửi 2 lần chỉ xử lý 1 lần (BR-P31, BR-P25)
- Given AC-S1-06-01 đã xong
- When nhận lại đúng callback đó (cùng body, `X-Timestamp` và chữ ký mới)
- Then trả 200 `{"result":"duplicate"}`; bảng `payments` vẫn một dòng T; O vẫn `paid`, `paid_at` không đổi; `flashmart_payment_callbacks_total{result="duplicate"}` +1; `flashmart_orders_paid_total` và `flashmart_revenue_vnd_total` không tăng thêm; vẫn chỉ một job `order-paid`; log `payment.callback.duplicate`

**AC-S1-06-03** Bản trùng tới cùng lúc (mục 5.3)
- Given đơn O `pending_payment`
- When gửi song song 10 bản của cùng một callback `succeeded`
- Then đúng 1 phản hồi `processed` và 9 phản hồi `duplicate`; một dòng `payments`; `processed` +1, `duplicate` +9; `flashmart_orders_paid_total` +1

**AC-S1-06-04** Thanh toán thất bại trả tồn kho (BR-P34)
- Given đơn O `pending_payment` giữ 2 cái của sản phẩm P (`available` đã bị trừ 2)
- When nhận callback `failed`
- Then trả 200 `processed`; O thành `payment_failed`, `close_reason=payment_failed`, có `closed_at`; `available` của P tăng lại 2; `flashmart_orders_closed_total{reason="payment_failed"}` +1; không có job `order-paid`; không quan sát `flashmart_payment_confirmation_seconds`

**AC-S1-06-05** Số tiền không khớp (BR-P32)
- Given đơn O `pending_payment`, `total_vnd=1990000`
- When nhận callback `succeeded` với `amount_vnd=1000`
- Then trả 200 `processed`; có dòng `payments`; O vẫn `pending_payment`; không có job `order-paid`; log `payment.callback.amount_mismatch` mức `error` có `expected_vnd=1990000`, `received_vnd=1000`

**AC-S1-06-06** Callback tới sau khi đơn đã hết hạn (BR-P35)
- Given đơn O đã `expired` và tồn kho đã được trả
- When nhận callback `succeeded` cho O
- Then trả 200 `processed`; có dòng `payments`; O vẫn `expired`; `available` không đổi; `flashmart_orders_paid_total` không tăng; không quan sát histogram xác nhận; log `payment.callback.order_not_pending` có `order_status=expired`, `payment_status=succeeded`

**AC-S1-06-07** Hết hạn và callback cùng lúc (mục 5.3)
- Given 50 đơn `pending_payment`, mỗi đơn giữ 1 cái của P
- When với mỗi đơn, chạy đồng thời job `order-expiry` và callback `succeeded`
- Then mỗi đơn ở đúng một trong hai trạng thái `paid` hoặc `expired`; `available` của P tăng đúng bằng số đơn `expired`; số đơn `paid` bằng mức tăng của `flashmart_orders_paid_total`

**AC-S1-06-08** Body sai hoặc đơn không tồn tại (BR-P30)
- Given api chạy
- When nhận callback ký đúng nhưng `status="paid"`; rồi callback ký đúng với `order_id` không tồn tại
- Then trả 400 rồi 404; không có dòng `payments`; không tăng `flashmart_payment_callbacks_total`; log `payment.callback.rejected` với `reason` tương ứng

**AC-S1-06-09** Đo thời gian xác nhận (BR-P40, BR-P41)
- Given callback `succeeded` có `completed_at` sớm hơn thời điểm api xử lý 3 giây
- When api chuyển đơn sang `paid`
- Then `flashmart_payment_confirmation_seconds_count` +1, quan sát rơi vào bucket `le="5"` nhưng không vào `le="2"`; log `order.paid` có `confirmation_ms` khoảng 3000

**AC-S1-06-10** Lỗi database (BR-P36)
- Given PostgreSQL tạm không truy cập được
- When nhận callback hợp lệ
- Then trả 500, không có metric callback nào tăng; khi PostgreSQL trở lại, lần retry của payment-mock trả 200 `processed`

### 8.3 S1-07: worker

**AC-S1-07-01** Đơn không thanh toán tự huỷ sau 15 phút và trả lại tồn kho (BR-P70, BR-P72, BR-P73)
- Given worker chạy, hàng đợi không dồn; đơn O tạo qua `POST /api/orders` lúc T, giữ 2 cái của P; không thanh toán
- When tới `expires_at = T + 15 phút`
- Then trong vòng 5 giây sau `expires_at`, O là `expired`, `close_reason=expired`, có `closed_at`; `available` của P tăng lại 2; `flashmart_orders_closed_total{reason="expired"}` +1; log `order.expired` có `units_released=2`. Kiểm chứng tay đúng 15 phút một lần trong S1-12; test tự động dùng `expires_at` gần

**AC-S1-07-02** Đơn đã thanh toán không bị huỷ (BR-P73)
- Given đơn O đã `paid` trước `expires_at`
- When job `order-expiry` của O chạy
- Then O vẫn `paid`, tồn kho không đổi, `job.completed` có `result=not_pending`

**AC-S1-07-03** Chạy lại job không trả tồn kho hai lần (BR-P74)
- Given job `order-expiry` của O vừa chạy xong và O đã `expired`
- When chạy lại xử lý của job cho O
- Then `available` không tăng thêm, `result=not_pending`

**AC-S1-07-04** Đối soát khi khởi động (BR-P71)
- Given 3 đơn `pending_payment` (một đơn đã quá `expires_at`) và queue `order-expiry` đã bị xoá sạch trong Redis
- When khởi động worker
- Then có lại 3 job với `jobId` là mã đơn; đơn đã quá hạn thành `expired` ngay; log `order.expiry.reconciled` có `pending_orders=3`; khởi động lại lần nữa không tạo thêm job

**AC-S1-07-05** Email xác nhận (BR-P76 → BR-P80)
- Given Mailpit chạy, đơn O vừa thành `paid`
- When job `order-paid` và `email` chạy
- Then trong 10 giây Mailpit có đúng một thư tới `EMAIL_TO` với tiêu đề chứa O và `Message-ID: <order-confirmation-O@flashmart.test>`; log `email.sent` không có địa chỉ, tiêu đề hay nội dung thư; chạy lại job `order-paid` của O không tạo thư thứ hai

**AC-S1-07-06** Email khi Mailpit lỗi (BR-P81)
- Given Mailpit dừng, email có backoff ngắn
- When job `email` chạy
- Then các lần lỗi ghi `email.failed` với `will_retry=true` và `error_code=ECONNREFUSED`; nếu Mailpit chạy lại trước khi hết 8 lượt thì thư được gửi; nếu không, lần thứ 8 ghi `email.failed` mức `error` với `will_retry=false` và `flashmart_queue_job_duration_seconds_count{queue="email", status="failed"}` +1

**AC-S1-07-07** Xoá cache đúng thứ tự (BR-P84, BR-P85, BR-P86)
- Given web giả cho endpoint revalidate, `CDN_INVALIDATION_MODE=log`
- When job `cdn-invalidation` của P chạy khi web giả trả 200; rồi một job khác khi web giả trả 500
- Then lần đầu web giả nhận `{"tags":["product:P"]}` với đúng token, sau đó có log `cdn.invalidation.succeeded` có `mode=log` và `paths_count=4`; lần sau không có bước CloudFront, log `cdn.invalidation.failed` có `step=nextjs_revalidate`, `error_code=http_500`, `will_retry=true`

**AC-S1-07-08** CloudFront từ chối quyền (BR-P85, BR-P86; GD-4)
- Given `CDN_INVALIDATION_MODE=cloudfront` với client CloudFront giả ném lỗi `AccessDenied`, web giả trả 200
- When job `cdn-invalidation` chạy hết 5 lượt
- Then mỗi lượt ghi `cdn.invalidation.failed` với `step=cloudfront`, `error_code=AccessDenied`; mọi lượt dùng cùng `CallerReference`; lượt cuối `will_retry=false` và job ở trạng thái `failed`

**AC-S1-07-09** Metric nghiệp vụ (BR-P88, BR-P89)
- Given worker chạy ít nhất 30 giây; P có `initial=100`, các đơn `pending_payment` và `paid` của P cộng lại 103 cái (chèn thẳng vào database để giả lập bán vượt); có một đơn `pending_payment` tạo 21 phút trước
- When đọc `/metrics` của worker ở cổng 9403
- Then `flashmart_inventory_available_units{sku="<sku của P>"}` bằng `inventory.available`; `flashmart_inventory_oversold_units{sku="<sku của P>"} 3`; sản phẩm không bán vượt có giá trị 0; `flashmart_orders_pending_stuck 1`

**AC-S1-07-10** Metric hàng đợi (BR-P65, mục 6.7)
- Given một job `order-expiry` delay 10 phút và 3 job `email` đang chờ trong khi worker tạm dừng xử lý queue `email`
- When đọc `/metrics` sau 60 giây
- Then `flashmart_queue_jobs{queue="order-expiry", state="delayed"} 1`; `flashmart_queue_jobs{queue="email", state="waiting"} 3`; `flashmart_queue_oldest_waiting_seconds{queue="email"}` khoảng 60; `flashmart_queue_oldest_waiting_seconds{queue="order-expiry"} 0`

**AC-S1-07-11** Trạng thái của histogram job (BR-P65)
- Given một job lỗi lần đầu rồi thành công, và một job lỗi tới hết lượt
- When cả hai chạy xong
- Then `flashmart_queue_job_duration_seconds_count` của queue đó tăng 1 ở `status="retried"` và 1 ở `status="completed"` cho job đầu; tăng ở `status="retried"` (số lượt trừ 1) và 1 ở `status="failed"` cho job sau

### 8.4 Truy vết về plan

| Acceptance criteria ở plan.md mục 5 | Tiêu chí ở đây |
|---|---|
| S1-05: "Callback sai chữ ký bị từ chối" | AC-S1-05-10 (chính), AC-S1-05-11, AC-S1-05-12; phần còn lại của việc S1-05 ("tạo phiên, trang thanh toán, callback có chữ ký HMAC, endpoint chaos"): AC-S1-05-01 → 09, 13 → 16 |
| S1-06: "Gửi cùng callback 2 lần chỉ xử lý 1 lần, metric duplicate tăng" | AC-S1-06-02 (chính), AC-S1-06-03; quy tắc chuyển trạng thái: AC-S1-06-01, 04 → 10 |
| S1-07: "Đơn không thanh toán tự huỷ sau 15 phút và trả lại tồn kho" | AC-S1-07-01 (chính), AC-S1-07-02 → 04; phần còn lại của việc S1-07 ("email xác nhận, xoá cache CDN, ở local chỉ ghi log, job tính metric nghiệp vụ"): AC-S1-07-05 → 11 |
| Plan mục 7, SLO "Xác nhận thanh toán" | AC-S1-06-09 (tử số); AC-S1-05-06, AC-S1-05-16 (mẫu số, D3) |
| Plan mục 8.2, GD-2 và GD-4 | AC-S1-05-14, AC-S1-07-08 |

## 9. Giả định

| Mã | Giả định | Lý do |
|---|---|---|
| A-01 | payment-mock chạy một instance, lưu phiên và callback đang chờ trong bộ nhớ. Khởi động lại thì mất; đơn liên quan hết hạn sau 15 phút | Plan không cho payment-mock database; đơn giản nhất cho một cổng giả lập |
| A-02 | `POST /sessions` không có xác thực, chỉ đi được trong mạng nội bộ nhờ Caddy chỉ chuyển `/pay/*` | Plan không nhắc khoá API cho cổng giả lập |
| A-03 | Phiên hết hạn cùng lúc với đơn (`expires_at` do api truyền) | Giảm callback tới sau khi đơn hết hạn và giới hạn bộ nhớ |
| A-04 | Mỗi đơn có tối đa một phiên; thanh toán thất bại là kết thúc, người mua đặt đơn mới | Architecture.md mục 4 chỉ cho `pending_payment → payment_failed`, không có đường quay lại |
| A-05 | Retry mọi kết quả khác 2xx, 8 lần, 2 → 120 giây, không jitter | Giống cách cổng thanh toán thật retry webhook; không jitter để test xác định được, chỉ có một bên gửi nên không lo dồn retry |
| A-06 | Cửa sổ `X-Timestamp` 300 giây, nhận cả hai chiều | Theo khuyến nghị của TL; các container chung đồng hồ của một máy |
| A-07 | Một khoá HMAC dùng nguyên dạng chuỗi, không xoay vòng khoá ở bản 1 | Đơn giản; xoay khoá cần hỗ trợ hai khoá cùng lúc |
| A-08 | Số tiền không khớp và callback tới muộn: ghi `payments`, trả 200, ghi log, không hoàn tiền tự động | Không có tiền thật (plan mục 1.4); retry không đổi được kết quả |
| A-09 | Mốc bắt đầu của `flashmart_payment_confirmation_seconds` là `completed_at` lúc cổng ghi nhận thành công, không phải lúc gửi callback | Chỉ như vậy SLO 2 phút mới phản ánh độ trễ người mua chịu, gồm cả retry |
| A-10 | Giữ ba giá trị `result` của architecture.md; `processed` là lần đầu ghi vào `payments` | Không tự thêm vào hợp đồng metric |
| A-11 | Đơn `payment_failed` được trả tồn kho trong cùng transaction | Nếu không, tồn kho bị giữ mãi vì job hết hạn bỏ qua đơn không còn `pending_payment` |
| A-12 | Email xác nhận gửi tới địa chỉ cố định `EMAIL_TO` | Mô hình dữ liệu không có email khách hàng |
| A-13 | Email gửi theo kiểu at-least-once, có thể trùng, nhận ra nhờ `Message-ID` | SMTP không có idempotency |
| A-14 | Tạo job sau commit là best-effort, không dùng outbox | Đơn giản cho bản 1; Redis lỗi đã có alert `RedisDown` |
| A-15 | Job `order-expiry` chỉ xét trạng thái, tin vào delay | Theo architecture.md mục 5.4; thêm điều kiện thời gian có thể làm đơn kẹt nếu job chạy sớm vài mili giây |
| A-16 | Worker đối soát job hết hạn lúc khởi động | Rẻ, chữa được trường hợp Redis mất dữ liệu ở local; không thay cho alert |
| A-17 | Hết hạn và thanh toán thất bại không xoá cache CDN | Architecture.md mục 6 chấp nhận tồn kho hiển thị cũ tới 10 phút |
| A-18 | `cdn-invalidation` retry mọi lỗi, kể cả `AccessDenied` | Đơn giản; nếu quyền được trả lại trong lúc retry thì tự khỏi |
| A-19 | Một instance worker | Gauge nghiệp vụ do instance chạy job đặt; nhiều instance sẽ có series cũ |
| A-20 | Gauge hàng đợi tính lúc scrape | Vẫn đúng khi job bị dồn |
| A-21 | "Kẹt quá 20 phút" tính từ `created_at` | Theo câu chữ của plan mục 6 |
| A-22 | Chaos `payment_duplicate_rate` gửi đúng một bản trùng ngay sau lần gửi thành công | Đủ để thấy `PaymentCallbackDuplicates` |
| A-23 | `POST /api/payments/callback` vẫn mở qua Caddy và CloudFront, bảo vệ bằng chữ ký | Giống webhook thật; cần cho alert `PaymentSignatureInvalidSpike` |

## 10. Câu hỏi mở

TL đã trả lời mọi câu hỏi ngày 21/12/2026 (cột cuối). Quy tắc chỉ đổi ở chỗ quyết định đòi hỏi; các chỗ đã đổi ghi trong cột đó.

| Mã | Hỏi | Cho | Đề xuất của BA-2 | Quyết định của TL |
|---|---|---|---|---|
| Q-01 | Người mua đã trả tiền nhưng callback tới sau khi đơn hết hạn: chỉ ghi log, hay mở lại đơn nếu còn hàng, hay đánh dấu chờ hoàn tiền? | PO | Bản 1 chỉ ghi log (A-08); thêm một panel đếm `payment.callback.order_not_pending` trên dashboard Business | D2: chỉ ghi nhận vào `payments` và ghi log (A-08), như đề xuất. Không đổi quy tắc (BR-P35) |
| Q-02 | Có thêm giá trị `result="rejected"` hoặc `"late"` cho `flashmart_payment_callbacks_total`, hoặc một counter phía payment-mock đếm thanh toán thành công, để SLI "Xác nhận thanh toán" đếm được callback bị mất và tới muộn không? | TL | Thêm counter `flashmart_payment_sessions_completed_total{status}` ở payment-mock, làm mẫu số của SLI | D3: thêm `flashmart_payment_sessions_completed_total{status}` ở payment-mock, làm mẫu số của SLI. Đã sửa mục 3.7 (metric mới), mục 5.4 (công thức SLI, đoạn "Giới hạn"), AC-S1-05-06 và AC-S1-05-16 |
| Q-03 | Chấp nhận payment-mock là nguồn của `flashmart_http_client_request_duration_seconds{target="api", operation="payment_callback"}` và cập nhật architecture.md mục 7.2? | TL | Có; không cần code mới vì telemetry đã có `instrumentedFetch` | D4: đồng ý, đã đúng nhờ `instrumentedFetch`. Không đổi quy tắc; architecture.md mục 7.2 do TL sửa (I-02) |
| Q-04 | Khi tạo flash sale, api có tạo job `cdn-invalidation` hẹn giờ lúc `starts_at` và `ends_at` không? Nếu không, trang sản phẩm có thể hiện giá cũ tới khoảng 10 phút sau khi sale bắt đầu hoặc kết thúc | TL, BA-1 | Có, dùng `reason=flash_sale` và delay tới đúng mốc | D5: tạo flash sale thì tạo hai job `cdn-invalidation` `reason=flash_sale`, hẹn tới `starts_at` và `ends_at`. Đã sửa mục 6.1 (dòng `cdn-invalidation`), mục 6.5 (`reason`, `requested_at`), BR-P83, I-15. Sau S1-09, D35 thêm một job `reason=flash_sale` chạy ngay lúc tạo sale (cùng các chỗ trên) |
| Q-05 | Ngôn ngữ của trang thanh toán và email (tiếng Việt hay tiếng Anh cho portfolio)? | PO | Tiếng Việt, giống tiền VND; chữ có thể đổi mà không đổi hợp đồng | D6: tiếng Việt. Không đổi quy tắc (mục 3.4, BR-P78 đã dùng tiếng Việt) |
| Q-06 | Giữ đối soát job hết hạn lúc khởi động (A-16), hay chỉ dựa vào alert và runbook? | TL | Giữ | D7: giữ (A-16, BR-P71). Không đổi quy tắc |
| Q-07 | Các con số retry (callback 8 lần trong khoảng 4–5 phút; job ở mục 6.1) có ổn không? | TL | Giữ cho bản 1, chỉnh sau GD-2 | D8: giữ các con số của đặc tả cho bản 1. Không đổi quy tắc |

D1 (không ứng với câu hỏi nào ở trên): code theo cách ký của đặc tả: chuỗi được ký là byte ASCII của `X-Timestamp` + `.` + byte nguyên văn của body, `X-Signature: sha256=<hex thường của HMAC-SHA256>`, api từ chối khi `|now − X-Timestamp| > 300` giây (BR-P20 → BR-P23). Không đổi quy tắc. Code đã theo D1 từ S1-05, S1-06: payment-mock ký bằng `signCallback` (`apps/payment-mock/src/callbacks.ts`), api kiểm bằng `verifyCallbackSignature` (`apps/api/src/payments.ts`), trường thời gian là `completed_at`; unit test của cả hai service dùng đúng ví dụ ở mục 4.2. architecture.md mục 5.3 đã sửa theo D1 (I-01).

## 11. Vấn đề phát hiện

| Mã | Ở đâu | Vấn đề | Đề xuất |
|---|---|---|---|
| I-01 | architecture.md mục 5.3 | Ghi "`X-Signature` là HMAC-SHA256 của body". Đặc tả này ký `X-Timestamp + "." + body` để chống replay (BR-P20, BR-P21) | Đã xong: TL chọn cách ký của đặc tả (D1, mục 10), code theo D1; architecture.md mục 5.3 đã sửa ngày 21/12/2026 |
| I-02 | architecture.md mục 7.2 | (a) `flashmart_http_client_request_duration_seconds` chỉ ghi nguồn web, api; payment-mock cũng cần cho callback (Q-03). (b) `flashmart_payment_callbacks_total` không có giá trị cho callback hợp lệ chữ ký nhưng bị từ chối hoặc tới muộn. (c) SLI "Xác nhận thanh toán" không thấy callback không bao giờ tới (mục 5.4, Q-02) | Đã quyết: D4 cho (a); D3 cho (b), (c): không thêm giá trị `result`, mẫu số của SLI là metric mới ở mục 3.7, nên callback mất hay tới muộn làm SLI giảm. Đã thêm payment-mock là nguồn và `flashmart_payment_sessions_completed_total` vào architecture.md mục 7.2 (D34, 21/12/2026) |
| I-03 | architecture.md mục 4, 5.3 | Không nói đơn `payment_failed` có trả tồn kho không | Đã quyết (D9): đơn `payment_failed` được trả tồn kho trong cùng transaction với việc chuyển trạng thái (BR-P34, A-11); code đã làm (`apps/api/src/payments.ts`, `Payments.handle`). architecture.md mục 5.3 đã ghi (21/12/2026) |
| I-04 | architecture.md mục 4 | Không có email khách hàng, nên email xác nhận không có người nhận thật | Địa chỉ cố định `EMAIL_TO` (BR-P79, Q-05) |
| I-05 | S1-08 (BA-1), alert `InventoryOversold` | Nếu admin đổi tồn kho mà chỉ sửa `available`, công thức "đã bán − `initial`" sẽ báo bán vượt sai hoặc bỏ sót | Đặc tả admin cần ghi: đổi tồn kho thì cộng hoặc trừ cùng một lượng cho cả `initial` và `available` |
| I-06 | architecture.md mục 5.5, 7.1; S1-09 | Theo tài liệu Next.js, `revalidateTag` chỉ gọi được trong Server Function hoặc Route Handler. Server ở cổng 9401 khởi động trong `instrumentation.ts` không phải Route Handler | DEV-5 kiểm chứng sớm. Nếu không gọi được: 9401 kiểm tra token rồi chuyển tiếp tới một Route Handler nội bộ trên cổng app, và Caddy trả 404 cho path đó |
| I-07 | S5-05, architecture.md mục 9.2 | Bắt buộc IMDSv2: phản hồi `PUT` lấy token mặc định có hop limit 1, nên container trong mạng bridge của Docker có thể không lấy được credential của IAM role ([AWS](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-metadata-v2-how-it-works.html)). Khi đó `CreateInvalidation` lỗi ngay cả khi chưa gỡ quyền, làm sai GD-4 | Đặt `http_put_response_hop_limit = 2` trong Terraform và kiểm tra từ container worker |
| I-08 | architecture.md mục 9.5, `.env.example` | Thiếu secret mới `REVALIDATE_TOKEN` (`/flashmart/staging/revalidate_token`) và các biến mới: `API_CALLBACK_URL`, `PAYMENT_CALLBACK_*`, `SMTP_HOST`, `SMTP_PORT`, `EMAIL_TO`, `EMAIL_FROM`, `WEB_REVALIDATE_URL`, `CDN_INVALIDATION_MODE`, `CLOUDFRONT_DISTRIBUTION_ID` | DEV-4, DEV-5 thêm khi code; TL cập nhật architecture.md |
| I-09 | team.md mục 1 | Ghi BA-2 phụ trách "sự kiện audit", trong khi phân công lần này giao audit log admin (S1-14) cho BA-1 | TL sửa team.md cho khớp |
| I-10 | plan.md mục 9 | Free tier CloudFront là 1.000 path invalidation mỗi tháng; mỗi lần đổi giá tốn 4 path, tức khoảng 250 lần đổi giá mỗi tháng | Không chạy k6 hay script đổi giá liên tục trên staging |
| I-11 | plan.md mục 6, `OrdersStuckPendingPayment` | Đơn tự hết hạn ở phút 15, nên đơn chờ quá 20 phút nghĩa là cơ chế hết hạn đã hỏng (worker dừng, job `failed`, job bị mất) | Runbook (S4-07) gồm: xem queue `order-expiry`, `retry()` job `failed`, khởi động lại worker để đối soát |
| I-12 | S1-10 (DEV-5) | Caddy phải dùng `handle /pay/*`, không dùng `handle_path`; nếu cắt tiền tố thì `/pay/sessions` từ Internet sẽ thành `POST /sessions` | Thêm test `curl` trong S1-10 |
| I-13 | S1-04 (BA-1), GD-2 | Đơn đã commit trước khi gọi tạo phiên. Tạo phiên lỗi hoặc timeout thì đơn giữ tồn kho tới khi hết hạn | Đã quyết (D10): giữ hành vi hiện tại. `POST /api/orders` trả 502 `payment_provider_error` (payment-mock trả lỗi, không kết nối được hoặc trả phiên sai dạng) hoặc 504 `payment_provider_timeout` (quá `PAYMENT_TIMEOUT_MS`), body có `order_id`; đơn vẫn `pending_payment`, giữ tồn kho tới khi job `order-expiry` huỷ nó (`apps/api/src/orders.ts`, `Orders.place`; api-openapi.yaml) |
| I-14 | S1-04 (BA-1) | Hợp đồng tạo job `order-expiry` (`jobId = order_id`, delay, payload ở mục 6.2) và job `cdn-invalidation` (mục 6.5) thuộc luồng của BA-1 | BA-1 tham chiếu mục 6.2 và 6.5 |
| I-15 | architecture.md mục 5.5, S1-08 | Chỉ đổi giá mới xoá cache; lúc flash sale bắt đầu hay kết thúc thì giá đổi mà không có invalidation | Đã quyết (D5): hai job `cdn-invalidation` hẹn giờ (BR-P83, S1-08 BR-A43). Thêm D35: một job chạy ngay lúc tạo sale, để trang đang cache hiện ngay sale sắp tới. architecture.md mục 5.5 đã ghi cả ba job (21/12/2026) |
