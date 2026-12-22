# ADR-0009: CloudFront làm CDN, origin kiểm tra header bí mật

- **Trạng thái:** Đã chấp nhận (TL, theo D40)
- **Ngày:** 2026-12-22
- **Liên quan:** S5-04, S5-07, `deploy/terraform/modules/cdn/`, architecture.md mục 9.1 và 9.4, S1-10 BR-G33

## Bối cảnh

Trang sản phẩm và `/api/public/*` cần cache gần người dùng (chiến lược cache ở architecture.md mục 6), còn đặt hàng, thanh toán và admin không được cache. Lab không có domain riêng, nên không có chứng chỉ TLS cho origin. Origin là một EC2 có IP public; nếu ai cũng gọi thẳng được thì CDN, rate limit theo IP thật và số liệu SLO đều bị lách.

## Quyết định

- CloudFront với tên `dxxxx.cloudfront.net` và chứng chỉ mặc định của CloudFront; HTTPS ở phía người xem (`redirect-to-https`).
- Behavior theo đúng thứ tự: `/_next/static/*` (CachingOptimized), `/api/public/*` (UseOriginCacheControlHeaders, origin request policy riêng gửi `x-request-id` và `CloudFront-Viewer-Address`) đứng trước `/api/*`; `/api/*`, `/pay/*`, `/checkout*`, `/orders/*`, `/admin*` dùng CachingDisabled với `AllViewerAndCloudFrontHeaders-2022-06`; mặc định như `/api/public/*`. Lỗi 5xx có TTL cache 0.
- Hai lớp chặn truy cập thẳng: SG `staging-edge` chỉ mở cổng 80 cho managed prefix list `com.amazonaws.global.cloudfront.origin-facing`; CloudFront thêm header `X-Origin-Verify` (48 ký tự, Terraform sinh, lưu ở SSM), Caddy trả 403 khi thiếu hoặc sai. Deploy dừng nếu secret ngắn hơn 32 ký tự.
- Đoạn CloudFront tới origin dùng HTTP.

## Hệ quả

- **Tốt:** cache ở edge, origin không nhận traffic trực tiếp từ Internet, IP thật của người dùng tới api qua `CloudFront-Viewer-Address`.
- **Đánh đổi:** đoạn CloudFront tới origin chưa mã hoá (chấp nhận vì lab không có dữ liệu thật); secret nằm trong Terraform state; prefix list tính như 55 rule nên staging phải tách hai SG; mỗi lần đổi giá tốn 4 path invalidation (1.000 path miễn phí mỗi tháng, I-10).
- **Việc tiếp theo:** khi có domain: chứng chỉ ACM cho origin và `https-only`, hoặc CloudFront VPC origin để bỏ IP public.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| Không CDN, Caddy phục vụ thẳng với Let's Encrypt | Đơn giản, có TLS tới origin | Cần domain; không có cache edge, không học được CDN | Mục tiêu của dự án gồm vận hành CDN |
| ALB trước EC2 | TLS và health check có sẵn | ~18 USD/tháng, vượt ngân sách | Đắt so với 40 USD/tháng |
| Chỉ dùng SG prefix list, không header bí mật | Ít cấu hình | Mọi distribution CloudFront của bất kỳ ai cũng lọt qua SG | Không đủ |
| CloudFront VPC origin | Origin không cần IP public | Cần ALB/NLB hoặc cấu hình thêm, phức tạp cho bản 1 | Để sau |
