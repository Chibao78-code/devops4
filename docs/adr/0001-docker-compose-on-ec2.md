# ADR-0001: Docker Compose trên EC2 cho bản 1, chưa dùng Kubernetes

- **Trạng thái:** Đã chấp nhận
- **Ngày:** 2026-12-17
- **Liên quan:** S0-05; plan.md mục 1.4, 3, 9; architecture.md mục 2.2, 9.2, 10.2

## Bối cảnh

- Bản 1 tập trung vào observability: metrics, log, alert, SLO và game day. Kubernetes nằm ngoài phạm vi bản 1 (plan.md mục 1.4).
- Hạ tầng gồm 2 máy EC2 `t4g.medium` (2 vCPU, 4 GiB RAM mỗi máy), ngân sách ước tính khoảng 32 USD/tháng (plan.md mục 9). Một người làm trong khoảng 10 tuần.
- Local (Docker Desktop) và staging nên chạy cùng một cách để diễn tập ở local giống trên AWS.
- Dữ kiện đã kiểm chứng (17/12/2026):
  - EKS tính phí control plane 0.10 USD mỗi giờ cho mỗi cluster ở mức standard support, tức khoảng 73 USD cho 730 giờ, chưa tính node ([Amazon EKS pricing](https://aws.amazon.com/eks/pricing/)). Con số này đã gấp đôi ngân sách cả tháng.
  - k3s cần tối thiểu 2 core và 2 GB RAM cho node server, chưa tính workload ([K3s requirements](https://docs.k3s.io/installation/requirements)). Trên máy 4 GiB, phần còn lại cho app, PostgreSQL, Redis và exporter chỉ khoảng 2 GiB.

## Quyết định

Chạy mọi thành phần bằng Docker Compose trên từng máy EC2, dùng cùng bộ file compose với local (profile `app`, file override theo môi trường trong `deploy/compose/`). Deploy và rollback bằng script gọi qua SSM: đổi `IMAGE_TAG`, `docker compose pull`, `docker compose up -d`, chờ `/readyz` (architecture.md mục 10.2).

## Hệ quả

- **Tốt:** ít thành phần phải vận hành; cùng file compose cho local và staging; chi phí thấp; dễ điều tra bằng `docker compose ps` và `docker compose logs`; thời gian dồn cho phần observability, là mục tiêu chính.
- **Đánh đổi:**
  - Máy chết thì container không tự chuyển sang máy khác. Healthcheck chỉ giúp Docker khởi động lại container theo `restart` policy.
  - Không có rolling update: lúc deploy, service bị gián đoạn trong thời gian container khởi động lại. Tắt máy an toàn (architecture.md mục 7.6) giúp giảm số request lỗi.
  - Scale ngang phải làm tay.
  - Thiếu kinh nghiệm Kubernetes trong CV của dự án này; để dành cho project sau.
- **Việc tiếp theo:** S0-06 compose cho dữ liệu ở local; S1-11 Dockerfile và profile `app`; S5-09 script deploy và rollback.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| Docker Compose trên EC2 | Đơn giản, giống local, rẻ | Không tự phục hồi giữa nhiều máy, không rolling update | Được chọn |
| Amazon EKS | Chuẩn của nhiều doanh nghiệp, kỹ năng được tuyển nhiều | Control plane khoảng 73 USD/tháng, còn phải trả node; nhiều thứ phải học cùng lúc | Vượt ngân sách và ngoài phạm vi bản 1 |
| k3s trên EC2 | Kubernetes thật với chi phí thấp | Tốn từ 2 GB RAM trên máy 4 GiB; thêm Helm, ingress, storage phải lo | Chia sự tập trung khỏi observability |
| Amazon ECS | Dịch vụ managed, có rolling deploy | Cách chạy khác hẳn local; thường đi kèm Load Balancer để nhận traffic, trong khi plan không dùng Load Balancer vì chi phí (plan.md mục 9) | Khác local và tăng chi phí |
