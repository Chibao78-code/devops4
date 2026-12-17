# ADR-0003: Metrics bằng Prometheus client cho Node.js (mô hình pull); tracing để sau

- **Trạng thái:** Đã chấp nhận
- **Ngày:** 2026-12-17
- **Liên quan:** S0-05, S1-01; plan.md mục 1.3, 11, 13.1; architecture.md mục 7.1, 7.2, 9.6

## Bối cảnh

- Yêu cầu của dự án: Prometheus cho metrics; metrics RED, nghiệp vụ và phụ thuộc cho mọi service (architecture.md mục 7.2).
- Plan (mục 11) ghi quyết định này là "Metrics bằng prom-client". Khi kiểm tra ngày 17/12/2026:
  - Trang client library của Prometheus đưa Node.js vào nhóm thư viện chính thức, link tới repo `prometheus/client_js` ([Prometheus client libraries](https://prometheus.io/docs/instrumenting/clientlibs/)).
  - Gói `prom-client` trên npm đã bị đánh dấu deprecated với thông báo "prom-client has been replaced by @prometheus-io/client" (`npm view prom-client deprecated`). Repo cũ `siimon/prom-client` giờ trỏ sang `prometheus/client_js`.
  - Bản mới nhất là `@prometheus-io/client@0.16.1`. README của repo ghi gói này trước đây được publish với tên `prom-client` và CHANGELOG liệt kê các thay đổi phá vỡ tương thích khi nâng cấp.

## Quyết định

- Dùng `@prometheus-io/client` (tên mới của `prom-client`) trong `packages/telemetry`. Không dùng `prom-client` vì đã deprecated.
- Mỗi service phơi `/metrics` trên cổng nội bộ riêng (94xx); Prometheus chủ động scrape (pull). Label `env`, `service`, `instance` do Prometheus gắn khi scrape (architecture.md mục 7.1).
- Job chạy ngắn như k6 synthetic không đợi được lượt scrape, nên đẩy kết quả vào Prometheus bằng remote write (architecture.md mục 9.6).
- Bản 1 chưa có tracing. OpenTelemetry và Tempo là đề xuất ở plan.md mục 13.1, nếu được duyệt sẽ có ADR riêng.

## Hệ quả

- **Tốt:**
  - Mô hình pull cho sẵn metric `up`: target không trả lời là alert `ServiceDown` bắn, không cần service tự báo.
  - Prometheus kiểm soát tần suất scrape và giới hạn `sample_limit`, nên một service lỗi không làm ngập Prometheus (S2-08).
  - Thư viện chính thức có sẵn default metrics của Node.js (event loop lag, heap, GC).
- **Đánh đổi:**
  - Chưa có trace: ở GD-2 phải suy ra bước chậm từ metrics và log.
  - Nếu sau này chuyển sang OpenTelemetry metrics thì phải viết lại phần đo trong `packages/telemetry`; giữ nguyên tên metric để dashboard và alert không phải sửa.
  - Tài liệu và ví dụ trên mạng phần lớn vẫn dùng tên `prom-client`; khi đọc cần đối chiếu CHANGELOG.
- **Việc tiếp theo:** S1-01 dùng `@prometheus-io/client`; đọc CHANGELOG trước khi viết code.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| `@prometheus-io/client` + pull | Thư viện chính thức, có `up`, đơn giản | Chưa có trace | Được chọn |
| `prom-client` 15.1.3 | Nhiều ví dụ trên mạng | Đã deprecated, không còn là nơi nhận bản mới | Thư viện bị thay thế |
| OpenTelemetry SDK metrics, đẩy OTLP | Chuẩn mở, dùng chung SDK với trace sau này | Thêm nhiều package; quy ước tên và đơn vị của OpenTelemetry khác Prometheus, phải cấu hình cách chuyển đổi | Nhiều thứ phải học cùng lúc ở bản 1 |
| StatsD (push) | Gửi metric rất nhẹ | Mất `up`; cần thêm exporter để Prometheus đọc | Kém hơn pull cho bài toán này |
