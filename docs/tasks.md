# Sprint 0: theo dõi task (lịch sử)

> **Tài liệu lịch sử, không còn cập nhật.** Đây là bản theo dõi Sprint 0 ngày 17/12/2026, giữ lại để tra cứu. Trạng thái hiện tại của mọi task (Sprint 0 tới Sprint 7) nằm ở cột "Trạng thái" trong [plan.md](plan.md) mục 5; việc còn lại của owner ở [plan.md](plan.md) mục 14.

> Cập nhật: 17/12/2026. Danh sách task và acceptance criteria lấy từ [plan.md](plan.md) mục 5, Sprint 0.
> Một task chỉ được đánh dấu `[x]` khi acceptance criteria đã được kiểm chứng bằng lệnh chạy thật. Phần đã làm nhưng chưa kiểm chứng được ghi ở cột "Còn lại".
> Toàn bộ thay đổi nằm trên branch `chore/sprint-0-foundation` (chưa push).

## 1. Tổng quan

| | ID | Việc | Acceptance criteria | Đã làm và kiểm chứng | Còn lại |
|---|---|---|---|---|---|
| [ ] | S0-01 | Repo GitHub public, branch protection cho `main` | Không push thẳng vào `main` được | Repo git local, `main` có commit đầu; script `npm run github:bootstrap` tạo repo, đẩy `main`, bật protection (dry-run chạy được) | Đăng nhập `gh`, chạy bootstrap, thử push thẳng vào `main` và thấy bị từ chối |
| [ ] | S0-02 | GitHub Project, label, issue cho Sprint 0 và 1 | Board đủ cột, issue có acceptance criteria | `.github/backlog.json` (10 label, 5 cột), 24 issue sinh từ plan.md; dry-run in đủ 24 issue | Chạy bootstrap trên GitHub, mở board kiểm tra |
| [x] | S0-03 | Khung monorepo | `npm run lint` và `npm run typecheck` chạy được | Cả hai exit 0 (commit `ecfa76a`, chạy lại ở mọi commit sau) | |
| [ ] | S0-04 | CONTRIBUTING, PR template, issue template, CODEOWNERS, LICENSE | PR đầu tiên dùng template | Đủ file (commit `f11254d`) | Điền GitHub username vào `.github/CODEOWNERS`; mở PR đầu tiên theo template |
| [ ] | S0-05 | ADR 0001 đến 0005 | ADR được merge | 5 ADR, có nguồn kiểm chứng (commit `eca7e78`) | Merge PR |
| [x] | S0-06 | Compose cho PostgreSQL, Redis, Mailpit | Mọi container ở trạng thái `healthy` | `npm run infra:up`: 3 container `(healthy)`; giới hạn RAM, cổng `127.0.0.1`, dữ liệu còn sau `down`/`up` (commit `ae2b8e1`) | |
| [ ] | S0-07 | CI khung: lint, typecheck, gitleaks | PR đầu tiên có check pass | `.github/workflows/ci.yml`; mọi bước chạy local exit 0, actionlint 0 lỗi (commit `aa3c674`) | Mở PR, chờ 4 check `lint`, `typecheck`, `test`, `gitleaks` xanh |
| [x] | S0-08 | Chốt phiên bản, kiểm tra arm64 | Không image nào dùng tag `latest` | `npm run check:images`: 5 image, 0 lỗi; ca âm `nginx:latest` bị chặn; [versions.md](versions.md) (commit `8e68f65`) | |
| [ ] | S0-09 | Ubuntu WSL, WSL integration, execution policy | `docker version` chạy được trong Ubuntu | Đã cài Ubuntu 24.04.5 LTS và đặt làm distro mặc định | Tạo user Linux; bật WSL integration trong Docker Desktop; chọn cách xử lý execution policy |
| [ ] | S0-10 | Telegram bot, group nhận alert, healthchecks.io | Có bot token và chat ID, lưu ngoài Git | Hướng dẫn và lệnh `npm run check:alerting` (commit `f6099ea`) | Tạo bot, group, tài khoản healthchecks.io bằng tài khoản của bạn; điền `.env` |

Đã xong 3/10. Bảy task còn lại cần tài khoản hoặc thao tác của bạn (mục 3).

## 2. Kết quả kiểm chứng hiện tại

| Lệnh | Kết quả |
|---|---|
| `npm ci` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm test` | 32 test pass, 0 fail |
| `npm run format:check` | exit 0 |
| `npm run check:images` | 5 image, 0 chưa pin |
| `npm run lint:workflows` (actionlint) | 0 lỗi trong `.github/workflows/ci.yml` |
| `npm run secrets:scan` (gitleaks) | 10 commit, không có leak |
| `npm run infra:up` | postgres, redis, mailpit `(healthy)` |
| `npm run github:bootstrap -- --dry-run` | exit 0, 24 issue dự kiến |
| `npm run check:alerting` | exit 1: 3 giá trị trong `.env` còn trống (đúng trạng thái hiện tại) |
| `wsl -d Ubuntu-24.04 -- docker version` | Chỉ có phần `Client`, kèm thông báo của Docker Desktop: "We recommend to activate the WSL integration in Docker Desktop settings" |

## 3. Việc bạn cần làm để đóng Sprint 0

Thứ tự đề xuất. Bước nào cần Kiro chạy lệnh tác động lên GitHub thì Kiro hỏi lại trước.

1. **Đăng nhập GitHub CLI** (S0-01, S0-02): `gh auth login --scopes project,workflow`.
2. **Email trong commit:** các commit đang dùng email trong `git config` của máy. Repo public sẽ hiện email này. Muốn ẩn thì đặt email noreply của GitHub trước khi push: `git config user.email "<id>+<username>@users.noreply.github.com"`, rồi sửa tác giả của các commit chưa push.
3. **Tạo repo, protection, label, board, issue** (S0-01, S0-02): `npm.cmd run github:bootstrap -- --dry-run` để xem trước, rồi `npm.cmd run github:bootstrap`.
4. **CODEOWNERS** (S0-04): thay `@REPLACE_WITH_GITHUB_USERNAME` bằng username GitHub, commit trên branch làm việc.
5. **PR đầu tiên** (S0-04, S0-05, S0-07): `git push -u origin chore/sprint-0-foundation`, mở PR vào `main` theo template, chờ 4 check xanh, rồi **Squash and merge**.
6. **Kiểm tra protection** (S0-01): thử push một commit thẳng vào `main`; GitHub phải từ chối.
7. **Ubuntu và Docker** (S0-09): làm mục 2 và 3 trong [setup/local-environment.md](setup/local-environment.md), rồi chạy `wsl -d Ubuntu-24.04 -- docker version`.
8. **Telegram và healthchecks.io** (S0-10): làm theo [setup/alert-channels.md](setup/alert-channels.md), rồi chạy `npm.cmd run check:alerting -- --send-test`.
9. (Tuỳ chọn) **Execution policy**: mục 4 trong [setup/local-environment.md](setup/local-environment.md).

## 4. Ghi chú và thay đổi so với plan

- ADR 0003 dùng `@prometheus-io/client` thay cho `prom-client`: ngày 17/12/2026, npm đánh dấu `prom-client` là deprecated ("prom-client has been replaced by @prometheus-io/client"). Dòng ADR 0003 ở plan.md mục 11 đã sửa theo.
- TypeScript chốt ở 6.0.3 dù 7.0.2 đã ra, vì `typescript-eslint@8.76.0` chỉ hỗ trợ TypeScript `<6.1.0`.
- cAdvisor dùng `ghcr.io/google/cadvisor`; bản `v0.61.1` không có trên `gcr.io`.
- Thư mục `docs/agent-kit/` nằm trong `.gitignore` (bộ công cụ cá nhân cho AI, không thuộc dự án; theo hướng dẫn trong chính bộ đó).
- Thêm `packages/dev-tools` (script kiểm tra pin image, bootstrap GitHub, kiểm tra kênh alert) vào cấu trúc repo ở architecture.md mục 14.
- Cổng `8080` (Caddy, từ S1-10) đang bị container `splitly-gateway-1` dùng trên máy này.
