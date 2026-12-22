# BUG-006: ci: job `gitleaks` đỏ vì `TEST_JWT_SECRET` trong harness test của api

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã kiểm (22/12/2026, đợt 4: `gitleaks git --redact` trên 177 commit: `no leaks found`, exit 0; `.gitleaksignore` chỉ có đúng fingerprint `1a802ea…:apps/api/test/integration/harness.ts:generic-api-key:11` kèm lý do, hằng đổi thành `FIXTURE_JWT_SECRET` (D57); `wave-4-docker.md` mục 5); chưa có lượt CI thật |
| Severity | S3: không lộ secret thật (giá trị chỉ dùng cho test), nhưng một check bắt buộc của `main` (D42) sẽ đỏ trên mọi pull request |
| Priority đề xuất | P2 |
| Task, AC | S1-13 (AC "CI pass"); D42 (`gitleaks` là required check); xuất hiện từ S1-08 |
| Test case phát hiện | Kiểm tĩnh đợt 3, bước 1 (`docs/qa/reports/sprint-1-wave-2.md` mục 4) |
| Test tái hiện tự động | Không có: cần binary gitleaks. Bước tái hiện dưới đây chạy trong vài giây |
| Người báo, ngày | tester, 22/12/2026 |

## Tóm tắt

`gitleaks git` trên toàn bộ lịch sử (cùng lệnh với job `gitleaks` của `.github/workflows/ci.yml`, qua `deploy/compose/tools.yaml`) báo 1 phát hiện, rule `generic-api-key`, ở `apps/api/test/integration/harness.ts:11` (`export const TEST_JWT_SECRET = '...'`), commit `1a802ea` (S1-08). gitleaks thoát với mã 1, nên job đỏ. Repo không có `.gitleaks.toml` hay `.gitleaksignore`. Vì phát hiện nằm trong lịch sử, sửa file hiện tại không đủ: cần một allowlist (ví dụ `.gitleaksignore` với fingerprint `1a802ea…:apps/api/test/integration/harness.ts:generic-api-key:11`, hoặc allowlist đường dẫn `test/` có ghi lý do).

## Môi trường

- Branch và commit: `qa/sprint-1` @ `c7a23b9` (gồm `feat/sprint-5` @ `a177475`)
- Công cụ: gitleaks 8.30.1 (cùng bản với image `ghcr.io/gitleaks/gitleaks:v8.30.1` của `tools.yaml`), Windows

## Bước tái hiện

```powershell
$T = 'C:\Users\a\.flashmart-dev\tools\gitleaks-8.30.1\gitleaks.exe'
& $T git --no-banner --redact --report-path "$env:TEMP\gl.json" .
$LASTEXITCODE                      # 1
(Get-Content "$env:TEMP\gl.json" -Raw | ConvertFrom-Json) | Select RuleID, File, StartLine, Commit
```

## Kết quả thực tế

`leaks found: 1`, exit 1: `generic-api-key | apps/api/test/integration/harness.ts:11 | 1a802ea0`.

## Kết quả mong đợi

exit 0 ("no leaks found"), để job `gitleaks` xanh (S1-13 "CI pass", D42). Giá trị test vẫn có thể ở trong code nếu được allowlist có lý do; quy tắc của team brief: "no ignore rules without a written reason".

## Ghi chú

- Hằng `TEST_HMAC_SECRET` ngay dòng trên không bị bắt (mẫu khác). Không dán giá trị ở đây.
- Chưa có lượt CI thật trên GitHub để xác nhận; lệnh local là cùng binary, cùng tham số `git --redact`.
