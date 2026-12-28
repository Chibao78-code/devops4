# FlashMart: Thiết kế kiến trúc

> Tài liệu làm việc nội bộ. Kế hoạch triển khai: [plan.md](plan.md)
> Cập nhật: 21/12/2026, phiên bản 1.1 (đồng bộ với code Sprint 1: mục 5.3, 5.5, 6, 7.2, 7.4, 9.1, 9.4, 10.2, 13)

## 1. Bối cảnh

FlashMart là shop bán hàng có flash sale, được xây dựng để làm đối tượng cho observability stack. App cố ý có các điểm yếu thường gặp ở hệ thống thương mại điện tử: tranh chấp tồn kho, phụ thuộc cổng thanh toán, cache CDN, hàng đợi. Mỗi điểm yếu có công tắc để bật khi diễn tập.

Nguyên tắc thiết kế:
- Tính năng tối thiểu; đầu tư vào khả năng vận hành: đo được, log được, bật tắt lỗi được.
- Mọi cấu hình (hạ tầng, dashboard, alert) nằm trong Git.
- Không có cổng quản trị nào mở ra Internet.

## 2. Tổng quan

### 2.1 Local

```
Trình duyệt / k6
   │
   ▼
caddy :8080
   ├── /api/*   → api :4000
   ├── /pay/*   → payment-mock :4002
   └── còn lại  → web :3000 ──(SSR)──→ api

api, worker      → PostgreSQL :5432, Redis :6379
worker           → Mailpit :1025 (email)
payment-mock     ──(callback)──→ api

Observability
   Prometheus :9090  ← scrape app và exporter
   Alloy             → Loki :3100
   Grafana :3001
   Alertmanager :9093 → Telegram
```

### 2.2 AWS (ap-southeast-1)

```
Người dùng / k6
   │ HTTPS
   ▼
CloudFront (dxxxx.cloudfront.net)
   │ HTTP :80 + header X-Origin-Verify (SG chỉ nhận IP của CloudFront)
   ▼
[EC2 staging (t4g.medium)]                   [EC2 monitoring (t4g.medium)]
  caddy → web, api, payment-mock               Prometheus ── scrape ──→ app và exporter trên staging
  worker, PostgreSQL, Redis, Mailpit           Alertmanager ──→ Telegram
  node_exporter, cAdvisor                      Grafana, Loki ←── log ── Alloy (staging)
  postgres_exporter, redis_exporter, Alloy     blackbox_exporter, freshness-exporter ──→ CloudFront
```

- Hai máy nằm trong VPC `10.40.0.0/16`, một public subnet.
- Quản trị qua SSM Session Manager, không mở cổng SSH. Grafana và Prometheus xem qua port forwarding về máy bạn.
- Watchdog: Alertmanager → healthchecks.io → Telegram, để biết khi chính máy monitoring bị chết.

## 3. Thành phần

### 3.1 Ứng dụng

| Thành phần | Công nghệ | Trách nhiệm |
|---|---|---|
| `web` | Next.js (App Router), TypeScript | Trang chủ, trang sản phẩm, checkout, trạng thái đơn, admin tối thiểu. SSR gọi api qua mạng nội bộ |
| `api` | Express 5, TypeScript, zod, Drizzle ORM với driver `pg` | Sản phẩm, đặt hàng, giữ tồn kho, callback thanh toán, admin, rate limit |
| `worker` | BullMQ | Huỷ đơn hết hạn, gửi email, invalidation CDN, tính metric nghiệp vụ |
| `payment-mock` | Express | Giả lập cổng thanh toán: phiên, trang thanh toán, callback có chữ ký HMAC, chaos |
| `freshness-exporter` | Node.js | So nội dung trên CDN với origin, xuất metric độ cũ |
| `packages/telemetry` | Thư viện dùng chung | Logger, metrics, request_id, health, tắt máy an toàn, cấu hình, chaos |

### 3.2 Dữ liệu và hạ tầng

| Thành phần | Vai trò |
|---|---|
| PostgreSQL | Đơn hàng, tồn kho, thanh toán |
| Redis | Cache sản phẩm, rate limit, hàng đợi BullMQ |
| Mailpit | Giả lập nhà cung cấp email (SMTP), có giao diện xem email đã gửi |
| Caddy | Cổng vào: định tuyến theo path, sinh `x-request-id`, kiểm tra header bí mật ở staging, xuất metrics |
| CloudFront | CDN ở staging |

### 3.3 Observability

| Thành phần | Vai trò |
|---|---|
| Prometheus 3.x | Lưu và truy vấn metrics, đánh giá alert rule |
| Alertmanager | Gom nhóm, chặn alert hệ quả, định tuyến tới Telegram |
| Grafana 13.x | Dashboard, Explore |
| Loki 3.x (monolithic) | Lưu log; ở local lưu disk, trên AWS lưu S3 |
| Grafana Alloy | Thu log container |
| Tempo 3.x (monolithic) | Lưu trace nhận qua OTLP HTTP (cổng 4318), Grafana truy vấn bằng TraceQL; chỉ nhận dữ liệu khi service bật tracing (mục 7.8) |
| node_exporter, cAdvisor | Metrics của máy và container. Trên máy staging, node_exporter đọc thêm file metric deploy (textfile collector) cho dashboard DORA (mục 7.2) |
| postgres_exporter, redis_exporter | Metrics của PostgreSQL và Redis |
| blackbox_exporter | Probe HTTP từ bên ngoài |
| freshness-exporter (tự viết, S5-11) | Chạy trên monitoring host, so giá trên CloudFront với origin và xuất độ cũ (mục 3.1, 7.2) |
| k6 synthetic | Chạy hành trình mua hàng mỗi 5 phút từ monitoring host, đẩy kết quả vào Prometheus |
| healthchecks.io | Dead man's switch cho Watchdog và job backup |

Phiên bản cụ thể của mọi thành phần chốt ở Sprint 0 (S0-08).

### 3.4 Cổng ở local

Mọi cổng chỉ bind `127.0.0.1`.

| Thành phần | Cổng | Ghi chú |
|---|---|---|
| Caddy (cổng vào) | 8080 | Mở app tại `http://localhost:8080` |
| Caddy metrics | 9180 | Không mở admin API của Caddy |
| web | 3000 | Metrics ở 9401 |
| api | 4000 | Metrics ở 9402 |
| worker | | Metrics và health ở 9403 |
| payment-mock | 4002 | Metrics ở 9404 |
| freshness-exporter | 9405 | Chạy trên monitoring host; ở local chỉ khi bật profile Compose `freshness` |
| PostgreSQL | 5432 | postgres_exporter ở 9187 |
| Redis | 6379 | redis_exporter ở 9121 |
| Mailpit | 8025 (giao diện), 1025 (SMTP) | |
| Prometheus | 9090 | |
| Alertmanager | 9093 | |
| Grafana | 3001 | Cổng 3000 trong container |
| Loki | 3100 | |
| Tempo | 3200 (API truy vấn), 4318 (OTLP HTTP) | |
| Alloy | 12345 | Giao diện debug |
| blackbox_exporter | 9115 | |
| node_exporter | 9100 | |
| cAdvisor | 8088 | Cổng 8080 trong container; ở staging dùng 8080 |

## 4. Dữ liệu

```
products     (id uuid PK, sku text UNIQUE, name text, price_vnd int, image_path text, updated_at timestamptz)
inventory    (product_id uuid PK → products, initial int, available int, updated_at timestamptz)
flash_sales  (id uuid PK, product_id uuid → products, sale_price_vnd int, starts_at, ends_at, per_order_limit int)
orders       (id uuid PK, status order_status, total_vnd int, customer_ref text, request_id text,
              created_at, expires_at, paid_at, closed_at, close_reason text)
order_items  (order_id uuid → orders, product_id uuid → products, quantity int, unit_price_vnd int)
payments     (id uuid PK, order_id uuid → orders, provider_txn_id text UNIQUE, status text,
              amount_vnd int, received_at timestamptz, raw jsonb)
admin_users  (id uuid PK, username text UNIQUE, password_hash text)
```

- `order_status` gồm `pending_payment`, `paid`, `expired`, `payment_failed`. Chỉ có các chuyển trạng thái `pending_payment` → `paid`, `expired` hoặc `payment_failed`.
- Mọi câu `UPDATE` trạng thái đều kèm điều kiện trạng thái hiện tại, để hai tiến trình không ghi đè nhau.
- Bản 1 cố ý chưa có `CHECK (available >= 0)` để GD-3 tái hiện được lỗi bán vượt. Ràng buộc này là action item sau GD-3.
- `customer_ref` là chuỗi giả do k6 sinh, không có email hay số điện thoại thật.

## 5. Luồng nghiệp vụ

### 5.1 Xem sản phẩm

1. Trình duyệt → CloudFront → Caddy → web (SSR).
2. web gọi `GET /api/public/products/:id` tới api qua mạng nội bộ, kèm `x-request-id`.
3. api đọc Redis `product:{id}`. Nếu không có thì đọc PostgreSQL rồi ghi lại Redis với TTL 60 giây.
4. Phản hồi kèm `Cache-Control` theo bảng ở mục 6.

### 5.2 Đặt hàng

1. `POST /api/orders` → kiểm tra rate limit bằng Redis theo `customer_ref`, kèm một giới hạn rộng hơn theo IP thật của người dùng. Vượt giới hạn thì trả 429.
   - Sau CloudFront và Caddy, địa chỉ kết nối luôn là của proxy. IP thật lấy từ header `CloudFront-Viewer-Address` (staging) hoặc `X-Forwarded-For` do Caddy đặt; api chỉ tin các header này khi request đến từ Caddy.
   - Không giới hạn chỉ theo IP, vì mọi VU của k6 chạy từ cùng một máy sẽ bị chặn hết.
2. Mở transaction. Với mỗi sản phẩm:
   `UPDATE inventory SET available = available - $qty WHERE product_id = $id AND available >= $qty`.
   Không dòng nào được cập nhật nghĩa là hết hàng: trả 409 và rollback.
3. Tạo đơn `pending_payment` với `expires_at = now() + 15 phút`, rồi commit.
4. Tạo delayed job `order-expiry`, chạy đúng lúc `expires_at`.
5. Gọi payment-mock `POST /sessions`, trả `pay_url` cho trình duyệt. Bản 1 cố ý đặt timeout 10 giây; GD-2 sẽ cho thấy vì sao con số này quá dài.
6. Không tạo được session sau khi đơn đã commit (TL quyết định D10, I-13): trả 502 `payment_provider_error` (payment-mock trả lỗi hoặc không kết nối được) hoặc 504 `payment_provider_timeout` (quá 10 giây), body có `order_id`. Đơn không bị huỷ: vẫn `pending_payment` và giữ hàng tới khi job `order-expiry` đóng nó lúc `expires_at`.

### 5.3 Thanh toán

Chi tiết ở [payments-and-jobs.md](specs/payments-and-jobs.md) mục 4 và 5.

1. Người dùng (hoặc k6) thanh toán trên payment-mock.
2. payment-mock gọi thẳng `POST /api/payments/callback` của api (không qua Caddy) và gửi lại tới khi nhận 2xx. Mỗi lần gửi được ký lại:
   - `X-Timestamp`: giờ Unix, tính bằng giây, lúc ký lần gửi đó.
   - `X-Signature: sha256=<hex thường>`: HMAC-SHA256, khoá `PAYMENT_HMAC_SECRET`, của chuỗi gồm `X-Timestamp`, dấu `.` và byte nguyên văn của body.
3. api đọc raw body (lớn hơn 16 KiB thì trả 413), kiểm định dạng hai header, chỉ nhận khi `|giờ hiện tại − X-Timestamp| ≤ 300` giây, rồi so HMAC bằng `timingSafeEqual`; chỉ sau đó mới parse JSON. Thiếu hoặc sai header, timestamp lệch quá 300 giây, sai chữ ký: trả 401 `{"error":"invalid_signature"}` và tăng `flashmart_payment_callbacks_total{result="invalid_signature"}`; lý do chỉ ghi vào log. Timestamp nằm trong phần được ký, nên một callback bị bắt lại chỉ dùng được trong 300 giây.
4. Ghi vào bảng `payments`. Nếu trùng `provider_txn_id` thì trả 200, không xử lý lại, tăng metric `duplicate`.
5. Cập nhật đơn, luôn kèm điều kiện trạng thái `pending_payment`:
   - `succeeded`: đơn sang `paid`; sau commit tạo job `order-paid`.
   - `failed`: đơn sang `payment_failed` và được cộng lại tồn kho trong cùng transaction.
   - Đơn không còn `pending_payment` (đã hết hạn, đã thanh toán): chỉ giữ dòng `payments` và ghi log, không đổi đơn, không đụng tồn kho.
6. worker gửi email xác nhận qua Mailpit.

### 5.4 Hết hạn thanh toán

Đến `expires_at`, worker kiểm tra đơn. Nếu đơn vẫn `pending_payment` thì trong một transaction: chuyển sang `expired` và cộng lại tồn kho.

### 5.5 Đổi giá, tồn kho và flash sale

1. Admin gọi `PATCH /api/admin/products/:id` (giá, tồn kho) hoặc `POST /api/admin/flash-sales`. api ghi PostgreSQL trong một transaction. Sau commit: xoá Redis `product:{id}`, tạo job `cdn-invalidation`, ghi sự kiện audit.
2. Job `cdn-invalidation` của sản phẩm đó:
   - Đổi giá hoặc tồn kho: một job chạy ngay, `reason=product_updated`, `requested_at` là lúc commit.
   - Tạo flash sale: ba job `reason=flash_sale`. Một job chạy ngay (`requested_at` là lúc commit), để trang sản phẩm đang cache hiện ngay dòng "Flash sale … từ …". Hai job hẹn giờ chạy đúng `starts_at` và `ends_at`, lúc giá hiển thị đổi; `requested_at` của chúng là chính mốc đó, nên `lag_ms` trong log đo từ lúc giá đổi.
   - Tạo job lỗi hoặc quá 1 giây không làm hỏng request, vì thay đổi đã commit: api ghi log `job.enqueue_failed`, tăng `flashmart_queue_enqueue_failures_total{queue}` và trả `cdn_invalidation: "enqueue_failed"` để trang admin cảnh báo.
3. worker chạy từng job một và xoá cache theo đúng thứ tự từ trong ra ngoài:
   1. Cache phía server của Next.js: gọi endpoint nội bộ `POST :9401/internal/revalidate` của web với tag `product:{id}`. web gọi `revalidateTag(tag, { expire: 0 })`, ở chế độ không trả nội dung cũ (mục 6).
   2. Chỉ khi bước 1 trả 200: CloudFront `CreateInvalidation` cho `/products/{id}`, `/api/public/products/{id}`, `/`, `/api/public/products` (staging, `CDN_INVALIDATION_MODE=cloudfront`). `CallerReference` là `flashmart-cdn-{product_id}-{requested_at tính bằng epoch ms}`: mỗi thay đổi một giá trị, giữ nguyên qua các lần retry của job, kể cả khi job được tạo lại sau khi Redis mất dữ liệu. Ở local chỉ ghi log danh sách path.
   3. Lỗi ở bước nào thì lần chạy đó lỗi, và BullMQ chạy lại cả hai bước; mỗi job chạy tối đa 5 lần.
4. Khi giá trên CDN khớp origin, freshness-exporter đưa metric độ cũ về 0 (S5-11).

Nếu chỉ xoá CloudFront mà quên Next.js, CloudFront sẽ lấy lại đúng trang cũ từ web. Đây là kiểu sự cố cache kéo dài nhiều giờ rất hay gặp.

## 6. Chiến lược cache

Bảng ghi header mà origin thật sự gửi ở Sprint 1. Trang của web dùng header Next.js 16.5 tự sinh (được chấp nhận ở D26); route của api và payment-mock tự đặt header.

| Path | `Cache-Control` từ origin | Invalidation |
|---|---|---|
| `/` | `s-maxage=30, stale-while-revalidate=630` | Nằm trong 4 path của job `cdn-invalidation`; TTL ngắn nên không bắt buộc |
| `/products/:id` | `s-maxage=600, stale-while-revalidate=60` | Khi đổi giá hoặc tồn kho; khi tạo flash sale, lúc sale bắt đầu và lúc kết thúc |
| `/api/public/products` | `public, s-maxage=30` | Nằm trong 4 path của job `cdn-invalidation`; TTL ngắn nên không bắt buộc |
| `/api/public/products/:id` | `public, s-maxage=600` | Như `/products/:id` |
| `/_next/static/*` | `public, max-age=31536000, immutable` | Không cần, tên file có hash. Sau mỗi deploy có invalidation `/*` (mục 10.2) |
| `/images/*` | `public, max-age=86400` | Không cần, ảnh không đổi theo giá |
| `/checkout`, `/orders/*`, `/admin` | `private, no-cache, no-store, max-age=0, must-revalidate` | Không cache |
| `/pay/*`, `/api/orders*`, `/api/admin/*`, `/api/payments/*` | `private, no-store` | Không cache |
| Mọi phản hồi 5xx | Có `no-store`, không có `public` hay `s-maxage` | Công tắc `cache_errors` (mở rộng, chưa có code) cố ý vi phạm điều này |

- Trang ISR: Next.js sinh `s-maxage=<revalidate>, stale-while-revalidate=<expireTime − revalidate>` và không thêm `public`. `expireTime: 660` trong `apps/web/next.config.ts` dùng chung cho mọi trang, nên trang sản phẩm có `stale-while-revalidate=60` và trang chủ có `630`. Trang dynamic (`force-dynamic`) nhận `private, no-cache, no-store, max-age=0, must-revalidate`. `/images/*` là path public duy nhất mà web tự đặt `Cache-Control`, bằng `headers()` của `next.config.ts`.
- Không đặt `Cache-Control` của trang bằng `headers()` của `next.config.ts`: header đó gắn theo path chứ không theo status, nên sẽ dính cả vào trang lỗi và CloudFront sẽ giữ trang lỗi.
- Lỗi của api (4xx và 5xx) có `no-store`, hoặc giữ `private, no-store` trên route private. Phản hồi lỗi do Caddy tự sinh có `no-store`.
- Redis: `product:{id}` (cache-aside, TTL 60 giây; danh sách `/api/public/products` không cache trong Redis), `ratelimit:orders:{customer_ref}`, `ratelimit:orders-ip:{ip}`, `ratelimit:admin-login-ip:{ip}`, các key `bull:*` của BullMQ.
- Tồn kho hiển thị trên trang sản phẩm có thể cũ tới 10 phút nếu invalidation lỗi. Khi đặt hàng, tồn kho luôn được kiểm tra lại trong database, nên cache cũ không làm bán sai.

Giá sản phẩm đi qua ba lớp cache:

| Lớp | Thời gian sống | Cách xoá khi đổi giá |
|---|---|---|
| Redis (trong api) | 60 giây | api xoá key `product:{id}` sau commit |
| Cache phía server của Next.js (trang sản phẩm dùng ISR, `revalidate = 600`) | 600 giây | worker gọi revalidate theo tag `product:{id}` |
| CloudFront | Theo `s-maxage`, cộng thời gian `stale-while-revalidate` | worker gọi `CreateInvalidation` |

Cache của Next.js ở Sprint 1:
- `/products/[id]` không render lúc build (`generateStaticParams` trả `[]`). Request đầu tiên render trang rồi giữ trong cache của Next.js, chỉ trong bộ nhớ của process web (`experimental.isrFlushToDisk: false`, tối đa 50 MB; mất khi process khởi động lại, CloudFront vẫn giữ bản của nó). Không ghi trang ra đĩa: trước đây mỗi đường dẫn `/products/<bất kỳ>` ghi khoảng 10 KB, nên người lạ làm đầy được đĩa của máy staging (AUD-web-01, D78). Trong 600 giây sau đó, request nhận bản cache mà không gọi api. Lời gọi api lúc render gắn tag `product:{id}`, nên trang mang tag này.
- Revalidate theo tag: Next.js chỉ cho gọi `revalidateTag` trong Route Handler hoặc Server Function. Vì vậy cổng nội bộ 9401 kiểm token và body, rồi chuyển tiếp tới Route Handler `/internal/revalidate` trên cổng app; Route Handler kiểm lại và gọi `revalidateTag(tag, { expire: 0 })`. Với `expire: 0`, request kế tiếp chờ render lại bằng dữ liệu mới thay vì nhận bản cũ. Trên cổng app, mọi path `/internal/*` trả 404 khi thiếu hoặc sai token; Caddy cũng trả 404 cho các path này.
- Data cache của `fetch` không được dùng lại: Next.js đưa mọi header của lời gọi (trừ `traceparent`, `tracestate`) vào khoá cache, mà `x-request-id` khác nhau ở mỗi request. Bản 1 chấp nhận điều này (D36): cache trang ISR mới là lớp giữ trang. Từ D78 data cache cũng chỉ nằm trong bộ nhớ (`isrFlushToDisk: false` chặn mọi lần ghi xuống đĩa của cache Next.js), nên không còn file nào trong `.next/cache/fetch-cache`.
- `/` là khung HTML tĩnh, dựng lúc `next build` (`revalidate = 30`). Trình duyệt tự tải danh sách từ `/api/public/products`, vì lúc build không có api.
- `/checkout`, `/orders/[id]`, `/admin` là trang dynamic; dữ liệu do trình duyệt gọi `/api/*` qua Caddy.
- Mọi link là thẻ `<a>` thường (không dùng `next/link`), nên mỗi lần mở trang là một GET HTML theo bảng trên và không có request `?_rsc=` đi qua CDN.
- Trang public không đặt cookie (không phản hồi nào của web có `Set-Cookie`), nếu không CloudFront sẽ cache kém hoặc cache nhầm theo người dùng.

## 7. Telemetry

### 7.1 Quy ước metrics

- Tên theo chuẩn Prometheus: snake_case, đơn vị cơ bản (giây, byte), counter kết thúc bằng `_total`.
- Metric tự định nghĩa có tiền tố `flashmart_`. Metric HTTP dùng tên chuẩn `http_server_request_duration_seconds`.
- Label `env`, `service`, `instance` do Prometheus gắn khi scrape; app không tự gắn.
- Label `route` dùng route mẫu (`/api/orders/:id`), không bao giờ dùng URL thật.
- Cấm dùng làm label: user id, order id, request id, email, thông báo lỗi, URL đầy đủ.
- Bucket histogram HTTP (giây): `0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10`.
- Mỗi service phơi metrics ở một cổng riêng (94xx), không đi qua Caddy hay CloudFront. web khởi động server metrics này trong `instrumentation.ts`.

### 7.2 Metrics chính

| Metric | Loại | Label | Nguồn |
|---|---|---|---|
| `http_server_request_duration_seconds` | histogram | method, route, status_code | web, api, payment-mock (cổng app; không đo cổng nội bộ 94xx). Khi tracing bật (mục 7.8), api và payment-mock gắn exemplar `trace_id` |
| `http_server_active_requests` | gauge | | web, api, payment-mock |
| `flashmart_http_client_request_duration_seconds` | histogram | target, operation, outcome (success, error, timeout) | web (`target="api"`, `operation="get_product"`), api (`payment-mock`, `create_session`), payment-mock (`api`, `payment_callback`), worker (`web`, `revalidate`) |
| `flashmart_db_query_duration_seconds` | histogram | query (tên truy vấn cố định) | api, worker |
| `flashmart_db_pool_connections` | gauge | state (total, idle, waiting) | api, worker |
| `flashmart_redis_command_duration_seconds` | histogram | command (get, set, del, ratelimit) | api (`ratelimit` là cả khối `MULTI` của rate limit) |
| `flashmart_cache_requests_total` | counter | cache (product), result (hit, miss, error) | api (`error`: Redis lỗi, api đọc PostgreSQL) |
| `flashmart_orders_created_total` | counter | | api |
| `flashmart_orders_paid_total` | counter | | api |
| `flashmart_orders_closed_total` | counter | reason (expired, payment_failed) | api (`payment_failed`), worker (`expired`) |
| `flashmart_revenue_vnd_total` | counter | | api |
| `flashmart_checkout_rejected_total` | counter | reason (out_of_stock, rate_limited, invalid) | api |
| `flashmart_payment_callbacks_total` | counter | result (processed, duplicate, invalid_signature) | api |
| `flashmart_payment_confirmation_seconds` | histogram | | api (từ lúc cổng thanh toán báo thành công tới lúc đơn chuyển sang `paid`; tử số của SLI cho SLO "Xác nhận thanh toán") |
| `flashmart_payment_sessions_completed_total` | counter | status (succeeded, failed) | payment-mock (mỗi phiên hoàn tất đúng một lần, kể cả khi chaos bỏ callback; mẫu số của SLI cho SLO "Xác nhận thanh toán") |
| `flashmart_admin_login_attempts_total` | counter | result (success, failure, rate_limited, invalid) | api (mỗi `POST /api/admin/login` đúng một lần; alert `AdminLoginFailuresHigh` đếm `failure` và `rate_limited`) |
| `flashmart_admin_actions_total` | counter | action (product_update, flash_sale_create) | api (sau commit, khi có thay đổi) |
| `flashmart_ratelimit_errors_total` | counter | limiter (orders, admin_login) | api (Redis lỗi hoặc chậm, request được cho qua) |
| `flashmart_queue_enqueue_failures_total` | counter | queue (order-expiry, order-paid, cdn-invalidation) | api (producer của `packages/jobs`: tạo job sau commit lỗi hoặc quá 1 giây) |
| `flashmart_revalidations_total` | counter | result (revalidated, unauthorized, invalid, failed) | web (mỗi `POST /internal/revalidate` trên cổng 9401) |
| `flashmart_page_render_errors_total` | counter | route, render_type (request, revalidate) | web (lỗi render phía server; `revalidate`: lần render lại nền lỗi, người dùng vẫn nhận trang cũ) |
| `flashmart_inventory_available_units` | gauge | sku | worker |
| `flashmart_inventory_oversold_units` | gauge | sku | worker (số đã bán trừ tồn kho ban đầu, chỉ tính phần dương; dùng cho alert InventoryOversold) |
| `flashmart_orders_pending_stuck` | gauge | | worker |
| `flashmart_queue_jobs` | gauge | queue, state (waiting, active, delayed, failed) | worker (đọc Redis lúc scrape) |
| `flashmart_queue_job_duration_seconds` | histogram | queue, status (completed, retried, failed) | worker |
| `flashmart_queue_oldest_waiting_seconds` | gauge | queue | worker (job cũ nhất trong danh sách `wait`, tính từ lúc job sẵn sàng chạy; job delayed và job đang chờ retry không tính) |
| `flashmart_cdn_stale_seconds` | gauge | object (`product_list`, `product_flash`) | freshness-exporter (S5-11): số giây kể từ lần đầu thấy giá trên CDN khác origin; bằng 0 khi khớp. Chỉ so giá và flash sale, không so tồn kho (tồn kho đổi theo đơn mà không invalidate) |
| `flashmart_cdn_probe_success` | gauge | object | freshness-exporter: 1 khi lần so gần nhất đọc được cả bản CDN và bản origin, 0 khi một bên lỗi (độ cũ đang đếm thì vẫn đếm tiếp) |
| `flashmart_build_info` | gauge (luôn bằng 1) | version, commit | mọi service |
| `flashmart_chaos_fault_enabled` | gauge | fault | mọi service (Sprint 1 chỉ payment-mock có công tắc, nên chỉ payment-mock có series) |
| `flashmart_deploys_total` | counter | kind (deploy, rollback) | `deploy-staging.sh` (rollback qua `rollback-staging.sh`), xem đoạn DORA bên dưới |
| `flashmart_deploy_info` | gauge (luôn bằng 1) | kind, tag, commit | `deploy-staging.sh`: lần deploy hoặc rollback gần nhất |
| `flashmart_deploy_timestamp_seconds` | gauge | | `deploy-staging.sh`: lúc lần gần nhất xong (Unix giây) |
| `flashmart_deploy_commit_timestamp_seconds` | gauge | | `deploy-staging.sh`: thời điểm commit của image vừa deploy; không có series khi không biết |
| `flashmart_deploy_lead_time_seconds` | summary (`_sum`, `_count`) | | `deploy-staging.sh`: từ commit tới lúc deploy xong, cộng dồn mọi lần deploy (rollback không tính) |
| Metrics mặc định của Node.js (event loop lag, heap, GC) | nhiều loại | | mọi service |

Metric của k6 vào Prometheus qua remote write (S4-11, output `experimental-prometheus-rw`; Prometheus bật `--web.enable-remote-write-receiver`). Output này tự thêm tiền tố `k6_`, thêm `_total` cho counter, thêm tên phép thống kê cho trend (`_p95`, `_max`) và đổi trend thời gian sang giây; nên tên trong k6 đặt sao cho tên trong Prometheus theo mục 7.1, chỉ khác tiền tố `k6_` (không tắt được). Label `env`, `service` do kịch bản gắn (tag của test), vì remote write không qua scrape. Tag `url` bị tắt (`systemTags`) vì chứa id.

| Metric trong Prometheus | Loại | Label | Nguồn |
|---|---|---|---|
| `k6_flashmart_journeys_completed_total` | counter | | `smoke.js`, `baseline.js` (số lượt mua hàng đủ bước) |
| `k6_flashmart_client_payment_confirmation_seconds_p95` | gauge (trend) | | k6, từ lúc trả lời hoàn tất thanh toán tới lúc `GET /api/orders/:id` thấy `paid`, đo phía client (trước S4-11 tên là `flashmart_payment_confirmation`, mili giây). Khác `flashmart_payment_confirmation_seconds` của api |
| `k6_flashmart_synthetic_checkouts_total` | counter | result (success, failure) | `synthetic-checkout.js` |
| `k6_flashmart_synthetic_step_failures_total` | counter | step (products, product, order, payment_page, pay, paid, ...) | `synthetic-checkout.js` |
| `k6_flashmart_synthetic_checkout_consecutive_failures` | gauge | | `synthetic-checkout.js` (số lần chạy liền nhau thất bại, tính cả lần này; alert SyntheticCheckoutFailing ở 2) |
| `k6_flashmart_synthetic_checkout_duration_seconds_p95`, `_max` | gauge (trend) | | `synthetic-checkout.js` (cả hành trình) |

Metric deploy cho dashboard DORA (plan 13.1, uid `flashmart-dora`) không do app xuất. Sau khi mọi service trên máy staging trả lời `/readyz`, `deploy-staging.sh` chạy `write_deploy_metrics` (`deploy/scripts/lib/deploy-metrics.sh`) ngay trên máy đó và ghi `/var/lib/flashmart/textfile/flashmart_deploy.prom`; node_exporter đọc file này bằng textfile collector, nên Prometheus lấy chúng qua job `node`. Team chọn textfile vì stack không có Pushgateway; remote write thì cần đường từ máy owner tới Prometheus và mất số liệu khi đẩy lỗi; còn file nằm trên ổ EBS nên counter không mất khi Prometheus hay máy khởi động lại. Recording rule ở `observability/prometheus/rules/dora.rules.yml`:

| Chỉ số DORA | Cách tính |
|---|---|
| Tần suất deploy | `env_kind:flashmart_deploys:increase1d`, `increase30d` (`kind="deploy"`); đối chiếu với số version khác nhau của `flashmart_build_info` |
| Thời gian từ commit tới deploy | `env:flashmart_deploy_lead_time_seconds:mean30d`. Thời điểm commit lấy từ git clone của owner theo tag `sha-<commit>`, hoặc biến `COMMIT_TIMESTAMP`; không có thì lần deploy đó không tính |
| Tỉ lệ deploy lỗi | `env:flashmart_change_failure:ratio30d` = số rollback / số deploy trong 30 ngày. Sửa lỗi bằng một deploy mới (fix forward) thì dashboard không thấy, chỉ postmortem ghi |
| Thời gian khôi phục | Prometheus không đo được. Sau mỗi postmortem (mục DORA của `docs/postmortems/TEMPLATE.md`), người chỉ huy sự cố thêm tay một annotation vùng từ T0 tới T3, tag `incident`, trên dashboard DORA |

### 7.3 Log

Mỗi dòng log là một JSON object ghi ra stdout:

```json
{
  "level": "info",
  "time": "2027-01-05T09:30:12.345Z",
  "service": "api",
  "env": "staging",
  "version": "0.4.0",
  "request_id": "6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77",
  "msg": "request completed",
  "http": { "method": "POST", "route": "/api/orders", "status_code": 201, "duration_ms": 143 },
  "order_id": "b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c"
}
```

- `level` ghi dạng chữ (`info`, `warn`, `error`), không dùng số mặc định của pino.
- `trace_id`: chỉ có khi tracing bật và dòng log được ghi bên trong một span (mục 7.8). Đây là field JSON, không bao giờ là label của Loki; Grafana biến nó thành link sang Tempo.
- Mỗi request ghi đúng một dòng khi kết thúc. Sự kiện nghiệp vụ ghi riêng: `order.created`, `order.paid`, `chaos.toggled`...
- Thao tác admin ghi sự kiện audit (`admin.product.updated`, `admin.flash_sale.created`) gồm người thực hiện, giá trị cũ và mới. Khi giá sai, đây là nơi đầu tiên để biết ai đổi và lúc nào.
- Lỗi ghi `err.type`, `err.message`, `err.stack`.
- Không ghi body request. Các trường bị che: `req.headers.authorization`, `req.headers.cookie`, `*.password`, `*.token`, `*.email`, `*.phone`, `*.signature`.
- Alloy che thêm một lớp theo pattern email và số điện thoại.

### 7.4 request_id

- Caddy giữ `x-request-id` của client khi giá trị khớp `^[A-Za-z0-9._:-]{1,128}$` (cùng mẫu với `requestIdFrom` của telemetry). Thiếu, rỗng, sai mẫu hoặc có nhiều header (giá trị ghép có dấu phẩy nên sai mẫu) thì Caddy thay bằng một UUID mới (D30, [S1-10-gateway.md](specs/S1-10-gateway.md) BR-G10). Upstream và phản hồi, kể cả phản hồi lỗi do Caddy tự sinh, mang đúng một header với giá trị đó; access log của Caddy có trường `request_id`.
- Mỗi service kiểm lại theo cùng mẫu khi nhận request (middleware `requestContext` của telemetry; web bọc sự kiện `request` của server Next.js): giữ id hợp lệ, nếu không thì sinh UUID; trả id trong header phản hồi; mọi dòng log của request có `request_id`.
- Ai chuyển id cho ai:
  - Trình duyệt: các trang client (danh sách ở trang chủ, checkout, trang đơn, admin) sinh UUID mới cho mỗi lời gọi `/api/*`. Caddy giữ id đó, nên giao diện hiện được mã yêu cầu kể cả khi không có phản hồi.
  - web, lúc render trang sản phẩm, gửi `x-request-id` của request trang khi gọi api.
  - api gửi id khi gọi `POST /sessions` của payment-mock; payment-mock lưu id vào phiên và gửi lại trong mọi callback của phiên.
  - api đưa id vào payload của job: `order-expiry` (id của request đặt hàng, cũng lưu ở `orders.request_id` để job tạo lại lúc worker khởi động mang lại id này), `order-paid` (id của request callback, tức id của request đặt hàng), `cdn-invalidation` (id của request admin).
  - worker chạy mỗi job trong context của `request_id` trong payload, nên log của job mang id đó. Job `order-paid` chép id sang job `email`. Job `cdn-invalidation` gửi id khi gọi revalidate của web, và web ghi `cache.revalidated` với id đó.
  - Kết quả: chuỗi phía server của một đơn (đặt hàng, tạo phiên, callback, `paid`, email) có chung một `request_id`. Request người mua bấm thanh toán trên trang `/pay/*` có id riêng do Caddy giữ hoặc sinh; sự kiện của request này mang `order_id` để nối lại.
- Trang lỗi hiển thị mã này để người dùng báo lại: trang lỗi của web (`digest` của lỗi là request id khi lời gọi api lúc render lỗi), trang lỗi và JSON lỗi do Caddy sinh, trang lỗi của payment-mock. Lỗi JSON của api có trường `request_id`, trừ 401 của callback thanh toán (body giống nhau cho mọi lý do, payments-and-jobs.md BR-P24); mọi phản hồi của api vẫn có header `x-request-id`.
- Request có header `x-amz-cf-id` (CloudFront gửi ở staging) thì access log của web, api, payment-mock có thêm trường `cf_id`, để đối chiếu với log của CloudFront. Access log của Caddy không ghi header nào. Phản hồi CloudFront lấy từ cache giữ `x-request-id` của request đã điền cache, nên ở staging tra một request cụ thể bằng `x-amz-cf-id`.

### 7.5 Health check

| Endpoint | Ý nghĩa | Trả lỗi khi |
|---|---|---|
| `/healthz` | Process còn sống | Process treo |
| `/readyz` | Sẵn sàng nhận traffic | PostgreSQL `SELECT 1` hoặc Redis `PING` lỗi hoặc chậm quá 500 ms; hoặc đang tắt máy |

Mọi service phơi health check trên **cổng nội bộ** (94xx, cùng cổng metrics), không phơi trên cổng app. Lý do: Caddy chuyển mọi path không khớp sang web, nên endpoint nào nằm trên cổng app của web cũng có thể bị gọi từ Internet qua CloudFront.

### 7.6 Tắt máy an toàn

Nhận SIGTERM → `/readyz` trả 503 → ngừng nhận kết nối mới → chờ request đang chạy tối đa 20 giây → đóng worker BullMQ (chờ job hiện tại xong), Redis, pool PostgreSQL → thoát với mã 0. Compose đặt `stop_grace_period: 30s`.

### 7.7 Phiên bản

Lúc build, `VERSION` và `GIT_SHA` được truyền vào image. Nhờ `flashmart_build_info`, dashboard vẽ annotation mỗi khi version đổi, nên thời điểm deploy hiện trên mọi biểu đồ.

### 7.8 Tracing (plan 13.1, D43)

- Chỉ bật khi có biến `OTEL_EXPORTER_OTLP_ENDPOINT`: `http://tempo:4318` ở chế độ full, `http://127.0.0.1:4318` cho app chạy trực tiếp trên máy, tham số `/flashmart/staging/otel_exporter_otlp_endpoint` ở staging (Tempo trên monitoring host). Không có biến thì không nạp thêm gì, test và chạy local giữ nguyên như trước.
- `node --import @flashmart/telemetry/register-tracing` (script `dev`, `start` và CMD của Dockerfile) đăng ký hook ESM của OpenTelemetry rồi chạy `NodeSDK` trước app. Instrumentation: http, express (không tạo span cho middleware), pg (ghi câu lệnh, không ghi giá trị), ioredis, undici (`fetch`). `/metrics`, `/healthz`, `/readyz` của cổng nội bộ không có span.
- Service có trace: api, worker, payment-mock. web không có trace trong bản 1 (TL quyết định D66): trace phía server bắt đầu ở span server của api. Request của web vẫn nối được với trace qua `request_id` (mục 7.4).
- BullMQ: producer bọc `add` trong span PRODUCER và lưu context W3C vào field `trace_context` của job; worker chạy job trong span CONSUMER có parent đó. Nhờ vậy callback thanh toán, job `order-paid` và job `email` nằm trong cùng một trace.
- Nối ba tín hiệu: span của request hoặc job có thuộc tính `request_id` (TraceQL `{ span.request_id = "<id>" }`); log có field `trace_id` (mục 7.3) và Grafana link sang Tempo; histogram HTTP có exemplar `trace_id` (mục 7.2). Khi tracing bật, `/metrics` trả định dạng OpenMetrics; Prometheus lưu exemplar nhờ cờ `--enable-feature=exemplar-storage`.
- Vấn đề đã biết (TL quyết định D65): khi tracing bật, Node 26 in một dòng `[DEP0205] DeprecationWarning: module.register() is deprecated. Use module.registerHooks() instead.` ra stderr lúc khởi động. Nguyên nhân là hook ESM theo tài liệu của OpenTelemetry vẫn đăng ký qua `module.register()`. Team giữ cách nạp này và chấp nhận cảnh báo; app vẫn chạy bình thường. Bỏ hook thì chỉ còn span http và pg (mất express, ioredis). Muốn đổi sang `module.registerHooks()` thì được pin trực tiếp `import-in-the-middle` (vốn đã là dependency gián tiếp của các gói instrumentation), với điều kiện thay đổi nhỏ và có test.

## 8. Công tắc sự cố (chaos)

Chỉ hoạt động khi `CHAOS_ENABLED=true` và `APP_ENV` khác `production`. Endpoint `/internal/chaos` của mỗi service nằm trên cổng nội bộ 94xx (giống health check) và cần token; `deploy/scripts/chaos.ps1` gọi endpoint này. Mỗi lần bật hoặc tắt đều ghi log `chaos.toggled` và cập nhật `flashmart_chaos_fault_enabled`. Ở staging, `CHAOS_ENABLED` lấy từ tham số SSM `/flashmart/staging/chaos_enabled` (D63).

Image game day của api được build với build arg `CHAOS_VARIANT` (`.github/workflows/chaos-image.yml`, `apps/api/src/chaos-variant.ts`): `CHAOS_VARIANT=oversell` cho tag `...-oversell` (GD-3), `CHAOS_VARIANT=cardinality` cho tag `...-cardinality` (GD-5). Image thường không có biến này. Variant chỉ bật sẵn công tắc tương ứng lúc khởi động, vẫn cần `CHAOS_ENABLED=true`, và tắt được qua `/internal/chaos`; cách sửa trong game day là rollback về tag trước (TL quyết định D64).

| Công tắc | Service | Tác động | Dùng ở |
|---|---|---|---|
| `payment_latency_ms`, `payment_error_rate` | payment-mock | Tạo phiên và callback chậm hoặc lỗi | GD-2 |
| `payment_duplicate_rate`, `payment_drop_rate` | payment-mock | Callback bị gửi trùng hoặc không gửi | Mở rộng |
| `oversell` (bật sẵn trong image `...-oversell`, `CHAOS_VARIANT=oversell`; ở local bật qua `/internal/chaos`) | api | Đọc tồn kho, kiểm tra trong code, rồi trừ kho không kèm điều kiện | GD-3 |
| `http_user_id_label` (chỉ có trong image `...-cardinality`, `CHAOS_VARIANT=cardinality`) | api | `http_server_request_duration_seconds` có thêm label `user_id` lấy từ `customer_ref` | GD-5 |
| Biến Terraform `allow_cdn_invalidation=false` | IAM | Job invalidation bị AccessDenied | GD-4 |
| Kịch bản k6 `flash-sale` | k6 | Traffic tăng gấp 10 | GD-1 |
| `cache_errors` | web, api | Phản hồi 5xx được gắn header cho phép cache | Mở rộng |
| `db_conn_leak` | api | Mỗi request mở một kết nối mới và không trả lại | Mở rộng |
| `memory_leak_mb_per_min` | api | RAM tăng đều tới khi bị OOM | Mở rộng |
| `redis_quota_after` | api | Redis trả lỗi giống hết quota sau N lệnh | Mở rộng |
| Dừng container Mailpit | hạ tầng | Gửi email lỗi, hàng đợi dồn | Mở rộng |

## 9. Hạ tầng AWS

### 9.1 Mạng và security group

Region `ap-southeast-1`, VPC `10.40.0.0/16`, một public subnet, internet gateway. Không có NAT Gateway.

| Security group | Gắn vào | Cho phép vào | Từ |
|---|---|---|---|
| `staging-edge` | staging | TCP 80 (Caddy) | CloudFront managed prefix list `com.amazonaws.global.cloudfront.origin-facing` |
| `staging-internal` | staging | TCP 4000 (api, cho freshness-exporter đọc giá gốc), 8080 (cAdvisor), 9100, 9121, 9180, 9187, 9401–9404, 12345 (Alloy) | SG `monitoring` |
| `monitoring` | monitoring | TCP 3100 (Loki nhận log) | SG `staging-internal` |
| Tất cả | | Không mở 22, không mở cổng quản trị nào ra Internet | |

- Prefix list của CloudFront được tính như 55 rule, trong khi quota mặc định là 60 rule mỗi SG. Vì vậy staging phải tách làm hai SG; gộp chung sẽ vượt quota và `terraform apply` báo lỗi.
- SG `staging-edge` mở cổng 80 của máy, còn Caddy trong container nghe `CADDY_HTTP_PORT` (mặc định 8080). Compose của staging vì vậy phải publish `80:8080` trên địa chỉ của máy; Compose ở local chỉ publish `127.0.0.1:8080:8080`. Cổng 8080 trong SG `staging-internal` là của cAdvisor (mục 3.4), không phải của Caddy.
- Chiều ra cho phép tất cả, để kéo image, gọi Telegram và AWS API.

### 9.2 EC2

- `t4g.medium` (Graviton, arm64), Ubuntu 24.04 LTS, EBS gp3 30 GB có mã hoá, bắt buộc IMDSv2.
- cloud-init: cài Docker Engine, lấy secret từ SSM Parameter Store, tải repo theo tag, chạy Compose.
- Staging có Elastic IP để origin của CloudFront không đổi khi máy tắt rồi bật lại.

### 9.3 IAM

| Role | Quyền |
|---|---|
| `flashmart-staging-host` | `AmazonSSMManagedInstanceCore`; đọc `/flashmart/staging/*` trong Parameter Store; `cloudfront:CreateInvalidation` trên đúng distribution (tắt được bằng biến cho GD-4); ghi vào prefix `postgres/` của bucket backup |
| `flashmart-monitoring-host` | `AmazonSSMManagedInstanceCore`; đọc `/flashmart/monitoring/*`; `ec2:DescribeInstances` cho service discovery của Prometheus; đọc và ghi bucket log của Loki |
| `flashmart-scheduler` | `ec2:StopInstances` trên hai máy |
| Người dùng | IAM user quản trị có MFA; CLI dùng `aws login` để lấy credential ngắn hạn; không có access key dài hạn. Root chỉ bật MFA rồi cất đi |

### 9.4 CloudFront

| Path | Cache policy (managed) | Origin request policy |
|---|---|---|
| `/_next/static/*` | CachingOptimized | Không cần (file tĩnh) |
| `/api/public/*` | UseOriginCacheControlHeaders | Tự tạo: chỉ header `x-request-id` và `CloudFront-Viewer-Address` |
| `/api/*`, `/pay/*`, `/checkout*`, `/orders/*`, `/admin*` | CachingDisabled | Managed `AllViewerAndCloudFrontHeaders-2022-06` |
| Mặc định | UseOriginCacheControlHeaders | Tự tạo, như `/api/public/*` |

- Behavior `/api/public/*` phải đứng trước `/api/*`, vì CloudFront chọn behavior khớp đầu tiên theo thứ tự.
- Origin request policy chọn header của người xem được gửi tới origin mà không đưa vào khoá cache. Hai header bắt buộc phải tới origin:
  - `x-request-id`: Caddy giữ id mà trình duyệt hoặc k6 gửi (mục 7.4). Không có header này thì Caddy sinh id mới; khi trình duyệt không nhận được phản hồi, mã yêu cầu nó hiện sẽ không có trong log nào.
  - `CloudFront-Viewer-Address`: ở staging api đặt `CLIENT_IP_HEADER=cloudfront-viewer-address` và lấy IP thật từ header này cho rate limit. Thiếu header thì api lấy địa chỉ của Caddy làm IP cho mọi người dùng, và giới hạn theo IP (1200 đơn mỗi phút) thành một giới hạn chung.
- `AllViewerAndCloudFrontHeaders-2022-06` gửi mọi header, cookie và query của người xem (kể cả `Authorization` của admin và `x-request-id`), cộng các header CloudFront, trong đó có `CloudFront-Viewer-Address` ([AWS](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-origin-request-policies.html)).
- Origin: tên DNS của Elastic IP staging, HTTP cổng 80, header `X-Origin-Verify` chứa giá trị bí mật. Khi `ORIGIN_VERIFY_SECRET` được đặt, Caddy trả 403 cho request thiếu header hoặc sai giá trị, và xoá header trước khi chuyển tới app.
- Đoạn từ CloudFront tới origin dùng HTTP nên chưa được mã hoá. Lab chấp nhận điều này vì không có dữ liệu thật (ghi trong ADR 0009).
- TTL cache cho lỗi 5xx đặt bằng 0. Mặc định CloudFront cache lỗi 10 giây.
- Giá trị header bí mật do Terraform sinh nên nằm trong Terraform state; bucket state phải private và mã hoá.

### 9.5 Secret (SSM Parameter Store, SecureString)

| Path | Dùng cho |
|---|---|
| `/flashmart/staging/postgres_password` | PostgreSQL |
| `/flashmart/staging/jwt_secret` | Đăng nhập admin |
| `/flashmart/staging/payment_hmac_secret` | Chữ ký callback |
| `/flashmart/staging/admin_password_hash` | Tài khoản admin seed |
| `/flashmart/staging/chaos_token` | Endpoint chaos |
| `/flashmart/staging/revalidate_token` | Worker gọi `POST /internal/revalidate` của web (I-08) |
| `/flashmart/staging/backup_healthchecks_ping_url` | Heartbeat của job `pg_dump` hằng ngày (S5-16) |
| `/flashmart/staging/origin_verify_secret` | Header bí mật của CloudFront (Terraform tạo) |
| `/flashmart/monitoring/telegram_bot_token`, `/flashmart/monitoring/telegram_chat_id` | Alertmanager |
| `/flashmart/monitoring/grafana_admin_password` | Grafana |
| `/flashmart/monitoring/healthchecks_ping_url` | Watchdog |
| `/flashmart/monitoring/grafana_github_client_id`, `grafana_github_client_secret`, `grafana_github_admins`, `grafana_github_editors`, `grafana_github_viewers` | Đăng nhập Grafana bằng GitHub (S5-14), tuỳ chọn |

Tham số không bí mật (String), Terraform hoặc script deploy ghi (TL quyết định D53):

| Path | Dùng cho | Ai ghi |
|---|---|---|
| `/flashmart/staging/cloudfront_distribution_id` | Worker invalidate CloudFront | Terraform |
| `/flashmart/staging/backup_bucket` | Bucket S3 của `pg_dump` | Terraform |
| `/flashmart/staging/loki_push_url` | Alloy của staging đẩy log tới Loki trên monitoring host | Terraform |
| `/flashmart/staging/otel_exporter_otlp_endpoint` | `OTEL_EXPORTER_OTLP_ENDPOINT` của staging: api, worker, payment-mock gửi trace tới Tempo trên monitoring host, cổng 4318 (mục 7.8) | Terraform |
| `/flashmart/staging/deployed_tag`, `/flashmart/staging/previous_tag` | Tag image đang chạy và bản trước để rollback | `deploy-staging.sh` |
| `/flashmart/staging/chaos_enabled` | `CHAOS_ENABLED` của staging, `true` hoặc `false` (TL quyết định D63). Thiếu thì cloud-init ghi `false`; `deploy-staging.sh` đọc lại ở mỗi lần deploy | Owner (`put-secrets.sh chaos_enabled` hoặc `aws ssm put-parameter`, xem `docs/gamedays/GD-2.md`) |
| `/flashmart/monitoring/cloudfront_domain` | Target probe blackbox qua CloudFront | Terraform |
| `/flashmart/monitoring/synthetic_base_url` | Synthetic checkout chạy qua CloudFront | Terraform |
| `/flashmart/monitoring/loki_s3_bucket` | Loki lưu log trên S3 | Terraform |
| `/flashmart/monitoring/freshness_origin_base_url` | freshness-exporter đọc giá gốc từ api của staging (`http://<IP private của staging>:4000`, S5-11) | Terraform |
| `/flashmart/monitoring/probe_product_path` | Probe thêm một trang sản phẩm, tuỳ chọn | Owner (`aws ssm put-parameter`) |

Secret do `deploy/scripts/put-secrets.sh` ghi (SecureString, `--list` để xem); cloud-init của mỗi máy chỉ đọc `/flashmart/<máy>/*` và đổi tên tham số thành biến `.env` (`jwt_secret` thành `JWT_SECRET`, `deployed_tag` thành `IMAGE_TAG`). Tham số bắt buộc của từng máy: `required_parameters` trong `deploy/terraform/envs/lab/main.tf`.

Ở local, các giá trị tương ứng nằm trong `.env` (không commit). Repo chỉ có `.env.example`.

### 9.6 Prometheus trên monitoring host

- Tìm máy staging bằng `ec2_sd_configs` theo tag `Role=app` và `Env=staging`. Mỗi job dùng relabel để chọn cổng.
- Job: `prometheus`, `alertmanager`, `grafana`, `loki`, `alloy`, `node`, `cadvisor`, `postgres`, `redis`, `caddy`, `web`, `api`, `worker`, `payment-mock`, `blackbox-gateway`, `blackbox-healthz`, `node-monitoring` (node_exporter của chính monitoring host), `freshness` (`freshness-exporter:9405`, service cùng Compose của monitoring host, S5-11).
- `prometheus.aws.yml` không được lệch khỏi `prometheus.yml` (TL quyết định D55): `packages/dev-tools/test/prometheus-drift.test.ts` (chạy trong `npm test`) so global, rule files, alerting, limit và relabel `env`/`service` của mọi job chung; job chỉ có ở một file phải ghi lý do trong test đó.
- blackbox probe: URL CloudFront của trang chủ, trang sản phẩm, `/api/public/products`; `/healthz` của từng service qua cổng nội bộ 94xx.
- Giữ dữ liệu 30 ngày, tối đa 20 GB (TL quyết định D50: bằng cửa sổ SLO 30 ngày); Prometheus local giữ 7 ngày.
- Mỗi scrape job có `sample_limit` và `label_limit`, để một service sinh quá nhiều series chỉ làm hỏng chính nó.
- Bật nhận remote write để k6 synthetic đẩy kết quả vào.

### 9.7 Lưu trữ và backup

| Dữ liệu | Nơi lưu | Thời gian giữ | Backup |
|---|---|---|---|
| Metrics | Disk của monitoring host | 30 ngày (D50) | Snapshot EBS hằng ngày, giữ 3 bản |
| Log | S3 (Loki) | 7 ngày, lifecycle của S3 tự xoá | Không cần, đã nằm trên S3 |
| Database staging | Disk của staging host | | `pg_dump` hằng ngày lên S3, giữ 7 ngày; job gửi heartbeat tới healthchecks.io |
| Dashboard, alert, hạ tầng | Git | Vĩnh viễn | Chính là repo |

RPO (dữ liệu được phép mất) và RTO (thời gian khôi phục) ghi trong `docs/runbooks/restore.md`.

## 10. CI/CD và deploy

### 10.1 Workflow GitHub Actions

| Workflow | Chạy khi | Việc | Bắt buộc pass để merge |
|---|---|---|---|
| `ci.yml` | Mọi PR và push lên `main` | Lint, typecheck, unit test, test tích hợp với PostgreSQL và Redis, gitleaks | Có |
| `observability.yml` | Mọi PR | `promtool check config`, `promtool check rules`, `promtool test rules`, `amtool check-config`, kiểm tra cấu hình Loki và Alloy, kiểm tra JSON dashboard, `docker compose config` cho mọi file compose | Có |
| `terraform.yml` | PR có sửa `deploy/terraform/` | `terraform fmt -check`, `terraform validate` | Không (xem lưu ý) |
| `images.yml` | Merge vào `main`, tag `v*` | Build image amd64 và arm64 trên runner arm64 của GitHub (miễn phí cho repo public), đẩy lên GHCR với tag `sha-xxxxxxx` và version | Không |
| `chaos-image.yml` | Chạy tay | Build image lỗi cho game day (`...-oversell`, `...-cardinality`) từ branch `chaos/*` | Không |

Lưu ý: workflow có bộ lọc path mà bị bỏ qua thì GitHub coi check đó là đang chờ, PR sẽ treo. Vì vậy `terraform.yml` không được đặt là check bắt buộc.

### 10.2 Deploy và rollback staging

1. Merge vào `main`, `images.yml` đẩy image với tag `sha-xxxxxxx`.
2. Chạy `deploy/scripts/deploy-staging.sh <tag>` từ Ubuntu WSL. Trước khi đổi gì, script đọc `/flashmart/staging/origin_verify_secret` và dừng nếu giá trị rỗng hoặc ngắn hơn 32 ký tự: Caddy chỉ kiểm `X-Origin-Verify` khi `ORIGIN_VERIFY_SECRET` khác rỗng, nên thiếu biến sẽ tắt việc kiểm mà không báo lỗi ([S1-10-gateway.md](specs/S1-10-gateway.md) BR-G33).
3. Script dùng `aws ssm send-command` để máy staging chạy migration, đổi `IMAGE_TAG` và `CHAOS_ENABLED` (đọc lại từ `/flashmart/staging/chaos_enabled`, D63), chạy `docker compose pull` và `docker compose up -d`, rồi chờ `/readyz` của mọi service. Sau đó máy staging ghi metric deploy cho dashboard DORA (mục 7.2); ghi lỗi thì chỉ báo, deploy vẫn tính là xong.
4. Khi mọi service đã sẵn sàng, script tạo invalidation `/*` trên CloudFront. HTML đang cache (trang sản phẩm tới 600 giây, trang chủ tới 30 giây, cộng thời gian `stale-while-revalidate`) trỏ tới `/_next/static/<hash>` của bản build cũ, mà origin mới không còn các file đó ([S1-09-web.md](specs/S1-09-web.md) I-05). Một path có `*` chỉ tính là một path trong 1.000 path miễn phí mỗi tháng ([AWS](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/PayingForInvalidation.html)).
5. Script lưu tag đang chạy và tag trước đó vào Parameter Store (`/flashmart/staging/deployed_tag`, `/flashmart/staging/previous_tag`).
6. Rollback: `deploy/scripts/rollback-staging.sh` deploy lại `previous_tag` qua cùng các bước, kể cả invalidation `/*`.
7. Annotation deploy trên Grafana sinh tự động từ `flashmart_build_info`; dashboard DORA còn có annotation từ `flashmart_deploy_info`, phân biệt deploy và rollback.

Migration chỉ được thêm (thêm bảng, thêm cột có giá trị mặc định), không xoá hay đổi tên trong cùng một lần deploy. Nhờ vậy rollback image không làm hỏng database.

## 11. Kịch bản tải (k6)

| Kịch bản | Mục đích | Hình dạng tải | Ngưỡng pass |
|---|---|---|---|
| `smoke` | Kiểm tra nhanh sau mỗi deploy | 1 VU trong 1 phút | Không có lỗi |
| `baseline` | Traffic nền khi làm việc và khi diễn tập | Khoảng 5 request/giây: 80% xem hàng, 15% đặt hàng, 5% thanh toán | p95 xem hàng dưới 250 ms, lỗi dưới 1% |
| `flash-sale` | GD-1 | Tăng gấp 10 baseline trong 1 phút lúc mở sale, giữ 5 phút rồi giảm dần; 70% request dồn vào sản phẩm flash sale | Không đặt ngưỡng; dùng để đo |
| `capacity` | Báo cáo capacity (S6-08) | Tăng tải từng bậc, mỗi bậc 2 phút, tới khi vi phạm SLO | Ghi lại bậc cuối cùng còn đạt SLO |
| `synthetic-checkout` | Synthetic check (S4-11) | Một lượt mua hàng đầy đủ mỗi 5 phút | Mọi bước thành công |

- Đây là số liệu ban đầu, sẽ chỉnh sau lần chạy thử đầu tiên.
- Mỗi VU dùng một `customer_ref` riêng để không bị rate limit chung.
- Kết quả k6 đẩy vào Prometheus để xem trên cùng dashboard với app.

## 12. Bảo mật

- Container chạy bằng user không phải root, có giới hạn RAM và CPU.
- Mật khẩu admin lưu dạng hash; JWT có hạn ngắn; đăng nhập admin có rate limit.
- Callback thanh toán kiểm tra chữ ký HMAC và xử lý idempotent.
- gitleaks chạy trong CI; `.env` nằm trong `.gitignore`.
- EC2 bắt buộc IMDSv2, ổ đĩa mã hoá, không có access key trên máy.
- Không có dữ liệu cá nhân thật; log được che ở hai lớp.

## 13. Chế độ chạy local

| Chế độ | PostgreSQL, Redis, Mailpit | web, api, worker, payment-mock, Caddy | Dùng khi |
|---|---|---|---|
| dev, không có Docker (máy hiện tại, từ 21/12/2026) | Bản portable (PostgreSQL 18.7, Redis 8.12, Mailpit), mỗi người một instance với bộ cổng riêng ([team.md](team.md) mục 6): `powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\a\.flashmart-dev\infra.ps1 start -Instance <tên>` (script ngoài repo; thêm `status`, `stop`) | Chạy trực tiếp trên Windows (xem dưới) | Viết code, test tích hợp, test E2E |
| dev, có Docker | `npm run infra:up` (Compose không có profile chỉ chạy ba service này) | Chạy trực tiếp trên Windows (xem dưới) | Như trên |
| full | Trong Compose | Trong Compose, profile `app`: `docker compose -f deploy/compose/compose.yaml --env-file .env --profile app up --build -d --wait` chạy thêm `migrate` (migration rồi seed), api, worker, payment-mock, web, Caddy ([deploy/compose/README.md](../deploy/compose/README.md)) | Kiểm thử giống staging; từ Sprint 3 xem log trong Loki |

Chạy trực tiếp trên Windows ([docs/qa/test-strategy.md](qa/test-strategy.md) mục 5.2 có các bước đầy đủ):
- api, worker, payment-mock: `npm run dev -w @flashmart/<service>` (đọc `.env`, tự chạy lại khi sửa code) hoặc `node src/main.ts` với biến môi trường của lần chạy; các biến `POSTGRES_PORT`, `REDIS_URL`, `SMTP_PORT` trỏ tới cổng của instance. Migration và seed: `npm run db:migrate`, `npm run db:seed`.
- web: `npm run build -w @flashmart/web` rồi `npm run start -w @flashmart/web`, script này chạy `server.js` của bản standalone (Next.js báo `next start` không dùng được với `output: 'standalone'`). `npm run dev -w @flashmart/web` (`next dev`) render lại mọi request, nên không thử được cache ISR.
- Caddy: binary chính thức 2.11.9 (docs/versions.md), `caddy run --config deploy/caddy/Caddyfile --adapter caddyfile`; đổi cổng và upstream bằng `CADDY_HTTP_PORT`, `CADDY_METRICS_PORT`, `API_UPSTREAM`, `PAYMENT_UPSTREAM`, `WEB_UPSTREAM` ([deploy/caddy/README.md](../deploy/caddy/README.md)). Caddy nối tới api qua loopback, nên `TRUSTED_PROXY_CIDRS` mặc định đã đúng.
- Hoặc Caddy trong Docker khi máy có Docker (D39): `docker compose -f deploy/compose/compose.yaml --env-file .env --profile dev up -d --wait` chạy service `caddy-dev`, cùng Caddyfile và cổng với service `caddy` của profile `app`, upstream là app trên host (`host.docker.internal:4000`, `:4002`, `:3000`). Không chạy cùng binary Caddy hay profile `app` (trùng cổng) ([deploy/compose/README.md](../deploy/compose/README.md)).
- Khi nhiều người cùng chạy trên một máy, mỗi người dùng bộ cổng app và cổng nội bộ riêng, đặt bằng `PORT`, `INTERNAL_PORT` và các biến upstream của Caddy.
- Profile `app` và các service chạy trực tiếp dùng cùng cổng mặc định, nên không chạy cả hai một lúc.

- Ở chế độ dev, log của app chỉ hiện ở terminal, không vào Loki.
- node_exporter và cAdvisor trên Docker Desktop đo VM Linux của Docker Desktop, không đo Windows. Số liệu hạ tầng chính xác xem ở staging.

## 14. Cấu trúc repo

```
flashmart-observability/
├── apps/
│   ├── web/                  # Next.js
│   ├── api/                  # Express
│   ├── worker/               # BullMQ
│   ├── payment-mock/         # cổng thanh toán giả lập
│   └── freshness-exporter/   # exporter tự viết: so giá trên CDN với origin, cổng 9405 (S5-11)
├── packages/
│   ├── telemetry/            # logger, metrics, request_id, health, shutdown, config, chaos, tracing (mục 7.8)
│   ├── jobs/                 # tên queue, payload job (kể cả `trace_context`), JobProducer của api (BullMQ), dùng chung api và worker
│   └── dev-tools/            # công cụ cho repo: kiểm tra pin image, bootstrap GitHub, kiểm tra kênh alert
├── deploy/
│   ├── compose/              # compose.yaml và override cho local, staging, monitoring
│   ├── caddy/                # Caddyfile
│   ├── terraform/            # bootstrap/, modules/, envs/lab/
│   └── scripts/              # deploy, rollback, chaos, port-forward; lib/ (metric deploy cho DORA)
├── observability/
│   ├── prometheus/           # prometheus.yml, rules/, tests/
│   ├── alertmanager/         # alertmanager.yml, templates/
│   ├── grafana/              # provisioning/, dashboards/ (kể cả DORA)
│   ├── loki/
│   ├── tempo/                # tempo.yaml (mục 7.8)
│   ├── alloy/
│   └── blackbox/
├── loadtest/                 # kịch bản k6
├── docs/
│   ├── plan.md, architecture.md, slo.md
│   └── adr/, runbooks/, postmortems/, sprints/, learning/
├── .github/                  # workflows, PR và issue template
└── README.md
```
