# Đặc tả: web (S1-09)

> Tác giả: agent `ba`. Trạng thái: TL đã trả lời Q-04 → Q-08 (D25 → D29) và quyết thêm D35, D36; đã đối chiếu với code S1-09 và báo cáo của dev-web. Cập nhật: 21/12/2026.
> Hợp đồng api mà web gọi: [api-openapi.yaml](api-openapi.yaml). Định tuyến và `x-request-id` ở cổng vào: [S1-10-gateway.md](S1-10-gateway.md).
> Nguồn: [plan.md](../plan.md) mục 5 (S1-09), 7; [architecture.md](../architecture.md) mục 3.1, 5, 6, 7, 12; quyết định của TL D6, D10, D15, D16, D19 (21/12/2026); [S1-08-admin-rate-limit-audit.md](S1-08-admin-rate-limit-audit.md); [payments-and-jobs.md](payments-and-jobs.md) mục 3.4, 6.5, I-06; [docs/qa/test-cases-sprint-1.md](../qa/test-cases-sprint-1.md) (TC-S1-09-*, câu hỏi Q-04, Q-09, Q-24); code hiện có của `apps/api/src`, `apps/payment-mock/src`, `packages/telemetry`; tài liệu Next.js 16.5 (`next@16.5.3`, tra ngày 21/12/2026): [revalidateTag](https://nextjs.org/docs/app/api-reference/functions/revalidateTag), [instrumentation.js](https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation), [headers](https://nextjs.org/docs/app/api-reference/config/next-config-js/headers), [Custom Server](https://nextjs.org/docs/app/guides/custom-server).

## 1. Phạm vi

| Thuộc đặc tả này | Không thuộc (ở đâu) |
|---|---|
| App `apps/web`: Next.js App Router, React, TypeScript, CSS thuần, `output: 'standalone'` (D19); 5 trang `/`, `/products/[id]`, `/checkout`, `/orders/[id]`, `/admin` | Route và mã lỗi của api (S1-08, [api-openapi.yaml](api-openapi.yaml)) |
| Dữ liệu, cache của Next.js và `Cache-Control` của từng trang; không cookie | Trang thanh toán `/pay/*` (payment-mock, payments-and-jobs.md mục 3.4) |
| `customer_ref` của trình duyệt, checkout, quay về từ trang thanh toán, trang trạng thái đơn | Định tuyến của Caddy, sinh `x-request-id` ([S1-10-gateway.md](S1-10-gateway.md)) |
| Thông báo lỗi và trang lỗi có mã yêu cầu | Worker gọi revalidate (payments-and-jobs.md BR-P84 → BR-P87) |
| Giao diện admin và cách giữ phiên không dùng cookie | Dockerfile, Compose (S1-11); k6 (S1-12); CloudFront (S5) |
| Cổng nội bộ 9401: `/metrics`, `/healthz`, `/readyz`, `POST /internal/revalidate` (D15, payments-and-jobs.md I-06) | Công tắc chaos `cache_errors` của web (mở rộng, architecture.md mục 8) |

Ký hiệu: `BR-Wxx` quy tắc; `AC-S1-09-nn` tiêu chí chấp nhận; `A-xx`, `Q-xx`, `I-xx` chỉ có nghĩa trong file này. `BR-Axx` là quy tắc của S1-08, `BR-Gxx` của S1-10-gateway.md, `BR-Pxx` của payments-and-jobs.md.

## 2. Quy tắc nghiệp vụ

### 2.1 Cấu hình

`instrumentation.ts` đọc cấu hình bằng `loadConfigOrExit` của telemetry khi server khởi động; sai thì log `config.invalid` (không in giá trị) và thoát mã 1. Không đọc lúc `next build` (`NEXT_PHASE=phase-production-build`), để build không cần secret. Code chạy trong trình duyệt không đọc biến nào (không có `NEXT_PUBLIC_*`): mọi URL là đường dẫn tương đối cùng origin.

| Biến | Mặc định | Giới hạn | Ý nghĩa |
|---|---|---|---|
| `PORT`, `HOSTNAME` | `3000`, `0.0.0.0` (mặc định của Next.js) | | Cổng app, do server standalone của Next.js đọc. Chạy ngoài container phải đặt `HOSTNAME=127.0.0.1` (architecture.md mục 3.4) |
| `INTERNAL_PORT` | `9401` | | Cổng nội bộ (mục 2.9), lắng nghe trên `BIND_HOST` |
| `API_INTERNAL_URL` | `http://127.0.0.1:4000` | URL `http`/`https` | Cổng app của api cho lời gọi lúc render. Compose: `http://api:4000` |
| `API_TIMEOUT_MS` | `3000` | 500 → 10000 | Timeout một lần gọi api lúc render |
| `REVALIDATE_TOKEN` | bắt buộc (Q-08, D29) | ít nhất 16 ký tự | Cùng giá trị với worker (BR-P84). Staging: SSM `/flashmart/staging/revalidate_token` |
| `NEXT_MANUAL_SIG_HANDLE` | không đặt (Dockerfile của web đặt `true`) | giá trị bất kỳ khác rỗng | Có giá trị thì Next.js để SIGTERM, SIGINT cho web tự xử lý (BR-W72) |

`APP_ENV`, `VERSION`, `GIT_SHA`, `LOG_LEVEL`, `BIND_HOST` như mọi service (`baseEnv`). Các biến mới đã có trong `.env.example`. `next.config.ts` đặt `output: 'standalone'` (với `outputFileTracingRoot` là gốc monorepo), `expireTime: 660` (BR-W81), `poweredByHeader: false`, `transpilePackages: ['@flashmart/telemetry']` (I-04), `headers()` cho `/images/*` và `/admin` (BR-W67, BR-W81), `agentRules: false` và `experimental.agentUpgrade: false` (để `next dev` không tự ghi file `apps/web/AGENTS.md`); không bật `cacheComponents` (A-06). Bản production chạy `server.js` của thư mục standalone (`npm run start -w @flashmart/web`), vì Next.js báo `next start` không dùng được với `output: 'standalone'`.

### 2.2 Trang và dữ liệu

| Trang | Cách render | Dữ liệu | Ai gọi api |
|---|---|---|---|
| `/` | Khung HTML tĩnh, `revalidate = 30` | `GET /api/public/products` | Trình duyệt |
| `/products/[id]` | Server, ISR `revalidate = 600`, tag `product:{id}` | `GET /api/public/products/{id}` | Server, qua `API_INTERNAL_URL` |
| `/checkout?product_id=…&quantity=…` | Dynamic, phần chính là client component | `GET /api/public/products/{id}`, `POST /api/orders` | Trình duyệt |
| `/orders/[id]` | Dynamic, client component, poll | `GET /api/orders/{id}` | Trình duyệt |
| `/admin` | Dynamic, client component | `/api/admin/*` với Bearer | Trình duyệt |

| Mã | Quy tắc |
|---|---|
| BR-W01 | `/products/[id]` không gọi api lúc build (`generateStaticParams` trả `[]`): trang được render ở request đầu tiên rồi nằm trong cache của Next.js 600 giây hoặc tới khi tag `product:{id}` bị revalidate. `id` không khớp `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$` (UUID chữ thường, dạng api trả) thì 404 ngay, không gọi api. api trả 404 thì `notFound()` (A-08). api lỗi hoặc quá `API_TIMEOUT_MS` thì ném lỗi (BR-W51), để Next.js không lưu trang lỗi vào cache |
| BR-W02 | Lời gọi lúc render dùng `instrumentedFetch` của telemetry (`target="api"`, `operation="get_product"`, timeout `API_TIMEOUT_MS`) với `next: { revalidate: 600, tags: ['product:{id}'] }`, nên một lần revalidate tag xoá cả dữ liệu lẫn trang. Data cache của `fetch` không bao giờ được dùng lại: Next.js đưa mọi header của lời gọi (trừ `traceparent`, `tracestate`) vào khoá cache, mà lời gọi mang `x-request-id` khác nhau ở mỗi request (BR-W53). D36 chấp nhận điều này: cache trang ISR mới là lớp giữ trang và tránh gọi api. Từ D78 data cache cũng chỉ nằm trong bộ nhớ (`isrFlushToDisk: false` chặn mọi lần ghi xuống đĩa của cache Next.js), không ghi file vào `.next/cache/fetch-cache` |
| BR-W03 | `/` không gọi api trên server: Next.js dựng sẵn trang không có tham số ngay lúc `next build`, khi đó không có api (build image ở S1-11, CI); dựng trang rỗng thì CloudFront sẽ giữ trang rỗng sau mỗi lần deploy (A-02, Q-04). Trình duyệt tải danh sách (CloudFront giữ 30 giây) rồi hiện 50 sản phẩm theo thứ tự api trả (`sku`): ảnh, tên, giá (BR-W12), nhãn "Flash sale" hoặc "Hết hàng", link tới `/products/{id}` |
| BR-W04 | `/checkout`, `/orders/[id]`, `/admin` đặt `export const dynamic = 'force-dynamic'` (để có `private, no-store`, BR-W81) và không gọi api trên server. Dữ liệu do trình duyệt gọi `/api/*` cùng origin qua Caddy (D19): không request nào tới origin khác, không cần CORS |
| BR-W05 | Mỗi lời gọi api từ trình duyệt: URL tương đối, `cache: 'no-store'`, header `x-request-id` là UUID v4 mới (`crypto.randomUUID()`), timeout 15 giây cho `POST /api/orders` (lớn hơn timeout 10 giây api → payment-mock của GD-2) và 10 giây cho lời gọi khác. Caddy giữ id hợp lệ này (S1-10-gateway.md BR-G10), nên giao diện biết mã yêu cầu kể cả khi không có phản hồi |
| BR-W06 | web phục vụ đủ 50 ảnh theo `image_path` của seed (`/images/products/fm-0001.svg` → `fm-0050.svg`, SVG giả lập có mã SKU) từ thư mục `public`. Dùng thẻ `<img>`, không dùng `next/image` (không cần bộ tối ưu ảnh và `sharp` trong image standalone) |
| BR-W07 | Chữ trên giao diện bằng tiếng Việt (D6), `<html lang="vi">`. Tiền theo `vi-VN` (`1.990.000 ₫`, `Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })`). Giờ theo `Asia/Ho_Chi_Minh`, dạng `HH:mm dd/MM/yyyy` (A-10) |

### 2.3 Giá, tồn kho, flash sale

| Mã | Quy tắc |
|---|---|
| BR-W10 | Giá thường là `price_vnd`, giá sale là `flash_sale.sale_price_vnd`. api chỉ trả sale đang chạy hoặc sắp tới (`apps/api/src/catalog.ts`) |
| BR-W11 | Tồn kho: `available > 0` hiện "Còn {available}"; `available = 0` hiện "Hết hàng" và tắt nút mua. Số này có thể cũ tới 10 phút (architecture.md mục 6); api kiểm lại khi đặt (409, BR-W33) |
| BR-W12 | Sale được coi là đang chạy khi `starts_at ≤ now < ends_at`, với `now` là giờ lúc render: trên server với `/products/[id]` (lúc ISR render), trong trình duyệt với `/` và `/checkout`. Đang chạy: giá sale nổi bật, giá thường gạch ngang, "Kết thúc lúc {ends_at}", "Tối đa {per_order_limit} cái mỗi đơn". `now < starts_at`: giá thường và dòng "Flash sale {giá sale} từ {starts_at}". `now ≥ ends_at` (view cũ còn trong cache): như không có sale. Cache bị xoá lúc tạo sale (D35) và ở hai mốc `starts_at`, `ends_at` (D5, BR-A43), nên quy tắc này là điều kiện để mỗi lần render sau khi xoá hiện đúng giá và đúng dòng sale sắp tới. Trang sản phẩm không đếm ngược trong trình duyệt (HTML được cache; đếm theo đồng hồ trình duyệt dễ lệch với lúc render) |
| BR-W13 | Ô số lượng: số nguyên từ 1 tới `min(10, available, per_order_limit nếu sale đang chạy)`, mặc định 1. Giá trị ngoài khoảng (kể cả lấy từ URL) được đưa về mức gần nhất trong khoảng |
| BR-W14 | Giá trên web chỉ để xem. Tổng tiền thật do api tính lúc đặt (giá sale nếu sale đang chạy theo giờ PostgreSQL) và trả trong `total_vnd`; trang đơn hiện `unit_price_vnd`, `total_vnd` của api |

### 2.4 `customer_ref` của trình duyệt

| Mã | Quy tắc |
|---|---|
| BR-W20 | `customer_ref = "web-" + crypto.randomUUID()` (40 ký tự, khớp `^[A-Za-z0-9._:-]{1,64}$` của api). Tạo ở lần đặt hàng đầu tiên, lưu `localStorage` key `flashmart.customer_ref`, dùng lại cho mọi đơn sau trên trình duyệt đó. Giá trị đã lưu không khớp `^web-[0-9a-f-]{36}$` thì tạo mới. Không dùng được `localStorage` thì giữ trong bộ nhớ của trang |
| BR-W21 | Người dùng không nhập; giá trị không phải dữ liệu cá nhân (architecture.md mục 4). Chỉ gửi trong body `POST /api/orders`: không cookie, không URL; web không ghi log giá trị này |
| BR-W22 | Rate limit theo `customer_ref` (mặc định 10 đơn mỗi phút, BR-A23) áp cho cả trình duyệt, mọi tab. Xoá `localStorage` thì có ref mới; giới hạn theo IP vẫn còn |

### 2.5 Checkout, thanh toán, quay về

| Mã | Quy tắc |
|---|---|
| BR-W30 | Nút "Mua ngay" ở trang sản phẩm mở `/checkout?product_id={id}&quantity={n}`. Mỗi đơn từ giao diện có một sản phẩm (A-01, Q-01) |
| BR-W31 | `/checkout` kiểm query: `product_id` là UUID chữ thường, `quantity` nguyên 1 → 10; sai thì hiện "Liên kết không hợp lệ" và link về `/`, không gọi api. Tải sản phẩm (BR-W05) rồi hiện tên, đơn giá (BR-W12), ô số lượng (BR-W13), tạm tính và câu "Giá cuối cùng được tính khi đặt hàng". 404 thì hiện "Không tìm thấy sản phẩm" |
| BR-W32 | Bấm "Đặt hàng": tắt nút tới khi có kết quả; mỗi lần bấm đúng một request `POST /api/orders` với body `{"customer_ref": …, "items": [{"product_id": …, "quantity": …}]}` |
| BR-W33 | Xử lý kết quả theo bảng dưới. Mọi thông báo lỗi có mã yêu cầu (BR-W50) |
| BR-W34 | Trang thanh toán của payment-mock (`/pay/{session_id}`, cùng origin) trả 303 về `return_url = /orders/{order_id}` (api đặt, `apps/api/src/orders.ts`) cho cả thành công lẫn thất bại; web không có trang "thanh toán xong" riêng |
| BR-W35 | Trình duyệt không giữ đơn hay thông tin thanh toán; `order_id` chỉ nằm trong URL. Ai biết `order_id` (UUID ngẫu nhiên) đều xem được trạng thái đơn; đơn không có dữ liệu cá nhân hay `customer_ref` (api-openapi.yaml) |

| api trả | Giao diện |
|---|---|
| 201 | `pay_url` khớp `^/pay/[0-9a-f-]{36}$` thì `window.location.assign(pay_url)`; không khớp thì báo lỗi như dòng cuối và không chuyển hướng (chặn chuyển tới URL lạ) |
| 400 `quantity_over_limit` | "Mỗi đơn chỉ được mua tối đa {per_order_limit} cái trong flash sale", đặt ô số lượng về mức đó |
| 400 khác (`invalid_order`, `unknown_product`, `invalid_json`) | "Đơn hàng không hợp lệ" |
| 409 `out_of_stock` | "Sản phẩm đã hết hàng", link về trang sản phẩm |
| 429 `rate_limited` | "Bạn đặt hàng quá nhanh, thử lại sau {retry_after_seconds} giây"; nút tắt trong thời gian đó |
| 502 `payment_provider_error`, 504 `payment_provider_timeout` | "Đã tạo đơn nhưng chưa mở được trang thanh toán. Đơn sẽ tự huỷ sau 15 phút và trả lại hàng; bạn có thể đặt đơn mới." kèm link `/orders/{order_id}` lấy từ body (D10, Q-02) |
| 5xx khác, 502/504 của Caddy, lỗi mạng, quá 15 giây | "Chưa đặt được hàng, vui lòng thử lại." Không tự gửi lại, vì request trước có thể đã tạo đơn |

### 2.6 Trang trạng thái đơn

| Mã | Quy tắc |
|---|---|
| BR-W40 | `id` sai dạng UUID thì hiện "Không tìm thấy đơn hàng" ngay, không gọi api; không thì gọi `GET /api/orders/{id}` khi tải trang |
| BR-W41 | Nội dung theo trạng thái ở bảng dưới. Mọi trạng thái hiện mã đơn, các dòng hàng (`tên × số lượng`, đơn giá) và tổng `total_vnd` |
| BR-W42 | Poll khi đơn `pending_payment`: gọi lại mỗi 2 giây, tối đa 60 lần (2 phút, bằng ngưỡng SLO "Xác nhận thanh toán", plan mục 7; A-04); dừng khi gặp trạng thái khác. Tab bị ẩn (`document.visibilityState = 'hidden'`) thì tạm dừng, hiện lại thì tiếp tục. Hết 60 lần mà vẫn chờ: dừng, hiện "Chưa nhận được xác nhận thanh toán" và nút "Kiểm tra lại" (bấm thì poll thêm 60 lần) |
| BR-W43 | Một lần poll lỗi (5xx, mạng, quá 10 giây) không xoá nội dung đang hiện: thêm dòng "Chưa cập nhật được trạng thái (mã yêu cầu …), đang thử lại" rồi poll tiếp. Lỗi ở lần tải đầu: thông báo lỗi có mã yêu cầu và nút "Thử lại". 404: "Không tìm thấy đơn hàng", dừng poll |
| BR-W44 | Phần tử trạng thái có `data-status` bằng giá trị `status` thô (mục 3.4) |

| `status` | Tiêu đề | Thêm |
|---|---|---|
| `pending_payment` | "Đang chờ thanh toán" | "Nếu bạn vừa thanh toán, trang sẽ tự cập nhật sau vài giây." và hạn thanh toán `expires_at` |
| `paid` | "Đã thanh toán" | Giờ `paid_at`; "Email xác nhận được gửi tới hộp thư giả lập" |
| `expired` | "Đơn đã hết hạn" | "Quá 15 phút chưa thanh toán nên đơn đã huỷ và hàng đã được trả lại." Link về sản phẩm |
| `payment_failed` | "Thanh toán thất bại" | "Đơn đã huỷ và hàng đã được trả lại. Bạn có thể đặt đơn mới." Link về sản phẩm |
| Giá trị khác | "Trạng thái: {status}" | Không poll |

### 2.7 Lỗi và mã yêu cầu

| Mã | Quy tắc |
|---|---|
| BR-W50 | Thông báo lỗi của lời gọi từ trình duyệt hiện "Mã yêu cầu: {id}" (`data-testid="request-id"`), lấy theo thứ tự: `request_id` trong body JSON (của api, hoặc lỗi do Caddy sinh, S1-10-gateway.md BR-G50); header phản hồi `x-request-id`; id trình duyệt đã gửi (BR-W05) khi không có phản hồi. Kèm nút "Thử lại" và link "Về trang chủ" |
| BR-W51 | Lỗi lúc server render `/products/[id]`: khi lời gọi api lỗi, web ném lỗi có thuộc tính `digest` bằng request id của request đang render (BR-W53). Next.js giữ nguyên `digest` có sẵn (mã nguồn `create-error-handler.tsx`, A-09), nên `app/error.tsx` hiện `error.digest` làm mã yêu cầu (phần tử `request-id`). Lỗi khác có `digest` do Next.js tự sinh; mã đó tra ra request id qua `page.render_failed` (BR-W54). Trang sản phẩm không có `loading.tsx`, nên lỗi xảy ra trước khi gửi HTML và phản hồi là HTTP 500 có `no-store` (BR-W82). `app/global-error.tsx` hiện cùng nội dung khi lỗi nằm ở layout gốc |
| BR-W52 | Trang 404 (`app/not-found.tsx`): "Không tìm thấy trang" và link về trang chủ |
| BR-W53 | Mỗi request vào cổng app chạy trong `runWithRequestContext` của telemetry với request id là `x-request-id` nhận được khi khớp `^[A-Za-z0-9._:-]{1,128}$`, không thì UUID mới (`requestIdFrom`); phản hồi có header `x-request-id` đó. Bundle của trang có bản telemetry riêng, không thấy context này (I-04), nên lời gọi api lúc render đọc request id qua đối tượng dùng chung trên `globalThis` (BR-W70) và gắn header `x-request-id` tường minh. Nhờ vậy lần render ISR do request R gây ra (lần đầu, hoặc chạy lại sau khi hết hạn) gọi api với chính R (architecture.md mục 7.4). Server standalone của Next.js không có middleware đo được phản hồi (Proxy chạy trước khi render) và không dùng chung được với custom server (tài liệu Custom Server), nên `register()` bọc sự kiện `request` của HTTP server cổng app (bỏ qua server nội bộ) bằng `requestContext` và `httpTelemetry` của telemetry, với nhãn `route` theo bảng mục 3.3 (I-01, I-03, Q-06). Server được Next.js tạo trước `register()`, nên code bọc `emit` của `http.Server.prototype` (D27) |
| BR-W54 | `onRequestError` của `instrumentation.ts` ghi `page.render_failed` mức `error` (`route` theo mục 3.3, `digest`, `request_id` từ `request.headers`, `render_type`, `route_type`, `err`) và tăng `flashmart_page_render_errors_total{route, render_type}`. Next.js 16.5 gán `context.revalidateReason = 'stale'` cho mọi lần render ISR bị lỗi, kể cả lần render đầu, nên giá trị này không phân biệt được hai loại lỗi. `render_type` vì vậy theo phản hồi của request đang chạy (D36): lỗi báo khi phản hồi còn mở được giữ tới khi phản hồi kết thúc; phản hồi 5xx hoặc chưa gửi xong (client bỏ dở) là `request`, tức người mua nhận lỗi; phản hồi đã gửi xong với mã dưới 500 là `revalidate`, tức lần render lại nền lỗi và người mua vẫn nhận bản cũ. Lỗi báo sau khi phản hồi đã kết thúc cũng là `revalidate`. Next.js báo cùng một lỗi hai lần; lần sau có cùng `digest` trong một request bị bỏ, nên mỗi lỗi chỉ có một dòng log và một lần tăng metric. Lần chạy lại nền bị lỗi thì Next.js vẫn phục vụ bản cũ, nên log và metric này là tín hiệu duy nhất của lỗi đó |

### 2.8 Admin

| Mã | Quy tắc |
|---|---|
| BR-W60 | `/admin` là một trang client. Chưa đăng nhập: form username, password. Đã đăng nhập: bảng sản phẩm, đổi giá, đổi tồn kho, tạo flash sale, nút "Đăng xuất" |
| BR-W61 | Đăng nhập bằng `POST /api/admin/login`. 200: lưu `{token, expires_at}` vào `sessionStorage` key `flashmart.admin.session`. 401: "Sai tên đăng nhập hoặc mật khẩu" (một câu cho mọi lý do, BR-A10). 429: "Đăng nhập sai quá nhiều lần, thử lại sau {retry_after_seconds} giây". Ô mật khẩu được xoá sau mỗi lần gửi |
| BR-W62 | Phiên không dùng cookie: token chỉ nằm trong `sessionStorage` của tab (mất khi đóng tab, không dùng chung giữa các tab, Q-03) và được gửi bằng `Authorization: Bearer <token>` ở mỗi lời gọi `/api/admin/*`. Không đặt token vào URL, `localStorage`, cookie hay log. Không có refresh token (BR-A13). Trình duyệt không tự gửi Bearer, nên không có CSRF |
| BR-W63 | Hết phiên khi tới `expires_at` (đồng hồ trình duyệt, kiểm trước mỗi lời gọi và mỗi 30 giây) hoặc khi api trả 401 `unauthorized`: xoá token, về form với "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại". "Đăng xuất" chỉ xoá token ở trình duyệt |
| BR-W64 | Bảng sản phẩm lấy từ `GET /api/admin/products`, tải lại sau mỗi thay đổi thành công: `sku`, tên, giá, `initial`, `available`, các flash sale chưa kết thúc |
| BR-W65 | Đổi giá: số nguyên 1 → 20 000 000, gửi `PATCH /api/admin/products/{id}` `{"price_vnd"}`. Đổi tồn kho: số nguyên khác 0 trong −1 000 000 → 1 000 000 (âm là bớt), gửi `{"stock_delta"}`. Trình duyệt kiểm trước theo S1-08 mục 2.5, api vẫn là nơi quyết định. Kết quả: `cdn_invalidation=queued` → "Đã lưu, đang xoá cache"; `enqueue_failed` → cảnh báo "Đã lưu nhưng chưa xoá được cache, cần chạy invalidation tay theo runbook" (BR-A53); `not_needed` → "Không có gì thay đổi"; 409 `stock_out_of_range` → "Chỉ bớt được tối đa {available} cái" |
| BR-W66 | Tạo flash sale: chọn sản phẩm, giá sale, giờ bắt đầu và kết thúc (ô `datetime-local` hiểu theo giờ `Asia/Ho_Chi_Minh`, gửi ISO 8601 có `+07:00`), `per_order_limit` 1 → 10; gửi `POST /api/admin/flash-sales`. 409 `sale_price_not_lower` → "Giá sale phải thấp hơn giá hiện tại {price_vnd}"; 409 `flash_sale_overlap` → "Trùng thời gian với một flash sale khác"; `enqueue_failed` → cảnh báo như BR-W65 |
| BR-W67 | Lỗi ở trang admin hiện mã yêu cầu (BR-W50). `/admin` có thêm `X-Frame-Options: DENY` và `Referrer-Policy: no-referrer` (đặt bằng `headers()` của `next.config.ts`; không phải `Cache-Control`, xem BR-W82). Không trang nào tải script của bên thứ ba, vì JavaScript cùng origin đọc được `sessionStorage` (A-03) |

### 2.9 Cổng nội bộ và revalidate

| Mã | Quy tắc |
|---|---|
| BR-W70 | `register()` của `instrumentation.ts` chỉ chạy khi `NEXT_RUNTIME === 'nodejs'` và bỏ qua lúc `next build`. Nó đọc cấu hình, tạo logger và metrics một lần cho cả process và giữ trên `globalThis` (Next.js đóng gói `instrumentation.ts` và code trang thành các bundle riêng; mỗi bundle import telemetry sẽ tạo registry riêng, I-04), rồi mở server nội bộ của telemetry trên `BIND_HOST:INTERNAL_PORT` với `/metrics`, `/healthz`, `/readyz` và thêm `POST /internal/revalidate`. web không có công tắc chaos ở bản 1, nên `/internal/chaos` trả 404 |
| BR-W71 | `/readyz` trả 200 khi đang chạy, 503 khi đang tắt máy. Không kiểm api: khi api lỗi, trang ISR vẫn phục vụ bản cache; báo web không sẵn sàng chỉ làm sự cố lan rộng (giống payment-mock, payments-and-jobs.md mục 3.7) |
| BR-W72 | Nhận SIGTERM: `/readyz` 503, ngừng nhận kết nối mới, chờ request đang chạy tối đa 20 giây, thoát mã 0 (architecture.md mục 7.6). Server standalone của Next.js tự bắt SIGTERM, trừ khi có `NEXT_MANUAL_SIG_HANDLE`. Khi biến này có giá trị (Dockerfile của web đặt `true`), web dùng `GracefulShutdown` của telemetry cho cổng app và cổng nội bộ theo đúng các bước trên. Thiếu biến thì Next.js tự xử lý tín hiệu, `/readyz` không chuyển 503 trước khi dừng, và web ghi `shutdown.handled_by_next` mức `warn` lúc khởi động |
| BR-W73 | `POST /internal/revalidate` trên 9401 (D15), thứ tự kiểm: (0) method khác `POST` trả 405; (1) `Authorization: Bearer <token>` so với `REVALIDATE_TOKEN` bằng `crypto.timingSafeEqual` trên SHA-256 của hai chuỗi (hai buffer luôn dài bằng nhau), thiếu hoặc sai trả 401 `{"error":"unauthorized"}`; (2) body JSON tối đa 4 KiB có đúng một trường `tags`: mảng 1 → 10 chuỗi khác nhau, mỗi chuỗi khớp `^product:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`, sai trả 400 `{"error":"invalid_request","problems":[…]}`; (3) gọi `revalidateTag(tag, { expire: 0 })` cho từng tag, để request kế tiếp chờ dữ liệu mới thay vì nhận bản cũ; (4) trả 200 `{"revalidated":[…]}` theo thứ tự nhận. Mọi phản hồi có `Cache-Control: no-store` |
| BR-W74 | Vấn đề I-06 của payments-and-jobs.md: tài liệu Next.js chỉ cho gọi `revalidateTag` trong Server Function và Route Handler; server 9401 không phải hai loại đó. Cách làm: sau bước (1), (2), 9401 chuyển tiếp `POST http://127.0.0.1:{PORT}/internal/revalidate` (cùng body, Bearer, `x-request-id`; timeout 4 giây) tới Route Handler `app/internal/revalidate/route.ts` trên cổng app; Route Handler kiểm lại token và body, làm bước (3) và trả kết quả. Route Handler trả 200 thì 9401 trả lại đúng body đó; mã khác, lỗi, không trả lời hoặc quá 4 giây thì 9401 trả 502 `{"error":"revalidate_failed"}`, log `cache.revalidate_failed` có `error_code` (`http_<mã>`, `timeout`...), và worker sẽ retry (BR-P86). Code làm theo cách chuyển tiếp này (`apps/web/src/server/revalidate-endpoint.ts`, `apps/web/src/app/internal/revalidate/route.ts`); hợp đồng với worker không đổi |
| BR-W75 | Trên cổng app, mọi path dưới `/internal/` trả 404 cho mọi method khi thiếu hoặc sai Bearer (D15), nên từ ngoài nhìn như không có route. Caddy cũng tự trả 404 cho `/internal/*` (S1-10-gateway.md BR-G60); đây là lớp thứ hai |

### 2.10 `Cache-Control` và cookie

| Mã | Quy tắc |
|---|---|
| BR-W80 | Không phản hồi nào của web có `Set-Cookie`, kể cả `/admin` (D19, architecture.md mục 6): không draft mode, không Proxy hay Route Handler đặt cookie |
| BR-W81 | `Cache-Control` thực tế theo bảng dưới. Với trang ISR, Next.js tự sinh `s-maxage=<revalidate>, stale-while-revalidate=<expireTime − revalidate>` và không thêm `public`; `expireTime: 660` (A-07) cho trang sản phẩm đúng `stale-while-revalidate=60`. D26 chấp nhận header Next.js thật sự gửi; architecture.md mục 6 đã sửa theo bảng này (21/12/2026). HTML được cache vẫn trỏ tới file `/_next/static/` của bản build đã tạo ra nó (I-05) |
| BR-W82 | Mọi phản hồi 5xx của web có `no-store`, không có `public` hay `s-maxage`. Không đặt `Cache-Control` cho trang bằng `headers()` của `next.config.ts`: header đó gắn theo path chứ không theo status, nên có thể dính vào cả trang lỗi và CloudFront sẽ cache trang lỗi |

| Path | `Cache-Control` | Ai đặt |
|---|---|---|
| `/products/{id}` (200) | `s-maxage=600, stale-while-revalidate=60` | Next.js (ISR, `revalidate = 600`); không có `public` |
| `/` | `s-maxage=30, stale-while-revalidate=630` | Next.js (ISR, `revalidate = 30`); 630 vì `expireTime` dùng chung |
| `/checkout`, `/orders/{id}`, `/admin` | `private, no-cache, no-store, max-age=0, must-revalidate` | Next.js, mặc định của trang dynamic |
| `/_next/static/*` | `public, max-age=31536000, immutable` | Next.js |
| `/images/*` | `public, max-age=86400` | `headers()` của `next.config.ts` |
| Mọi 5xx | có `no-store`, không có `public` hay `s-maxage` | Next.js (trang lỗi); web không tự đặt thêm |

## 3. Hợp đồng API và dữ liệu

### 3.1 Lời gọi tới api

Schema và mã lỗi ở [api-openapi.yaml](api-openapi.yaml).

| Route của api | Ai gọi, lúc nào | Timeout | Quy tắc |
|---|---|---|---|
| `GET /api/public/products/{id}` | Server, khi render `/products/[id]` | `API_TIMEOUT_MS` | BR-W01, BR-W02 |
| `GET /api/public/products` | Trình duyệt, trang `/` | 10 s | BR-W03 |
| `GET /api/public/products/{id}` | Trình duyệt, `/checkout` | 10 s | BR-W31 |
| `POST /api/orders` | Trình duyệt, nút "Đặt hàng" | 15 s | BR-W32, BR-W33 |
| `GET /api/orders/{id}` | Trình duyệt, `/orders/[id]` | 10 s | BR-W40 → BR-W43 |
| `POST /api/admin/login`, `GET /api/admin/products`, `PATCH /api/admin/products/{id}`, `POST /api/admin/flash-sales` | Trình duyệt, `/admin` | 10 s | BR-W60 → BR-W67 |

### 3.2 Cổng nội bộ 9401

| Method và path | Thành công | Lỗi |
|---|---|---|
| `GET /metrics` | 200, định dạng Prometheus | |
| `GET /healthz` | 200 `{"status":"ok"}` | |
| `GET /readyz` | 200 `{"status":"ok", …}` | 503 khi đang tắt máy |
| `POST /internal/revalidate` | 200 `{"revalidated":["product:<uuid>"]}` | 400 `invalid_request`, 401 `unauthorized`, 405, 502 `revalidate_failed` |
| Path khác, kể cả `/internal/chaos` | | 404 `{"error":"not_found"}` |

```http
POST /internal/revalidate HTTP/1.1
Host: web:9401
Authorization: Bearer <REVALIDATE_TOKEN>
Content-Type: application/json
x-request-id: 6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77

{"tags":["product:b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c"]}
```

Phản hồi: `200 {"revalidated":["product:b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c"]}`.

### 3.3 Path trên cổng app và nhãn `route`

| Path | Là gì | `route` |
|---|---|---|
| `/` | Trang chủ | `/` |
| `/products/{id}` | Trang sản phẩm | `/products/:id` |
| `/checkout` | Checkout | `/checkout` |
| `/orders/{id}` | Trạng thái đơn | `/orders/:id` |
| `/admin` | Admin | `/admin` |
| `/internal/revalidate` | Route Handler của BR-W74 | `/internal/revalidate` |
| `/_next/static/*` | JS, CSS có hash | `/_next/static/*` |
| `/images/*` | Ảnh sản phẩm | `/images/*` |
| `/favicon.ico` | | `/favicon.ico` |
| Path khác (404) | | `unmatched` |

Mọi link là thẻ `<a>` thường (không dùng `next/link`), nên mỗi lần mở trang là một GET HTML bình thường theo bảng mục 2.10 và không có request `?_rsc=` đi qua CDN. Nhãn chỉ dựa vào path, bỏ qua query, nên nếu có request điều hướng phía client của Next.js (query `_rsc` hoặc header `RSC`) thì request đó tính vào route của trang đích.

### 3.4 `data-testid` cho test E2E

| `data-testid` | Trang | Ghi chú |
|---|---|---|
| `product-card` | `/` | Có thuộc tính `data-product-id` |
| `product-name`, `product-price`, `product-regular-price`, `product-stock`, `flash-sale-badge`, `flash-sale-ends` | `/`, `/products/[id]` | `product-price` là giá đang áp dụng |
| `quantity-input`, `buy-button` | `/products/[id]`, `/checkout` | |
| `checkout-total`, `place-order-button` | `/checkout` | |
| `order-status`, `order-total`, `order-recheck-button` | `/orders/[id]` | `order-status` có `data-status` |
| `error-message`, `request-id` | Mọi thông báo lỗi | |
| `admin-login-form`, `admin-username`, `admin-password`, `admin-login-button`, `admin-logout-button` | `/admin` | |
| `admin-product-row`, `admin-price-input`, `admin-price-save`, `admin-stock-delta`, `admin-stock-save`, `admin-message` | `/admin` | `admin-product-row` có `data-sku` |
| `admin-sale-product`, `admin-sale-price`, `admin-sale-starts`, `admin-sale-ends`, `admin-sale-limit`, `admin-sale-submit` | `/admin` | |

## 4. Luồng và trạng thái

### 4.1 Mua một đơn

```
Trình duyệt               Caddy :8080      web :3000           api :4000                payment-mock :4002    worker
 │ GET /products/X ──────►│───────────────►│ cache miss: GET /api/public/products/X (x-request-id R)
 │◄──── HTML (ISR) ───────│◄───────────────│◄─────────────────────│
 │ "Mua ngay" → GET /checkout?product_id=X&quantity=1 (web) rồi GET /api/public/products/X (api)
 │ POST /api/orders {customer_ref, items} ─►│──────────────────────►│ commit đơn O; POST /sessions ─►│
 │◄────────────────── 201 {order_id: O, pay_url: /pay/S} ───────────│◄──────────── 201 ─────────────│
 │ GET /pay/S, rồi POST /pay/S "Thanh toán thành công" ─────────────────────────────────────────────►│ 303 /orders/O
 │                                                                  │◄── callback ký HMAC ──────────│
 │ GET /orders/O (web), poll GET /api/orders/O mỗi 2 s ────────────►│ paid; job order-paid ─────────────────────► email
```

### 4.2 Trạng thái của trang đơn

```
tải trang ─► pending_payment ──(poll 2 s, tối đa 60 lần)──► paid | expired | payment_failed (dừng)
   │              │ hết 60 lần ─► "Chưa nhận được xác nhận" ──(Kiểm tra lại)──► pending_payment
   │              │ một lần poll lỗi ─► giữ nội dung, hiện mã yêu cầu, poll tiếp
   ├─► 404 ─► "Không tìm thấy đơn hàng"
   └─► lỗi lần đầu ─► thông báo lỗi có mã yêu cầu, nút "Thử lại"
```

### 4.3 Revalidate

```
worker ─ POST :9401/internal/revalidate (Bearer) ─► kiểm method, token, body ─► POST 127.0.0.1:{PORT}/internal/revalidate
                                                                                   └─ revalidateTag(tag, { expire: 0 })
       ◄──────────────── 200 {"revalidated": [...]} ◄─────────────────────────────────┘
request kế tiếp GET /products/X ─► Next.js render lại (request chờ), gọi api, giữ bản mới 600 s
```

## 5. Tình huống lỗi

| # | Tình huống | Người dùng thấy | HTTP | Metric | Log |
|---|---|---|---|---|---|
| 1 | api dừng, trang sản phẩm đã trong cache và hết hạn | Trang cũ | 200 | `flashmart_page_render_errors_total{render_type="revalidate"}` +1 | `page.render_failed`, `api.request_failed` |
| 2 | api dừng, trang sản phẩm chưa trong cache | Trang lỗi, mã yêu cầu bằng `x-request-id` | 500, `no-store` | `{render_type="request"}` +1; `flashmart_http_client_request_duration_seconds{outcome="error"}` | `page.render_failed`, `api.request_failed` |
| 3 | api dừng, trình duyệt gọi `/api/*` | Thông báo lỗi có mã yêu cầu (502 do Caddy trả) | Trang 200 | (metric của Caddy) | (access log của Caddy) |
| 4 | Hết hàng lúc đặt | "Sản phẩm đã hết hàng" | 200 | (api) `flashmart_checkout_rejected_total{reason="out_of_stock"}` | |
| 5 | Vượt rate limit | "Thử lại sau N giây" | 200 | (api) `{reason="rate_limited"}` | |
| 6 | Tạo phiên thanh toán lỗi (D10) | Thông báo kèm link đơn | 200 | (api) | |
| 7 | Callback tới muộn hơn 2 phút | "Chưa nhận được xác nhận", nút "Kiểm tra lại" | 200 | | |
| 8 | Token admin hết hạn | Về form đăng nhập | 200 | | |
| 9 | `pay_url` sai dạng trong 201 | Thông báo lỗi, không chuyển hướng | 200 | | |
| 10 | Revalidate sai token hoặc body | (worker retry) | 401, 400 | `flashmart_revalidations_total{result="unauthorized"\|"invalid"}` +1 | `cache.revalidate_rejected` |
| 11 | Route Handler revalidate lỗi | (worker retry) | 502 | `{result="failed"}` +1 | `cache.revalidate_failed` |
| 12 | Request từ ngoài tới `/internal/*` | 404 | 404 | | (access log) |
| 13 | Cấu hình sai | web không khởi động | | | `config.invalid` |

## 6. Metric và log

### 6.1 Metric (nguồn: web, đọc ở cổng 9401)

| Metric | Loại | Label | Ghi khi |
|---|---|---|---|
| `http_server_request_duration_seconds`, `http_server_active_requests` | histogram, gauge | `method`, `route` (mục 3.3), `status_code` | Mọi request trên cổng app (BR-W53) |
| `flashmart_http_client_request_duration_seconds` | histogram | `target="api"`, `operation="get_product"`, `outcome` | Mỗi lời gọi api lúc render (trang lấy từ cache ISR thì không render, nên không có lời gọi) |
| `flashmart_revalidations_total` | counter, mới | `result` (`revalidated`, `unauthorized`, `invalid`, `failed`) | Mỗi `POST /internal/revalidate` trên 9401, đúng một lần |
| `flashmart_page_render_errors_total` | counter, mới | `route` (mục 3.3), `render_type` (`request`, `revalidate`) | BR-W54 |
| `flashmart_build_info`, `flashmart_chaos_fault_enabled` (không có series), metric mặc định của Node.js | | | Telemetry |

Hai counter mới đã có trong architecture.md mục 7.2 (D28). Series của `flashmart_revalidations_total` (bốn giá trị `result`) và `flashmart_page_render_errors_total{route="/products/:id"}` (hai giá trị `render_type`) có sẵn với giá trị 0 từ lúc khởi động. Không label nào chứa id sản phẩm, id đơn, tag, URL thật hay `customer_ref` (architecture.md mục 7.1).

### 6.2 Log (nguồn: web)

| Sự kiện | Mức | Khi nào | Trường |
|---|---|---|---|
| access log `request completed` (telemetry) | info, error nếu 5xx | Mỗi request trên cổng app, trừ `/_next/static/*` | `request_id`, `http` (`method`, `route`, `status_code`, `duration_ms`), `cf_id` khi có |
| `page.render_failed` | error | BR-W54 | `route`, `digest`, `request_id`, `render_type`, `route_type` (loại route Next.js báo), `err` |
| `api.request_failed` | warn | Lời gọi api lúc render lỗi (không tính 404) | `operation`, `duration_ms`, và `status_code` (api trả mã lỗi) hoặc `error_code` (`timeout`, `err.cause.code` như `ECONNREFUSED`, `network_error`, `invalid_body`); lỗi mạng và timeout có thêm `err` |
| `cache.revalidated` | info | Revalidate thành công | `tags`, `tags_count` |
| `cache.revalidate_rejected` | warn | 400, 401 ở 9401 | `reason` (`unauthorized`, `invalid_body`); `problems` khi `invalid_body` |
| `cache.revalidate_failed` | error | 502 ở 9401 | `error_code`, `err` |
| `service.started` | info | Server nội bộ đã mở | `port`, `internal_port` |
| `shutdown.handled_by_next` | warn | Lúc khởi động, khi thiếu `NEXT_MANUAL_SIG_HANDLE` (BR-W72) | |

Không ghi: `REVALIDATE_TOKEN`, header `Authorization`, token và mật khẩu admin, `customer_ref`, địa chỉ IP (BR-P92, BR-A15). Lỗi ở trình duyệt không được gửi về server ở bản 1 (A-05).

## 7. Tiêu chí chấp nhận

web chạy bản production (`next build`, rồi server standalone hoặc chế độ full), sau Caddy (`BASE_URL`, S1-10), cùng api, payment-mock, worker, PostgreSQL, Redis, Mailpit; seed đã chạy, chaos tắt. Test E2E dùng Playwright (Chromium). "Revalidate X" là gọi `POST :9401/internal/revalidate` cho `product:X` để lần mở trang sau chắc chắn render lại; khi đổi dữ liệu thẳng trong database thì xoá thêm key Redis `product:X` (cache 60 giây của api).

**AC-S1-09-01** Mua được một đơn bằng trình duyệt (AC của plan; BR-W20, BR-W30 → BR-W34, BR-W41, BR-W42)
- Given sản phẩm thường X có `available = A`; trình duyệt mới (chưa có `localStorage`)
- When mở `/`, chọn X, để số lượng 1, bấm "Mua ngay", "Đặt hàng", rồi "Thanh toán thành công" ở trang `/pay/…`
- Then trình duyệt về `/orders/{O}`; `order-status` chuyển từ `pending_payment` sang `paid` trong 30 giây (SLO cho phép 2 phút); `available` của X là `A − 1`; `orders.customer_ref` của O bằng `localStorage['flashmart.customer_ref']` và bắt đầu bằng `web-`; Mailpit có 1 thư cho O; console không có lỗi; chạy 3 lần liên tiếp đều đạt, không retry

**AC-S1-09-02** Thanh toán thất bại (BR-W34, BR-W41)
- Given như AC-S1-09-01
- When bấm "Thanh toán thất bại" ở trang thanh toán
- Then `/orders/{O}` hiện "Thanh toán thất bại" (`data-status="payment_failed"`) trong 30 giây; `available` của X trở về `A`; Mailpit không có thư cho O

**AC-S1-09-03** Trang chủ và trang sản phẩm (BR-W03, BR-W06, BR-W07, BR-W10 → BR-W13)
- Given seed (FM-0001 đang flash sale giá 4.990.000 ₫, giới hạn 2 cái)
- When mở `/`, rồi trang một sản phẩm thường và trang FM-0001
- Then `/` có 50 `product-card`; mọi giá theo `vi-VN`; mọi ảnh trả 200; FM-0001 có `flash-sale-badge`, `product-price` là `4.990.000 ₫`, giá thường gạch ngang, giờ kết thúc theo `Asia/Ho_Chi_Minh`, ô số lượng tối đa 2

**AC-S1-09-04** Hết hàng (BR-W11, BR-W33)
- Given (a) sản phẩm Y có `available = 0` trong database, đã revalidate Y; (b) trang `/checkout` của sản phẩm Z đang mở và hiện "Còn {n}"
- When (a) mở `/products/Y`; (b) đặt `available` của Z về 0 trong database rồi bấm "Đặt hàng"
- Then (a) hiện "Hết hàng", `buy-button` bị tắt; (b) hiện "Sản phẩm đã hết hàng" kèm `request-id` (api trả 409), không có đơn mới

**AC-S1-09-05** Flash sale đổi giá đúng mốc (BR-W12, D5, D35)
- Given sản phẩm Z chưa có sale; admin tạo sale cho Z với `starts_at = now + 60 s`, `ends_at = now + 120 s`; worker chạy
- When mở `/products/Z` trước `starts_at`, sau `starts_at + 15 s`, sau `ends_at + 15 s`
- Then lần 1 giá thường kèm dòng "Flash sale … từ …"; lần 2 giá sale và `flash-sale-badge`; lần 3 giá thường, không nhãn sale; không lần nào cần revalidate tay

**AC-S1-09-06** Số lượng và rate limit khi đặt hàng (BR-W13, BR-W33)
- Given api chạy với `RATE_LIMIT_ORDERS_PER_CUSTOMER=1`; FM-0001 đang sale giới hạn 2
- When mở `/checkout?product_id=<FM-0001>&quantity=3`; rồi đặt hai đơn hợp lệ liên tiếp trong một phút; thêm test thành phần với api giả trả 400 `quantity_over_limit` (`per_order_limit=2`)
- Then ô số lượng hiện 2; đơn thứ hai hiện "thử lại sau N giây" với N bằng `retry_after_seconds` và nút bị tắt N giây; test thành phần hiện "tối đa 2 cái" và đặt ô số lượng về 2; mọi thông báo có `request-id`

**AC-S1-09-07** Không mở được trang thanh toán (D10, BR-W33)
- Given chaos của payment-mock `payment_error_rate=1`
- When đặt một đơn
- Then checkout hiện "Đã tạo đơn nhưng chưa mở được trang thanh toán…", link tới `/orders/{order_id}` lấy từ body 502 và `request-id`; mở link thấy đơn `pending_payment`. Tắt chaos sau test

**AC-S1-09-08** Thông báo lỗi có mã yêu cầu khi api dừng (BR-W43, BR-W50; TC-S1-09-05, I-08)
- Given đơn O đã có; dừng api
- When mở `/orders/{O}`
- Then trang hiện thông báo lỗi với `request-id` bằng `x-request-id` của phản hồi 502 do Caddy trả (Playwright ghi lại); access log của Caddy có id đó với `status=502`; phản hồi 502 có `no-store`. Bật lại api, bấm "Thử lại" thì thấy trạng thái đơn

**AC-S1-09-09** Lỗi lúc server render có mã yêu cầu (BR-W51, BR-W54)
- Given revalidate X, rồi dừng api
- When mở `/products/X` với `x-request-id: R`
- Then HTTP 500, `Cache-Control` có `no-store`, `request-id` trên trang là R; log của web có `page.render_failed` với `request_id=R`, `digest=R`, `render_type=request`; `flashmart_page_render_errors_total{route="/products/:id", render_type="request"}` +1. Bật lại api, lần mở kế tiếp trả 200

**AC-S1-09-10** Trang sản phẩm ISR và chuyển tiếp `x-request-id` (BR-W01, BR-W02, BR-W53; TC-S1-09-07)
- Given revalidate X
- When `GET {BASE_URL}/products/X` với `x-request-id: R1`; rồi trong 600 giây `GET` lại với `R2`; rồi `GET /products/khong-phai-uuid`
- Then lần 1: 200, header `x-request-id: R1`, log của api cho `GET /api/public/products/:id` có `request_id=R1`, access log của web có `request_id=R1` và `route="/products/:id"`; lần 2: 200 từ cache, api không nhận request; cả hai có `Cache-Control: s-maxage=600, stale-while-revalidate=60`, không có `Set-Cookie`; lần 3: 404 và api không nhận request

**AC-S1-09-11** `Cache-Control`, cookie và header (BR-W67, BR-W80 → BR-W82)
- Given web chạy bản production
- When gửi request tới từng path ở bảng mục 2.10, qua `BASE_URL` và thẳng cổng 3000, và gây một 5xx như AC-S1-09-09
- Then header khớp bảng; không phản hồi nào có `Set-Cookie` hay `X-Powered-By`; `/admin` có `X-Frame-Options: DENY`

**AC-S1-09-12** Đăng nhập admin, phiên không dùng cookie (BR-W60 → BR-W63)
- Given tài khoản `admin` với mật khẩu P
- When đăng nhập sai; đăng nhập đúng; tải lại trang; mở `/admin` ở tab mới; ở tab đầu sửa `expires_at` trong `sessionStorage` về quá khứ rồi bấm một thao tác; đăng nhập lại rồi bấm "Đăng xuất"
- Then đăng nhập sai hiện "Sai tên đăng nhập hoặc mật khẩu"; đăng nhập đúng hiện bảng 50 sản phẩm, `document.cookie` rỗng, `localStorage` không có token, `sessionStorage['flashmart.admin.session']` có token; tải lại vẫn đăng nhập; tab mới phải đăng nhập; hết hạn thì về form với "Phiên đăng nhập đã hết hạn…"; đăng xuất thì `sessionStorage` không còn token; không URL nào chứa token

**AC-S1-09-13** Admin đổi giá, trang sản phẩm có giá mới (BR-W65, BR-W73; TC-S1-09-06; AC "đổi giá tạo job xoá cache" của S1-08)
- Given đã đăng nhập; `/products/X` đang trong cache với giá A
- When đổi giá X sang B trên `/admin`
- Then giao diện hiện "Đã lưu, đang xoá cache"; trong 15 giây (job `cdn-invalidation` xong, web có log `cache.revalidated`), `GET /products/X` hiện giá B mà không phải chờ 600 giây; `/admin` có `private` và `no-store`

**AC-S1-09-14** Hợp đồng revalidate (BR-W73, BR-W74; D15)
- Given `REVALIDATE_TOKEN=T`; `/products/X` đang trong cache
- When gửi tới `:9401/internal/revalidate`: không header; Bearer sai; Bearer T với body `{}`, `{"tags":[]}`, 11 tag, tag `product:abc`, hai tag trùng, thêm trường lạ, body 5 KiB; `GET` với Bearer T; Bearer T với `{"tags":["product:X"]}`; rồi mở `/products/X`
- Then 401, 401; bảy lần 400 `invalid_request` có `problems`; 405; 200 `{"revalidated":["product:X"]}`; lần mở trang sau gọi api đúng 1 lần (render lại, không trả bản cũ); `flashmart_revalidations_total` tăng đúng theo `result`; không dòng log nào chứa T

**AC-S1-09-15** Route nội bộ không lộ ra ngoài (BR-W75; D15, I-06)
- Given như AC-S1-09-14
- When gửi `GET`, `POST /internal/revalidate` qua `BASE_URL` (không token, token sai, token đúng); gửi `GET`, `POST`, `PUT` tới `http://127.0.0.1:3000/internal/revalidate` không token và với token sai; gửi `/metrics`, `/healthz`, `/readyz` tới cổng 3000
- Then mọi phản hồi là 404; web không có dòng `cache.revalidated` mới; lần mở `/products/X` sau đó vẫn lấy từ cache (api không nhận request)

**AC-S1-09-16** Metric, health, tắt máy (BR-W53, BR-W70 → BR-W72, mục 6.1)
- Given web đã phục vụ AC-S1-09-01
- When đọc `:9401/metrics`, `/healthz`, `/readyz`; rồi gửi SIGTERM trong lúc một request trang đang chạy
- Then có `http_server_request_duration_seconds` với mọi `route` thuộc bảng mục 3.3 (không giá trị nào chứa UUID), `flashmart_build_info`, `flashmart_revalidations_total`; `/healthz` và `/readyz` trả 200; sau SIGTERM `/readyz` trả 503, request đang chạy hoàn tất, process thoát mã 0 trong 20 giây

**AC-S1-09-17** Admin đổi tồn kho và tạo flash sale (BR-W64 → BR-W66)
- Given đã đăng nhập; X có `available = 10`, không có sale
- When tăng tồn kho 5; bớt 20; tạo flash sale cho X với giá thấp hơn giá thường; tạo thêm một sale trùng thời gian; tạo sale cho sản phẩm khác với giá bằng giá thường
- Then lần 1 bảng hiện `available = 15`; lần 2 "Chỉ bớt được tối đa 15 cái"; lần 3 bảng có sale mới; lần 4 "Trùng thời gian với một flash sale khác"; lần 5 "Giá sale phải thấp hơn giá hiện tại …"; mọi lỗi có `request-id`

### 7.1 Truy vết về plan

| Acceptance criteria ở plan.md mục 5 | Tiêu chí ở đây |
|---|---|
| S1-09 "Mua được một đơn bằng trình duyệt" | AC-S1-09-01 (chính), AC-S1-09-02, 04, 06, 07 |
| Phần còn lại của việc S1-09 ("trang chủ, trang sản phẩm, checkout, trạng thái đơn, admin tối thiểu") | AC-S1-09-03, 05, 08, 12, 17 |
| S1-08 "Đổi giá tạo job xoá cache" (phía web) | AC-S1-09-13, 14 |
| architecture.md mục 6, 7.4, 7.5 (cache, request id, cổng nội bộ) | AC-S1-09-09, 10, 11, 15, 16 |

## 8. Giả định

| Mã | Giả định | Lý do |
|---|---|---|
| A-01 | Mỗi đơn từ giao diện có một sản phẩm, không có giỏ hàng | Plan chỉ cần "mua được một đơn"; api vẫn nhận nhiều dòng cho k6 |
| A-02 | Trang chủ tải danh sách trong trình duyệt (BR-W03) | Build không có api; tránh cache trang rỗng sau deploy |
| A-03 | Token admin nằm trong `sessionStorage` | Không cookie (D19); token sống 15 phút; không script bên thứ ba; React tự escape. Rủi ro còn lại: một lỗi XSS đọc được token |
| A-04 | Poll mỗi 2 giây, tối đa 2 phút | Callback tới sau khoảng 1 giây (BR-P10); 2 phút là ngưỡng SLO |
| A-05 | Không gửi lỗi phía trình duyệt về server | Bản 1 chưa có Grafana Faro (plan mục 13.1) |
| A-06 | Next.js 16.5, không bật `cacheComponents` | `revalidate` của route segment config (D19) không dùng cùng `cacheComponents` |
| A-07 | `expireTime: 660` dùng chung cho mọi trang | Đúng giá trị của trang sản phẩm, trang có invalidation |
| A-08 | Trang 404 của một UUID không tồn tại được Next.js cache như trang thường | Bản 1 không tạo sản phẩm mới; id sai dạng bị chặn trước khi render (BR-W01) |
| A-09 | Next.js giữ `digest` có sẵn của lỗi và trả 500 khi lỗi xảy ra trước khi gửi HTML | Đọc mã nguồn `packages/next/src/server/app-render/create-error-handler.tsx` ngày 21/12/2026; tài liệu chính thức không nói, AC-S1-09-09 kiểm |
| A-10 | Giờ trên giao diện theo `Asia/Ho_Chi_Minh` | Người dùng ở Việt Nam, giống trang thanh toán |

## 9. Câu hỏi mở

### 9.1 Nghiệp vụ (cho PO)

| Mã | Hỏi | Đề xuất của BA |
|---|---|---|
| Q-01 | Mỗi đơn mua một sản phẩm, không có giỏ hàng: đủ cho bản 1? | Đủ (A-01) |
| Q-02 | Khi không mở được trang thanh toán (D10), người mua không trả tiền được cho đơn đó; đơn giữ hàng 15 phút rồi tự huỷ, giao diện khuyên đặt đơn mới. Chấp nhận? | Chấp nhận |
| Q-03 | Phiên admin mất khi đóng tab và không dùng chung giữa các tab: chấp nhận? | Chấp nhận |

### 9.2 Kỹ thuật (cho TL)

| Mã | Hỏi | Đề xuất của BA | Quyết định của TL |
|---|---|---|---|
| Q-04 | Trang chủ tải danh sách trong trình duyệt (BR-W03) thay vì render trên server: đồng ý? | Có. Render trên server buộc build phải dựng trang khi không có api | D25: có |
| Q-05 | Chấp nhận `Cache-Control` thực tế của Next.js (BR-W81) và sửa bảng architecture.md mục 6 (cũng là Q-09 trong docs/qa/test-cases-sprint-1.md)? | Có | D26: có; architecture.md mục 6 đã sửa (21/12/2026) |
| Q-06 | Bọc sự kiện `request` của server Next.js trong `instrumentation.ts` (BR-W53) để có metric HTTP, access log và request id lúc render: đồng ý? | Có, có phương án dự phòng (I-03) | D27: có; code bọc được, không cần dự phòng |
| Q-07 | Thêm `flashmart_revalidations_total`, `flashmart_page_render_errors_total` vào architecture.md mục 7.2? | Có | D28: có; đã thêm (21/12/2026) |
| Q-08 | `REVALIDATE_TOKEN` bắt buộc cả ở local (thiếu thì web không khởi động)? | Có, giống `PAYMENT_HMAC_SECRET` | D29: có |

## 10. Vấn đề phát hiện

| Mã | Ở đâu | Vấn đề | Đề xuất |
|---|---|---|---|
| I-01 | architecture.md mục 7.4 | "web chuyển tiếp header này khi gọi api" chỉ còn đúng với lời gọi lúc render (BR-W53); trang client gọi api thẳng qua Caddy với id do trình duyệt sinh (BR-W05) | Đã sửa architecture.md mục 7.4 (21/12/2026) |
| I-02 | architecture.md mục 6 | Header thực tế của Next.js khác bảng (BR-W81); bảng thiếu dòng `/images/*` | Đã sửa architecture.md mục 6 theo D26 (21/12/2026) |
| I-03 | Next.js standalone, architecture.md mục 7.1 | Không có middleware HTTP hay custom server; BR-W53 dựa vào việc bọc sự kiện `request` của `http.Server`, không phải API công khai của Next.js | Đã làm theo D27: `register()` bọc `emit` của `http.Server.prototype` (`apps/web/src/server/request-hook.ts`); không dùng phương án dự phòng `node:diagnostics_channel` |
| I-04 | `packages/telemetry` | Package xuất file `.ts` (import có đuôi `.ts`): Next.js phải `transpilePackages`; registry phải là một bản cho cả process (BR-W70) | Đã làm: `transpilePackages`, và logger, metrics, hàm đọc request id giữ trên `globalThis` (`apps/web/src/server/runtime.ts`). Bundle của trang có bản telemetry riêng không thấy request context, nên lời gọi api lúc render gắn `x-request-id` tường minh (BR-W53) |
| I-05 | S5 (deploy staging), architecture.md mục 10.2 | HTML trên CloudFront (trang sản phẩm tới 600 giây) trỏ tới `/_next/static/<hash>` của bản build cũ; sau deploy origin không còn các file đó nên trang hỏng tới khi hết cache | `deploy-staging.sh` tạo invalidation `/*` (tính là một path) sau khi deploy; architecture.md mục 10.2 đã ghi (21/12/2026) |
| I-06 | payments-and-jobs.md I-06 | Đã chọn cách chuyển tiếp (BR-W74) | Đóng khi AC-S1-09-14, 15 đạt |
| I-07 | `.env.example`, architecture.md mục 9.5 | Thiếu `REVALIDATE_TOKEN`, `API_INTERNAL_URL`, `API_TIMEOUT_MS` | `.env.example` đã có cả ba (và `NEXT_MANUAL_SIG_HANDLE`). architecture.md mục 9.5 còn thiếu `/flashmart/staging/revalidate_token` (TL) |
| I-08 | docs/qa/test-cases-sprint-1.md TC-S1-09-05 | Lấy trang đơn làm ví dụ "trang chưa cache cần gọi api"; theo BR-W04 trang đơn gọi api từ trình duyệt, lỗi lúc server render chỉ xảy ra ở trang sản phẩm | QA dùng AC-S1-09-08 (trình duyệt) và AC-S1-09-09 (server) |
| I-09 | BR-W05, BR-W20 (trình duyệt) | `crypto.randomUUID()` chỉ có trong secure context (`https`, `http://localhost`, `http://127.0.0.1`). Mở web qua địa chỉ LAN bằng `http` thì mọi lời gọi api từ trình duyệt lỗi | Không ảnh hưởng local (`127.0.0.1`) và staging (HTTPS của CloudFront); ghi vào README của web khi có |
