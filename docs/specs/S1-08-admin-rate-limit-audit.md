# Đặc tả: Admin, rate limit và audit log (S1-08, S1-14)

> Tác giả: agent `ba`. Trạng thái: TL đã trả lời các câu hỏi (D24; câu hỏi cho PO dùng đề xuất của BA theo D31); đã đối chiếu với code Sprint 1 và ghi D35. Cập nhật: 21/12/2026.
> Hợp đồng máy đọc được: [api-openapi.yaml](api-openapi.yaml) (OpenAPI 3.1, mọi route của api).
> Nguồn: [plan.md](../plan.md) mục 5 (S1-08, S1-14), 6 (AdminLoginFailuresHigh, InventoryOversold), 7, 8.2; [architecture.md](../architecture.md) mục 4, 5.2, 5.5, 6, 7, 9.5, 12; quyết định của TL D5, D12, D16, D17, D18 (21/12/2026); [payments-and-jobs.md](payments-and-jobs.md) mục 6.5, 6.6, 7; code hiện có của `apps/api/src` (S1-01 → S1-06).

## 1. Phạm vi

| Thuộc đặc tả này | Không thuộc (ở đâu) |
|---|---|
| `POST /api/admin/login`: mật khẩu scrypt, JWT HS256 15 phút, rate limit theo IP (D16) | Giao diện `/admin`, cách web giữ token ([S1-09-web.md](S1-09-web.md)) |
| `GET /api/admin/products`, `PATCH /api/admin/products/:id` (giá, tồn kho theo delta, D18), `POST /api/admin/flash-sales` | Worker xử lý job `cdn-invalidation` (payments-and-jobs.md mục 6.5) |
| Tài khoản `admin` trong seed và script in hash mật khẩu (D16) | Định tuyến của Caddy, header `X-Forwarded-For` do Caddy đặt ([S1-10-gateway.md](S1-10-gateway.md)) |
| Rate limit `POST /api/orders` theo `customer_ref` và theo IP thật, rate limit đăng nhập, hợp đồng 429 (D17) | Rule alert `AdminLoginFailuresHigh` (S4-13), `InventoryOversold` (S4-03); mục này chỉ nêu metric mà rule cần |
| Xoá Redis `product:{id}` và tạo job `cdn-invalidation` (D5, D12, D35) | Loki, Alloy: câu LogQL chạy được từ Sprint 3 (S3-01, S3-02) |
| Sự kiện audit `admin.*` (S1-14), metric và log của phần trên | Tạo hoặc xoá sản phẩm, nhiều tài khoản admin, phân quyền (không có ở bản 1) |

Ký hiệu: `BR-Axx` quy tắc nghiệp vụ; `AC-S1-08-nn`, `AC-S1-14-nn` tiêu chí chấp nhận; `A-xx` giả định (mục 8); `Q-xx` câu hỏi mở (mục 9); `I-xx` vấn đề phát hiện (mục 10). Mã `A`, `Q`, `I` chỉ có nghĩa trong file này; mã của file khác ghi kèm tên file. `BR-Pxx` là quy tắc của payments-and-jobs.md.

## 2. Quy tắc nghiệp vụ

### 2.1 Cấu hình mới của api

Đọc bằng `loadConfig(apiEnv)` như các biến hiện có (`apps/api/src/config.ts`); sai thì api không khởi động và log `config.invalid` không in giá trị.

| Biến | Mặc định | Giới hạn | Ý nghĩa |
|---|---|---|---|
| `JWT_SECRET` | bắt buộc | ít nhất 32 ký tự | Khoá HMAC của JWT admin. Staging: SSM `/flashmart/staging/jwt_secret` |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | 1 → 3600 | Độ dài cửa sổ cố định, dùng chung cho mọi bộ đếm |
| `RATE_LIMIT_ORDERS_PER_CUSTOMER` | `10` | 1 → 100000 | Số `POST /api/orders` tối đa của một `customer_ref` trong một cửa sổ |
| `RATE_LIMIT_ORDERS_PER_IP` | `1200` | 1 → 1000000 | Số `POST /api/orders` tối đa của một IP thật trong một cửa sổ |
| `RATE_LIMIT_LOGIN_PER_IP` | `5` | 1 → 1000 | Số `POST /api/admin/login` tối đa của một IP thật trong một cửa sổ |
| `TRUSTED_PROXY_CIDRS` | `127.0.0.1/32,::1/128` | danh sách CIDR, cách nhau bằng dấu phẩy | Địa chỉ kết nối được tin là proxy (Caddy) |
| `CLIENT_IP_HEADER` | `x-forwarded-for` | `x-forwarded-for` hoặc `cloudfront-viewer-address` | Header chứa IP thật khi request đến từ proxy tin cậy. Staging đặt `cloudfront-viewer-address` |

`ADMIN_PASSWORD_HASH` chỉ do script seed đọc (BR-A03), api không đọc. Bộ test đặt các ngưỡng nhỏ bằng biến môi trường để không phải gửi hàng nghìn request.

### 2.2 Tài khoản và mật khẩu admin

| Mã | Quy tắc |
|---|---|
| BR-A01 | Bản 1 có một tài khoản, username `admin`, lưu trong bảng `admin_users` (đã có ở migration `0000_init.sql`). Không có API tạo, đổi hay xoá tài khoản |
| BR-A02 | Hash theo D16: `scrypt$<N>$<r>$<p>$<salt b64>$<hash b64>`, base64 chuẩn có dấu `=`. Script sinh hash dùng `N=32768`, `r=8`, `p=3`, salt 16 byte ngẫu nhiên, khoá dẫn xuất 32 byte (`crypto.scrypt`, `maxmem` 64 MiB vì `128 × N × r` = 32 MiB đúng bằng mức mặc định). Khi kiểm tra, api đọc `N`, `r`, `p` từ chuỗi đã lưu; chuỗi sai dạng, `N` không phải luỹ thừa của 2 trong khoảng 2^14 → 2^17, `r` ngoài 1 → 16 hoặc `p` ngoài 1 → 16 thì coi như sai mật khẩu và log `admin.login.misconfigured` mức `error` (A-01) |
| BR-A03 | Script seed (`npm run db:seed -w @flashmart/api`): có `ADMIN_PASSWORD_HASH` đúng dạng BR-A02 thì upsert `admin` với hash đó (`ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`), để đổi mật khẩu chỉ cần đổi biến rồi chạy lại seed. Không có biến thì bỏ qua và log `db.seeded` có `admin_seeded=false`. Biến sai dạng thì seed dừng với mã 1, log không chứa giá trị |
| BR-A04 | Script in hash: `npm run admin:hash -w @flashmart/api`. Đọc mật khẩu từ stdin (bỏ một ký tự xuống dòng cuối `\n` hoặc `\r\n`), yêu cầu 12 → 128 ký tự (A-02), in đúng một dòng hash ra stdout, không in lại mật khẩu. Sai thì in lỗi ra stderr, thoát mã 1. Ví dụ: `Get-Content pw.txt \| npm.cmd run admin:hash -w @flashmart/api --silent` |
| BR-A05 | So khớp hash bằng `crypto.timingSafeEqual`. Username không tồn tại vẫn chạy một lần scrypt với cùng tham số trên một hash giả, để thời gian trả lời không cho biết username có tồn tại hay không |

### 2.3 Đăng nhập và JWT

| Mã | Quy tắc |
|---|---|
| BR-A10 | `POST /api/admin/login`, body JSON `{"username", "password"}`, tối đa 4 KiB. `username` khớp `^[A-Za-z0-9._-]{1,64}$`, `password` là chuỗi 1 → 128 ký tự, không có trường khác. Thứ tự: (1) rate limit theo IP (BR-A24); (2) kiểm body, sai trả 400 `invalid_request`; (3) kiểm mật khẩu (BR-A05), sai trả 401 `invalid_credentials` với cùng body cho username sai và mật khẩu sai; (4) trả 200 kèm token |
| BR-A11 | Token: JWT ký HS256 bằng `JWT_SECRET` (thư viện `jose`). Claim: `sub` = `admin_users.id`, `username`, `jti` = UUID v4 mới cho mỗi lần đăng nhập, `iat`, `exp = iat + 900` (15 phút, D16), `iss = "flashmart-api"`, `aud = "flashmart-admin"`. Phản hồi: `{"token": "<jwt>", "token_type": "Bearer", "expires_at": "<exp dạng ISO 8601 UTC>"}` |
| BR-A12 | Mọi route `/api/admin/*` trừ `/api/admin/login` cần header `Authorization: Bearer <jwt>` (chữ `Bearer` không phân biệt hoa thường, token tối đa 4096 ký tự). api kiểm bằng `jwtVerify` với `algorithms: ['HS256']`, đúng `iss`, `aud`, còn hạn (không có độ lệch cho phép). Thiếu header, sai dạng, sai chữ ký, `alg` khác (kể cả `none`), hết hạn, sai `iss` hoặc `aud`: trả 401 `unauthorized` kèm header `WWW-Authenticate: Bearer`, log `admin.auth.rejected` |
| BR-A13 | Không có refresh token, không có logout phía server: token hết hạn thì đăng nhập lại; đăng xuất là bỏ token ở trình duyệt. Đổi `JWT_SECRET` làm mọi token cũ mất hiệu lực (A-03) |
| BR-A14 | Người thực hiện (actor) của mọi thao tác admin lấy từ token đã kiểm: `actor_id` = `sub`, `actor_username` = `username`, `actor_session_id` = `jti`. api không đọc lại `admin_users` ở mỗi request |
| BR-A15 | Không bao giờ ghi vào log: mật khẩu, hash, token, `JWT_SECRET`, header `Authorization`. Redact `req.headers.authorization`, `*.password`, `*.token` của telemetry chỉ là lớp dự phòng |

### 2.4 IP thật và rate limit

| Mã | Quy tắc |
|---|---|
| BR-A20 | IP thật (`client_ip`) của một request: (1) `peer` = địa chỉ kết nối TCP, đổi dạng `::ffff:a.b.c.d` thành `a.b.c.d`. (2) `peer` không thuộc `TRUSTED_PROXY_CIDRS` thì `client_ip = peer`, bỏ qua mọi header. (3) `CLIENT_IP_HEADER=cloudfront-viewer-address`: lấy phần trước dấu `:` cuối cùng của header, bỏ `[` `]` nếu có, phải là IP hợp lệ; thiếu hoặc sai thì `client_ip = peer`. (4) `CLIENT_IP_HEADER=x-forwarded-for`: ghép mọi giá trị của header, tách theo dấu phẩy, đi từ phải sang trái, bỏ qua địa chỉ thuộc `TRUSTED_PROXY_CIDRS`; địa chỉ đầu tiên không tin cậy là `client_ip`; gặp giá trị không phải IP thì dừng và lấy địa chỉ hợp lệ liền trước (ban đầu là `peer`); mọi địa chỉ đều tin cậy thì lấy địa chỉ trái nhất; không có header thì `client_ip = peer` |
| BR-A21 | Lý do của BR-A20: Caddy ghi đè `X-Forwarded-For` bằng địa chỉ nó thấy (S1-10-gateway.md BR-G20), nên ở local header này đáng tin khi request đến từ Caddy. Ở staging, Caddy chỉ thấy địa chỉ của CloudFront, IP thật nằm trong `CloudFront-Viewer-Address`. Mỗi môi trường chỉ đọc đúng một header, nên ở local người dùng không giả được IP bằng `CloudFront-Viewer-Address`. IPv6 tính theo nguyên địa chỉ (A-04) |
| BR-A22 | Bộ đếm cửa sổ cố định trong Redis, bắt đầu từ request đầu tiên của cửa sổ: trong một `MULTI`/`EXEC` chạy `INCR <key>`, `EXPIRE <key> <RATE_LIMIT_WINDOW_SECONDS> NX`, `PTTL <key>`. Đếm cả request bị từ chối; cửa sổ không bị kéo dài. Key: `ratelimit:orders:{customer_ref}`, `ratelimit:orders-ip:{client_ip}` (architecture.md mục 6), `ratelimit:admin-login-ip:{client_ip}` |
| BR-A23 | `POST /api/orders`: sau khi body hợp lệ (400 `invalid_order` không bị đếm), một lần `MULTI` tăng cả hai bộ đếm `orders` và `orders-ip`. Vượt ngưỡng nào (`count > RATE_LIMIT_ORDERS_PER_CUSTOMER` hoặc `count > RATE_LIMIT_ORDERS_PER_IP`) thì trả 429 (BR-A25), không mở transaction, không trừ tồn kho, không gọi payment-mock. Vượt cả hai thì `limit` là `customer`, `Retry-After` lấy TTL lớn hơn |
| BR-A24 | `POST /api/admin/login`: tăng `admin-login-ip` trước khi đọc body; vượt `RATE_LIMIT_LOGIN_PER_IP` thì 429 kể cả khi mật khẩu đúng. Đăng nhập thành công không xoá bộ đếm |
| BR-A25 | Phản hồi 429: header `Retry-After` = `ceil(PTTL / 1000)` giây, tối thiểu 1; `Cache-Control: private, no-store`; body `{"error": "rate_limited", "limit": "customer" \| "ip", "retry_after_seconds": <cùng số>, "request_id": "..."}` |
| BR-A26 | Redis lỗi hoặc quá `commandTimeout` 500 ms (`apps/api/src/redis.ts`): cho request đi tiếp (fail open, D17), log `ratelimit.error` mức `warn`, tăng `flashmart_ratelimit_errors_total{limiter}`. Đặt hàng vẫn an toàn vì tồn kho luôn được kiểm trong PostgreSQL |
| BR-A27 | Ngưỡng mặc định chọn theo tải k6 (architecture.md mục 11): `flash-sale` gấp 10 baseline, khoảng 7,5 đơn mỗi giây (450 mỗi phút) từ một IP, dưới 1200. Mỗi `customer_ref` tối đa 10 đơn mỗi phút, nên kịch bản k6 phải giữ mỗi VU dưới mức này (I-04). Bài test `capacity` (S6-08) tăng `RATE_LIMIT_ORDERS_PER_IP` bằng biến môi trường (A-05) |

### 2.5 Đổi giá và tồn kho

`PATCH /api/admin/products/:id`, body JSON tối đa 4 KiB, không có trường lạ, có ít nhất một trong hai trường:

| Trường | Kiểu | Quy tắc |
|---|---|---|
| `price_vnd` | integer 1 → 20 000 000 | Giá thường mới. Trần 20 triệu để đơn lớn nhất (10 dòng × 10 cái) vẫn vừa kiểu `integer` của `orders.total_vnd` (A-06) |
| `stock_delta` | integer khác 0, −1 000 000 → 1 000 000 | Số cái cộng thêm (dương) hoặc bớt đi (âm) |

| Mã | Quy tắc |
|---|---|
| BR-A30 | `:id` không phải UUID hoặc không có sản phẩm: 404 `product_not_found`. Body sai: 400 `invalid_request` kèm `problems` (chỉ đường dẫn và thông báo, không chép giá trị) |
| BR-A31 | Một transaction: `SELECT ... FROM products JOIN inventory ... WHERE products.id = $1 FOR NO KEY UPDATE` lấy giá trị cũ (`FOR NO KEY UPDATE`, không dùng `FOR UPDATE`: `FOR UPDATE` của dòng `products` chặn khoá `FOR KEY SHARE` mà khoá ngoại của `order_items` cần khi đặt hàng, làm admin và checkout deadlock, AUD-backend-01) và khoá hai dòng; đổi giá thì `UPDATE products SET price_vnd = $2, updated_at = now()`; đổi tồn kho thì `UPDATE inventory SET initial = initial + $d, available = available + $d, updated_at = now() WHERE product_id = $1 AND available + $d BETWEEN 0 AND 10000000 RETURNING initial, available`; commit |
| BR-A32 | Tồn kho đổi theo delta trên cả `initial` và `available` (D18, payments-and-jobs.md I-05). Nhờ vậy `initial − available` vẫn bằng số cái đang bị giữ hoặc đã bán, và công thức `flashmart_inventory_oversold_units = max(0, đã_bán − initial)` (payments-and-jobs.md mục 6.6) không báo sai |
| BR-A33 | `available + stock_delta` phải nằm trong 0 → 10 000 000. Âm nghĩa là admin muốn bớt cả những cái khách đang giữ: trả 409 `stock_out_of_range` kèm `available` hiện tại, rollback, không đổi giá dù body có giá. Nếu cho âm, `initial` sẽ nhỏ hơn số đã bán và `InventoryOversold` bắn nhầm |
| BR-A34 | Đơn đang `pending_payment` không bị ảnh hưởng: tồn kho họ giữ đã nằm ngoài `available`. Đổi giá không đổi `order_items.unit_price_vnd` của đơn đã tạo |
| BR-A35 | Không có giá trị nào đổi (`price_vnd` bằng giá hiện tại và không có `stock_delta`): trả 200 với `changed: []`, không ghi audit, không xoá cache, không tạo job (`cdn_invalidation: "not_needed"`) |
| BR-A36 | Phản hồi 200: `AdminProduct` (mục 3.3) kèm `changed` (tập con của `["price_vnd", "stock"]`) và `cdn_invalidation` (`queued`, `enqueue_failed`, `not_needed`) |

### 2.6 Tạo flash sale

`POST /api/admin/flash-sales`, body JSON tối đa 4 KiB, đủ 5 trường, không có trường lạ:

| Trường | Kiểu | Quy tắc |
|---|---|---|
| `product_id` | uuid | Sản phẩm có thật, không thì 404 `product_not_found` |
| `sale_price_vnd` | integer 1 → 20 000 000 | Nhỏ hơn `products.price_vnd` lúc tạo |
| `starts_at`, `ends_at` | date-time ISO 8601 có múi giờ | `starts_at < ends_at`; `ends_at > now`; `ends_at − starts_at ≤ 31 ngày`. `starts_at` đã qua thì sale chạy ngay |
| `per_order_limit` | integer 1 → 10 | Số cái tối đa của sản phẩm này trong một đơn khi sale đang chạy (`MAX_QUANTITY` của đơn là 10) |

| Mã | Quy tắc |
|---|---|
| BR-A40 | Lỗi kiểu, khoảng, thứ tự thời gian: 400 `invalid_request` kèm `problems` |
| BR-A41 | Một transaction: `SELECT price_vnd FROM products WHERE id = $1 FOR NO KEY UPDATE` (khoá để hai lệnh tạo sale cùng sản phẩm, hoặc một lệnh tạo sale và một lần đổi sản phẩm BR-A31, chạy lần lượt; `FOR NO KEY UPDATE`, không dùng `FOR UPDATE`: `FOR UPDATE` chặn khoá `FOR KEY SHARE` mà khoá ngoại của `order_items` cần, nên checkout sản phẩm đó phải chờ lệnh tạo sale, REM-05); `sale_price_vnd >= price_vnd` thì 409 `sale_price_not_lower` kèm `price_vnd`; có sale khác của cùng sản phẩm giao thời gian (`starts_at < $ends_at AND ends_at > $starts_at`, kể cả sale đã kết thúc) thì 409 `flash_sale_overlap` kèm `flash_sale_id`; không thì `INSERT` rồi commit |
| BR-A42 | Không cho hai sale chồng thời gian vì code đặt hàng và trang sản phẩm chỉ lấy một sale (`apps/api/src/orders.ts` và `catalog.ts` dùng `find`), nên khi chồng nhau giá sale sẽ phụ thuộc thứ tự dòng |
| BR-A43 | Sau commit: xoá Redis `product:{id}` (view sản phẩm có trường `flash_sale` là sale đang chạy hoặc sắp tới), rồi tạo ba job `cdn-invalidation` với `reason=flash_sale`: một job chạy ngay, để trang sản phẩm đang cache hiện ngay sale sắp tới (D35); một job `delay = max(0, starts_at − now)` và một job `delay = max(0, ends_at − now)` (D5, BR-A51) |
| BR-A44 | Phản hồi 201: `FlashSale` (mục 3.3) kèm `cdn_invalidation` (`scheduled` khi cả ba job được tạo, `enqueue_failed` khi có ít nhất một job lỗi; job lỗi không ngăn hai job còn lại). Bản 1 không có API sửa hay xoá flash sale (A-07) |

### 2.7 Xoá cache sau thay đổi

| Mã | Quy tắc |
|---|---|
| BR-A50 | Chỉ sau commit (architecture.md mục 5.5, D12): (1) `DEL product:{id}`; (2) tạo job. Giá hoặc tồn kho đổi: một job `cdn-invalidation` chạy ngay, payload `{"product_id", "reason": "product_updated", "requested_at": <lúc commit>, "request_id"}` (payments-and-jobs.md mục 6.5, `jobId` tự sinh, attempts và backoff theo mục 6.1) |
| BR-A51 | Hai job hẹn giờ của flash sale: `requested_at` là mốc giá đổi (`starts_at` hoặc `ends_at`), không phải lúc tạo sale, để `lag_ms` của `cdn.invalidation.succeeded` đo đúng độ trễ từ lúc giá đổi (thay đổi tương ứng ở payments-and-jobs.md mục 6.5). Job chạy ngay lúc tạo sale (D35): `requested_at` là lúc commit, như BR-A50. Ba giá trị khác nhau, nên `CallerReference` của CloudFront cũng khác nhau (payments-and-jobs.md BR-P85, D33) |
| BR-A52 | `DEL` lỗi (Redis lỗi hoặc quá 500 ms): log `cache.invalidate_failed` mức `warn`, vẫn tạo job, vẫn trả thành công. Bản cũ trong Redis hết hạn sau tối đa 60 giây |
| BR-A53 | Tạo job lỗi hoặc quá 1 giây (`ENQUEUE_TIMEOUT_MS` của producer trong `packages/jobs`): log `job.enqueue_failed` mức `error` (có `queue`, `product_id`), tăng `flashmart_queue_enqueue_failures_total{queue="cdn-invalidation"}`, vẫn trả thành công vì thay đổi đã commit (D12). Phản hồi báo `cdn_invalidation: "enqueue_failed"` để giao diện admin cảnh báo; khắc phục bằng job `reason=manual` theo runbook |
| BR-A54 | Đổi giá ở local: worker chỉ revalidate Next.js và ghi log danh sách path CloudFront (`CDN_INVALIDATION_MODE=log`, D14). Trang sản phẩm có giá mới ngay sau khi job chạy xong, không phải chờ `revalidate = 600` |

### 2.8 Audit log (S1-14)

| Mã | Quy tắc |
|---|---|
| BR-A60 | Mỗi thay đổi đã commit ghi đúng một dòng audit, sau commit, mức `info`, theo quy ước BR-P90 (`event` và `msg` bằng tên sự kiện; logger tự thêm `time`, `service`, `env`, `version`, `request_id`). Không ghi audit cho request bị từ chối (4xx) hoặc không đổi gì (BR-A35) |
| BR-A61 | Trường phẳng (không lồng object) để `\| json` của LogQL và `ConvertFrom-Json` đọc thẳng. Mọi sự kiện `admin.*` của thao tác có `actor_id`, `actor_username`, `actor_session_id` (BR-A14) |
| BR-A62 | `admin.product.updated` luôn có đủ giá trị cũ và mới của cả giá và tồn kho, kể cả trường không đổi; `changed` cho biết trường nào đổi. Một request đổi cả giá và tồn kho ghi một dòng |
| BR-A63 | Audit log là log ứng dụng: giữ theo chính sách Loki (7 ngày, plan S3-01) và không có bảng audit trong database ở bản 1 (A-08) |

Trường của hai sự kiện audit (ngoài trường chung):

| Sự kiện | Trường |
|---|---|
| `admin.product.updated` | `actor_id`, `actor_username`, `actor_session_id`, `product_id`, `product_sku`, `changed`, `old_price_vnd`, `new_price_vnd`, `stock_delta` (0 nếu không đổi), `old_initial`, `new_initial`, `old_available`, `new_available`, `cdn_invalidation` |
| `admin.flash_sale.created` | `actor_id`, `actor_username`, `actor_session_id`, `flash_sale_id`, `product_id`, `product_sku`, `price_vnd` (giá thường lúc tạo), `sale_price_vnd`, `starts_at`, `ends_at`, `per_order_limit`, `cdn_invalidation` |

Ví dụ một dòng (đã xuống dòng cho dễ đọc; log thật là một dòng):

```json
{"level":"info","time":"2027-01-05T09:30:12.345Z","service":"api","env":"local","version":"0.1.0",
 "request_id":"6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77","event":"admin.product.updated","msg":"admin.product.updated",
 "actor_id":"0b5c8a52-2a7e-4a8e-9d43-3c0f6f4f1e21","actor_username":"admin","actor_session_id":"9d2f6f0e-8c1b-4b43-a1a0-6b7e5c4d3f21",
 "product_id":"b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c","product_sku":"FM-0002","changed":["price_vnd"],
 "old_price_vnd":690000,"new_price_vnd":590000,"stock_delta":0,"old_initial":5000,"new_initial":5000,
 "old_available":4990,"new_available":4990,"cdn_invalidation":"queued"}
```

Câu LogQL cho AC của plan (chạy được khi Loki và Alloy có ở Sprint 3; Alloy gắn label `service`):

```logql
{service="api"} |= "admin.product.updated" | json | event="admin.product.updated" and product_sku="FM-0002"
  | line_format "{{.time}} {{.actor_username}} ({{.actor_session_id}}) {{.old_price_vnd}} -> {{.new_price_vnd}}"
```

Bản tương đương ở Sprint 1, trên stdout của api ghi ra file:

```powershell
Get-Content api.log | ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.event -eq 'admin.product.updated' -and $_.product_sku -eq 'FM-0002' } |
  Select-Object time, actor_username, actor_session_id, old_price_vnd, new_price_vnd
```

## 3. Hợp đồng API và dữ liệu

Chi tiết schema, ví dụ và mọi mã lỗi ở [api-openapi.yaml](api-openapi.yaml). Mọi lỗi của api có dạng `{"error": "<mã>", "request_id": "...", ...}` (`apps/api/src/http.ts`), phản hồi luôn có header `x-request-id`.

### 3.1 Route mới

| Method và path | Xác thực | Thành công | Lỗi | `Cache-Control` | Label `route` |
|---|---|---|---|---|---|
| `POST /api/admin/login` | Không | 200 `LoginResponse` | 400 `invalid_request`, 401 `invalid_credentials`, 413 `payload_too_large`, 429 `rate_limited` | `private, no-store` | `/api/admin/login` |
| `GET /api/admin/products` | Bearer | 200 `{"products": AdminProduct[]}` | 401 `unauthorized` | `private, no-store` | `/api/admin/products` |
| `PATCH /api/admin/products/:id` | Bearer | 200 `AdminProductUpdate` | 400 `invalid_request`, 401, 404 `product_not_found`, 409 `stock_out_of_range` | `private, no-store` | `/api/admin/products/:id` |
| `POST /api/admin/flash-sales` | Bearer | 201 `FlashSaleCreated` | 400 `invalid_request`, 401, 404 `product_not_found`, 409 `sale_price_not_lower`, 409 `flash_sale_overlap` | `private, no-store` | `/api/admin/flash-sales` |

- Thứ tự middleware ở route có xác thực: kiểm token (401) trước khi đọc body, để request không có token không tốn công parse.
- Lỗi 5xx của route admin giữ `private, no-store` (error handler hiện có không đổi header `private`).
- `GET /api/admin/products` đọc thẳng PostgreSQL, không qua Redis hay CloudFront (behavior `/api/*` là CachingDisabled), nên admin luôn thấy giá trị vừa đổi. Trả cả 50 sản phẩm theo `sku`, không phân trang (bản 1 không tạo thêm sản phẩm).

### 3.2 Thay đổi ở route có sẵn

| Route | Thay đổi |
|---|---|
| `POST /api/orders` | Thêm 429 `rate_limited` (BR-A23, BR-A25). Các mã khác giữ như code hiện tại (D10) |
| Mọi route | Không đổi `Cache-Control` của bảng architecture.md mục 6 |

### 3.3 Schema

| Schema | Trường |
|---|---|
| `LoginResponse` | `token` (string), `token_type` (`Bearer`), `expires_at` (date-time) |
| `AdminProduct` | `id`, `sku`, `name`, `price_vnd`, `initial`, `available`, `updated_at` (lấy `max` của `products.updated_at` và `inventory.updated_at`), `flash_sales` (mảng `FlashSale` chưa kết thúc, theo `starts_at`) |
| `AdminProductUpdate` | `AdminProduct` + `changed` + `cdn_invalidation` |
| `FlashSale` | `id`, `product_id`, `sale_price_vnd`, `starts_at`, `ends_at`, `per_order_limit` |
| `FlashSaleCreated` | `FlashSale` + `cdn_invalidation` (`scheduled`, `enqueue_failed`) |
| `RateLimited` | `error` (`rate_limited`), `limit` (`customer`, `ip`), `retry_after_seconds`, `request_id` |

## 4. Luồng và trạng thái

### 4.1 Đổi giá đến lúc trang hiện giá mới

```
admin (trình duyệt)        api                          Redis / BullMQ           worker              web :9401 / CloudFront
  │ PATCH /api/admin/products/:id (Bearer)
  │──────────────────────────►│ kiểm JWT, kiểm body
  │                           │ BEGIN; SELECT … FOR NO KEY UPDATE; UPDATE products / inventory; COMMIT
  │                           │ DEL product:{id} ──────────►│
  │                           │ add cdn-invalidation ──────►│ (reason=product_updated)
  │                           │ log admin.product.updated
  │◄── 200 changed, cdn_invalidation=queued ─────────────────│
  │                                                         │──► job ──────────►│ POST /internal/revalidate {"tags":["product:{id}"]}
  │                                                                             │ CreateInvalidation 4 path (staging) / log (local)
```

Thứ tự từ trong ra ngoài (Redis, Next.js, CloudFront) theo architecture.md mục 5.5; worker làm hai bước sau theo payments-and-jobs.md BR-P84 → BR-P87.

### 4.2 Flash sale

```
tạo sale lúc T0 ─────────────────── starts_at ──────────────────────── ends_at
   │ COMMIT, DEL product:{id}       │ job cdn-invalidation chạy        │ job cdn-invalidation chạy
   │ add 1 job ngay + 2 job (delay) │ trang hiện giá sale              │ trang về giá thường
   │ job ngay chạy: trang hiện "Flash sale … từ …"
```

View sản phẩm trong Redis đã có `flash_sale` (sale sắp tới) và web tự so `starts_at`, `ends_at` với giờ hiện tại khi render (S1-09-web.md BR-W12). Nhưng trang sản phẩm có thể đang nằm trong cache của Next.js (600 giây) và của CloudFront, nên chỉ xoá Redis thì người mua chưa thấy sale sắp tới. Vì vậy job chạy ngay xoá hai lớp cache đó lúc tạo sale (D35), và hai job hẹn giờ xoá lại ở hai mốc giá đổi (D5).

### 4.3 Rate limit đặt hàng

```
POST /api/orders → parse, zod (400) → client_ip (BR-A20) → MULTI INCR ×2 (BR-A22)
   ├─ Redis lỗi → ratelimit.error, cho qua ───────────────┐
   ├─ vượt ngưỡng → 429 rate_limited, Retry-After          │
   └─ trong ngưỡng ───────────────────────────────────────┴→ transaction giữ tồn kho (S1-04)
```

### 4.4 Đăng nhập

```
POST /api/admin/login → INCR admin-login-ip → >5: 429
   → zod (400) → đọc admin_users → scrypt + timingSafeEqual (BR-A05) → sai: 401
   → ký JWT 15 phút → 200
```

## 5. Tình huống lỗi

| # | Tình huống | HTTP | Dữ liệu | Metric | Log |
|---|---|---|---|---|---|
| 1 | Đăng nhập sai username hoặc mật khẩu | 401 `invalid_credentials` | | `flashmart_admin_login_attempts_total{result="failure"}` +1 | `admin.login.failed` (`reason`: `unknown_user`, `wrong_password`) |
| 2 | Đăng nhập vượt ngưỡng IP | 429 | | `{result="rate_limited"}` +1 | `admin.login.rate_limited` |
| 3 | Body đăng nhập sai | 400 `invalid_request` | | `{result="invalid"}` +1 | |
| 4 | Hash trong database sai dạng | 401 `invalid_credentials` | | `{result="failure"}` +1 | `admin.login.misconfigured` (error) |
| 5 | Thiếu, sai hoặc hết hạn token | 401 `unauthorized` | Không đổi | | `admin.auth.rejected` (`reason`: `missing_token`, `invalid_token`, `expired`) |
| 6 | Giảm tồn kho quá số còn lại | 409 `stock_out_of_range` | Rollback | | (access log) |
| 7 | Sale chồng thời gian, giá sale không thấp hơn | 409 `flash_sale_overlap`, `sale_price_not_lower` | Rollback | | (access log) |
| 8 | Hai admin đổi cùng sản phẩm cùng lúc | 200 cả hai, lần lượt | Khoá dòng làm hai thay đổi nối tiếp; `old_*` của lần sau là `new_*` của lần trước | | 2 dòng audit |
| 9 | `DEL product:{id}` lỗi | 200 / 201 | Đã commit | | `cache.invalidate_failed` |
| 10 | Tạo job lỗi | 200 / 201, `cdn_invalidation: "enqueue_failed"` | Đã commit | `flashmart_queue_enqueue_failures_total{queue}` +1 | `job.enqueue_failed` |
| 11 | Redis lỗi khi kiểm rate limit | Xử lý bình thường | | `flashmart_ratelimit_errors_total{limiter}` +1 | `ratelimit.error` |
| 12 | PostgreSQL lỗi | 500 `internal_error`, `private, no-store` | Rollback | | error handler ghi `err` |
| 13 | Đặt hàng vượt rate limit | 429 | Không có đơn | `flashmart_checkout_rejected_total{reason="rate_limited"}` +1 | `checkout.rejected` (`reason=rate_limited`, `limit`) |

Mã `admin.auth.rejected` dùng `expired` khi `jose` báo `ERR_JWT_EXPIRED`, `missing_token` khi không có header hoặc sai dạng `Bearer`, còn lại `invalid_token`.

## 6. Metric và log

### 6.1 Metric mới (nguồn: api)

| Metric | Loại | Label | Ghi khi |
|---|---|---|---|
| `flashmart_admin_login_attempts_total` | counter | `result` (`success`, `failure`, `rate_limited`, `invalid`) | Mỗi `POST /api/admin/login`, đúng một lần |
| `flashmart_ratelimit_errors_total` | counter | `limiter` (`orders`, `admin_login`) | BR-A26 |
| `flashmart_queue_enqueue_failures_total` | counter | `queue` (`order-expiry`, `order-paid`, `cdn-invalidation`: ba queue api tạo job; series có sẵn với giá trị 0) | Mọi lần api tạo job lỗi hoặc quá 1 giây (D12, D34), kể cả `order-expiry` và `order-paid`. Producer của `packages/jobs` đặt và tăng metric này |
| `flashmart_admin_actions_total` | counter | `action` (`product_update`, `flash_sale_create`) | Sau commit, khi có thay đổi |

- Alert `AdminLoginFailuresHigh` (plan mục 6, "hơn 10 lần đăng nhập admin sai trong 5 phút", S4-13) nên dùng `sum(increase(flashmart_admin_login_attempts_total{result=~"failure|rate_limited"}[5m])) > 10`. Phải tính cả `rate_limited`: với ngưỡng 5 lần mỗi phút, một IP chỉ tạo được tối đa 5 lần `failure` mỗi phút, phần còn lại thành 429 (Q-03).
- Alert `InventoryOversold` dùng `flashmart_inventory_oversold_units{sku}` của worker (payments-and-jobs.md mục 6.6). Phần của S1-08 là giữ đúng bất biến ở BR-A32, BR-A33.
- Metric có sẵn được dùng thêm: `flashmart_checkout_rejected_total{reason="rate_limited"}`; `flashmart_db_query_duration_seconds{query}` với tên `admin_get_user`, `admin_list_products`, `admin_list_flash_sales`, `admin_lock_product`, `admin_update_price`, `admin_update_stock`, `admin_lock_product_for_sale`, `admin_find_overlapping_sale`, `admin_insert_flash_sale`; `flashmart_redis_command_duration_seconds{command}` với `ratelimit` (cả khối `MULTI`) và `del`.
- Không label nào chứa username, IP, `customer_ref`, id sản phẩm hay `sku` (architecture.md mục 7.1). `sku` chỉ là label ở gauge tồn kho của worker, đã có giới hạn 50 series.

### 6.2 Sự kiện log mới (nguồn: api)

| Sự kiện | Mức | Khi nào | Trường bắt buộc |
|---|---|---|---|
| `admin.login.succeeded` | info | Đăng nhập thành công | `actor_id`, `actor_username`, `actor_session_id`, `expires_at` |
| `admin.login.failed` | warn | Mục 5 dòng 1 | `reason` |
| `admin.login.rate_limited` | warn | Mục 5 dòng 2 | `retry_after_s` |
| `admin.login.misconfigured` | error | Mục 5 dòng 4 | `actor_username` |
| `admin.auth.rejected` | warn | Mục 5 dòng 5 | `reason`, `route` |
| `admin.product.updated` | info | BR-A60, BR-A62 | Bảng mục 2.8 |
| `admin.flash_sale.created` | info | BR-A60 | Bảng mục 2.8 |
| `cache.invalidate_failed` | warn | BR-A52 | `cache` (`product`), `product_id`, `err` |
| `ratelimit.error` | warn | BR-A26 | `limiter`, `err` |
| `checkout.rejected` (có sẵn) | info | Thêm `reason=rate_limited` | `reason`, `code`, `limit`, `retry_after_s` |
| `job.enqueue_failed` (payments-and-jobs.md mục 7.2) | error | BR-A53 | `queue`, `product_id`, `err` |

Không ghi `customer_ref`, `client_ip`, username đã gõ khi đăng nhập sai, token, mật khẩu (BR-A15, payments-and-jobs.md BR-P92).

## 7. Tiêu chí chấp nhận

Test tích hợp chạy api thật với PostgreSQL và Redis của instance riêng, đặt ngưỡng nhỏ bằng biến môi trường (ví dụ `RATE_LIMIT_ORDERS_PER_CUSTOMER=3`, `RATE_LIMIT_ORDERS_PER_IP=5`, `RATE_LIMIT_LOGIN_PER_IP=3`, `RATE_LIMIT_WINDOW_SECONDS=2`). "Hàng đợi" là queue `cdn-invalidation` trong Redis test. Token sai được tạo bằng `jose` trong test.

### 7.1 S1-08

**AC-S1-08-01** Đăng nhập đúng (BR-A10, BR-A11)
- Given seed đã chạy với `ADMIN_PASSWORD_HASH` của mật khẩu P (in bằng script BR-A04)
- When `POST /api/admin/login` với `admin` và P
- Then 200, `Cache-Control: private, no-store`, body khớp `LoginResponse`; JWT có `alg=HS256`, `iss=flashmart-api`, `aud=flashmart-admin`, `exp − iat = 900`, `jti` là UUID; `flashmart_admin_login_attempts_total{result="success"}` +1; log `admin.login.succeeded` không chứa token hay P

**AC-S1-08-02** Đăng nhập sai không lộ username (BR-A05, BR-A10)
- Given như AC-S1-08-01
- When đăng nhập với `admin` và mật khẩu sai; rồi với `nobody` và P
- Then cả hai trả 401 với cùng body `{"error":"invalid_credentials", "request_id": ...}`; `{result="failure"}` +2; log `admin.login.failed` có `reason=wrong_password` rồi `unknown_user`, không có mật khẩu hay username đã gõ

**AC-S1-08-03** Giới hạn đăng nhập theo IP (BR-A24, BR-A25)
- Given `RATE_LIMIT_LOGIN_PER_IP=3`, `RATE_LIMIT_WINDOW_SECONDS=2`
- When gửi 3 lần mật khẩu sai, lần thứ 4 với mật khẩu đúng; chờ hết cửa sổ rồi đăng nhập đúng
- Then 3 lần đầu 401, lần 4 là 429 có `Retry-After` từ 1 tới 2, body khớp `RateLimited` với `limit=ip`; `{result="rate_limited"}` +1; sau cửa sổ trả 200

**AC-S1-08-04** Route admin cần token hợp lệ (BR-A12)
- Given token hợp lệ T
- When gọi `GET /api/admin/products` với: T; không có header; `Basic` thay cho `Bearer`; token hết hạn; token ký bằng secret khác; token `alg: none`; token sửa payload; token đúng chữ ký nhưng `aud` khác
- Then chỉ T trả 200; các lần khác 401 `unauthorized` có `WWW-Authenticate: Bearer` và log `admin.auth.rejected` đúng `reason`; mọi phản hồi có `private, no-store`; không dòng log nào chứa giá trị header `Authorization`

**AC-S1-08-05** Script hash và seed (BR-A02 → BR-A04)
- Given mật khẩu 20 ký tự trong một file
- When chạy script hash bằng stdin, đặt kết quả vào `ADMIN_PASSWORD_HASH`, chạy seed hai lần, rồi đổi sang hash của mật khẩu khác và chạy seed lần ba
- Then script in đúng một dòng khớp `^scrypt\$32768\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$`, không in mật khẩu; hai lần seed đầu không lỗi và có đúng một dòng `admin`; sau lần ba chỉ mật khẩu mới đăng nhập được. Mật khẩu 11 ký tự làm script thoát mã 1

**AC-S1-08-06** Đổi giá tạo job xoá cache (BR-A31, BR-A50; AC chính của plan)
- Given sản phẩm X giá 690000, key `product:X` đang có trong Redis, queue `cdn-invalidation` rỗng
- When `PATCH /api/admin/products/X` với `{"price_vnd": 590000}` và `x-request-id: R`
- Then 200 với `price_vnd=590000`, `changed=["price_vnd"]`, `cdn_invalidation="queued"`; `products.price_vnd` và `updated_at` đã đổi; key `product:X` không còn; queue có đúng một job với payload `{"product_id": X, "reason": "product_updated", "request_id": R, "requested_at": ...}`; `GET /api/public/products/X` sau đó là cache miss và trả 590000

**AC-S1-08-07** Đổi tồn kho theo delta (BR-A31 → BR-A34)
- Given X có `initial=5000`, `available=4990` (một đơn `pending_payment` giữ 10 cái)
- When PATCH `{"stock_delta": 50}`; rồi `{"stock_delta": -5040}`; rồi `{"stock_delta": -5041}`
- Then lần 1: `initial=5050`, `available=5040`, `initial − available` vẫn 10, có job; lần 2: `initial=10`, `available=0`; lần 3: 409 `stock_out_of_range` có `available=0`, database không đổi, không có job. Đơn đang chờ vẫn `pending_payment`

**AC-S1-08-08** Bất biến cho InventoryOversold (BR-A32, BR-A33)
- Given worker chạy (S1-07), X có đơn `pending_payment` và `paid`
- When admin tăng rồi giảm tồn kho X nhiều lần, kể cả giảm về `available=0`
- Then sau mỗi lần, `flashmart_inventory_oversold_units{sku="<sku của X>"}` vẫn là 0 ở lần đọc `/metrics` kế tiếp của worker

**AC-S1-08-09** Body sai của PATCH (BR-A30, BR-A35)
- Given X tồn tại
- When gửi lần lượt: `{}`; `{"price_vnd": 0}`; `{"price_vnd": 20000001}`; `{"price_vnd": 1.5}`; `{"price_vnd": "590000"}`; `{"stock_delta": 0}`; `{"stock": 10}`; id không phải UUID; UUID không tồn tại; `{"price_vnd": <giá hiện tại>}`
- Then 8 lần đầu 400 `invalid_request` có `problems` (riêng id sai dạng là 404); UUID lạ 404 `product_not_found`; lần cuối 200 với `changed=[]`, `cdn_invalidation="not_needed"`; database, Redis và queue không đổi ở mọi lần

**AC-S1-08-10** Tạo flash sale (BR-A41, BR-A43, D5, D35)
- Given sản phẩm Y giá 790000, không có sale
- When `POST /api/admin/flash-sales` với `sale_price_vnd=590000`, `starts_at = now + 2 phút`, `ends_at = now + 1 giờ`, `per_order_limit=2`
- Then 201 khớp `FlashSaleCreated`, `cdn_invalidation="scheduled"`; có dòng `flash_sales` đúng giá trị; key `product:Y` bị xoá; queue có 3 job `reason=flash_sale` cho Y: một job không delay với `requested_at` là lúc commit (D35), và hai job `delayed` đến hạn khoảng 120 giây và 3600 giây sau (sai số 5 giây) với `requested_at` bằng `starts_at` và `ends_at`

**AC-S1-08-11** Flash sale không hợp lệ (BR-A40, BR-A41)
- Given Y đã có sale của AC-S1-08-10
- When gửi: `ends_at` bằng `starts_at`; `ends_at` đã qua; dài 32 ngày; `per_order_limit=0`; `per_order_limit=11`; `sale_price_vnd=790000`; `product_id` lạ; một sale của Y bắt đầu trong lúc sale cũ đang chạy
- Then 5 lần đầu 400 `invalid_request`; giá sale bằng giá thường 409 `sale_price_not_lower`; sản phẩm lạ 404; chồng thời gian 409 `flash_sale_overlap` có `flash_sale_id`; không có dòng `flash_sales` hay job mới

**AC-S1-08-12** Vượt rate limit theo `customer_ref` trả 429 (BR-A22, BR-A23, BR-A25; AC chính của plan)
- Given `RATE_LIMIT_ORDERS_PER_CUSTOMER=3`, `RATE_LIMIT_ORDERS_PER_IP=100`, cửa sổ 2 giây
- When gửi 4 đơn hợp lệ với cùng `customer_ref` C; một đơn với `customer_ref` khác; chờ hết cửa sổ rồi gửi lại với C
- Then 3 đơn đầu 201; đơn thứ 4 là 429 với `Retry-After`, `Cache-Control: private, no-store`, body `limit=customer`; không có đơn thứ 4 trong database, `available` không đổi, payment-mock giả không nhận request thứ 4; `flashmart_checkout_rejected_total{reason="rate_limited"}` +1; `http_server_request_duration_seconds_count{route="/api/orders", status_code="429"}` +1; `PTTL` của `ratelimit:orders:C` không quá 2000; đơn với ref khác và đơn sau cửa sổ đều 201

**AC-S1-08-13** Giới hạn theo IP và header giả (BR-A20, BR-A21)
- Given `RATE_LIMIT_ORDERS_PER_CUSTOMER=100`, `RATE_LIMIT_ORDERS_PER_IP=5`
- When (a) `TRUSTED_PROXY_CIDRS=192.0.2.1/32` (test không phải proxy), gửi 6 đơn với 6 `customer_ref` khác nhau, mỗi đơn một `X-Forwarded-For` ngẫu nhiên; (b) mặc định (loopback tin cậy), gửi 6 đơn có `X-Forwarded-For: 198.51.100.7` và 1 đơn có `X-Forwarded-For: 198.51.100.8`; (c) như (b) nhưng `CLIENT_IP_HEADER=cloudfront-viewer-address`, các đơn có `CloudFront-Viewer-Address: 203.0.113.9:4431`, và `X-Forwarded-For` đổi mỗi lần
- Then (a) đơn thứ 6 bị 429 `limit=ip`, Redis có `ratelimit:orders-ip:127.0.0.1`; (b) đơn thứ 6 của 198.51.100.7 bị 429, đơn của 198.51.100.8 là 201; (c) đơn thứ 6 bị 429 dù `X-Forwarded-For` đổi, key là `ratelimit:orders-ip:203.0.113.9`

**AC-S1-08-14** Redis lỗi thì cho qua (BR-A26)
- Given api trỏ Redis tới một cổng không có Redis
- When đặt một đơn hợp lệ; đăng nhập đúng
- Then đơn 201 (tồn kho vẫn trừ trong PostgreSQL), đăng nhập 200; `flashmart_ratelimit_errors_total{limiter="orders"}` và `{limiter="admin_login"}` mỗi cái +1; log `ratelimit.error` mức `warn`; thời gian thêm do Redis không quá 600 ms

**AC-S1-08-15** Tạo job lỗi không làm hỏng request (BR-A52, BR-A53, D12)
- Given api kết nối PostgreSQL bình thường nhưng Redis không truy cập được
- When đổi giá X
- Then 200 với `cdn_invalidation="enqueue_failed"`; giá đã đổi trong database; `flashmart_queue_enqueue_failures_total{queue="cdn-invalidation"}` +1; log `cache.invalidate_failed` và `job.enqueue_failed`; vẫn có `admin.product.updated` với `cdn_invalidation="enqueue_failed"`

**AC-S1-08-16** Không cache, không cookie trên route admin (mục 3.1)
- Given token hợp lệ
- When gọi mọi route `/api/admin/*` (thành công, 4xx và một 500 do PostgreSQL dừng)
- Then mọi phản hồi có `Cache-Control: private, no-store`, không có `Set-Cookie`; body của route đăng nhập không xuất hiện trong log

### 7.2 S1-14

**AC-S1-14-01** Đổi giá ghi một dòng `admin.product.updated` (BR-A60 → BR-A62)
- Given admin đăng nhập với phiên S, X giá A
- When đổi giá X sang B với `x-request-id: R`
- Then stdout của api có đúng một dòng `event=admin.product.updated`, mức `info`, `request_id=R`, `actor_username=admin`, `actor_session_id=S`, `product_sku` của X, `old_price_vnd=A`, `new_price_vnd=B`, `changed=["price_vnd"]`, đủ các trường ở bảng mục 2.8; không có token, mật khẩu, header `Authorization`

**AC-S1-14-02** Đổi tồn kho, và đổi cả hai trong một request (BR-A62)
- Given như AC-S1-14-01
- When `{"stock_delta": 20}`; rồi `{"price_vnd": C, "stock_delta": -5}`
- Then dòng 1 có `changed=["stock"]`, `stock_delta=20`, `new_initial − old_initial = 20`, `new_available − old_available = 20`, giá cũ bằng giá mới; dòng 2 là một dòng duy nhất có `changed=["price_vnd","stock"]` và đủ cặp cũ, mới

**AC-S1-14-03** Tạo flash sale ghi `admin.flash_sale.created`
- Given như AC-S1-14-01
- When tạo một flash sale hợp lệ
- Then đúng một dòng `admin.flash_sale.created` có actor, `flash_sale_id`, `product_sku`, `price_vnd`, `sale_price_vnd`, `starts_at`, `ends_at`, `per_order_limit`, `request_id`

**AC-S1-14-04** Không ghi audit khi bị từ chối hoặc không đổi gì (BR-A35, BR-A60)
- Given như AC-S1-14-01
- When đổi giá không có token; với giá trị sai; giảm tồn kho quá mức; đặt giá bằng giá hiện tại
- Then không có dòng `admin.product.updated` mới; lần không có token có `admin.auth.rejected`

**AC-S1-14-05** Tra ai đổi giá lúc nào bằng một câu truy vấn (AC chính của plan)
- Given hai lần đăng nhập (hai `actor_session_id`), mỗi phiên đổi giá X một lần, stdout của api được ghi ra file
- When chạy câu PowerShell ở mục 2.8 (Sprint 1); từ Sprint 3 chạy câu LogQL ở mục 2.8 trong Grafana Explore
- Then kết quả có đúng hai dòng theo thứ tự thời gian, mỗi dòng cho biết thời điểm, `actor_username`, `actor_session_id`, giá cũ và giá mới. Phần LogQL chỉ được đánh dấu đạt ở Sprint 3 (Q-04)

### 7.3 Truy vết về plan

| Acceptance criteria ở plan.md mục 5 | Tiêu chí ở đây |
|---|---|
| S1-08 "Đổi giá tạo job xoá cache" | AC-S1-08-06 (chính), AC-S1-08-07, 10, 15 |
| S1-08 "vượt rate limit trả 429" | AC-S1-08-12 (chính), AC-S1-08-03, 13, 14 |
| Phần còn lại của việc S1-08 ("admin đăng nhập JWT, đổi giá và tồn kho, tạo flash sale") | AC-S1-08-01 → 05, 09, 11, 16 |
| S1-14 "Tra được ai đổi giá lúc nào bằng một câu LogQL" | AC-S1-14-05 (chính), AC-S1-14-01 → 04 |
| Plan mục 6, `InventoryOversold`; `AdminLoginFailuresHigh` | AC-S1-08-08; AC-S1-08-02, 03 (metric) |

## 8. Giả định

| Mã | Giả định | Lý do |
|---|---|---|
| A-01 | Tham số scrypt `N=32768, r=8, p=3`, đọc lại từ chuỗi hash khi kiểm | Là một trong các cấu hình tối thiểu tương đương của [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) (tra ngày 21/12/2026), chỉ dùng 32 MiB RAM mỗi lần thay vì 128 MiB, hợp với container nhỏ |
| A-02 | Mật khẩu admin 12 → 128 ký tự | Chỉ một tài khoản, mật khẩu do PO tự sinh |
| A-03 | Không thu hồi token trước hạn; đổi `JWT_SECRET` để thu hồi tất cả | Token sống 15 phút, đơn giản nhất cho bản 1 |
| A-04 | IPv6 giới hạn theo nguyên địa chỉ, không theo dải /64 | Lab ít khi có IPv6; một dòng cấu hình nếu cần sau |
| A-05 | Ngưỡng mặc định 10 đơn mỗi `customer_ref`, 1200 đơn mỗi IP, 5 lần đăng nhập mỗi IP, cửa sổ 60 giây; chỉnh bằng biến môi trường | Đủ cho k6 `flash-sale` từ một IP, vẫn chặn một khách bấm liên tục |
| A-06 | `price_vnd` và `sale_price_vnd` tối đa 20 000 000 | Đơn lớn nhất (100 cái) không tràn kiểu `integer`; giá seed cao nhất là 9 990 000 |
| A-07 | Không sửa, không xoá flash sale qua API | Plan chỉ yêu cầu tạo |
| A-08 | Audit chỉ nằm trong log (giữ 7 ngày theo Loki), không có bảng audit | Plan S1-14 chỉ cần tra bằng LogQL |
| A-09 | Một tài khoản `admin`; phân biệt các lần đăng nhập bằng `actor_session_id` | D16 chỉ seed một user |

## 9. Câu hỏi mở

### 9.1 Nghiệp vụ (cho PO)

| Mã | Hỏi | Đề xuất của BA | Quyết định |
|---|---|---|---|
| Q-01 | Ngưỡng rate limit: một khách tối đa 10 đơn mỗi phút, một IP 1200 đơn mỗi phút, đăng nhập sai 5 lần mỗi phút thì khoá tới hết phút? | Giữ như A-05 | D31: dùng đề xuất của BA tới khi PO quyết |
| Q-02 | Giá tối đa 20 000 000 đồng, tồn kho tối đa 10 000 000 cái; giá sale phải thấp hơn giá thường lúc tạo; không cho hai sale chồng thời gian. Có đúng ý không? | Giữ | D31: dùng đề xuất của BA tới khi PO quyết |

### 9.2 Kỹ thuật (cho TL)

| Mã | Hỏi | Đề xuất của BA | Quyết định của TL |
|---|---|---|---|
| Q-03 | Alert `AdminLoginFailuresHigh` đếm cả `result="rate_limited"` (mục 6.1)? | Có, nếu không alert gần như không bắn được từ một IP | D24: có |
| Q-04 | AC-S1-14-05 kiểm bằng PowerShell ở Sprint 1 và chỉ đánh dấu đạt phần LogQL ở Sprint 3? | Có | D24: có |
| Q-05 | Cho phép thêm script `admin:hash` vào `apps/api/package.json` và khối upsert admin trong `seed.ts`? | Có, theo D16 | D24: có (đã có trong code) |
| Q-06 | `CLIENT_IP_HEADER` là biến mới so với D17. Đồng ý cách mỗi môi trường chỉ đọc một header? | Có (BR-A21) | D24: có (đã có trong code) |

## 10. Vấn đề phát hiện

| Mã | Ở đâu | Vấn đề | Đề xuất |
|---|---|---|---|
| I-01 | architecture.md mục 7.2 | Chưa có `flashmart_admin_login_attempts_total`, `flashmart_ratelimit_errors_total`, `flashmart_queue_enqueue_failures_total`, `flashmart_admin_actions_total` | Đã thêm vào architecture.md mục 7.2 (D34, 21/12/2026) |
| I-02 | architecture.md mục 9.5, `.env.example` | Thiếu các biến ở mục 2.1 (`RATE_LIMIT_*`, `TRUSTED_PROXY_CIDRS`, `CLIENT_IP_HEADER`) | Đã có trong `.env.example` (S1-08). Các biến này không phải secret nên không thuộc architecture.md mục 9.5 |
| I-03 | Compose (S1-11) | Trong Compose, api thấy Caddy bằng IP của mạng Docker, không phải loopback. Để `TRUSTED_PROXY_CIDRS` mặc định thì mọi request qua Caddy dùng chung một IP (của Caddy) | Đã làm theo S1-10-gateway.md BR-G22 (D30), hẹp hơn đề xuất ban đầu là tin cả subnet: mạng `app` có subnet cố định `10.89.0.0/24`, Caddy có địa chỉ cố định `10.89.0.10`, api đặt `TRUSTED_PROXY_CIDRS=10.89.0.10/32`. Chỉ Caddy được tin; gateway của mạng Docker và các container khác (web lúc render, payment-mock) không được tin (`deploy/compose/compose.yaml`) |
| I-04 | S1-12 (k6), architecture.md mục 11 | Mỗi `customer_ref` tối đa 10 đơn mỗi phút. Baseline khoảng 0,75 đơn mỗi giây cần ít nhất 5 VU đặt hàng, hoặc `customer_ref` mới cho mỗi vòng | Ghi vào việc giao S1-12 |
| I-05 | payments-and-jobs.md mục 6.5 | `requested_at` được định nghĩa là "lúc api commit thay đổi"; với job flash sale hẹn giờ, giá trị này làm `lag_ms` thành hàng giờ | Đã sửa theo BR-A51 khi ghi D5 vào đặc tả đó |
| I-06 | payments-and-jobs.md BR-P38, D12 | D12 yêu cầu đếm lỗi tạo job, BR-P38 chỉ nói ghi log | Dùng chung `flashmart_queue_enqueue_failures_total` (mục 6.1) cho `order-expiry`, `order-paid`; BR-P38 đã ghi (21/12/2026) |
| I-07 | `apps/api/src/catalog.ts`, `orders.ts` | Hai nơi chọn sale bằng `find` trên danh sách; nếu dữ liệu có sale chồng nhau (nhập tay vào database) thì giá phụ thuộc thứ tự | BR-A41 chặn ở API; không sửa code |
