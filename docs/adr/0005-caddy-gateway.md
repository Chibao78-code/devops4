# ADR-0005: Caddy làm cổng vào và origin proxy

- **Trạng thái:** Đã chấp nhận
- **Ngày:** 2026-12-17
- **Liên quan:** S0-05, S1-10, S5-07; architecture.md mục 2, 3.2, 3.4, 7.4, 9.4

## Bối cảnh

- Trình duyệt chỉ nên gọi một origin để không phải xử lý CORS: `/api/*` tới api, `/pay/*` tới payment-mock, còn lại tới web (architecture.md mục 2.1).
- Mỗi request cần `x-request-id`; cổng vào sinh mã này nếu request chưa có (architecture.md mục 7.4).
- Ở staging, origin chỉ nhận request từ CloudFront: thiếu header `X-Origin-Verify` thì trả 403 (architecture.md mục 9.4). TLS do CloudFront đảm nhận.
- Cổng vào phải có metrics để Prometheus scrape, nhưng không được mở API quản trị (architecture.md mục 3.4).
- Dữ kiện đã kiểm chứng (17/12/2026):
  - Caddyfile bật metrics bằng global option `metrics` ([Caddy metrics](https://caddyserver.com/docs/metrics)).
  - Caddy có placeholder `{http.request.uuid}` sinh UUID cho request hiện tại ([Caddy community](https://caddy.community/t/generate-a-unique-request-id-when-using-a-reverse-proxy/19519)).
  - Image `caddy:2.11.9-alpine` có bản arm64 (docs/versions.md).

## Quyết định

- Dùng Caddy 2.11 (`caddy:2.11.9-alpine`) làm cổng vào ở local và origin của CloudFront ở staging, với một Caddyfile chung trong `deploy/caddy/`.
- Metrics phơi ở cổng riêng 9180, chỉ cho Prometheus đọc. Không mở API quản trị của Caddy ra ngoài container.

## Hệ quả

- **Tốt:** Caddyfile ngắn, dễ review trong PR; một origin duy nhất cho CloudFront; sinh request_id và kiểm tra header bí mật tập trung một chỗ; metrics có sẵn, không cần exporter.
- **Đánh đổi:**
  - Thêm một chặng mạng và một thành phần phải giám sát.
  - Caddy mặc định có API quản trị và tự bật HTTPS khi site có tên miền. Ở S1-10 phải cấu hình rõ: chỉ HTTP phía sau CloudFront, API quản trị không ra ngoài container; kiểm tra lại bằng `curl`.
  - Nginx phổ biến hơn trong doanh nghiệp, nên kinh nghiệm Caddy ít gặp trong yêu cầu tuyển dụng hơn. Các khái niệm reverse proxy, header, timeout vẫn dùng lại được.
- **Việc tiếp theo:** S1-10 viết Caddyfile; S2-02 scrape metrics của Caddy; S5-07 kiểm tra header `X-Origin-Verify`.

## Ghi chú khi triển khai (S1-10, 21/12/2026)

- Quyết định trên chỉ cấm mở API quản trị ra ngoài container. Caddyfile của S1-10 đi xa hơn: tắt hẳn API quản trị (`admin off`, cùng `persist_config off`), nên không có cổng 2019 nào, kể cả trong container, và nhiều Caddy chạy trên một máy không tranh cổng ([S1-10-gateway.md](../specs/S1-10-gateway.md) BR-G01, I-06).
- Hệ quả: không đổi được cấu hình lúc đang chạy, `caddy reload` không dùng được. Muốn áp dụng Caddyfile mới thì khởi động lại Caddy (trong Compose: khởi động lại container `caddy`). Caddy chờ request đang chạy tối đa 20 giây (`grace_period 20s`) trước khi dừng. Runbook đổi cấu hình gateway phải ghi bước này.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| Caddy | Cấu hình ngắn, metrics và UUID có sẵn | Ít phổ biến hơn Nginx | Được chọn |
| Nginx | Phổ biến nhất, tài liệu nhiều, có biến `$request_id` | Metrics chi tiết cần exporter hoặc module thêm; cấu hình dài hơn | Thêm thành phần để có metrics tương đương |
| Traefik | Tự phát hiện service qua Docker label, có metrics Prometheus | Cấu hình rải trong label của từng service, khó review; mạnh nhất khi service thay đổi liên tục | Không cần service discovery động ở quy mô này |
| Không dùng proxy, CloudFront gọi từng service | Bớt một thành phần | CloudFront cần nhiều origin; mỗi service tự sinh request_id và tự kiểm tra header bí mật | Logic vận hành bị rải ra nhiều nơi |
