# BUG-001: caddy: phản hồi 413 do Caddy sinh có `x-request-id` rỗng, hoặc giữ nguyên giá trị sai mẫu, khi body có `Content-Length` quá 64 KiB

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã kiểm (22/12/2026, đợt 3: 413 có UUID mới ở header, body và access log; `sprint-1-wave-2.md` mục 6) |
| Severity | S3: một loại phản hồi lỗi mất mã yêu cầu để người dùng báo lại và để nối log; không ảnh hưởng tiền, dữ liệu hay alert |
| Priority đề xuất | P2 |
| Task, AC | S1-10; AC-S1-10-04, AC-S1-10-08; BR-G10, BR-G12, BR-G13, BR-G50 |
| Test case phát hiện | TC-S1-10-03 (kèm TC-S1-10-04) |
| Test tái hiện tự động | Không có: cần Caddy đang chạy. Bước tái hiện dưới đây chạy trong vài giây |
| Người báo, ngày | tester, 21/12/2026 |

## Tóm tắt

Khi request có `Content-Length` lớn hơn 64 KiB, Caddy trả 413 trước khi chạy bước gắn `x-request-id`. Client không gửi id thì phản hồi có header `X-Request-Id:` rỗng, body JSON `"request_id":""`, trang HTML ghi "Mã yêu cầu: " rỗng, và dòng access log có `request_id` rỗng. Client gửi id sai mẫu (ví dụ `bad id`) thì Caddy giữ nguyên giá trị đó trong header, JSON và HTML thay vì thay bằng UUID mới. Với body gửi kiểu chunked (không có `Content-Length`), 413 có UUID đúng.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `29b3bb9` (gồm `feat/sprint-1` @ `3771c23`)
- Chạy ở: instance portable `tester`; Caddy 2.11.9 (binary chính thức, SHA-512 khớp `caddy_2.11.9_checksums.txt`) chạy `deploy/caddy/Caddyfile`, `CADDY_HTTP_PORT=8180`, `CADDY_METRICS_PORT=9280`, `API_UPSTREAM=127.0.0.1:4100`, `PAYMENT_UPSTREAM=127.0.0.1:4102`, `WEB_UPSTREAM=127.0.0.1:3100`
- Service: api 4100/9502 (`node src/main.ts`), payment-mock 4102/9504
- Khác mặc định: không có `ORIGIN_VERIFY_SECRET`; chaos tắt

## Điều kiện trước

Caddy chạy như trên. Upstream không cần chạy: 413 do Caddy tự trả.

## Bước tái hiện

```powershell
$big = Join-Path $env:TEMP 'body-65k.json'
[System.IO.File]::WriteAllText($big, ('{"customer_ref":"' + ('z' * 66600) + '"}'))   # 66.619 byte
curl.exe -s -i -X POST -H "content-type: application/json" --data-binary "@$big" http://127.0.0.1:8180/api/orders
curl.exe -s -i -X POST -H "content-type: application/json" -H "x-request-id: bad id" --data-binary "@$big" http://127.0.0.1:8180/api/orders
curl.exe -s -i -X POST -H "content-type: text/plain" --data-binary "@$big" http://127.0.0.1:8180/upload
curl.exe -s -i -X POST -H "content-type: application/json" -H "Transfer-Encoding: chunked" --data-binary "@$big" http://127.0.0.1:8180/api/orders
```

## Kết quả mong đợi

- Mọi phản hồi do Caddy sinh, kể cả 413, có đúng một `x-request-id` mang giá trị đã kiểm: id hợp lệ của client, hoặc UUID v4 mới khi thiếu hay sai mẫu (BR-G10, BR-G12).
- Body JSON dưới `/api/*` có `request_id` bằng header; trang HTML ghi "Mã yêu cầu: <id>" (BR-G50, AC-S1-10-08).
- Dòng access log có `request_id` bằng giá trị trong phản hồi (BR-G13, AC-S1-10-04).

## Kết quả thực tế

| Request | Header `X-Request-Id` | Body |
|---|---|---|
| 1. Không có id, `Content-Length` 66.619 | rỗng | `{"error":"payload_too_large","request_id":""}` |
| 2. `x-request-id: bad id` | `bad id` | `{"error":"payload_too_large","request_id":"bad id"}` |
| 3. Path của web, không có id | rỗng | `<p>Mã yêu cầu: </p>` |
| 4. Chunked, không có id | `ce473138-04b2-4dc9-b341-d75709f09e5e` | `{"error":"payload_too_large","request_id":"ce473138-…"}` (đúng) |

Cùng lúc đó các phản hồi khác do Caddy sinh đều đúng: 404 `/internal/x` và 502 khi upstream dừng có UUID mới; `x-request-id: bad id` gửi tới `/internal/x` được thay bằng UUID.

## Tỉ lệ tái hiện

4/4 (2 lần cho mỗi biến thể 1 và 2).

## Bằng chứng

```
HTTP/1.1 413 Request Entity Too Large
Cache-Control: no-store
Content-Type: application/json
Server: Caddy
X-Request-Id:
Content-Length: 45

{"error":"payload_too_large","request_id":""}
```

Dòng access log của 4 phản hồi 413 (đã rút gọn): `status=413 uri=/api/orders request_id='' upstream= error=http: request body too large` (3 dòng) và `status=413 uri=/upload request_id='' ...`. Cả `upstream` cũng rỗng, trong khi BR-G80 chờ `caddy` cho phản hồi Caddy tự sinh.

Giá trị client gửi được chép nguyên văn vào JSON và HTML của trang lỗi 413, không escape: với `x-request-id: a","error":"injected` body là `{"error":"payload_too_large","request_id":"a","error":"injected"}`; với `x-request-id: <b>qa</b>` trang HTML có `<p>Mã yêu cầu: <b>qa</b></p>`. Trình duyệt không tự gửi header này sang origin khác khi không có CORS và phản hồi là `no-store`, nên rủi ro thấp; khi bước gắn id chạy trước, giá trị sai mẫu không bao giờ tới đây.

## Nguyên nhân nghi ngờ và cách sửa đề xuất

`deploy/caddy/Caddyfile:81-83` đặt `request_body { max_size 64KiB }` ở cấp site, ngoài khối `route`. Theo thứ tự directive của Caddy, `request_body` chạy trước `route`, nên khi `Content-Length` đã vượt giới hạn, lỗi 413 xảy ra trước dòng 90-93 (gắn id, `header >X-Request-Id`, `log_append request_id`). `handle_errors` (dòng 122-148) đọc lại `{http.request.header.X-Request-Id}`, lúc này vẫn là giá trị gốc của client. Body chunked chỉ bị đọc khi proxy chạy trong `route`, sau bước gắn id, nên đúng.

Hướng sửa (dev chọn): đưa `request_body` vào trong `route`, sau bước 1; hoặc trong `handle_errors` gắn lại id khi header thiếu hay sai mẫu, và đặt `log_append upstream caddy`. Nên thêm vào `npm run check:gateway` một ca 413 không có `x-request-id`: ca hiện có (`packages/dev-tools/src/gateway-checks.ts`, check "a body above 64 KiB gets 413 in the api error format") gửi kèm một id hợp lệ nên không bắt được lỗi này.
