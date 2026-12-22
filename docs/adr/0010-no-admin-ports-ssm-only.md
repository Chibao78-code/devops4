# ADR-0010: Không mở cổng quản trị ra Internet; truy cập qua SSM

- **Trạng thái:** Đã chấp nhận (TL, theo D40)
- **Ngày:** 2026-12-22
- **Liên quan:** S5-04, S5-05, S5-09, architecture.md mục 2.2, 9.1, 9.3, 12

## Bối cảnh

Hai EC2 cần được quản trị (xem log, chạy lệnh, deploy) và Grafana, Prometheus, Alertmanager cần xem được từ máy owner. Cổng SSH hoặc giao diện quản trị mở ra Internet bị quét liên tục, và key SSH là thêm một secret phải giữ. AWS Systems Manager Session Manager cho shell và port forwarding qua agent có sẵn trên AMI Ubuntu, xác thực bằng IAM, không cần cổng vào.

## Quyết định

- Không SG nào mở cổng 22 hay cổng quản trị ra Internet; EC2 không có key pair.
- Hai máy có `AmazonSSMManagedInstanceCore`. Shell: `aws ssm start-session`. Grafana, Prometheus, Alertmanager bind `127.0.0.1` trên monitoring host và được mở bằng port forwarding (`AWS-StartPortForwardingSession`).
- Deploy và rollback dùng `aws ssm send-command` (`deploy-staging.sh`).
- IMDSv2 bắt buộc, hop limit 2 để container lấy được credential của role (I-07).
- Owner dùng IAM user có MFA và `aws login` (credential ngắn hạn), không có access key dài hạn.

## Hệ quả

- **Tốt:** không có cổng quản trị để tấn công; mọi phiên và lệnh nằm trong CloudTrail; không có key SSH phải xoay vòng.
- **Đánh đổi:** cần AWS CLI v2 và Session Manager plugin trên máy owner; SSM agent hỏng thì phải dùng EC2 Serial Console hoặc dựng lại máy.
- **Việc tiếp theo:** ghi log phiên Session Manager vào S3 hoặc CloudWatch khi cần kiểm toán.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| SSH mở cho IP nhà owner | Quen thuộc | IP nhà thay đổi; vẫn phải giữ key | Thêm rủi ro và việc |
| Bastion host | Mô hình cổ điển | Thêm một máy phải trả tiền và vá | Không cần khi có SSM |
| Grafana public qua CloudFront | Xem từ mọi nơi | Bề mặt tấn công lớn, phải giữ đăng nhập rất chặt | Port forwarding đủ cho lab |
| VPN (WireGuard, Client VPN) | Truy cập cả mạng | Client VPN đắt; WireGuard phải tự vận hành | Quá mức cần |
