# Hướng dẫn đóng góp

Repo này làm theo quy trình như ở công ty: mọi thay đổi đi qua issue, branch, Pull Request và CI. Kế hoạch: [docs/plan.md](docs/plan.md). Kiến trúc: [docs/architecture.md](docs/architecture.md).

## 1. Chuẩn bị môi trường

- Cài đặt và kiểm tra máy: [docs/setup/local-environment.md](docs/setup/local-environment.md).
- Phiên bản đã chốt của mọi image và công cụ: [docs/versions.md](docs/versions.md).

```bash
npm ci
cp .env.example .env      # PowerShell: Copy-Item .env.example .env
npm run infra:up          # PostgreSQL, Redis, Mailpit; chờ tới khi healthy
```

PowerShell trên Windows có thể chặn `npm` (lỗi "running scripts is disabled"). Khi đó gọi `npm.cmd` thay cho `npm`, hoặc xem cách sửa execution policy trong tài liệu cài đặt ở trên.

## 2. Lệnh thường dùng

| Việc | Lệnh |
|---|---|
| Cài dependency đúng theo lockfile | `npm ci` |
| Lint (ESLint) | `npm run lint` |
| Kiểm tra format (Prettier) | `npm run format:check` (sửa tự động: `npm run format`) |
| Kiểm tra kiểu | `npm run typecheck` |
| Unit test | `npm test` |
| Kiểm tra image đã pin phiên bản | `npm run check:images` |
| Quét secret trong lịch sử Git (gitleaks) | `npm run secrets:scan` |
| Lint workflow GitHub Actions (actionlint) | `npm run lint:workflows` |
| Chạy, xem, dừng PostgreSQL, Redis, Mailpit | `npm run infra:up`, `npm run infra:ps`, `npm run infra:down` |

Trước khi mở PR, chạy đủ các lệnh mà CI chạy: `npm run lint`, `npm run format:check`, `npm run check:images`, `npm run typecheck`, `npm test`, `npm run secrets:scan`.

## 3. Quy trình làm một việc

1. Mỗi việc có một issue, tiêu đề bắt đầu bằng ID trong plan (ví dụ `S1-04: ...`), có acceptance criteria và label `area:*`, `type:*`, `prio:*`.
2. Tạo branch từ `main` mới nhất. Không commit thẳng vào `main`.
3. Commit nhỏ, theo Conventional Commits (mục 5).
4. Mở PR, điền template, gắn issue (`Closes #<số>`).
5. CI phải xanh: các check bắt buộc là `lint`, `typecheck`, `test`, `gitleaks`.
6. Review: repo chỉ có một người nên GitHub không bắt buộc approval. Kiro review diff trong chat trước khi merge (plan.md mục 2.3).
7. Merge bằng **Squash and merge** để lịch sử `main` thẳng hàng. Xoá branch sau khi merge.

## 4. Tên branch

| Tiền tố | Dùng cho | Ví dụ |
|---|---|---|
| `feat/` | Tính năng của app | `feat/s1-04-reserve-stock` |
| `fix/` | Sửa lỗi | `fix/order-expiry-race` |
| `infra/` | Compose, Terraform, AWS | `infra/s5-04-network-module` |
| `obs/` | Prometheus, Grafana, Loki, Alertmanager | `obs/s2-05-red-dashboard` |
| `docs/` | Tài liệu, ADR, runbook, postmortem | `docs/s0-05-adr-0001-0005` |
| `chore/` | Cấu hình repo, dependency, CI | `chore/s0-07-ci` |
| `chaos/` | Image lỗi cho game day, không bao giờ merge vào `main` | `chaos/gd3-oversell` |

## 5. Commit message

Theo [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), viết bằng tiếng Anh:

```
<type>(<scope>): <mô tả ngắn, thì hiện tại>

<vì sao thay đổi, đã kiểm chứng bằng lệnh gì>
```

- `type`: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `ci`, `chore`, `build`.
- `scope` (tuỳ chọn): `api`, `web`, `worker`, `payment-mock`, `telemetry`, `infra`, `obs`, `ci`, `deps`, `adr`, `repo`.
- Ví dụ: `feat(api): reserve stock in a transaction`, `fix(worker): release stock when an order expires`.
- Thay đổi phá vỡ tương thích: thêm `!` sau type (`feat(api)!: ...`) và ghi `BREAKING CHANGE:` ở phần thân.

## 6. Definition of Done

Áp dụng cho mọi issue (plan.md mục 2.5):

- Code có test, CI pass.
- Phần code mới có metrics và log theo quy ước trong architecture.md mục 7.
- Dashboard và alert được cập nhật nếu cần. Alert mới phải có runbook.
- Tài liệu được cập nhật. Quyết định kiến trúc mới được ghi thành ADR trong `docs/adr/`.
- Không có secret trong code hay trong lịch sử Git.

## 7. Secret và dữ liệu cá nhân

- `.env` không bao giờ được commit; repo chỉ có `.env.example`. Ở AWS, secret nằm trong SSM Parameter Store (architecture.md mục 9.5).
- gitleaks chạy trong CI trên toàn bộ lịch sử. Lỡ commit secret thì coi như secret đã lộ: thu hồi và tạo lại ngay, sau đó mới xử lý lịch sử Git.
- Không dùng dữ liệu cá nhân thật trong code, test, log, ảnh chụp. Dùng dữ liệu giả như `user@example.com`.

## 8. Phiên bản và release

- Release bằng tag SemVer trên `main`: `v0.1.0`, `v0.2.0`...
- Image Docker có hai tag: theo commit (`sha-xxxxxxx`) và theo version (`0.1.0`).
- Image và công cụ bên thứ ba luôn được pin phiên bản (docs/versions.md). CI chặn tag `latest`.

## 9. ADR

Mỗi quyết định kiến trúc là một file `docs/adr/NNNN-<ten-ngan>.md`, theo mẫu [docs/adr/template.md](docs/adr/template.md). Đổi ý thì viết ADR mới và đánh dấu ADR cũ là "Thay thế bởi ADR-YYYY", không sửa nội dung ADR cũ.
