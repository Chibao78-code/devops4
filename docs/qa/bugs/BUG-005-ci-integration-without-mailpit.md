# BUG-005: ci: job `integration` không có Mailpit, nên 2 test email của worker sẽ fail trong CI

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã kiểm bằng đọc workflow (22/12/2026, đợt 3: service Mailpit `axllent/mailpit:v1.35.1` và `TEST_SMTP_*`, `TEST_MAILPIT_URL`); chưa có lượt CI thật |
| Severity | S2: check `integration` (check bắt buộc ở U-04) sẽ đỏ trên pull request, nên AC "CI pass" của S1-13 không đạt và việc merge Sprint 1 bị chặn; có cách vòng là thêm Mailpit vào job |
| Priority đề xuất | P1 |
| Task, AC | S1-13 (AC "CI pass"); TL D23; ảnh hưởng test của S1-07 (AC-S1-07-05, AC-S1-07-06) |
| Test case phát hiện | TC-S1-13-01 (kiểm bằng cách mô phỏng môi trường của job, vì CI chưa chạy được: branch chưa publish) |
| Test tái hiện tự động | Chính các test của dev: `apps/worker/test/integration/jobs.test.ts` "sends the message once Mailpit is back, before the attempts run out" và `apps/worker/test/integration/order-flow.test.ts` "sends exactly one e-mail, even when the callback comes twice and order-paid runs again" |
| Người báo, ngày | tester, 21/12/2026 |

## Tóm tắt

Job `integration` của `.github/workflows/ci.yml` (dòng 73-116) có service container PostgreSQL và Redis, đặt `POSTGRES_*` và `TEST_REDIS_URL`, rồi chạy `npm run test:integration` cho mọi workspace. Test tích hợp của worker (S1-07, gộp vào `feat/sprint-1` cùng đợt với S1-13) cần SMTP và API của Mailpit: harness đọc `TEST_SMTP_HOST`, `TEST_SMTP_PORT`, `TEST_MAILPIT_URL`, mặc định `127.0.0.1:1025` và `http://127.0.0.1:8025` (`apps/worker/test/integration/harness.ts:29-31`). Trên runner không có gì nghe ở hai cổng này, nên 2 test fail và job đỏ.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `42ffa1f` (`ci.yml` và test worker từ `feat/sprint-1` @ `3771c23`)
- Chạy ở: instance portable `tester` (PostgreSQL 55440, Redis 56380 DB 15), SMTP và API Mailpit trỏ vào hai cổng đóng, như trên runner của CI
- Công cụ: Node.js 26.15.1; actionlint 1.7.12 (kèm shellcheck 0.11.0) báo `ci.yml` hợp lệ, nên lỗi không phải cú pháp

## Điều kiện trước

Instance `tester` đang chạy; Mailpit của instance không được dùng trong lượt chạy này.

## Bước tái hiện

```powershell
# Hai cổng trống trên 127.0.0.1, thay cho 1025 và 8025 của runner (không có Mailpit)
$l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0); $l.Start(); $p1 = $l.LocalEndpoint.Port; $l.Stop()
$l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0); $l.Start(); $p2 = $l.LocalEndpoint.Port; $l.Stop()
$env:POSTGRES_PORT='55440'; $env:POSTGRES_PASSWORD='flashmart-local-only'; $env:TEST_REDIS_URL='redis://127.0.0.1:56380/15'
$env:TEST_SMTP_HOST='127.0.0.1'; $env:TEST_SMTP_PORT="$p1"; $env:TEST_MAILPIT_URL="http://127.0.0.1:$p2"
npm.cmd run test:integration -w @flashmart/worker
```

## Kết quả mong đợi

Job `integration` chỉ phụ thuộc vào những gì nó dựng, nên `npm run test:integration` exit 0 trên runner (AC của S1-13: "CI pass").

## Kết quả thực tế

Exit 1. Kết quả của worker:

```
✔ logs email.failed with ECONNREFUSED on every attempt and fails the job after the last one
✖ sends the message once Mailpit is back, before the attempts run out
✖ sends exactly one e-mail, even when the callback comes twice and order-paid runs again
ℹ tests 18  ℹ pass 14  ℹ fail 2  ℹ todo 2
[TypeError [Error]: fetch failed] { [cause]: Error: connect ECONNREFUSED 127.0.0.1:55009 ... }
```

Cùng bộ test với Mailpit của instance (SMTP 56025, API 58025): 16 pass, 0 fail, 2 todo.

## Tỉ lệ tái hiện

1/1 lượt mô phỏng; lỗi xác định (kết nối bị từ chối), không chập chờn.

## Bằng chứng

`ci.yml` dòng 77-106: `services` chỉ có `postgres` (`postgres:18.7-alpine`) và `redis` (`redis:8.8.6-alpine`); `env` không có `TEST_SMTP_*`, `TEST_MAILPIT_URL`. Output ở trên.

## Nguyên nhân nghi ngờ và cách sửa đề xuất

S1-13 được viết trước khi test của worker cần Mailpit. Hướng sửa (dev, TL chọn): thêm service `axllent/mailpit:v1.35.1` (cùng bản với Compose, `check:images` sẽ kiểm pin) với cổng 1025 và 8025 vào job `integration`; hoặc đặt `TEST_SMTP_PORT`, `TEST_MAILPIT_URL` tới cổng của service đó. Sau khi sửa, cần một lượt CI thật trên pull request để đóng bug.
