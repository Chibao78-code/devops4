# BUG-009: alerting: sau khi PostgreSQL chạy lại vẫn có 3 tin FIRING "dư âm", vì D48, D51, D52 chưa có trong code

| Trường | Giá trị |
|---|---|
| Trạng thái | Mới |
| Severity | S3: người trực nhận tin critical cho sự cố đã sửa xong; không mất alert gốc |
| Priority đề xuất | P2 (trước game day Sprint 6) |
| Task, AC | S4-10, S4-02, S4-05; TL D48 (`unless ... ALERTS{alertname=~"PostgresDown|RedisDown"}`), D51 (`SyntheticCheckoutStale`), D52 (`group_interval: 1m` cho route critical) |
| Test case phát hiện | Diễn tập S4-10 của đợt 3 (`docs/qa/reports/sprints-2-4.md` mục 4) |
| Test tái hiện tự động | Không có trong repo; bước tái hiện dưới đây mất khoảng 15 phút |
| Người báo, ngày | tester, 22/12/2026 |

## Tóm tắt

D48 ghi "Applied on the Sprint 4 follow-up, with promtool tests", nhưng code đã gộp tới `feat/sprint-5` (`a177475`) không có: `Select-String 'max_over_time\(ALERTS' observability/prometheus/rules/*.yml` ra 0 dòng; không có alert `SyntheticCheckoutStale` (D51); route `severity="critical"` của `observability/alertmanager/alertmanager.yml` không có `group_interval` nên dùng 5 phút của route gốc (D52). Trong diễn tập, khi PostgreSQL tắt chỉ PostgresDown được gửi (inhibition đúng), nhưng sau khi PostgreSQL chạy lại, `BrowseErrorBudgetBurnFast`, `JobsFailing`, `CheckoutErrorBudgetBurnFast` lần lượt được gửi FIRING.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `1656f07`
- Instance `tester`; app native sau Caddy 8180; Prometheus 3.17.0 39090, Alertmanager 0.35.1 39093 (bản sao config, chỉ đổi đường dẫn secret và `api_url` Telegram tới receiver giả 39999), postgres_exporter 39187
- Traffic: k6 baseline và synthetic mỗi 120 giây

## Bước tái hiện

```powershell
C:\Users\a\.flashmart-dev\pgsql\bin\pg_ctl.exe -D C:\Users\a\.flashmart-dev\instances\tester\pgdata -m fast -w stop
# đợi 6 phút, rồi:
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\a\.flashmart-dev\infra.ps1 start -Instance tester
# đọc receiver giả (received.jsonl) thêm 10 phút
```

## Kết quả thực tế

PostgreSQL tắt 07:15:38, chạy lại 07:21:47 (UTC). Tin Telegram tới receiver: 07:17:05 FIRING PostgresDown; 07:22:05 RESOLVED PostgresDown; rồi 07:22:42 FIRING BrowseErrorBudgetBurnFast, 07:23:37 FIRING JobsFailing, 07:25:12 FIRING CheckoutErrorBudgetBurnFast. Trong lúc PostgresDown firing, Alertmanager giữ `suppressed` cho JobsFailing, ProbeFailed, SyntheticCheckoutFailing, CheckoutSuccessRateLow.

## Kết quả mong đợi

Theo D48: các alert layer app và burn-rate im lặng 10 phút sau khi PostgresDown hoặc RedisDown hết firing, có test promtool. Theo D51 và D52: có `SyntheticCheckoutStale`, route critical `group_interval: 1m`.

## Ghi chú

Có thể bản sửa nằm trên một branch follow-up chưa gộp vào `feat/sprint-5`; nếu vậy, cần TL gộp rồi tester kiểm lại bằng cùng diễn tập.
