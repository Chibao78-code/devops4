# ADR-0013: Monitoring chạy một máy (chưa HA)

- **Trạng thái:** Đã chấp nhận (TL, theo D40)
- **Ngày:** 2026-12-22
- **Liên quan:** S5-05, S5-10, S5-16, architecture.md mục 2.2, 9.6, 9.7, `docs/runbooks/restore.md`

## Bối cảnh

Prometheus, Alertmanager, Grafana, Loki, blackbox và synthetic check chạy trên một EC2 `t4g.medium` tách khỏi staging, để sự cố của app không kéo theo công cụ quan sát. Chạy hai bản cho mỗi thành phần sẽ gấp đôi chi phí máy (khoảng 10 USD/tháng nữa) trong ngân sách 40 USD.

## Quyết định

- Một monitoring host, không HA, trong cùng availability zone với staging.
- Giảm rủi ro bằng: Watchdog của Alertmanager tới healthchecks.io (máy monitoring chết thì healthchecks.io báo Telegram); snapshot EBS hằng ngày giữ 3 bản (DLM); log nằm trên S3 (ADR 0012); dashboard, alert và hạ tầng nằm trong Git.
- Giới hạn được chấp nhận: khi máy chết hoặc tắt lúc 23:00, không có alert nào ngoài Watchdog, và metrics của khoảng thời gian đó bị mất; RPO metrics 24 giờ (restore.md).

## Hệ quả

- **Tốt:** rẻ, dễ vận hành, khôi phục trong khoảng 30 phút.
- **Đánh đổi:** một điểm lỗi duy nhất cho việc phát hiện sự cố; khởi động lại máy làm mất vài phút dữ liệu; rule `absent()` sẽ bắn sau khi máy bật lại.
- **Việc tiếp theo (đường nâng cấp):** chạy hai Prometheus giống nhau scrape cùng target; Alertmanager cluster (gossip) để khử trùng thông báo; lưu metrics dài hạn và gộp hai bản bằng Thanos hoặc Grafana Mimir trên S3.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| Hai Prometheus + Alertmanager cluster | Không mất alert khi một máy chết | Gấp đôi chi phí máy | Ngân sách bản 1 |
| Chạy monitoring chung máy staging | Rẻ nhất | Staging chết là mất luôn công cụ báo lỗi | Vi phạm nguyên tắc tách biệt |
| Amazon Managed Prometheus và Managed Grafana | Không vận hành, có HA | Tính tiền theo sample và user; lệch khỏi stack tự vận hành cần học | Chi phí và mục tiêu học |
