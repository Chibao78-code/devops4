# Báo cáo kiểm thử đợt 4: stack Docker Compose

> Người viết: tester, 22/12/2026. Đợt kiểm thử 4 (Docker Desktop đã có): S1-11 chạy thật, profile observability, ảnh chaos, kiểm lại BUG-006 và BUG-007, Sprint 6 và các phần mở rộng. Đợt trước: [sprints-2-4.md](sprints-2-4.md).

## 1. Môi trường

- Branch `qa/sprint-1` @ `2d108fa` (đã gộp `feat/sprint-7`: Sprint 1 đến 6 và phần mở rộng), `npm ci` sạch.
- Docker Desktop, engine 29.10.2, Compose 5.8.1, 8 GB cho Docker. Engine dùng chung với `splitly-*`, `k6-soak`: không đụng tới, chỉ thao tác trên project Compose `flashmart`.
- Trước `up`: không tiến trình nào nghe trên các cổng stack công bố (5432, 6379, 1025, 8025, 4000, 9402, 9403, 4002, 9404, 3000, 9401, 8080, 9180, và 9090, 3001, 3200, 4318, 3100, 12345, 9093, 9115, 9405, 9100, 8088, 9187, 9121 của observability); `splitly-control-plane` giữ 80, 443, 63238, không trùng. Không có container, volume hay network `flashmart` nào từ trước.
- Secret: file env dùng một lần `C:\Users\a\.flashmart-dev\tester-stack.env` (ngoài repo), dựng từ `.env.example`, giá trị ngẫu nhiên 32 byte hex; Telegram và healthchecks là giá trị giả. Không in, không commit, xoá cuối đợt. `npm run check:compose-env`: `0 problem(s)`.
- `GIT_SHA` = HEAD, `VERSION=0.1.0-qa-wave4`. Công cụ: k6 2.4.0, gitleaks 8.30.1 (binary trong `C:\Users\a\.flashmart-dev\tools\`), Playwright 1.66.1 với Chrome cài sẵn (`E2E_BROWSER_CHANNEL=chrome`).

## 2. S1-11: stack đầy đủ (bước 1)

Lệnh: `docker compose -f deploy/compose/compose.yaml --env-file <file> --profile app up --build -d --wait`.

| Kiểm tra | Kết quả thật |
|---|---|
| Build và `--wait` | 5 image (`api`, `migrate` dùng chung Dockerfile của api, `worker`, `payment-mock`, `web`) build xong, `--wait` thoát 0 sau khoảng 5 phút lần đầu. `ps -a`: `migrate` `Exited (0)`, 8 container còn lại `Up (healthy)` |
| Migration và seed | `migrate` (theo README: migration rồi seed trong cùng service) log `db.migrated` rồi `db.seeded` (`products_created: 50`, `flash_sales_created: 1`) |
| `npm run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180` | `13 checks, 0 failed.`, exit 0 |
| k6 smoke `k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/smoke.js` | exit 0; threshold `checks rate==1` 100 %, `http_req_failed rate==0` 0 %; `checks_succeeded 100.00% 80 out of 80` |
| Mua bằng trình duyệt: `npx playwright test --project=stack e2e/buy-order.spec.ts` (`E2E_BASE_URL=http://127.0.0.1:8080`, `E2E_MAILPIT_URL=http://127.0.0.1:8025`) | `4 passed (18.7s)`: 3 lần mua thành công liên tiếp (AC-S1-09-01) và 1 lần thanh toán thất bại (AC-S1-09-02) |
| `flashmart_build_info` trên 9402, 9403, 9404, 9401 | `version="0.1.0-qa-wave4"`, `commit` = HEAD trên cả 4 service |

Non-root và healthcheck (`docker inspect`, `docker exec id -u`, `docker top`, chỉ container `flashmart-*`):

| Container | Image | User | Tiến trình chạy bằng | Healthcheck |
|---|---|---|---|---|
| api, worker, payment-mock, web | `flashmart-*` (Dockerfile 2 stage) | `node` | uid 1000 | `CMD-SHELL` wget `/readyz` cổng nội bộ |
| migrate | `flashmart-migrate` (image của api) | `node` | (job một lần, đã thoát 0) | image có HEALTHCHECK; compose `healthcheck: disable: true` đúng chủ đích cho job một lần |
| caddy | `caddy:2.11.9-alpine` | `65534:65534` | nobody | `CMD-SHELL` wget `/healthz` cổng metrics |
| postgres | `postgres:18.7-alpine` | (entrypoint hạ quyền) | uid 70 `postgres` | `CMD-SHELL` |
| redis | `redis:8.8.6-alpine` | (entrypoint hạ quyền) | uid 999 `redis` | `CMD-SHELL` |
| mailpit | `axllent/mailpit:v1.35.1` | rỗng | root | `CMD` |

Ghi chú: mailpit (image bên thứ ba, chỉ có ở local, không có trên staging) chạy bằng root. S1-11 nói về Dockerfile của các service FlashMart (plan.md dòng 215), nên không tính là lỗi; nếu muốn chặt hơn có thể thêm `user:` cho mailpit trong `compose.yaml` (đề xuất, TL quyết).

S1-11 VERDICT: PASS
