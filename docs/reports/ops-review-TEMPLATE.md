# Ops review tuần YYYY-WW (S6-10)

<!--
Sao chép thành docs/reports/ops-review-YYYY-WW.md mỗi thứ Hai, cho tuần ISO vừa xong (thứ Hai 00:00 tới Chủ nhật
23:59 giờ Việt Nam). Mỗi số ghi kèm nguồn (câu PromQL, dashboard hoặc tin nhắn Telegram). Xoá các chú thích này khi xong.
Môi trường: staging (Prometheus trên monitoring host giữ 30 ngày, D50); local chỉ giữ 7 ngày.
-->

| Mục | Giá trị |
|---|---|
| Tuần | YYYY-WW (dd/mm - dd/mm) |
| Người review | |
| Môi trường | staging / local |
| Deploy trong tuần | số lần, các tag (`flashmart_build_info`) |

## 1. SLO và error budget (cửa sổ 30 ngày)

Nguồn: dashboard `flashmart-slo`, hoặc các recording rule của `observability/prometheus/rules/slo.rules.yml`:
budget còn lại `slo:error_budget_remaining:ratio_rate30d{slo="<slo>"}`, SLI 30 ngày
`1 - slo:sli_error:ratio_rate30d{slo="<slo>"}`; budget dùng trong tuần = giá trị budget còn lại lúc đầu tuần
(`... offset 7d`) trừ giá trị bây giờ.

| SLO | Mục tiêu | SLI 30 ngày | Budget còn lại | Budget dùng trong tuần | Xu hướng |
|---|---|---|---|---|---|
| `browse_availability` | 99,5% | | | | |
| `browse_latency` | 95% dưới 250 ms | | | | |
| `checkout_availability` | 99% | | | | |
| `payment_confirmation` | 99% trong 2 phút | | | | |

Budget còn dưới 25%: tuần sau ưu tiên việc tăng độ tin cậy, dừng tính năng mới (docs/slo.md).

## 2. Alert trong tuần

Nguồn: tin nhắn Telegram của tuần (nguồn chính, có giờ), và để đếm:
`sum by (alertname) (changes(ALERTS{alertstate="firing"}[7d]))` (số lần chuyển trạng thái, chia đôi gần đúng số lần
bắn) hoặc `sum by (integration) (increase(alertmanager_notifications_total[7d]))` (số thông báo đã gửi).

| Alert | Mức | Số lần bắn | Cần hành động? (có / không) | Thời gian tới lúc có người nhận (phút) | Ghi chú |
|---|---|---|---|---|---|
| | | | | | |

- Tổng số alert: ...; số alert cần hành động: ...; **tỉ lệ cần hành động** = cần hành động / tổng = ...%.
- **Thời gian tới lúc có người nhận** (time to acknowledge) = giờ người trực trả lời trong nhóm Telegram − giờ tin
  nhắn alert; trung bình ... phút, lâu nhất ... phút.
- Alert không cần hành động (noise): đề xuất sửa ngưỡng, `for`, inhibition hoặc xoá, kèm lý do.
- Watchdog: healthchecks.io có báo mất heartbeat lần nào không?

## 3. Sự cố và game day

| Ngày | Sự cố / game day | MTTD | MTTR | Postmortem | Action item còn mở |
|---|---|---|---|---|---|
| | | | | `docs/postmortems/...` | |

## 4. Capacity và chi phí

- Tài nguyên: CPU, RAM, đĩa của host (`flashmart-infrastructure`); xu hướng so với tuần trước.
- Telemetry: số series (`prometheus_tsdb_head_series`), log mỗi ngày (`flashmart-telemetry-usage`).
- Chi phí AWS trong tuần (AWS Budgets) so với ngân sách plan mục 9.

## 5. Việc cho tuần sau

| Việc | Lý do (số liệu ở trên) | Người làm | Hạn |
|---|---|---|---|
| | | | |
