# ADR-0004: PostgreSQL cho đơn hàng và tồn kho

- **Trạng thái:** Đã chấp nhận
- **Ngày:** 2026-12-17
- **Liên quan:** S0-05, S0-06, S1-02, S1-04, S1-06; architecture.md mục 4, 5.2, 5.3; plan.md mục 9

## Bối cảnh

- Bài toán chính của flash sale là không bán vượt tồn kho khi nhiều người mua cùng lúc (S1-04, GD-1, GD-3). Ngoài ra cần callback thanh toán idempotent (S1-06) và đơn hết hạn phải trả lại tồn kho trong cùng một thao tác (S1-07).
- Vì vậy database phải có transaction, khoá dòng khi cập nhật, ràng buộc `UNIQUE` và `CHECK`.
- Thiết kế dữ liệu đã dùng kiểu của PostgreSQL: `jsonb` cho `payments.raw`, `timestamptz`, kiểu enum `order_status` (architecture.md mục 4).
- Plan không dùng RDS vì chi phí (plan.md mục 9).
- Production cá nhân của bạn dùng MongoDB; dự án này độc lập với production đó (plan.md mục 1.4).

## Quyết định

- PostgreSQL 18 (`postgres:18.7-alpine`, docs/versions.md), chạy trong container trên máy staging; ở local chạy bằng `deploy/compose/compose.yaml`.
- Truy cập bằng Drizzle ORM với driver `pg` (architecture.md mục 3.1).
- Giữ tồn kho bằng `UPDATE inventory SET available = available - $qty WHERE product_id = $id AND available >= $qty` trong transaction (architecture.md mục 5.2). Idempotency bằng `UNIQUE (provider_txn_id)`.
- Metrics của database lấy qua postgres_exporter (S2-02).

## Hệ quả

- **Tốt:**
  - Transaction và khoá dòng của câu `UPDATE` tạo đúng kiểu tranh chấp cần quan sát ở GD-1 (khoá trên dòng tồn kho của sản phẩm hot, pool kết nối đầy).
  - Ràng buộc trong database (`UNIQUE`, và `CHECK (available >= 0)` sau GD-3) là lớp bảo vệ cuối cùng, kể cả khi code sai.
  - SQL và PostgreSQL xuất hiện thường xuyên trong yêu cầu tuyển dụng DevOps.
- **Đánh đổi:**
  - Tự vận hành database trên EC2: tự backup (`pg_dump` và snapshot EBS ở S5-16), tự theo dõi số kết nối, không có failover.
  - Migration chỉ được thêm (thêm bảng, thêm cột có mặc định) để rollback image không làm hỏng database (architecture.md mục 10.2).
  - Bản 1 cố ý chưa có `CHECK (available >= 0)` để GD-3 tái hiện được lỗi bán vượt (architecture.md mục 4).
- **Việc tiếp theo:** S1-02 schema, migration, seed; S1-04 giữ tồn kho; S2-02 postgres_exporter; S5-16 backup.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| PostgreSQL trong container | Đủ transaction, khoá dòng, ràng buộc; rẻ | Tự backup và vận hành | Được chọn |
| Amazon RDS for PostgreSQL | Backup, vá lỗi, failover do AWS lo | Tốn thêm tiền mỗi tháng; che mất phần vận hành cần học | Plan không dùng RDS (plan.md mục 9) |
| MongoDB | Bạn đã quen; có transaction nhiều document từ bản 4.0 | Khoá ngoại, `CHECK` và enum là phần có sẵn của SQL; schema đã thiết kế theo PostgreSQL | Không khớp thiết kế dữ liệu, và mục tiêu là học thêm stack khác |
| MySQL | Cũng có transaction và khoá dòng | Thiết kế đang dùng `jsonb`, `timestamptz`, enum của PostgreSQL | Không có lợi ích thêm so với PostgreSQL |
