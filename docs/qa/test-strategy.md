# Chiến lược test FlashMart

> Tài liệu làm việc nội bộ của nhóm QA. Người viết: QA-1. Cập nhật 17/12/2026, bản nháp đợt 1.
> Đầu vào: [plan.md](../plan.md), [architecture.md](../architecture.md), [team.md](../team.md), [versions.md](../versions.md).
> Test case Sprint 1: [test-cases-sprint-1.md](test-cases-sprint-1.md). Mẫu báo bug: [bug-template.md](bug-template.md).
> Khi viết bản này, đặc tả của BA trong `docs/specs/` chưa có. Test case nào phụ thuộc đặc tả được đánh dấu ở cột "Cần đặc tả / quyết định" trong file test case.

## 1. Mục tiêu

- Chứng minh bằng test chạy thật rằng từng acceptance criteria (AC) của plan và của đặc tả BA đạt. Mỗi AC có ít nhất một test case truy vết được (Definition of Done của QA, team.md mục 4).
- Bắt sớm những lỗi đắt nhất của một shop flash sale: bán vượt tồn kho, xử lý một thanh toán hai lần, chấp nhận callback giả, cache nhầm dữ liệu riêng hoặc lỗi 5xx, lộ secret hay dữ liệu cá nhân trong log.
- Kiểm chứng các quy ước vận hành mà observability stack ở Sprint 2–6 dựa vào: tên và label của metrics, log JSON có `request_id`, health check trên cổng nội bộ, tắt máy an toàn, công tắc chaos.
- Giữ bộ test chạy ổn định (không chập chờn) trên máy Windows dùng chung hạ tầng local với các agent khác, và trong CI GitHub Actions.

## 2. Phạm vi

### 2.1 Sprint 1 (chi tiết)

Test toàn bộ S1-01 → S1-14 (plan.md mục 5). Danh sách test case ở [test-cases-sprint-1.md](test-cases-sprint-1.md).

| Nhóm | Task | Trọng tâm |
|---|---|---|
| Nền tảng | S1-01, S1-02 | Unit test của `packages/telemetry`; migrate và seed chạy lại nhiều lần không lỗi |
| api | S1-03, S1-04, S1-06, S1-08, S1-14 | Header cache theo route và cache-aside; giữ tồn kho khi đặt hàng đồng thời; callback idempotent; admin và rate limit; audit log |
| payment-mock, worker | S1-05, S1-07 | Chữ ký HMAC, công tắc chaos; đơn hết hạn trả lại tồn kho, email xác nhận, job xoá cache, job metric nghiệp vụ |
| web, Caddy | S1-09, S1-10 | Mua một đơn bằng trình duyệt; một origin, định tuyến theo path, `x-request-id` |
| Đóng gói, tải, CI | S1-11, S1-12, S1-13 | Image không chạy bằng root, có healthcheck, tắt máy an toàn trong container; k6 smoke; test tích hợp trong CI |

Các yêu cầu phi chức năng bắt buộc (đặt hàng đồng thời, callback trùng và sai chữ ký, rate limit, `Cache-Control`, che log, label bị cấm, cổng nội bộ, tắt máy an toàn) có bảng riêng ở mục 3 của file test case.

### 2.2 Các sprint sau (tóm tắt)

| Sprint | QA kiểm gì | Cách kiểm |
|---|---|---|
| 2 Metrics, dashboard | Mọi target `up == 1`; dashboard tự nạp; số liệu hợp lý khi chạy k6 baseline; cardinality; `sample_limit` | `promtool check config`; xoá volume Grafana rồi khởi động lại, đếm dashboard; đếm series theo metric; cho một target vượt `sample_limit` và kiểm chỉ target đó bị bỏ |
| 3 Logging | Tìm hành trình một đơn theo `request_id` dưới 1 phút; che dữ liệu ở 2 lớp; số stream không tăng theo traffic | Bấm giờ một câu LogQL; gửi log có email giả; đếm stream trước và sau k6 |
| 4 Alerting, SLO | Mọi alert critical và alert SLO có unit test; route, grouping, inhibition; Watchdog | `promtool test rules` chặn merge trong `observability.yml`; ca âm: sửa sai ngưỡng thì CI phải đỏ; `amtool check-config`; diễn tập S4-10; tắt Alertmanager để thử Watchdog qua healthchecks.io |
| 5 AWS | Smoke sau mỗi deploy; cache CloudFront; origin chặn truy cập trực tiếp; dựng lại dưới 20 phút | k6 smoke qua CloudFront; lần gọi thứ hai trả `x-cache: Hit from cloudfront`; gọi thẳng origin không có `X-Origin-Verify` phải nhận 403; bấm giờ S5-13 |
| 6 Game day | Giả thuyết "alert Y bắn trong Z phút" của từng game day; bản sửa được đo lại | QA ghi T0–T3, tính MTTD, MTTR; chạy lại game day sau action item; bug tìm được trong game day có test regression |
| 7 Portfolio | Người lạ chạy được app theo README trong 10 phút | Một agent có context sạch làm theo README từ một bản clone mới |

### 2.3 Ngoài phạm vi

- Thanh toán thật, dữ liệu người dùng thật (plan.md mục 1.4).
- Ngưỡng latency chặn release ở local. Máy dùng chung với dự án khác nên số đo latency ở local chỉ để tham khảo; ngưỡng latency có hiệu lực ở staging (Sprint 5) và game day.
- Trình duyệt ngoài Chromium ở Sprint 1 (Firefox, WebKit là P3).
- Accessibility, SEO, giao diện di động.

## 3. Các tầng test và công cụ

### 3.1 Tổng quan

| Tầng | Kiểm gì | Công cụ | Chạy ở đâu | Ai viết | Chặn merge |
|---|---|---|---|---|---|
| Unit | Hàm, module, middleware; không cần mạng hay database | `node --test` của Node.js 26.15.0, `node:assert/strict`, `mock` của `node:test` | Máy dev; CI job `test` | Dev của package | Có (đã có) |
| Integration | api, worker, payment-mock với PostgreSQL và Redis thật | `node --test`; PostgreSQL 18.7, Redis 8.8.6 | Hạ tầng local `flashmart`; CI dùng service container | QA-2, Dev cho phần của mình | Có, từ S1-13 |
| Contract | Request, response khớp OpenAPI trong `docs/specs/` | Redocly CLI 2.94.0; Ajv 8.20.0, ajv-formats 3.0.1, yaml 2.9.1; Schemathesis 4.36.2 | Như integration; Schemathesis chạy tay | QA-2 | Lint spec và kiểm schema: có. Schemathesis: chưa |
| E2E web | Mua hàng bằng trình duyệt thật qua Caddy | Playwright `@playwright/test` 1.66.0, Chromium | Chế độ full ở local | QA-3 | Chưa; chạy trước khi merge `sprint-1` vào `main` |
| Smoke, tải | Hành trình HTTP chính; số liệu tải | k6 `grafana/k6:2.4.0` | Chế độ full ở local; staging từ Sprint 5 | QA-3 | Chưa; smoke là điều kiện release |
| Bảo mật | Secret trong lịch sử Git; chữ ký, JWT, rate limit, cổng nội bộ, che log | gitleaks `ghcr.io/gitleaks/gitleaks:v8.30.1`; test case bảo mật ở các tầng trên (mục 3.7) | CI job `gitleaks`; như các tầng trên | QA-2, QA-3 | gitleaks: có (đã có) |
| Cấu hình observability (Sprint 2+) | Rule, alert, cấu hình Prometheus, Alertmanager | `promtool` trong `prom/prometheus:v3.17.0`, `amtool` trong `prom/alertmanager:v0.35.1` | CI `observability.yml` | Dev, QA | Có (architecture.md mục 10.1) |

### 3.2 Unit test

- Lệnh có sẵn: `npm.cmd test` chạy `node --test "test/**/*.test.ts"` trong từng workspace. Node chạy TypeScript trực tiếp, không cần build.
- Ngày 17/12/2026 trên branch này: `@flashmart/dev-tools` 32/32 pass, `@flashmart/telemetry` 57/57 pass.
- Quy ước:
  - Test hiện thực một test case thì tên bắt đầu bằng mã TC, ví dụ `it('TC-S1-01-02 redacts credentials and personal data', ...)`. Chạy riêng một nhóm: `node --test --test-name-pattern="TC-S1-01-"`.
  - Không gọi mạng ngoài, không đọc `.env`. Logic phụ thuộc thời gian (hết hạn, timeout) dùng `mock.timers` của `node:test` thay cho đồng hồ thật.
  - Script `test` của mỗi workspace chỉ chạy unit test. Test cần database hay Redis đặt trong script riêng `test:integration`, để job `test` của CI (không có database) không bị fail.
  - CI thêm `--test-forbid-only` để `it.only` không lọt vào `main`.
  - Coverage khi cần: `--experimental-test-coverage` (trong Node 26.15.0 cờ này vẫn là experimental, theo `node --help`). Chưa đặt ngưỡng coverage chặn merge.

### 3.3 Integration test với PostgreSQL và Redis thật

- Dùng hạ tầng local đang chạy (project Compose `flashmart`): `postgres:18.7-alpine` ở `127.0.0.1:5432`, `redis:8.8.6-alpine` ở `127.0.0.1:6379`, `axllent/mailpit:v1.35.1` ở `127.0.0.1:1025` (SMTP) và `127.0.0.1:8025` (giao diện, API). Không dựng thêm container database, không dừng container dùng chung.
- Mỗi người chạy test có database riêng tên `flashmart_test_<chủ>` và Redis logical database riêng (mục 5.2). Ngày 17/12/2026 trên máy đã có database `flashmart_test` do người khác tạo, nên ở local không dùng tên này. CI dùng `flashmart_test` vì mỗi lần chạy có container riêng.
- Bộ khung test integration (QA-2 viết ở đợt 2) phải có:
  - Chốt an toàn: từ chối chạy khi tên database không bắt đầu bằng `flashmart_test`, hoặc khi Redis DB index là 0. Không bao giờ `DROP DATABASE flashmart`, không bao giờ `FLUSHALL`.
  - Global setup (`node --test --test-global-setup=<file>`): tạo database nếu chưa có, chạy migration và seed.
  - Đầu mỗi file test: xoá dữ liệu đơn hàng, trả tồn kho về `initial`, `FLUSHDB` trên đúng Redis DB của mình (mục 4.3).
  - Chạy tuần tự giữa các file: `node --test --test-concurrency=1`. Mặc định test runner của Node chạy mỗi file trong một process riêng và chạy song song, nên hai file cùng reset dữ liệu sẽ làm hỏng nhau.
  - Pool kết nối nhỏ, tối đa 5 kết nối mỗi process. PostgreSQL local có `max_connections = 100` (đo ngày 17/12/2026) và đang dùng chung.
  - Chờ kết quả bất đồng bộ (job BullMQ, email) bằng vòng hỏi có giới hạn, ví dụ tối đa 10 giây, mỗi 200 ms. Không dùng `sleep` cố định.
  - Khởi động app trong test trên cổng ngẫu nhiên (`listen(0)`), không chiếm cổng 4000, 4002 của người đang dev.
- CI (S1-13): job có service container `postgres:18.7-alpine` và `redis:8.8.6-alpine`, cùng phiên bản với compose. Image khai báo bằng `image:` trong workflow nên `npm run check:images` kiểm được.

### 3.4 Contract test với OpenAPI

Hợp đồng: `docs/specs/api-openapi.yaml` (api, BA-1) và `docs/specs/payment-mock-openapi.yaml` (payment-mock, BA-2).

| Lớp | Kiểm gì | Công cụ | Khi nào |
|---|---|---|---|
| 1. Spec hợp lệ | Cú pháp, tham chiếu `$ref`, ví dụ trong file OpenAPI | `@redocly/cli` 2.94.0: `npx.cmd @redocly/cli@2.94.0 lint docs/specs/api-openapi.yaml docs/specs/payment-mock-openapi.yaml` (khi thêm vào repo thì ghim làm devDependency) | Job `lint` của CI, mọi PR |
| 2. Provider | Mỗi phản hồi trong test integration khớp operation tương ứng: status code có khai báo, `Content-Type`, body theo schema, header có khai báo (`Cache-Control`, `x-request-id`, `Retry-After` nếu có) | Ajv 8.20.0 và ajv-formats 3.0.1; đọc YAML bằng `yaml` 2.9.1; một helper chung kiểu `expectContract(operationId, response)` | Job integration |
| 3. Consumer | Request api gửi tới payment-mock (`POST /sessions`) và callback payment-mock gửi tới api khớp spec của bên nhận | Như lớp 2, với stub server ghi lại request | Job integration |
| 4. Sinh request tự động | Input biên, sai kiểu, quá dài; bắt 5xx và phản hồi lệch schema | Schemathesis 4.36.2, image `schemathesis/schemathesis:4.36.2` | Chạy tay hoặc theo lịch; chưa chặn merge |

Ghi chú:
- Lệnh `npx.cmd @redocly/cli@2.94.0 --version` đã chạy được trên máy này ngày 17/12/2026. Redocly CLI mặc định gửi dữ liệu sử dụng ẩn danh; đặt `REDOCLY_TELEMETRY=off` ở local và trong CI ([Redocly CLI usage data](https://github.com/Redocly/redocly-cli/blob/main/docs/@v2/usage-data.md)).
- Nếu đặc tả dùng OpenAPI 3.1 thì schema là JSON Schema 2020-12, dùng bản `ajv/dist/2020` của Ajv. Phiên bản OpenAPI chờ BA chốt (Q-01 trong file test case). QA-2 kiểm lại Schemathesis 4.36.2 hỗ trợ đúng phiên bản đó trước khi dùng.
- Callback do api định nghĩa (provider) và payment-mock gọi (consumer). Schema callback nên khai báo ở một file, file kia tham chiếu tới, để hai bên không lệch nhau.
- Phía ký (payment-mock) và phía kiểm (api) dùng chung một test vector ghi trong đặc tả: body mẫu, secret mẫu, chữ ký mong đợi tính độc lập bằng công cụ ngoài (ví dụ `openssl dgst -sha256 -hmac`). Nếu cả hai phía chỉ gọi chung một hàm thì lỗi trong hàm đó không test nào bắt được.
- Schemathesis gửi request thật, tạo và sửa dữ liệu ([README của Schemathesis](https://github.com/schemathesis/schemathesis) khuyên chỉ chạy trên môi trường dev hoặc staging). Chỉ trỏ vào database test, reset sau khi chạy. Từ container gọi app trên Windows qua `host.docker.internal` ([hướng dẫn Docker của Schemathesis](https://schemathesis.readthedocs.io/en/stable/guides/docker/)).
- Không dùng Pact (consumer-driven contract có broker): hai phía cùng nằm trong một repo, kiểm theo schema là đủ.

### 3.5 E2E cho web: Playwright

Chọn `@playwright/test` 1.66.0, trình duyệt Chromium.

| Phương án | Ưu điểm | Nhược điểm | Kết luận |
|---|---|---|---|
| Playwright | Chromium, Firefox, WebKit; tự chờ phần tử; trace viewer; nghe được mọi request của trang (cần cho TC-S1-10-01: một origin, không có preflight CORS); fixture `request` để kiểm header; image Docker ghim theo đúng phiên bản; hỗ trợ Node 22/24/26 và Windows 11 ([system requirements](https://playwright.dev/docs/intro)) | Thêm một test runner bên cạnh `node --test`; tải trình duyệt vài trăm MB | Chọn |
| Cypress | Debug trực quan | Hỗ trợ WebKit vẫn là experimental; chạy song song và lưu kết quả cần Cypress Cloud | Không chọn |
| WebdriverIO, Selenium | Chuẩn WebDriver, phổ biến lâu năm | Cài và cấu hình driver nhiều hơn; không có trace tích hợp | Không chọn |
| Puppeteer | Nhẹ | Không có test runner, assertion, trace | Không chọn |

Lưu ý khi chạy trên Windows:
1. Cài: `npm.cmd install --save-dev --save-exact @playwright/test@1.66.0`, rồi `npx.cmd playwright install chromium`. Trình duyệt được tải vào `%USERPROFILE%\AppData\Local\ms-playwright` ([Playwright browsers](https://playwright.dev/docs/browsers)). Cờ `--with-deps` chỉ cần trên Linux.
2. Gọi `npx.cmd`, không gọi `npx`: execution policy của PowerShell chặn `npx.ps1`.
3. `baseURL` lấy từ biến `BASE_URL`, dùng `127.0.0.1` và cổng Caddy đã chốt (mục 5.3). Không hardcode `localhost:8080`: trên máy này cổng đó thuộc `splitly-gateway-1`.
4. Test header cache của web phải chạy trên bản build production (`next build` rồi `next start`, hoặc chế độ full). Next.js hướng dẫn kiểm hành vi ISR theo cách này ([Next.js ISR](https://nextjs.org/docs/app/guides/incremental-static-regeneration)); ở `next dev` trang không được cache như production.
5. Mặc định chạy headless; debug bằng `--headed` hoặc `--ui`, xem lại bằng `npx.cmd playwright show-trace`. Cấu hình `trace: 'on-first-retry'`; `retries: 1` chỉ bật trong CI. Test chỉ pass ở lần thử lại bị coi là chập chờn và phải có issue.
6. Lần chạy đầu trên Windows chậm (giải nén trình duyệt, antivirus quét). Đặt timeout mỗi test từ 30 giây; không dùng `page.waitForTimeout`, dùng assertion tự chờ (`expect(locator).toHaveText(...)`).
7. Trên Linux CI dùng image `mcr.microsoft.com/playwright:v1.66.0-noble`, cùng phiên bản với package npm.
8. Không commit `test-results/`, `playwright-report/` (QA-3 thêm vào `.gitignore` khi thêm Playwright).
9. Selector: ưu tiên `getByRole`, `getByLabel`. Phần tử không có nhãn rõ thì DEV-5 thêm `data-testid`.

### 3.6 Smoke và tải: k6

- Image `grafana/k6:2.4.0` (versions.md; Docker Hub ngày 12/11/2026, có amd64 và arm64). Không cài k6 lên Windows.
- Đề xuất thêm service `k6` vào `deploy/compose/tools.yaml` (giống `gitleaks`, `actionlint`), mount `loadtest/` chỉ đọc. Như vậy `npm run check:images` kiểm được phiên bản và lệnh giống nhau ở local và CI. Một lệnh `docker run` viết trong script npm hay PowerShell sẽ không được bộ kiểm pin quét (bộ kiểm chỉ đọc file YAML và Dockerfile).
- Kịch bản theo architecture.md mục 11:
  - `smoke`: 1 VU trong 1 phút. Ngưỡng `http_req_failed: ['rate==0']` và `checks: ['rate==1']`. Không có ngưỡng `checks` thì check fail mà k6 vẫn thoát 0; khi ngưỡng bị vượt, k6 thoát mã 99 ([Grafana: handle the k6 exit code](https://grafana.com/docs/learning-paths/automate-k6-cicd/handle-exit-code/)).
  - `baseline`: p95 xem hàng dưới 250 ms, lỗi dưới 1%. Ở local chỉ để tham khảo.
  - `flash-sale`: không có ngưỡng. Sau khi chạy phải kiểm bất biến tồn kho trong database (TC-S1-12-04).
- Mỗi VU một `customer_ref` riêng (`k6-<runId>-<vu>`), không chứa email hay số điện thoại.
- Từ container gọi app trên Windows qua `http://host.docker.internal:<cổng Caddy>`. Trên Linux CI thêm `--add-host=host.docker.internal:host-gateway` (hoặc `extra_hosts` trong compose).
- Từ Sprint 2, kết quả k6 đẩy vào Prometheus (architecture.md mục 11).

### 3.7 Kiểm tra bảo mật

| Kiểm tra | Cách | Test case |
|---|---|---|
| Secret trong lịch sử Git | gitleaks v8.30.1 quét toàn bộ lịch sử (`npm run secrets:scan`, CI job `gitleaks`) | Có sẵn |
| Callback giả | Sai chữ ký, thiếu chữ ký, body bị sửa sau khi ký đều bị 401 | TC-S1-05-03, TC-S1-05-04 |
| Xác thực admin | JWT hết hạn, sai chữ ký, `alg: none`, thiếu token đều bị 401; giới hạn số lần đăng nhập sai | TC-S1-08-01, TC-S1-08-02, TC-S1-08-09 |
| Lạm dụng đặt hàng | Rate limit theo `customer_ref` và theo IP; `X-Forwarded-For` giả không vượt được giới hạn | TC-S1-08-06, TC-S1-08-07 |
| Cổng quản trị | Health, metrics, chaos không gọi được qua Caddy hay cổng app; chaos cần token và luôn tắt ở production; API quản trị của Caddy không ra ngoài container | TC-S1-10-05, TC-S1-10-06, TC-S1-01-10 |
| Dữ liệu nhạy cảm trong log | Mật khẩu, token, chữ ký, email, số điện thoại không xuất hiện; không ghi body request | TC-S1-01-02, TC-S1-01-14 |
| Cache nhầm | Route riêng tư `private, no-store`; trang public không đặt cookie; 5xx `no-store` | TC-S1-10-04 |
| Image | Không chạy bằng root; không có `.env` hay secret trong layer; cổng chỉ bind `127.0.0.1` | TC-S1-11-02, TC-S1-11-04, TC-S1-11-07 |
| Input | Chuỗi kiểu SQL injection, chuỗi rất dài, `x-request-id` chứa ký tự lạ | TC-S1-04-06, TC-S1-01-03 |

Đề xuất, chờ TL quyết định (không bắt buộc ở Sprint 1): một job không chặn merge chạy `npm audit --omit=dev --audit-level=high`.

### 3.8 Phiên bản và nguồn

Kiểm tra ngày 17/12/2026. Các công cụ mới (Playwright, Ajv, Redocly CLI, Schemathesis) chưa có trong repo. Người thêm vào ghim đúng phiên bản dưới đây (hoặc bản mới hơn đã kiểm lại) và ghi vào `docs/versions.md` trong cùng PR (team.md mục 2, quy tắc 6).

| Công cụ | Phiên bản | Ngày phát hành | Nguồn kiểm chứng |
|---|---|---|---|
| Test runner `node:test` | Node.js 26.15.0 | | `.nvmrc`; `node --version` trên máy; cờ đọc từ `node --help`; [tài liệu test runner](https://nodejs.org/api/test.html) |
| PostgreSQL | `postgres:18.7-alpine` | | versions.md, `deploy/compose/compose.yaml` |
| Redis | `redis:8.8.6-alpine` | | versions.md, `deploy/compose/compose.yaml` |
| Mailpit | `axllent/mailpit:v1.35.1` | | versions.md. API `GET /api/v1/search`, `DELETE /api/v1/search`, `DELETE /api/v1/messages` đọc từ `/api/v1/openapi.json` của chính container ([Mailpit API](https://mailpit.axllent.org/docs/api-v1/)) |
| `@redocly/cli` | 2.94.0 | 16/12/2026 | `npm.cmd view @redocly/cli version time engines` (cần Node ≥ 22.13) |
| `ajv` | 8.20.0 | 24/04/2026 | `npm.cmd view ajv version time` |
| `ajv-formats` | 3.0.1 | 30/03/2024 | `npm.cmd view ajv-formats version time` |
| `yaml` | 2.9.1 | 11/09/2026 | `npm.cmd view yaml version time` |
| Schemathesis | `schemathesis/schemathesis:4.36.2` | 16/12/2026 | Docker Hub (amd64, arm64); PyPI 4.36.2. Bản ra một ngày trước ngày kiểm; nếu gặp lỗi thì lùi về `4.36.1` (cũng có trên Docker Hub) |
| `@playwright/test` | 1.66.0 | 10/12/2026 | `npm.cmd view @playwright/test version time engines`; [system requirements](https://playwright.dev/docs/intro) |
| Image Playwright | `mcr.microsoft.com/playwright:v1.66.0-noble` | | Danh sách tag `https://mcr.microsoft.com/v2/playwright/tags/list` (có biến thể `-amd64`, `-arm64`) |
| k6 | `grafana/k6:2.4.0` | 12/11/2026 | versions.md; Docker Hub (amd64, arm64) |
| gitleaks | `ghcr.io/gitleaks/gitleaks:v8.30.1` | | versions.md, `deploy/compose/tools.yaml` |
| promtool, amtool | `prom/prometheus:v3.17.0`, `prom/alertmanager:v0.35.1` | | versions.md |

## 4. Dữ liệu test

### 4.1 Seed chung (S1-02)

| Dữ liệu | Giá trị | Dùng cho |
|---|---|---|
| Sản phẩm | 50 sản phẩm, SKU cố định để test tra theo `sku` thay vì theo UUID | Xem hàng, cache, k6 baseline |
| Sản phẩm flash sale | 1 sản phẩm, `inventory.initial = available = 100`, có một dòng `flash_sales` còn hiệu lực lúc chạy test | TC-S1-04-01 (đặt đồng thời), k6 `flash-sale` |
| Tồn kho sản phẩm thường | Đủ lớn cho k6 baseline chạy nhiều giờ | k6 baseline |
| Admin | Một tài khoản; `ADMIN_PASSWORD_HASH` trong `.env` là hash, mật khẩu rõ chỉ nằm ở `.env` của người chạy test | Admin, audit |

Điểm chờ chốt (Q-02 trong file test case): 50 sản phẩm đã gồm sản phẩm flash sale chưa; cửa sổ thời gian của flash sale tính theo lúc seed hay cố định; tồn kho sản phẩm thường. Về tồn kho: k6 baseline có 15% request đặt hàng trên khoảng 5 request/giây, tức khoảng 0,75 đơn/giây, hay 2.700 đơn/giờ; đơn không thanh toán chỉ trả tồn kho sau 15 phút.

### 4.2 Dữ liệu sinh trong test

- `customer_ref` giả, duy nhất theo lượt chạy: `qa-<runId>-<n>` cho integration và E2E, `k6-<runId>-<vu>` cho k6. Chỉ dùng ký tự ASCII, không có `@`, không phải dãy số giống số điện thoại, để không bị coi là dữ liệu cá nhân và không bị Alloy che (S3-04). `runId` là thời điểm dạng `yyyyMMddHHmmss` hoặc 8 ký tự ngẫu nhiên.
- Email giả cho test che log: `qa+<runId>@example.com` (CONTRIBUTING.md mục 7). Số điện thoại giả là dãy số do test tự sinh, không phải số của ai.
- Secret của test (`PAYMENT_HMAC_SECRET`, `JWT_SECRET`, `CHAOS_TOKEN` dài ít nhất 16 ký tự): ở local đọc từ `.env` của worktree (copy từ `C:\Devops\Devop4\.env`); trong CI sinh ngẫu nhiên mỗi lần chạy. Không in ra log, không commit.
- Dữ liệu biên cho test validation: UUID sai định dạng; số lượng 0, âm, thập phân, rất lớn; chuỗi 10 KB; Unicode; chuỗi kiểu `' OR 1=1 --`.

### 4.3 Reset dữ liệu

- Đầu mỗi file test integration: xoá `payments`, `order_items`, `orders`; đặt `inventory.available = initial`; `FLUSHDB` trên Redis DB của mình; xoá email của lượt chạy trong Mailpit bằng `DELETE /api/v1/search?query=<điều kiện của lượt chạy>`.
- Không gọi `DELETE /api/v1/messages` mà không kèm ID: theo API của Mailpit, lệnh đó xoá mọi email, kể cả email của người khác.
- Trước mỗi lần chạy k6 `flash-sale`: trả tồn kho sản phẩm flash sale về 100.
- Đề xuất DEV-2 cung cấp lệnh reset cho database test (có chốt tên `flashmart_test*`), để QA không phải tự viết SQL reset.

## 5. Môi trường test

### 5.1 Các môi trường

| Môi trường | Thành phần | Test chạy ở đây | Lưu ý |
|---|---|---|---|
| local dev | PostgreSQL, Redis, Mailpit, Caddy trong Docker; web, api, worker, payment-mock chạy trên Windows (`npm run dev`) | Unit, integration, contract | Caddy gọi app qua `host.docker.internal`. `next dev` không cache như production. Không gửi được SIGTERM thật trên Windows (mục 11) |
| local full | Mọi thứ trong Docker (`docker compose --profile app up --build`) | E2E, k6, header cache qua Caddy, cổng nội bộ, tắt máy an toàn | Chỉ bật một trong hai chế độ dev hoặc full một lúc: hai chế độ trùng cổng 3000, 4000, 4002 và cùng database `flashmart`. Không chạy `docker compose down`: lệnh này xoá cả container PostgreSQL, Redis, Mailpit dùng chung. Dừng từng service bằng `docker compose stop <service>` |
| CI | GitHub Actions `ubuntu-24.04`, service container PostgreSQL và Redis | Lint, typecheck, unit, integration, contract, gitleaks | Hạ tầng riêng cho mỗi lần chạy |
| staging (Sprint 5) | EC2 sau CloudFront | k6 smoke sau deploy, cache CDN, chặn truy cập thẳng origin, synthetic check (S4-11) | Chỉ dữ liệu giả; không chạy Schemathesis trong lúc diễn tập |

### 5.2 Chia tài nguyên dùng chung ở local (đề xuất)

| Tài nguyên | Quy ước |
|---|---|
| PostgreSQL | App ở chế độ dev và full dùng `flashmart`. Mỗi người chạy test dùng `flashmart_test_<chủ>`, ví dụ `flashmart_test_qa2`, `flashmart_test_qa3`, `flashmart_test_dev2`, `flashmart_test_dev3`, `flashmart_test_dev4`. Tạo bằng `CREATE DATABASE`; không xoá database của người khác |
| Redis | Có 16 logical database (`CONFIG GET databases`). DB 0 cho app ở chế độ dev và full. Test: QA-2 dùng 1, QA-3 dùng 2, DEV-2 dùng 3, DEV-3 dùng 4, DEV-4 dùng 5. Ghi vào `REDIS_URL` trong `.env` của worktree, ví dụ `redis://127.0.0.1:6379/1`. Redis giới hạn 192 MB với `noeviction`: khi đầy, mọi người cùng nhận lỗi ghi |
| BullMQ | Worker và job của test phải nằm trên Redis DB của test. Nếu test dùng DB 0, worker của người khác có thể nhận job của test và ngược lại |
| Mailpit | Một hộp thư chung. Tìm email bằng `GET /api/v1/search?query=<điều kiện>` theo người nhận của lượt chạy |
| Cổng app | 3000, 4000, 4002, 9401–9404 chỉ một tiến trình dùng mỗi cổng. App khởi động trong test dùng cổng ngẫu nhiên |

### 5.3 Cổng gateway và `BASE_URL`

Kiểm tra ngày 17/12/2026 bằng `docker ps` và `Get-NetTCPConnection -State Listen`:
- `splitly-gateway-1` bind `0.0.0.0:8080` và `[::]:8080`; `wslrelay` giữ `127.0.0.1:8080`. Caddy của FlashMart không bind được 8080, và `http://localhost:8080` trả về app Splitly.
- `splitly-control-plane` (kind) bind `127.0.0.1:80` và `127.0.0.1:443`.
- Các cổng khác của architecture.md mục 3.4 (3000, 3001, 3100, 4000, 4002, 9090, 9093, 9401–9405, 9180...) đang trống.

Quy tắc:
1. Mọi test gọi qua gateway đọc `BASE_URL` (ví dụ `http://127.0.0.1:8081`), không hardcode cổng. Cổng thật do TL và DEV-5 chốt ở S1-10. Đề xuất biến `FLASHMART_HTTP_PORT` trong compose, mặc định 8080 cho máy không bị xung đột.
2. Dùng `127.0.0.1`, không dùng `localhost`: trên Windows `localhost` có thể phân giải ra `::1`, nơi Splitly cũng đang nghe.
3. Trước khi chạy, bộ test kiểm "đúng app": `GET {BASE_URL}/api/public/products` phải trả JSON đúng schema của FlashMart và có header `x-request-id`. Sai thì dừng ngay với thông báo rõ ràng, tránh kết quả pass hoặc fail giả vì gọi nhầm Splitly.
4. Không dừng, không xoá container `splitly-*` (team.md mục 2, quy tắc 3).

## 6. Tiêu chí bắt đầu và kết thúc test

### 6.1 Sprint 1

Bắt đầu, theo từng loại test (các đợt ở team.md mục 3):

| Loại test | Bắt đầu khi |
|---|---|
| Unit | Cùng lúc với code; Dev viết |
| Integration, contract của một task | Branch của task đã merge vào `sprint-1` và lint, typecheck, unit test pass; S1-02 (migrate, seed) đã merge; với case "Cần đặc tả", đặc tả BA của task đã merge; PostgreSQL, Redis, Mailpit `healthy` (`npm.cmd run infra:ps`); database test riêng đã tạo |
| E2E, k6 | S1-09, S1-10, S1-11 đã merge; chế độ full chạy được; cổng Caddy đã chốt và bước kiểm "đúng app" pass |

Kết thúc Sprint 1, điều kiện để TL mở PR `sprint-1` → `main`:
1. Mọi AC của plan (S1-01 → S1-14) và mọi `AC-S1-*` trong đặc tả có ít nhất một test case đã chạy, kết quả ghi trong bảng truy vết.
2. Mọi test case P1 pass. Test case P2 không pass phải có issue và được TL đồng ý hoãn.
3. Không còn bug severity S1 hoặc S2 đang mở. Bug S3, S4 có issue trong backlog.
4. CI xanh trên `sprint-1`: `lint`, `typecheck`, `test`, `gitleaks` và job integration (S1-13).
5. k6 smoke pass ở local (exit 0), và ca âm của smoke fail đúng cách (TC-S1-12-02).
6. TC-S1-04-01 (200 đơn đồng thời) pass 3 lần liên tiếp; ca âm `CHAOS_OVERSELL` bị phát hiện (TC-S1-04-02).
7. E2E mua hàng (TC-S1-09-01) pass 3 lần liên tiếp trên Chromium, không cần retry.
8. Có báo cáo test Sprint 1 (đề xuất `docs/qa/test-report-sprint-1.md`, QA-3 viết ở đợt 3): số case đã chạy, pass, fail, bị chặn; bug còn mở; rủi ro còn lại.

### 6.2 Sprint 2–7 (tóm tắt)

| Sprint | Bắt đầu khi | Kết thúc khi |
|---|---|---|
| 2 | Sprint 1 đạt tiêu chí kết thúc; chế độ full và k6 baseline chạy được | Mọi target `up == 1`; `promtool check config` pass; xoá volume Grafana rồi khởi động lại vẫn đủ dashboard; có báo cáo cardinality (tổng series, 5 metric nhiều series nhất); target vượt `sample_limit` chỉ làm hỏng chính nó |
| 3 | Loki, Alloy chạy; log mọi service là JSON | Tìm được hành trình đơn theo `request_id` dưới 1 phút; email giả bị che ở cả hai lớp; số stream không tăng sau k6; TC-S1-14-05 chạy bằng LogQL thật |
| 4 | Rule, alert nằm trong Git; kênh Telegram đã có (S0-10) | `promtool test rules` có test cho mọi alert critical và alert SLO, chặn merge; ca âm làm CI đỏ; Watchdog đã thử; diễn tập S4-10 chỉ nhận alert gốc; mọi `runbook_url` mở được |
| 5 | `terraform apply` chạy được; image có trên GHCR | k6 smoke qua CloudFront pass sau deploy; lần gọi thứ hai trả `x-cache: Hit from cloudfront`; gọi thẳng origin thiếu header bí mật nhận 403; không SG nào mở cổng 22; dựng lại dưới 20 phút, ghi thời gian thật |
| 6 | Sprint 4 và 5 đạt; baseline ổn định trước mỗi game day | Mỗi game day có giả thuyết đã kiểm, MTTD, MTTR, timeline; action item có test regression; game day chạy lại sau bản sửa có số liệu trước và sau |
| 7 | Các sprint trước đạt | Một agent có context sạch chạy được app theo README trong 10 phút |

## 7. Quản lý bug

### 7.1 Vòng đời

```
New ──triage──> Triaged ──> In progress ──> In review ──merge vào sprint-N──> Ready for QA ──re-test pass──> Verified ──> Closed
                   │                                                               │
                   ├──> Needs info  (thiếu bước tái hiện; bổ sung xong quay lại New)
                   ├──> Rejected    (không phải bug hoặc đúng thiết kế, ví dụ lỗi do công tắc chaos đang bật)
                   ├──> Duplicate   (đóng, link tới issue gốc)
                   └──> Deferred    (P3, để backlog)

Re-test fail ở Ready for QA, hoặc bug xuất hiện lại sau Closed ──> Reopened ──> In progress
```

| Trạng thái | Ai chuyển | Điều kiện | Cột trên board GitHub |
|---|---|---|---|
| New | Người phát hiện | Issue theo [bug-template.md](bug-template.md), có bước tái hiện | Backlog |
| Triaged | QA-1 hoặc TL | Đã tái hiện; QA gán severity, TL hoặc PO chốt priority | Backlog, hoặc Ready nếu P1 |
| In progress | Dev | | In progress |
| In review | Dev | PR có test tái hiện bug: fail trước bản sửa, pass sau bản sửa | In review |
| Ready for QA | TL | PR đã merge vào `sprint-N` | In review |
| Verified | QA | Chạy lại bước tái hiện và test regression trên commit đã merge; ghi hash commit vào issue | Done |
| Closed | QA hoặc TL | Đã Verified, hoặc Rejected, Duplicate có lý do | Done |
| Reopened | QA | Re-test fail hoặc bug quay lại | In progress |

- Board có 5 cột (Backlog, Ready, In progress, In review, Done; `.github/backlog.json`). Các trạng thái chi tiết hơn ghi bằng comment trên issue.
- Từ khoá `Closes #N` chỉ tự đóng issue khi PR merge vào nhánh mặc định (`main`). Bug sửa trên `sprint-N` được QA verify rồi đóng tay, hoặc để PR `sprint-N` → `main` đóng.

### 7.2 Severity: mức ảnh hưởng (QA đề xuất)

Viết đầy đủ "severity S1" hoặc dùng label `severity:s1` để không nhầm với mã task (`S1-04`) hay mức sự cố SEV1–SEV3 của incident policy (S4-12).

| Severity | Định nghĩa | Ví dụ trong FlashMart |
|---|---|---|
| S1 Critical | Sai hoặc mất dữ liệu tiền, hàng; lỗ hổng bảo mật; luồng mua hàng hỏng hoàn toàn; service không khởi động; không có cách vòng | Bán vượt tồn kho, tồn kho âm; một thanh toán xử lý hai lần; callback sai chữ ký được chấp nhận; health hoặc chaos gọi được qua gateway; secret hoặc dữ liệu cá nhân trong log; trang riêng tư bị cache `public` |
| S2 Major | Chức năng chính sai hoặc hỏng một phần, có cách vòng; hoặc tín hiệu mà alert, SLO dựa vào bị sai | Đơn không tự huỷ sau 15 phút; rate limit không chặn; 5xx thiếu `no-store`; tắt máy làm rơi request; `flashmart_payment_callbacks_total` không tăng; metric có label bị cấm |
| S3 Minor | Chức năng phụ sai, không ảnh hưởng tiền, dữ liệu hay tín hiệu cảnh báo | Thông báo lỗi khó hiểu; thiếu trường log không bắt buộc; giao diện lệch nhưng vẫn mua được |
| S4 Trivial | Lỗi hình thức | Chính tả, căn lề, tài liệu sai nhỏ |

Lỗi do công tắc chaos hoặc image game day (`...-oversell`, `...-cardinality`) cố ý gây ra không phải bug. Ngược lại, công tắc chaos bật được khi `APP_ENV=production`, hoặc image lỗi lọt vào `main`, là severity S1.

### 7.3 Priority: mức gấp (TL hoặc PO chốt khi triage)

| Priority | Ý nghĩa | Label | Hạn xử lý |
|---|---|---|---|
| P1 | Sửa ngay; chặn merge `sprint-N` → `main` hoặc chặn test khác | `prio:p1` (đã có) | Trong đợt đang chạy |
| P2 | Sửa trong sprint hiện tại | `prio:p2` (đã có) | Trước khi đóng sprint |
| P3 | Đưa vào backlog, sửa khi có thời gian | `prio:p3` (chưa có; đề xuất thêm vào `.github/backlog.json`) | Không cam kết |

Priority của test case dùng cùng thang: P1 chạy trong mọi lần regression và chặn release; P2 chạy trong regression cuối sprint; P3 chạy khi có thời gian.

### 7.4 Priority mặc định theo severity

| Severity | Priority mặc định |
|---|---|
| S1 | P1. Không có ngoại lệ với code sẽ vào `main` |
| S2 | P1 nếu nằm trên luồng mua hàng hoặc làm sai một alert critical; còn lại P2 |
| S3 | P2 hoặc P3 |
| S4 | P3 |

Lệch khỏi bảng này thì ghi lý do trong issue.

## 8. Truy vết AC ↔ test case

- Nguồn yêu cầu: AC của plan (cột "Acceptance criteria", plan.md mục 5) và AC của đặc tả BA (`AC-S1-<task>-<nn>` trong `docs/specs/`).
- Mã test case: `TC-S1-<task>-<nn>`. Không dùng lại mã đã xoá.
- Bảng truy vết nằm trong [test-cases-sprint-1.md](test-cases-sprint-1.md): mục 2 nối AC của plan với test case; bảng của từng task có cột "AC liên quan" để điền mã `AC-S1-...` khi đặc tả được merge. Quan hệ là nhiều-nhiều.
- Code test mang mã TC trong tên:
  - `node:test`: `it('TC-S1-04-01 200 concurrent orders never make stock negative', ...)`; chạy theo nhóm bằng `--test-name-pattern="TC-S1-04-"`.
  - Playwright: `test('TC-S1-09-01 ...')`; chạy bằng `npx.cmd playwright test -g "TC-S1-09-"`.
  - k6: tag `tc` trên request hoặc scenario, ví dụ `tags: { tc: 'TC-S1-12-01' }`.
- Kiểm nhanh độ phủ: `git grep -n "TC-S1-"` trên thư mục test và `loadtest/`, so với danh sách TC. TC ghi là đã tự động hoá mà không có trong code là thiếu.
- PR ghi các mã TC đã chạy ở mục "Cách kiểm thử". Bug ghi AC liên quan và TC phát hiện ra nó.
- Đề xuất, chờ TL: một script trong `packages/dev-tools` (cùng kiểu `plan-tasks.ts` đang đọc plan.md) đọc `docs/specs/*.md` và file test case, báo AC chưa có TC và TC trỏ tới AC không tồn tại. Nên làm khi số AC đủ lớn để kiểm tay tốn công.

## 9. Test chặn merge trong CI

Branch protection của `main` lấy danh sách check bắt buộc từ tên job trong `.github/workflows/ci.yml`, với `strict: true` (`packages/dev-tools/src/github-bootstrap.ts`, `github.ts`).

| Check | Hiện có | Nội dung | Chặn merge |
|---|---|---|---|
| `lint` | Có | ESLint, Prettier, `check:images`, actionlint | Có |
| `typecheck` | Có | `tsc --noEmit` mọi workspace | Có |
| `test` | Có | Unit test `node --test` mọi workspace | Có |
| `gitleaks` | Có | Quét secret toàn bộ lịch sử Git | Có |
| `integration` (đề xuất cho S1-13) | Chưa | Migrate, seed, integration và contract test với service container PostgreSQL, Redis. Gồm các case P1 phi chức năng: đặt hàng đồng thời, callback trùng, chữ ký, rate limit, header cache ở api | Có. Job mới chỉ thành check bắt buộc sau khi chạy lại bước protection của `npm run github:bootstrap` |
| Lint OpenAPI (đề xuất, thêm vào job `lint`) | Chưa | `redocly lint` cho hai file OpenAPI | Có |
| `observability.yml` (Sprint 2, 4) | Chưa | `promtool check config`, `promtool check rules`, `promtool test rules`, `amtool check-config`... (architecture.md mục 10.1) | Có |
| E2E Playwright, k6 smoke, Schemathesis | Chưa | Cần cả stack (S1-11) và chạy lâu hơn | Chưa. Chạy ở local trước khi merge `sprint-1` vào `main`; đưa vào CI khi đã ổn định (đề xuất: 10 lần chạy liên tiếp không chập chờn) |

Quy ước cho test trong CI: `--test-forbid-only`; mỗi test có timeout (`--test-timeout`); job có `timeout-minutes`; reporter `junit` ghi ra file để upload làm artifact khi fail (`--test-reporter=junit --test-reporter-destination=<file>`); secret của test sinh ngẫu nhiên trong job.

## 10. Chiến lược regression

| Mức | Khi nào | Chạy gì | Ai |
|---|---|---|---|
| R1 | Mỗi PR | Các check bắt buộc ở mục 9 | CI |
| R2 | Sau mỗi lần TL merge một đợt vào `sprint-N` | R1 trên `sprint-N`, cộng integration P1 trên hạ tầng local | TL, QA-2 |
| R3 | Trước PR `sprint-N` → `main` | R2, cộng E2E Chromium, k6 smoke, các case manual P1 (đợi hết hạn 15 phút thật, tắt máy an toàn trong container, cổng nội bộ) và các ca âm | QA-3 |
| R4 | Sau mỗi game day có bản sửa (Sprint 6) | R3, cộng chạy lại game day tương ứng | QA, TL |

- Chọn thêm theo vùng thay đổi: sửa `packages/telemetry` hoặc phần schema dùng chung thì chạy toàn bộ integration; sửa Caddyfile thì chạy TC-S1-10-* và E2E; sửa Dockerfile thì chạy TC-S1-11-*.
- Mỗi bug được sửa có test regression: fail trên commit trước bản sửa, pass sau bản sửa. Tên test ghi mã TC và số issue, ví dụ `TC-S1-06-02 (#123) concurrent duplicate callbacks`.
- Ca âm giữ cho bộ test có giá trị: `CHAOS_OVERSELL=true` (hoặc image `...-oversell`) phải làm TC-S1-04-01 fail; smoke phải fail khi api dừng. Ca âm không fail nghĩa là chính test đang hỏng.
- Test chập chờn: mở issue `type:bug` P2 ngay, tạm `skip` kèm số issue tối đa một sprint. Không thêm retry để che đi. `--test-rerun-failures` và `--test-randomize` (in seed ra để tái hiện bằng `--test-random-seed`) chỉ dùng để chẩn đoán.

## 11. Rủi ro khi test

| Rủi ro | Biểu hiện | Cách giảm |
|---|---|---|
| Chập chờn do thời gian | Test phải đợi 15 phút; job BullMQ chạy trễ; `sleep` cố định | Thời gian sống của đơn cấu hình được khi test (chờ chốt tên biến, Q-15); `mock.timers` trong unit test; vòng hỏi có giới hạn; chỉ một case manual P2 đợi 15 phút thật |
| Chập chờn do đồng thời | 200 request không thật sự đồng thời; kết quả khác nhau giữa các lần | Chuẩn bị sẵn 200 request rồi phát cùng lúc; kiểm bất biến (không âm, đã bán không vượt tồn kho ban đầu) thay vì thứ tự; chạy 3 lần liên tiếp; giữ ca âm `CHAOS_OVERSELL` |
| Phụ thuộc thứ tự | File test dùng chung dữ liệu trong khi `node --test` chạy song song nhiều process | `--test-concurrency=1` cho integration; reset ở đầu mỗi file; định kỳ chạy `--test-randomize` |
| Hạ tầng local dùng chung | Agent khác migrate, seed, xoá dữ liệu; hết kết nối PostgreSQL (`max_connections = 100`); Redis đầy 192 MB (`noeviction`); worker khác nhận job của test; xoá nhầm email của người khác | Database và Redis DB riêng (mục 5.2); chốt an toàn theo tên database; pool nhỏ; không `FLUSHALL`; không `DELETE /api/v1/messages` không kèm ID; không `docker compose down` |
| Worktree nằm trong thư mục repo chính | `.worktrees/` chỉ bị Git bỏ qua nhờ `.git/info/exclude`. ESLint và Prettier của repo vẫn quét nó (kiểm ngày 17/12/2026 bằng `ESLint.isPathIgnored` và `prettier --file-info`), nên `npm run lint`, `npm run format:check` chạy ở `C:\Devops\Devop4` có thể fail vì code dở của agent khác. Build Docker với context là gốc repo sẽ gửi cả các worktree, kèm `.env` của từng worktree, vào build context | Chạy lint và test trong đúng worktree; đề xuất TL thêm `.worktrees/` vào `.gitignore`, `globalIgnores` của ESLint và `.dockerignore`; TC-S1-11-04 kiểm `.dockerignore` |
| Xung đột cổng với Splitly | `localhost:8080` trả app Splitly; Caddy không bind được 8080; cổng 80, 443 bị kind giữ | `BASE_URL` cấu hình được, dùng `127.0.0.1`, bước kiểm "đúng app", không đụng container Splitly (mục 5.3) |
| Windows khác Linux | Windows không có tín hiệu POSIX: theo tài liệu Node.js, `SIGTERM` không được hỗ trợ trên Windows và `process.kill(pid, 'SIGTERM')` kết thúc process ngay, handler không chạy ([Node.js signal events](https://nodejs.org/api/process.html#signal-events)). Khác biệt quoting trong PowerShell | Test tắt máy an toàn bằng tín hiệu thật chỉ chạy trong container Linux hoặc CI; unit test gọi thẳng `GracefulShutdown.run()`; lệnh Docker của công cụ test đặt trong `deploy/compose/tools.yaml` |
| Header cache của Next.js khác bảng ở architecture.md mục 6 | `next dev` không cache; với trang ISR, Next.js tự sinh `stale-while-revalidate` bằng `expireTime` trừ `revalidate`, mà `expireTime` mặc định là 1 năm ([Next.js expireTime](https://nextjs.org/docs/app/api-reference/config/next-config-js/expireTime)) | Test header của web trên bản build production; so từng directive; lệch bảng thì ghi bug hoặc đề nghị TL sửa architecture.md |
| Đặc tả BA chưa có | Test case nháp phải sửa nhiều | Đánh dấu "Cần đặc tả"; QA-2 cập nhật ngay khi đặc tả được merge |
| Công tắc chaos bị bỏ quên | Một test bật chaos, test sau fail khó hiểu | Test nào bật chaos thì gọi `DELETE /internal/chaos` trong `after`; đầu mỗi suite kiểm mọi `flashmart_chaos_fault_enabled` bằng 0 |
| Lộ secret qua test | Secret in ra log test hoặc bị dán vào bug | Đọc secret từ biến môi trường; không log giá trị; gitleaks trong CI; mẫu bug nhắc che secret |

## 12. Giả định

1. Sprint 1 chỉ có môi trường local và CI; staging có từ Sprint 5.
2. Test integration gọi thẳng api (không qua Caddy), trừ các case ghi rõ "qua Caddy".
3. Ngưỡng latency của k6 baseline ở local chỉ để tham khảo, không chặn release.
4. Chromium là trình duyệt bắt buộc ở Sprint 1.
5. Unit và integration test của một service nằm trong chính service đó (ví dụ `apps/api/test/unit`, `apps/api/test/integration`), với hai script `test` và `test:integration`. Vị trí của E2E (Playwright) chờ TL chốt; nếu là workspace mới ngoài `apps/*`, `packages/*` thì phải thêm vào `workspaces` của `package.json` gốc. k6 nằm ở `loadtest/` (architecture.md mục 14).
6. Dependency test mới (Playwright, Ajv, Redocly CLI) là devDependency, do QA-2 và QA-3 thêm ở đợt 2 và 3.

## Nguồn

- Node.js: [test runner](https://nodejs.org/api/test.html), [signal events](https://nodejs.org/api/process.html#signal-events).
- Playwright: [system requirements](https://playwright.dev/docs/intro), [browsers](https://playwright.dev/docs/browsers).
- Next.js: [ISR, kiểm hành vi production](https://nextjs.org/docs/app/guides/incremental-static-regeneration), [expireTime](https://nextjs.org/docs/app/api-reference/config/next-config-js/expireTime).
- k6: [handle the k6 exit code](https://grafana.com/docs/learning-paths/automate-k6-cicd/handle-exit-code/), [thresholds](https://grafana.com/docs/k6/latest/using-k6/thresholds/).
- Schemathesis: [README](https://github.com/schemathesis/schemathesis), [Docker](https://schemathesis.readthedocs.io/en/stable/guides/docker/).
- Redocly CLI: [usage data](https://github.com/Redocly/redocly-cli/blob/main/docs/@v2/usage-data.md).
- Mailpit: [API v1](https://mailpit.axllent.org/docs/api-v1/).
- Phiên bản npm, Docker Hub, MCR, PyPI: tra ngày 17/12/2026 bằng `npm.cmd view`, Docker Hub API, `https://mcr.microsoft.com/v2/playwright/tags/list`, `https://pypi.org/pypi/schemathesis/json`.

Nội dung từ các nguồn trên đã được diễn đạt lại.
