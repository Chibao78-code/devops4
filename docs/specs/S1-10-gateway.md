# Đặc tả: Caddy làm cổng vào (S1-10)

> Tác giả: agent `ba`. Trạng thái: bản nháp chờ TL duyệt. Cập nhật: 21/12/2026.
> Nguồn: [plan.md](../plan.md) mục 5 (S1-10); [architecture.md](../architecture.md) mục 2, 3.2, 3.4, 5.2, 6, 7.4, 7.5, 9.1, 9.4; [ADR 0005](../adr/0005-caddy-gateway.md); quyết định của TL D15, D17, D20 (21/12/2026); [S1-08-admin-rate-limit-audit.md](S1-08-admin-rate-limit-audit.md) BR-A20, BR-A21, I-03; [S1-09-web.md](S1-09-web.md); [payments-and-jobs.md](payments-and-jobs.md) BR-P01, I-12; [docs/qa/test-cases-sprint-1.md](../qa/test-cases-sprint-1.md) (TC-S1-10-*, câu hỏi Q-14, Q-25); `packages/telemetry/src/context.ts`; tài liệu Caddy 2.11 (tra ngày 21/12/2026): [reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy), [metrics](https://caddyserver.com/docs/metrics), [map](https://caddyserver.com/docs/caddyfile/directives/map), [log_append](https://caddyserver.com/docs/caddyfile/directives/log_append); AWS [Add CloudFront request headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/adding-cloudfront-headers.html).

## 1. Phạm vi

| Thuộc đặc tả này | Không thuộc (ở đâu) |
|---|---|
| `deploy/caddy/Caddyfile` dùng chung cho local và staging, khác nhau bằng biến môi trường (A-01) | CloudFront: behavior, cache policy, origin request policy, sinh header bí mật (S5; điều Caddy cần ở I-02) |
| Định tuyến `/api/*`, `/pay/*`, còn lại (D20, payments-and-jobs.md I-12) | TLS (CloudFront lo, ADR 0005) |
| `x-request-id`: giữ, thay, sinh, trả về (D20) | Rate limit và cách api đọc IP thật (S1-08 BR-A20 → BR-A27) |
| `X-Forwarded-*` và proxy tin cậy (D17), gồm quy tắc mạng Compose BR-G22 cho S1-11 | Image, healthcheck của container, profile `app` (S1-11) |
| `X-Origin-Verify` ở staging (D20) | Cấu hình scrape của Prometheus (S2-02) |
| Timeout, giới hạn body, phản hồi lỗi do Caddy sinh, path phải 404 | Trang và route của web, api, payment-mock |
| Metrics và health ở 9180, access log, tắt API quản trị | |

Ký hiệu: `BR-Gxx` quy tắc; `AC-S1-10-nn` tiêu chí chấp nhận; `A-xx`, `Q-xx`, `I-xx` chỉ có nghĩa trong file này. `BR-Axx` của S1-08, `BR-Wxx` của S1-09-web.md, `BR-Pxx` của payments-and-jobs.md.

## 2. Quy tắc nghiệp vụ

### 2.1 Cấu hình

Caddyfile đọc biến bằng `{$TÊN:mặc định}` lúc nạp cấu hình. Riêng `ORIGIN_VERIFY_SECRET` đọc lúc chạy bằng placeholder `{env.ORIGIN_VERIFY_SECRET}`, để giá trị không bị chép vào cấu hình đã nạp.

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `CADDY_HTTP_PORT` | `8080` | Cổng app. Mỗi agent dùng cổng riêng theo bảng cổng của team (8080 trên máy dev đang bị `splitly-gateway-1` chiếm, I-01). Staging: Compose nối cổng 80 của máy (SG `staging-edge`) vào cổng này (I-07) |
| `CADDY_METRICS_PORT` | `9180` | Cổng metrics và health |
| `CADDY_BIND_HOST` | `127.0.0.1` | Địa chỉ lắng nghe của cả hai cổng. Trong container: `0.0.0.0` (Compose local chỉ publish trên `127.0.0.1`) |
| `API_UPSTREAM` | `127.0.0.1:4000` | Compose: `api:4000`. Caddy trong Docker Desktop, app chạy trên Windows: `host.docker.internal:4000` |
| `PAYMENT_UPSTREAM` | `127.0.0.1:4002` | Compose: `payment-mock:4002` |
| `WEB_UPSTREAM` | `127.0.0.1:3000` | Compose: `web:3000` |
| `ORIGIN_VERIFY_SECRET` | rỗng | Khác rỗng thì bật BR-G30. Staging: SSM `/flashmart/staging/origin_verify_secret` (Terraform sinh) |

| Mã | Quy tắc |
|---|---|
| BR-G01 | Global option: `admin off` (không có API quản trị, ADR 0005, I-06; nhiều Caddy trên một máy cũng không tranh cổng 2019); `auto_https off` (chỉ HTTP, TLS ở CloudFront); `metrics` không có `per_host` (`Host` do client đặt, label sẽ không giới hạn); `grace_period 20s` (architecture.md mục 7.6); không có `trusted_proxies` và `client_ip_headers` (BR-G20). Label `server` của metric có giá trị cố định cho cổng app và cổng metrics (đặt `name` trong option `servers` nếu được) |
| BR-G02 | Caddyfile qua `caddy validate --adapter caddyfile` và `caddy fmt` không đổi gì. Cấu hình sai thì Caddy không khởi động |

### 2.2 Định tuyến

| Mã | Quy tắc |
|---|---|
| BR-G03 | Site `http://:{CADDY_HTTP_PORT}` nhận mọi `Host`. Thứ tự xử lý, viết trong một khối `route` để giữ đúng thứ tự: (1) gắn `x-request-id` (mục 2.3); (2) kiểm `X-Origin-Verify` (mục 2.5); (3) path phải 404 (mục 2.8); (4) `/api/*` → `API_UPSTREAM`; (5) `/pay/*` → `PAYMENT_UPSTREAM`; (6) còn lại → `WEB_UPSTREAM` |
| BR-G04 | Không cắt tiền tố (`handle`, không dùng `handle_path`; I-12 của payments-and-jobs.md): upstream nhận đúng method, path và query gốc. `POST /pay/sessions` tới payment-mock vẫn là `/pay/sessions` (không có phiên tên `sessions`, nên 404), không bao giờ thành `POST /sessions` (BR-P01) |
| BR-G05 | Caddy so khớp path không phân biệt hoa thường. `/api` và `/pay` (không có `/` cuối) đi tới web và nhận 404 |
| BR-G06 | Không retry tới upstream (retry của Caddy mặc định tắt): một `POST /api/orders` đứt giữa chừng không được gửi lại thành hai đơn. Mỗi route một upstream, không health check chủ động hay bị động (một instance mỗi service ở bản 1, A-04) |
| BR-G07 | Không đổi body, không nén thêm, không thêm hay sửa `Cache-Control`, `Set-Cookie` của phản hồi upstream: bảng cache ở architecture.md mục 6 do app đặt. Ngoại lệ duy nhất là phản hồi do chính Caddy sinh (BR-G30, BR-G50, BR-G60) |

### 2.3 `x-request-id`

| Mã | Quy tắc |
|---|---|
| BR-G10 | Giá trị nhận được khớp `^[A-Za-z0-9._:-]{1,128}$` (cùng mẫu với `requestIdFrom` của telemetry) thì giữ (A-02). Thiếu, rỗng, sai mẫu, hoặc có nhiều header (giá trị ghép có dấu phẩy nên sai mẫu) thì thay bằng `{http.request.uuid}`, UUID v4 mới của request (I-05) |
| BR-G11 | Upstream nhận đúng một header `x-request-id` mang giá trị đó |
| BR-G12 | Mọi phản hồi tới client, kể cả phản hồi do Caddy sinh (403, 404, 413, 502, 504), có đúng một header `x-request-id` cùng giá trị; Caddy đặt header này lúc ghi phản hồi, đè giá trị upstream trả về |
| BR-G13 | Access log của Caddy có trường `request_id` mang giá trị đó (BR-G80) |
| BR-G14 | Lý do giữ id của client (D20 chỉ nói sinh khi thiếu): web sinh id cho mỗi lời gọi api từ trình duyệt để hiện mã yêu cầu cả khi không có phản hồi (S1-09-web.md BR-W05); k6 có thể gắn id riêng để lần theo. Client chỉ đặt được chuỗi khớp mẫu, không chèn được khoảng trắng hay xuống dòng vào log. Thay luôn giá trị sai mẫu (không chỉ khi thiếu) để log của Caddy và của app có cùng id (Q-02) |

### 2.4 Header chuyển tiếp và proxy tin cậy (D17)

| Mã | Quy tắc |
|---|---|
| BR-G20 | Caddy không có `trusted_proxies`, nên luôn bỏ `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host` client gửi và tự đặt lại ([reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy), mục Defaults): `X-Forwarded-For` là đúng một địa chỉ, là địa chỉ kết nối mà Caddy thấy (local: trình duyệt hoặc k6; staging: máy edge của CloudFront); `X-Forwarded-Proto: http`; `X-Forwarded-Host` bằng `Host`. api dựa vào điều này để tin `X-Forwarded-For` khi kết nối tới từ Caddy (S1-08 BR-A20, BR-A21). Không app nào được dựng URL tuyệt đối từ các header này (ở staging `X-Forwarded-Proto` là `http` dù người dùng vào bằng HTTPS) |
| BR-G21 | Giữ nguyên `Host`, `Authorization`, `Cookie`, `CloudFront-Viewer-Address`, `x-amz-cf-id` và mọi header khác (mặc định của Caddy), trừ `X-Origin-Verify` (BR-G31) và `x-request-id` (BR-G11). Ở staging api đọc IP thật từ `CloudFront-Viewer-Address` (S1-08 BR-A21); CloudFront chỉ thêm header này khi origin request policy có nó (I-02, A-07). Ở local api không đọc header này, nên client gửi vào cũng vô hại. Caddy không thêm cookie (không dùng `lb_policy cookie`) |
| BR-G22 | Compose (S1-11): mạng `app` có subnet cố định `10.89.0.0/24` (không trùng VPC `10.40.0.0/16` của staging và các dải mặc định của Docker `172.17.0.0/16` → `172.31.0.0/16`, `192.168.0.0/16`); Caddy có địa chỉ cố định `10.89.0.10`; api đặt `TRUSTED_PROXY_CIDRS=10.89.0.10/32` thay cho mặc định loopback (S1-08 I-03, A-09). Chỉ Caddy được tin: web (lúc render) và payment-mock (callback) gọi api trực tiếp, nếu có gửi `X-Forwarded-For` thì api cũng bỏ qua. Chế độ dev (A-05): Caddy chạy trực tiếp trên máy thì kết nối tới api là loopback, mặc định đã đúng; Caddy trong Docker Desktop gọi `host.docker.internal` thì dev ghi lại địa chỉ api thấy và đặt `TRUSTED_PROXY_CIDRS` cho khớp |

### 2.5 `X-Origin-Verify` (staging)

| Mã | Quy tắc |
|---|---|
| BR-G30 | `ORIGIN_VERIFY_SECRET` khác rỗng: request trên cổng app thiếu `X-Origin-Verify` hoặc mang giá trị khác bị trả 403 trước mọi bước định tuyến (kể cả `/api/*`, `/pay/*` và path phải 404): body `Forbidden`, `Content-Type: text/plain`, `Cache-Control: no-store`, có `x-request-id`; không chuyển tới upstream. Biến rỗng hoặc không đặt (local, CI): không kiểm |
| BR-G31 | Request hợp lệ: xoá `X-Origin-Verify` trước khi chuyển tới upstream, nên app không thấy và không thể ghi bí mật vào log |
| BR-G32 | Bí mật chỉ gồm chữ, số, `-`, `_`, dài ít nhất 32 ký tự (Terraform sinh). Không ghi vào log (BR-G80), không chép vào Caddyfile hay image. Cổng 9180 không kiểm header này (chỉ SG `monitoring` vào được, architecture.md mục 9.1) |
| BR-G33 | Bản 1 không xoay vòng bí mật (A-03). Ở staging mà biến rỗng thì việc kiểm bị tắt mà không báo lỗi, nên script deploy phải dừng khi thiếu biến (I-04) |

### 2.6 Timeout và giới hạn

Các con số dưới đây là giả định A-08.

| Mã | Quy tắc |
|---|---|
| BR-G40 | Tới upstream: `dial_timeout 2s`; `response_header_timeout 25s`. 25 giây lớn hơn timeout 10 giây api → payment-mock (GD-2, giữ nguyên) cộng thời gian transaction, và nhỏ hơn timeout mặc định 30 giây của CloudFront tới origin, để request chậm nhận 504 của Caddy có `x-request-id` thay vì 504 của CloudFront |
| BR-G41 | Kết nối giữ lại tới upstream: `keepalive 4s`, ngắn hơn `keepAliveTimeout` mặc định 5 giây của server Node.js (api, payment-mock, web). Với mặc định 2 phút của Caddy, Caddy có thể gửi request trên kết nối mà Node vừa đóng; request không idempotent như `POST /api/orders` khi đó nhận 502 (tài liệu reverse_proxy, mục `keepalive`; Q-05) |
| BR-G42 | Body request tối đa 64 KiB (`request_body max_size 64KB`), lớn hơn trả 413 (BR-G50). Lớn nhất app cần là 16 KiB (đặt hàng, callback) |
| BR-G43 | Phía client: `read_header 10s`, `read_body 30s`, `write 60s` (lớn hơn `read_body` cộng `response_header_timeout`), `idle 2m` (dài hơn keep-alive 5 giây của CloudFront tới origin, nên CloudFront luôn là bên đóng kết nối trước) |

### 2.7 Phản hồi lỗi do Caddy sinh

| Mã | Quy tắc |
|---|---|
| BR-G50 | Upstream không kết nối được (502), quá `response_header_timeout` (504), body quá lớn (413), lỗi khác của Caddy (500): phản hồi có `Cache-Control: no-store` và `x-request-id`. Path `/api/*`: JSON `{"error": "<mã>", "request_id": "<id>"}` với mã `bad_gateway`, `gateway_timeout`, `payload_too_large` hoặc `gateway_error`, cùng dạng `Error` của api-openapi.yaml, để trình duyệt xử lý như lỗi của api (S1-09-web.md BR-W50; Q-01). Path khác: trang HTML tiếng Việt (D6), không tải tài nguyên ngoài, gồm "Hệ thống đang bận, vui lòng thử lại sau." và "Mã yêu cầu: {id}" |
| BR-G51 | Phản hồi lỗi của upstream (500 của api, trang 500 của web, 404 của payment-mock) đi nguyên: Caddy không thay body hay header, trừ `x-request-id` (BR-G12) |

### 2.8 Path phải 404

| Mã | Quy tắc |
|---|---|
| BR-G60 | Caddy tự trả 404 (body `Not Found`, `Cache-Control: no-store`, có `x-request-id`) và không chuyển tới upstream cho: `/internal`, `/internal/*` (route nội bộ của web, D15, S1-09-web.md BR-W75); `/metrics`, `/healthz`, `/readyz` (cổng nội bộ 94xx không bao giờ đi qua Caddy, architecture.md mục 7.5). So khớp không phân biệt hoa thường |
| BR-G61 | Các path sau phải nhận 404 do upstream trả (không phải 200, 401 hay 503): `/api/healthz`, `/api/readyz`, `/api/metrics`, `/api/internal/chaos` (api, `not_found`); `/pay/healthz`, `/pay/metrics`, `/pay/internal/chaos`, `/pay/sessions` (payment-mock); `/sessions` (web) |
| BR-G62 | Không có route nào tới cổng nội bộ 94xx, tới API quản trị của Caddy, hay tới cổng 9180 qua cổng app |

### 2.9 Metrics và health

| Mã | Quy tắc |
|---|---|
| BR-G70 | Site `http://:{CADDY_METRICS_PORT}`: `GET /metrics` (handler `metrics` của Caddy), `GET /healthz` trả 200 `ok` (cho healthcheck của container, S1-11); path khác 404. Không kiểm `X-Origin-Verify`, không ghi access log |
| BR-G71 | Ở local cổng 9180 chỉ bind `127.0.0.1`; ở staging chỉ SG `monitoring` vào được (architecture.md mục 9.1) |

### 2.10 Log

| Mã | Quy tắc |
|---|---|
| BR-G80 | Access log JSON ra stdout, một dòng cho mỗi request trên cổng app. Thêm `request_id` (BR-G13) và `upstream` (`api`, `payment-mock`, `web`, hoặc `caddy` khi Caddy tự trả lời) bằng `log_append`. Xoá `request>headers` (chứa `Authorization`, `Cookie`, `X-Origin-Verify`), `resp_headers`, `request>remote_ip`, `request>remote_port`, `request>client_ip` (không ghi IP, giống BR-P92; A-06, Q-04). Giữ `request>method`, `request>host`, `request>uri`, `status`, `duration`, `size` |
| BR-G81 | Lỗi của chính Caddy (không kết nối được upstream, quá hạn) ghi ở logger mặc định, mức `error`, không kèm header của request |

## 3. Hợp đồng API và dữ liệu

### 3.1 Định tuyến

| Request tới cổng app | Caddy làm | Upstream nhận |
|---|---|---|
| Thiếu hoặc sai `X-Origin-Verify` khi kiểm được bật | 403 (BR-G30) | Không |
| `/internal`, `/internal/*`, `/metrics`, `/healthz`, `/readyz` | 404 (BR-G60) | Không |
| `/api/*` | Chuyển tiếp | api, path và query giữ nguyên |
| `/pay/*` | Chuyển tiếp | payment-mock, path và query giữ nguyên |
| Còn lại | Chuyển tiếp | web |

### 3.2 Header

| Header | Client gửi | Upstream nhận | Client nhận |
|---|---|---|---|
| `x-request-id` | Tuỳ ý | Đúng một, theo BR-G10 | Đúng một, cùng giá trị |
| `X-Forwarded-For` | Bị bỏ | Đúng một địa chỉ: địa chỉ kết nối Caddy thấy | |
| `X-Forwarded-Proto`, `X-Forwarded-Host` | Bị bỏ | `http`, giá trị `Host` | |
| `X-Origin-Verify` | CloudFront gửi (staging) | Không có | |
| `CloudFront-Viewer-Address`, `x-amz-cf-id` | CloudFront gửi (staging) | Nguyên vẹn | |
| `Host`, `Authorization`, `Cookie`, `Content-Type`, các header khác | | Nguyên vẹn | |
| `Cache-Control`, `Set-Cookie`, các header khác của upstream | | | Nguyên vẹn |

### 3.3 Phản hồi do Caddy sinh

| Tình huống | Status | Body với `/api/*` | Body với path khác |
|---|---|---|---|
| `X-Origin-Verify` sai | 403 | `Forbidden` | `Forbidden` |
| Path phải 404 | 404 | `Not Found` | `Not Found` |
| Body lớn hơn 64 KiB | 413 | `{"error":"payload_too_large","request_id":"…"}` | HTML (BR-G50) |
| Upstream không kết nối được | 502 | `{"error":"bad_gateway","request_id":"…"}` | HTML |
| Upstream không trả header trong 25 giây | 504 | `{"error":"gateway_timeout","request_id":"…"}` | HTML |

Mọi phản hồi trong bảng có `Cache-Control: no-store` và `x-request-id`.

### 3.4 Phác thảo Caddyfile

Phác thảo để hiểu thứ tự xử lý, chưa chạy thử; dev kiểm bằng `caddy validate` và các AC ở mục 7. Đoạn `handle_errors` (BR-G50) và `log` (BR-G80) chỉ ghi bằng chú thích.

```caddyfile
{
	admin off
	auto_https off
	grace_period 20s
	metrics
	servers {
		timeouts {
			read_header 10s
			read_body 30s
			write 60s
			idle 2m
		}
	}
}

(upstream) {
	log_append upstream {args[1]}
	reverse_proxy {args[0]} {
		header_up -X-Origin-Verify
		transport http {
			dial_timeout 2s
			response_header_timeout 25s
			keepalive 4s
		}
	}
}

http://:{$CADDY_HTTP_PORT:8080} {
	bind {$CADDY_BIND_HOST:127.0.0.1}
	# log { output stdout; format filter: wrap json, delete các trường ở BR-G80 }
	request_body {
		max_size 64KB
	}
	map {header.X-Request-Id} {rid} {
		# kiểm lại: trong Caddyfile có thể phải viết \{1,128\}
		~^[A-Za-z0-9._:-]{1,128}$ "${0}"
		default {http.request.uuid}
	}
	request_header X-Request-Id {rid}
	header >X-Request-Id {rid}
	log_append request_id {rid}

	@bad_origin expression `{env.ORIGIN_VERIFY_SECRET} != "" && {header.X-Origin-Verify} != {env.ORIGIN_VERIFY_SECRET}`
	@not_routed path /internal /internal/* /metrics /healthz /readyz

	route {
		header @bad_origin Cache-Control no-store
		log_append @bad_origin upstream caddy
		respond @bad_origin "Forbidden" 403
		header @not_routed Cache-Control no-store
		log_append @not_routed upstream caddy
		respond @not_routed "Not Found" 404
		handle /api/* {
			import upstream {$API_UPSTREAM:127.0.0.1:4000} api
		}
		handle /pay/* {
			import upstream {$PAYMENT_UPSTREAM:127.0.0.1:4002} payment-mock
		}
		handle {
			import upstream {$WEB_UPSTREAM:127.0.0.1:3000} web
		}
	}
	# handle_errors: Cache-Control no-store, X-Request-Id {rid}; JSON cho /api/*, HTML cho path khác
}

http://:{$CADDY_METRICS_PORT:9180} {
	bind {$CADDY_BIND_HOST:127.0.0.1}
	handle /metrics {
		metrics
	}
	handle /healthz {
		respond "ok" 200
	}
	handle {
		respond 404
	}
}
```

## 4. Luồng và trạng thái

### 4.1 Một request qua Caddy

```
client ─► Caddy :{CADDY_HTTP_PORT}
           1. x-request-id: giữ giá trị hợp lệ, không thì UUID mới (BR-G10)
           2. X-Origin-Verify (khi bật) ── thiếu hoặc sai ─► 403
           3. /internal, /internal/*, /metrics, /healthz, /readyz ─► 404
           4. /api/*  ─► api           ┐ X-Forwarded-* đặt lại, xoá X-Origin-Verify,
           5. /pay/*  ─► payment-mock  ├ dial 2 s, chờ header 25 s, keepalive 4 s, không retry
           6. còn lại ─► web           ┘
           lỗi kết nối, quá hạn, body lớn ─► 502 / 504 / 413 (JSON với /api/*, HTML với path khác)
```

### 4.2 Local và staging

| | Local (dev hoặc full) | Staging |
|---|---|---|
| Client của Caddy | Trình duyệt, k6 | CloudFront |
| `ORIGIN_VERIFY_SECRET` | Rỗng | Có |
| `X-Forwarded-For` api nhận | Địa chỉ trình duyệt hoặc k6 (full: địa chỉ Docker thấy) | Địa chỉ edge của CloudFront |
| api lấy IP thật từ | `X-Forwarded-For` | `CloudFront-Viewer-Address` |
| Cổng | `CADDY_HTTP_PORT` trên `127.0.0.1` | Cổng 80 của máy → `CADDY_HTTP_PORT` trong container |

## 5. Tình huống lỗi

| # | Tình huống | Phản hồi | Metric | Log |
|---|---|---|---|---|
| 1 | api dừng | 502 JSON `bad_gateway` | `caddy_http_request_duration_seconds{code="502"}` | access log `status=502`, `upstream=api`; log lỗi của Caddy |
| 2 | web dừng | 502 HTML có mã yêu cầu | như trên | `upstream=web` |
| 3 | Upstream chậm hơn 25 giây | 504 | `{code="504"}` | |
| 4 | Body lớn hơn 64 KiB | 413 | `{code="413"}` | |
| 5 | Thiếu `X-Origin-Verify` (staging) | 403 | `{code="403"}` | `upstream=caddy` |
| 6 | Path nội bộ từ ngoài | 404 | `{code="404"}` | `upstream=caddy` |
| 7 | Client gửi `X-Forwarded-For` giả | Xử lý bình thường, header bị đặt lại | | |
| 8 | `x-request-id` sai mẫu | Xử lý bình thường với id mới | | `request_id` là id mới |
| 9 | Upstream đóng kết nối khi đang xử lý `POST` | 502, không gửi lại | `{code="502"}` | log lỗi của Caddy |
| 10 | Caddyfile sai | Caddy không khởi động, mã thoát khác 0 | | lỗi cấu hình |

## 6. Metric và log

Metric có sẵn của Caddy ở `:{CADDY_METRICS_PORT}/metrics` ([tài liệu metrics](https://caddyserver.com/docs/metrics)); Caddy không có metric `flashmart_*`.

| Metric | Label | Dùng cho |
|---|---|---|
| `caddy_http_requests_total` | `server`, `handler` | Tổng số request ở cổng vào |
| `caddy_http_request_duration_seconds` | `server`, `handler`, `code`, `method` | RED ở cổng vào: tỉ lệ 5xx, p95 |
| `caddy_http_response_duration_seconds` | như trên | Thời gian tới byte đầu tiên |
| `caddy_http_requests_in_flight`, `caddy_http_request_errors_total` | `server`, `handler` | Request đang xử lý, lỗi middleware |
| `caddy_http_request_size_bytes`, `caddy_http_response_size_bytes` | `server`, `handler`, `code`, `method` | Kích thước |
| `go_*`, `process_*` | | Runtime |

- `handler` là tên module (`reverse_proxy`, `static_response`), không phải upstream; số liệu theo service lấy từ metric của chính app.
- `caddy_reverse_proxy_upstreams_healthy` luôn bằng 1 khi không có health check (BR-G06), không dùng cho alert.
- Bucket thời gian là bucket mặc định của Prometheus (5 ms → 10 s), không cấu hình được.
- Ví dụ: `sum by (code) (rate(caddy_http_request_duration_seconds_count{server="<cổng app>"}[5m]))`.

Log theo BR-G80, BR-G81. Một dòng access log (đã xuống dòng cho dễ đọc):

```json
{"level":"info","ts":1799141413.123,"logger":"http.log.access","msg":"handled request",
 "request":{"method":"POST","host":"localhost:8080","uri":"/api/orders"},
 "status":201,"duration":0.143,"size":182,"request_id":"6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77","upstream":"api"}
```

## 7. Tiêu chí chấp nhận

Caddy 2.11.9: image `caddy:2.11.9-alpine`, hoặc binary cùng phiên bản lấy từ GitHub release chính thức (kiểm SHA256) khi máy không có Docker. "Upstream giả" là HTTP server nhỏ trong test: đếm request và trả lại method, path, query, mọi header nhận được dưới dạng JSON; Caddy trỏ tới nó bằng `API_UPSTREAM`, `PAYMENT_UPSTREAM`, `WEB_UPSTREAM`. "Đủ app" là web (bản production), api, payment-mock, worker chạy sau Caddy.

**AC-S1-10-01** Trình duyệt chỉ gọi một origin, không cần CORS (AC của plan; BR-G03, BR-G04)
- Given đủ app; `CADDY_HTTP_PORT` khác 8080
- When chạy luồng AC-S1-09-01 (S1-09-web.md) trong Playwright, ghi mọi request của trang (`page.on('request')`), kể cả trang thanh toán và các lần chuyển hướng
- Then mọi request cùng scheme, host, port với `BASE_URL`; không request nào tới cổng 3000, 4000, 4002; không có request `OPTIONS`; không phản hồi nào có `Access-Control-Allow-Origin`; `pay_url` và `Location` của phản hồi 303 là đường dẫn tương đối

**AC-S1-10-02** Định tuyến theo path (BR-G03, BR-G05)
- Given đủ app
- When gọi qua `BASE_URL`: `GET /api/public/products`; `GET /pay/<session_id>` của một phiên có thật; `GET /`; `GET /products/<id>`; `GET /khong-ton-tai`; `GET /api/khong-ton-tai`; `GET /api`
- Then lần lượt: JSON 200 của api; HTML 200 của payment-mock; HTML 200 của web; HTML 200 của web; 404 của web; 404 JSON `not_found` của api (metric của api có `route="unmatched"`); 404 của web

**AC-S1-10-03** Không cắt tiền tố (BR-G04; payments-and-jobs.md I-12)
- Given payment-mock thật sau Caddy
- When `POST {BASE_URL}/pay/sessions` và `POST {BASE_URL}/sessions` với body tạo phiên hợp lệ; rồi với upstream giả, `GET {BASE_URL}/pay/x/y?z=1`
- Then hai lần đầu là 404 (của payment-mock, rồi của web) và payment-mock không có log `payment.session.created`; upstream giả nhận path `/pay/x/y` và query `z=1`

**AC-S1-10-04** `x-request-id` (BR-G10 → BR-G13)
- Given upstream giả cho cả ba route
- When gửi qua `BASE_URL`: (a) không có `x-request-id`; (b) `x-request-id: abc-123`; (c) giá trị dài 129 ký tự; (d) `x-request-id: a b`; (e) hai header `x-request-id: a` và `x-request-id: b`; (f) `x-request-id: abc-456` tới `/internal/x`
- Then (a) phản hồi có đúng một `x-request-id` là UUID v4 và upstream nhận đúng giá trị đó; (b) upstream và phản hồi đều có `abc-123`; (c), (d), (e) bị thay bằng UUID mới, upstream nhận đúng một header; (f) phản hồi 404 có `x-request-id: abc-456`; mỗi lần access log có `request_id` bằng giá trị trong phản hồi

**AC-S1-10-05** Header chuyển tiếp (BR-G20, BR-G21)
- Given upstream giả
- When gửi từ `127.0.0.1` với `X-Forwarded-For: 203.0.113.7`, `X-Forwarded-Proto: https`, `X-Forwarded-Host: evil.example`, `CloudFront-Viewer-Address: 198.51.100.1:443`, `Authorization: Bearer t`, `Cookie: a=b`
- Then upstream nhận `X-Forwarded-For: 127.0.0.1` (đúng một địa chỉ), `X-Forwarded-Proto: http`, `X-Forwarded-Host` bằng `Host` của request; `CloudFront-Viewer-Address`, `Authorization`, `Cookie` nguyên vẹn. Với api thật (`RATE_LIMIT_ORDERS_PER_IP=2`, `RATE_LIMIT_ORDERS_PER_CUSTOMER=100`): ba đơn qua Caddy với ba `customer_ref` và ba `X-Forwarded-For` khác nhau thì đơn thứ ba bị 429 `limit=ip`, Redis có `ratelimit:orders-ip:127.0.0.1`

**AC-S1-10-06** `X-Origin-Verify` (BR-G30 → BR-G32)
- Given `ORIGIN_VERIFY_SECRET=S` (32 ký tự), upstream giả
- When gửi `GET /`, `GET /api/public/products`, `GET /internal/x` lần lượt không có header, với header sai, với header S; gửi `GET :9180/metrics` không có header; rồi chạy lại Caddy với biến rỗng và gửi `GET /` không có header
- Then không header và header sai: 403 `Forbidden` có `Cache-Control: no-store` và `x-request-id`, upstream không nhận request; header S: đi như thường (riêng `/internal/x` là 404 của Caddy) và upstream không thấy `X-Origin-Verify`; 9180 trả 200; với biến rỗng request đi qua; không dòng log nào của Caddy chứa S

**AC-S1-10-07** Path phải 404 (BR-G60 → BR-G62; TC-S1-10-05)
- Given đủ app; api và payment-mock chạy với `CHAOS_ENABLED=true` và `CHAOS_TOKEN`
- When gửi qua `BASE_URL` (`GET`; thêm `PUT` với Bearer đúng cho các path chaos; thêm `POST /internal/revalidate` với Bearer đúng của web): `/internal`, `/internal/revalidate`, `/INTERNAL/revalidate`, `/x/../internal/revalidate` (`curl --path-as-is`), `/metrics`, `/healthz`, `/readyz`, `/api/healthz`, `/api/readyz`, `/api/metrics`, `/api/internal/chaos`, `/pay/healthz`, `/pay/metrics`, `/pay/internal/chaos`
- Then mọi phản hồi là 404, body không có định dạng metrics (`# HELP`), JSON health hay JSON chaos; không công tắc chaos nào đổi; web không có log `cache.revalidated`; với `/internal`, `/internal/revalidate`, `/INTERNAL/revalidate`, `/metrics`, `/healthz`, `/readyz`, upstream không nhận request và access log có `upstream=caddy`

**AC-S1-10-08** Lỗi do Caddy sinh (BR-G40, BR-G42, BR-G43, BR-G50)
- Given đủ app
- When dừng api rồi `GET /api/public/products`; dừng web rồi `GET /`; trỏ `API_UPSTREAM` tới upstream giả chờ 30 giây mới trả lời rồi `GET /api/public/products`; `POST /api/orders` với body 65 KiB; mở kết nối TCP, gửi nửa dòng header rồi im 11 giây
- Then lần lượt: 502 JSON `{"error":"bad_gateway","request_id":…}`; 502 HTML có "Mã yêu cầu"; 504 `gateway_timeout` sau 25 giây (sai số 1 giây); 413 `payload_too_large`; Caddy đóng kết nối sau khoảng 10 giây. Bốn phản hồi đầu có `Cache-Control: no-store`, và `request_id` trong body (hoặc mã trên trang HTML) bằng header `x-request-id`

**AC-S1-10-09** Không gửi lại request (BR-G06)
- Given upstream giả đóng kết nối mà không trả lời mọi `POST`
- When `POST {BASE_URL}/api/orders` một lần
- Then client nhận 502; upstream giả nhận đúng 1 request

**AC-S1-10-10** Kết nối giữ lại không gây 502 (BR-G41)
- Given api thật sau Caddy
- When gửi 6 lần `POST /api/orders` với body sai (api trả 400, không tạo đơn), mỗi lần cách nhau 5,5 giây
- Then cả 6 lần là 400 `invalid_order`, không lần nào 502

**AC-S1-10-11** Metrics, health, API quản trị (BR-G01, BR-G02, BR-G70, BR-G71; TC-S1-10-06)
- Given Caddy đã phục vụ AC-S1-10-02
- When chạy `caddy validate --config deploy/caddy/Caddyfile --adapter caddyfile` và `caddy fmt deploy/caddy/Caddyfile`; `GET :9180/metrics`; `GET :9180/healthz`; `GET {BASE_URL}/metrics`; mở kết nối tới `127.0.0.1:2019`
- Then validate thoát mã 0, `caddy fmt` không đổi nội dung; `/metrics` có `caddy_http_request_duration_seconds` với label `server`, `handler`, `code`, `method` và không có label `host`; `/healthz` trả 200; `{BASE_URL}/metrics` trả 404; không có gì lắng nghe ở cổng 2019

**AC-S1-10-12** Access log (BR-G13, BR-G80, BR-G81)
- Given như AC-S1-10-02, `ORIGIN_VERIFY_SECRET` rỗng
- When gửi qua `BASE_URL` một request có `Authorization: Bearer secret-token`, `Cookie: a=b`, `X-Origin-Verify: verify-value-1` và `x-request-id: log-check-1`
- Then stdout của Caddy có đúng một dòng JSON cho request đó, có `request_id=log-check-1`, `upstream`, `status`, `duration`, `request.uri`; dòng đó không có `request.headers`, `request.remote_ip`, `request.client_ip`; không dòng nào chứa `secret-token`, `a=b` hay `verify-value-1`

**AC-S1-10-13** Caddy không đổi `Cache-Control` của app (BR-G07, BR-G51; TC-S1-10-04)
- Given đủ app
- When gửi từng path của bảng architecture.md mục 6 thẳng tới upstream và qua `BASE_URL`, kể cả một 500 của api (PostgreSQL dừng) và một 500 của web (AC-S1-09-09)
- Then status, `Cache-Control` và việc không có `Set-Cookie` giống nhau ở hai đường; khác biệt duy nhất là phản hồi qua Caddy luôn có đúng một `x-request-id`

**AC-S1-10-14** Proxy tin cậy trong Compose (BR-G22; kiểm khi làm S1-11)
- Given chế độ full, mạng `app` subnet `10.89.0.0/24`, Caddy ở `10.89.0.10`, api có `TRUSTED_PROXY_CIDRS=10.89.0.10/32`, `RATE_LIMIT_ORDERS_PER_IP=2`, `RATE_LIMIT_ORDERS_PER_CUSTOMER=100`
- When từ máy host gửi ba đơn qua Caddy với ba `customer_ref` và ba `X-Forwarded-For` khác nhau; rồi từ container web gửi thẳng tới `http://api:4000/api/orders` một đơn có `X-Forwarded-For: 203.0.113.9`
- Then đơn thứ ba qua Caddy bị 429 `limit=ip`, key Redis là `ratelimit:orders-ip:<địa chỉ mà Caddy thấy>` và không chứa giá trị client gửi; đơn gửi từ container web được tính theo địa chỉ của container web, không theo `203.0.113.9`

### 7.1 Truy vết về plan

| Acceptance criteria ở plan.md mục 5 | Tiêu chí ở đây |
|---|---|
| S1-10 "Trình duyệt chỉ gọi một origin, không cần CORS" | AC-S1-10-01 (chính), AC-S1-10-02, 03 |
| Phần còn lại của việc S1-10 ("`/api/*` tới api, `/pay/*` tới payment-mock, còn lại tới web; sinh `x-request-id`") | AC-S1-10-02 → 04 |
| D17 (IP thật, proxy tin cậy) | AC-S1-10-05, 14 |
| D20 (`X-Origin-Verify`, metrics 9180), architecture.md mục 6, 7.5 | AC-S1-10-06 → 13 |

## 8. Giả định

| Mã | Giả định | Lý do |
|---|---|---|
| A-01 | Một Caddyfile cho mọi môi trường, khác nhau bằng biến môi trường | ADR 0005 chọn một file chung; ít chỗ lệch giữa local và staging |
| A-02 | Giữ `x-request-id` hợp lệ client gửi | D20 chỉ yêu cầu sinh khi thiếu; cần cho BR-W05 và k6 (BR-G14) |
| A-03 | Không xoay vòng `ORIGIN_VERIFY_SECRET` ở bản 1 | Xoay vòng cần chấp nhận hai giá trị cùng lúc |
| A-04 | Không health check upstream, không retry | Một instance mỗi service; retry có thể tạo đơn trùng |
| A-05 | Chế độ dev: Caddy chạy trực tiếp (binary) hoặc trong Docker Desktop, app chạy trên Windows | architecture.md mục 13; máy hiện tại không có Docker |
| A-06 | Access log của Caddy không ghi IP | Cùng quy tắc với BR-P92; api vẫn dùng IP để rate limit mà không ghi log |
| A-07 | CloudFront tự đặt `CloudFront-Viewer-Address` từ kết nối của người xem | Tài liệu AWS mô tả header do CloudFront thêm; S5 kiểm lại bằng một request có header giả |
| A-08 | Các con số ở mục 2.6 (2 s, 25 s, 4 s, 64 KiB, 10 s, 30 s, 60 s, 2 phút) | Lớn hơn nhu cầu thật của app, nhỏ hơn timeout của CloudFront |
| A-09 | Subnet `10.89.0.0/24`, Caddy ở `10.89.0.10` | Không trùng VPC và dải mặc định của Docker; đổi được trong Compose nếu trùng mạng khác trên máy |

## 9. Câu hỏi mở

### 9.1 Nghiệp vụ (cho PO)

Không có. Mọi quyết định trong đặc tả này là kỹ thuật.

### 9.2 Kỹ thuật (cho TL)

| Mã | Hỏi | Đề xuất của BA |
|---|---|---|
| Q-01 | Lỗi do Caddy sinh trên `/api/*` trả JSON cùng dạng lỗi của api (BR-G50)? | Có: trình duyệt xử lý một kiểu lỗi |
| Q-02 | Caddy thay cả giá trị `x-request-id` sai mẫu, không chỉ khi thiếu (BR-G10)? | Có, để log của Caddy và app cùng id |
| Q-03 | api chỉ tin địa chỉ của Caddy (`10.89.0.10/32`) thay vì cả subnet như S1-08 I-03 đề xuất (BR-G22)? | Có: gateway của mạng Docker và các container khác không được tin |
| Q-04 | Access log của Caddy không ghi IP (A-06)? | Có |
| Q-05 | Sửa lỗi kết nối giữ lại bằng `keepalive 4s` ở Caddy (BR-G41), thay vì tăng `keepAliveTimeout` của mọi app? | Có: một chỗ sửa |

## 10. Vấn đề phát hiện

| Mã | Ở đâu | Vấn đề | Đề xuất |
|---|---|---|---|
| I-01 | docs/tasks.md, docs/setup/local-environment.md, docs/qa/test-strategy.md | Cổng 8080 trên máy dev đang bị `splitly-gateway-1` dùng; bản nháp chiến lược test đề xuất biến `FLASHMART_HTTP_PORT`, đặc tả này dùng `CADDY_HTTP_PORT` | QA dùng `CADDY_HTTP_PORT` và `BASE_URL` |
| I-02 | S5 (CloudFront), architecture.md mục 9.4 | `CloudFront-Viewer-Address` chỉ được thêm qua origin request policy (tài liệu AWS). Thiếu nó thì api lấy địa chỉ edge của CloudFront làm IP thật, mọi người dùng ở cùng edge chung một giới hạn. Header `x-request-id` của trình duyệt cũng chỉ tới origin khi policy cho phép | Origin request policy của các behavior `/api/*`, `/pay/*`, `/checkout*`, `/orders/*`, `/admin*` gửi mọi header của người xem cộng `CloudFront-Viewer-Address`; kiểm bằng AC-S1-10-05 trên staging |
| I-03 | S1-08 I-03 | Đề xuất đặt `TRUSTED_PROXY_CIDRS` bằng cả subnet; khi đó gateway của mạng Docker (kết nối từ máy host tới cổng publish) và mọi container cũng được tin | BR-G22 thu hẹp còn địa chỉ của Caddy (Q-03); đọc S1-08 I-03 cùng BR-G22 |
| I-04 | S5-07 (deploy staging) | `ORIGIN_VERIFY_SECRET` rỗng làm tắt việc kiểm mà không báo lỗi (BR-G33) | Script deploy dừng nếu tham số SSM rỗng hoặc ngắn hơn 32 ký tự |
| I-05 | architecture.md mục 7.4 | "Caddy sinh `x-request-id` nếu request chưa có": chưa nói giá trị sai mẫu | Thêm "và thay giá trị sai mẫu" (BR-G10) |
| I-06 | ADR 0005 | ADR chỉ yêu cầu API quản trị không ra ngoài container; đặc tả tắt hẳn (`admin off`), nên không `caddy reload` được | Đổi cấu hình bằng cách khởi động lại container; ghi vào runbook |
| I-07 | architecture.md mục 9.1, S1-11 | SG `staging-edge` mở cổng 80, còn Caddy trong container nghe `CADDY_HTTP_PORT` | Compose staging nối `80:8080` |
