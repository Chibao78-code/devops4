# Báo cáo chi phí AWS: tháng YYYY-MM (S7-03)

> Mẫu. Chép thành `docs/reports/cost-YYYY-MM.md` cho mỗi tháng có tài nguyên chạy, điền số thật từ Billing,
> xoá các dòng hướng dẫn trong ngoặc vuông. Ước tính ban đầu ở [plan.md](../plan.md) mục 9 (khoảng 32 USD/tháng
> khi mỗi máy chạy khoảng 220 giờ).

| Trường | Giá trị |
|---|---|
| Kỳ | [01/MM/YYYY tới hết tháng] |
| Người lập, ngày | [tên, ngày] |
| Nguồn số liệu | Cost Explorer, `UnblendedCost`, lọc tag `Project=flashmart`, **không tính credit và refund** |
| Credit còn lại (Billing, mục Credits) | [số USD, ngày hết hạn] |
| Budget (S5-02) | 40 USD/tháng; mức đã báo trong tháng: [không có / 50% ngày ... / 80% ngày ... / dự báo ...] |

## 1. Chuẩn bị (một lần)

- Bật tag `Project` làm cost allocation tag: Billing and Cost Management, mục Cost allocation tags, chọn `Project`,
  Activate. Tag chỉ có số liệu từ lúc bật (có thể mất tới 24 giờ), nên bật ngay khi tạo tài nguyên đầu tiên.
- Mỗi lần gọi Cost Explorer API tốn phí nhỏ (theo trang giá AWS Cost Explorer, kiểm lại khi dùng); xem trên
  console thì không tốn.

## 2. Lấy số liệu

Chạy trong Ubuntu WSL hoặc PowerShell sau `aws login` (Cost Explorer trả lời ở `us-east-1`):

```bash
# Chi phí theo dịch vụ, không tính credit và refund
aws ce get-cost-and-usage --region us-east-1 \
  --time-period Start=YYYY-MM-01,End=YYYY-MM+1-01 \
  --granularity MONTHLY --metrics UnblendedCost \
  --group-by Type=DIMENSION,Key=SERVICE \
  --filter '{"And":[{"Tags":{"Key":"Project","Values":["flashmart"]}},{"Not":{"Dimensions":{"Key":"RECORD_TYPE","Values":["Credit","Refund"]}}}]}'

# Số giờ và dung lượng thật theo loại sử dụng (giờ chạy EC2, GB EBS, GB S3...)
aws ce get-cost-and-usage --region us-east-1 \
  --time-period Start=YYYY-MM-01,End=YYYY-MM+1-01 \
  --granularity MONTHLY --metrics UnblendedCost UsageQuantity \
  --group-by Type=DIMENSION,Key=USAGE_TYPE \
  --filter '{"Tags":{"Key":"Project","Values":["flashmart"]}}'
```

Tài nguyên không gắn được tag (ví dụ một phần phí CloudFront, thuế) chỉ thấy khi bỏ bộ lọc tag: so tổng có tag
với tổng hoá đơn và ghi phần chênh ở mục 4.

## 3. Chi phí theo hạng mục

| Hạng mục | Ước tính (plan mục 9) | Thực tế (USD) | Số đo sử dụng | Ghi chú |
|---|---|---|---|---|
| EC2 staging `t4g.medium` | ~9,5 | [ ] | [giờ chạy] | |
| EC2 monitoring `t4g.medium` | ~9,5 | [ ] | [giờ chạy] | |
| Elastic IP staging | ~3,7 | [ ] | [giờ] | Tính cả khi máy tắt |
| Public IPv4 monitoring | ~1,1 | [ ] | [giờ] | |
| EBS gp3 2 × 30 GB | ~6 | [ ] | [GB-tháng] | |
| Snapshot EBS (DLM, giữ 3 bản) | trong ~2 | [ ] | [GB-tháng] | |
| S3 (state, Loki, backup) | trong ~2 | [ ] | [GB-tháng, số request] | Lifecycle Loki xoá sau 7 ngày |
| CloudFront | 0 (free tier) | [ ] | [GB ra, số request, số path invalidation] | 1.000 path invalidation đầu tiên mỗi tháng miễn phí |
| SSM, EventBridge Scheduler, CloudWatch | trong ~2 | [ ] | | |
| Khác (thuế, dịch vụ không có tag) | – | [ ] | | |
| **Tổng không tính credit** | **~32** | **[ ]** | | |
| Credit đã trừ | – | [ ] | | |
| **Số tiền phải trả** | – | **[ ]** | | |

## 4. Nhận xét

- Chênh lệch so với ước tính và lý do: [ví dụ: máy chạy 24/7 trong tuần game day; quên tắt monitoring].
- Lịch tắt máy 23:00 (S5-12) có chạy đủ mọi ngày không: [có / ngày ... không tắt, lý do].
- Cost Anomaly Detection báo gì: [không có / ...].
- Hạng mục tốn nhất và cách giảm nếu chạy tiếp: [ví dụ: bỏ Elastic IP, dùng domain riêng].

## 5. Hành động

| Việc | Ai | Hạn |
|---|---|---|
| [ví dụ: destroy staging sau khi quay video (S7-05)] | | |

## 6. Số dùng cho CV

Chi phí trung bình mỗi tháng: [X] USD, với [N] giờ chạy máy. Điền vào [learning/interview.md](../learning/interview.md)
mục CV bullet.
