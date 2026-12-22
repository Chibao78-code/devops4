# Báo cáo kiểm thử Sprint 1, đợt 2 (phần còn lại)

> Bản nháp, viết dần theo từng bước của đợt kiểm thử 3 (D41). Bước đã xong: 1.

## 3. Môi trường

- Worktree `.worktrees/tester`, branch `qa/sprint-1`, đã gộp `feat/sprint-5` @ `a177475` (merge fast-forward lên tới Sprint 5), `npm.cmd ci` exit 0.
- Instance portable `tester`: PostgreSQL 18.7 `127.0.0.1:55440`, Redis 8.12 `56380`, SMTP `56025`, Mailpit `58025`; `infra.ps1 status`: cả bốn `up`.
- Công cụ: binary trong `C:\Users\a\.flashmart-dev\tools\` (Caddy 2.11.9, k6 2.4.0, Prometheus/promtool 3.17.0, Alertmanager/amtool 0.35.1, Loki 3.7.11, Alloy 1.23.0, Grafana 13.3.3, blackbox_exporter 0.30.0, actionlint 1.7.12, shellcheck 0.11.0, gitleaks 8.30.1, terraform 1.17.3, docker-compose 5.8.1).

## 4. Kiểm tĩnh và test tự động (bước 1)

| Lệnh | Kết quả thật |
|---|---|
| `npm.cmd run lint` | exit 0 |
| `npm.cmd run typecheck` | exit 0 |
| `npm.cmd run format:check` | exit 0, "All matched files use Prettier code style!" |
| `npm.cmd test` | exit 0. api 59/59; payment-mock 54/54; web 72/72; worker 27/27; dev-tools 314/314; jobs 21/21; telemetry 61/61; 0 todo, 0 skipped |
| `npm.cmd run test:integration` (`POSTGRES_PORT=55440`, `TEST_REDIS_URL=redis://127.0.0.1:56380/15`, `TEST_SMTP_PORT=56025`, `TEST_MAILPIT_URL=http://127.0.0.1:58025`) | exit 0. api 96/96 (53,7 s); web 15/15 (37,4 s); worker 21/21 (32,9 s). Lượt đầu thiếu `TEST_SMTP_PORT`/`TEST_MAILPIT_URL`: worker 2 fail `ECONNREFUSED 127.0.0.1:8025` (lỗi môi trường của tester, không phải bug) |
| `npm.cmd run check:images` | exit 0, "36 image reference(s), 0 not pinned." |
| `npm.cmd run check:compose-env` | exit 0, "0 problem(s)" |
| `npm.cmd run check:dashboards` | exit 0, "8 dashboard(s), 152 queries, 127 rule expressions ... 0 problem(s)." |
| `npm.cmd run check:alerts` | exit 0, "32 alert(s) in 12 rule file(s), 47 alert test case(s), 33 runbook(s): 0 problem(s)." |
| `npm.cmd run check:alertmanager-routes` (amtool trên PATH) | exit 0, "9 routing case(s), 0 failed." |
| `npm.cmd run check:alerting` | không chạy được: cần `.env` với token Telegram thật (chỉ chủ tài khoản) |
| `promtool check config --lint=all --lint-fatal prometheus.yml` (targets `--mode dev`) | exit 0 |
| `promtool check rules --lint=all --lint-fatal rules/*.yml` | exit 0, 12 file SUCCESS |
| `promtool test rules tests/*.test.yml` | exit 0, 12 SUCCESS, 0 FAILED |
| `amtool check-config alertmanager.yml` | SUCCESS: 3 inhibit rules, 4 receivers, 1 template |
| `actionlint` (kèm shellcheck) | exit 0 |
| `shellcheck deploy/scripts/*.sh` (4 file) | exit 0 từng file |
| `gitleaks git --redact .` (cùng lệnh với job CI `gitleaks`) | **exit 1, "leaks found: 1"**: `generic-api-key` ở `apps/api/test/integration/harness.ts:11` (`TEST_JWT_SECRET`, commit `1a802ea`). Xem BUG-006 |
| `terraform fmt -check -recursive deploy/terraform` | exit 0 |
| `terraform init -backend=false -lockfile=readonly` + `validate` cho `bootstrap`, `envs/lab` (TF_DATA_DIR trong %TEMP%) | exit 0, "Success! The configuration is valid." cả hai |
| `docker-compose config --quiet` profile `app`, `observability`, `*`; thêm `hosts/monitoring.yaml`; `tools.yaml` | exit 0 |
| `docker-compose config` thêm `hosts/staging.yaml` | exit 1 khi thiếu `LOKI_PUSH_URL`, `IMAGE_TAG` (biến bắt buộc từ Parameter Store, đúng thiết kế); exit 0 khi đặt giá trị giả |

Không có test nào phải sửa ở bước 1.
