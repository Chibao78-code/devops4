# ADR-0012: Loki lưu dữ liệu trên S3

- **Trạng thái:** Đã chấp nhận (TL, theo D40)
- **Ngày:** 2026-12-22
- **Liên quan:** S5-15, `observability/loki/loki.s3.yaml`, `deploy/terraform/envs/lab/storage.tf`, architecture.md mục 9.7

## Bối cảnh

Ở local, Loki lưu chunk và index trên đĩa (`loki.yaml`, S3-01). Trên AWS, monitoring host có đĩa 30 GB chung với Prometheus (30 ngày, D50) và có thể bị destroy rồi dựng lại (S5-13). Log cần giữ 7 ngày; mất máy không được làm mất log của sự cố vừa xảy ra.

## Quyết định

- Loki trên monitoring host chạy `loki.s3.yaml`: cùng chế độ monolithic, schema v13 TSDB và mọi giới hạn của `loki.yaml`, chỉ khác object store là bucket `flashmart-loki-<account id>`.
- Bucket private, SSE-S3, chỉ cho TLS, lifecycle xoá object sau 7 ngày; compactor của Loki cũng xoá theo `retention_period: 168h`.
- Chỉ role `flashmart-monitoring-host` có quyền đọc, ghi, xoá object; credential lấy qua IMDSv2, không có access key.

## Hệ quả

- **Tốt:** log sống sót khi máy monitoring mất; đĩa của máy chỉ còn WAL và cache; chi phí S3 vài cent mỗi tháng ở lượng log của lab.
- **Đánh đổi:** hai file cấu hình Loki phải giữ khớp phần giới hạn; truy vấn log cũ chậm hơn đĩa local một chút; lifecycle 7 ngày có thể xoá chunk sớm hơn compactor vài giờ.
- **Việc tiếp theo:** kiểm tra cảnh báo `LogPipelineErrors` sau lần deploy đầu tiên lên AWS.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| Loki trên đĩa EBS như local | Một file cấu hình | Mất log khi dựng lại máy; chiếm đĩa của Prometheus | Không bền |
| CloudWatch Logs | Không phải vận hành | Tốn phí ingest; mất truy vấn LogQL và dashboard đã làm | Lệch khỏi stack đã chọn (ADR 0006) |
| EBS riêng cho Loki | Bền hơn đĩa gốc | Thêm chi phí và snapshot | S3 rẻ và đơn giản hơn |
