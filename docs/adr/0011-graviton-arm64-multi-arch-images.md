# ADR-0011: EC2 Graviton (arm64) và image multi-arch

- **Trạng thái:** Đã chấp nhận (TL, theo D40)
- **Ngày:** 2026-12-22
- **Liên quan:** S5-05, S5-08, `.github/workflows/images.yml`, plan.md mục 9, docs/versions.md

## Bối cảnh

Ngân sách là 40 USD/tháng (S5-02). Một máy 4 GB RAM chạy được app hoặc stack monitoring. `t4g.medium` (Graviton, arm64) rẻ hơn khoảng 20% so với `t3.medium` (x86) cùng cấu hình tại Singapore. Máy dev là Windows x86, CI mặc định là x86. GitHub có runner arm64 miễn phí cho repo public.

## Quyết định

- Hai EC2 `t4g.medium`, Ubuntu 24.04 LTS arm64, AMI lấy từ parameter công khai của Canonical (không ghi cứng AMI id).
- Mọi image bên thứ ba phải có bản `linux/arm64` (kiểm ở Sprint 0, docs/versions.md).
- `images.yml` build bốn image app cho `linux/amd64` trên `ubuntu-24.04` và `linux/arm64` trên `ubuntu-24.04-arm`, mỗi nền build gốc, không dùng QEMU; đẩy theo digest rồi gộp thành một manifest list trên GHCR với tag `sha-xxxxxxx` và version.

## Hệ quả

- **Tốt:** chi phí thấp hơn; cùng một tag chạy được trên máy dev, CI và EC2; build nhanh vì không giả lập.
- **Đánh đổi:** `t4g` là loại burstable: test tải dài có thể hết CPU credit và bị giới hạn (plan.md mục 10), phải ghi chú khi so sánh kết quả; image bên thứ ba mới phải kiểm có arm64.
- **Việc tiếp theo:** theo dõi `CPUCreditBalance` khi chạy k6 trên staging.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| `t3.medium` (x86) | Giống máy dev, không cần multi-arch | Đắt hơn khoảng 20% | Ngân sách |
| Build arm64 bằng QEMU trên runner x86 | Một runner | Build Next.js chậm gấp nhiều lần | Runner arm64 miễn phí |
| Build trên chính EC2 | Không cần registry | Tốn CPU của staging, không có image bất biến để rollback | Rollback theo tag cần registry |
