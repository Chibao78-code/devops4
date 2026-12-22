# Diễn tập S4-10: tắt PostgreSQL trên local (22/12/2026)

> Người chạy: `dev-alerting`. Mọi giờ là UTC (giờ Việt Nam = UTC + 7).
> Mục tiêu (plan S4-10): khi PostgreSQL tắt, chỉ alert gốc tới kênh thông báo, các alert hệ quả bị inhibition chặn. Thêm: chứng minh route của ServiceDown và Watchdog.

## 1. Môi trường

Binary chính thức trên Windows, không Docker (`docs/versions.md`): Prometheus 3.17.0, Alertmanager 0.35.1, blackbox_exporter 0.30.0, postgres_exporter 0.21.1, redis_exporter 1.100.0, Caddy 2.11.9, k6 2.4.0. Instance hạ tầng `web` (PostgreSQL 55450, Redis 56390, SMTP 56035), database `flashmart` đã migrate và seed.

| Thành phần | Cổng (127.0.0.1) | Cấu hình |
|---|---|---|
| api, payment-mock, worker, web | 4300/9702, 4302/9704, 9703, 3300/9701 | code của branch, secret sinh ngẫu nhiên cho lần chạy |
| Caddy | 8380, metrics 9480 | `deploy/caddy/Caddyfile` |
| Prometheus | 29090 | `observability/prometheus/prometheus.yml` và mọi rule của repo, không sửa; target từ `npm run prometheus:targets -- --mode dev --set ... --label ...` (bỏ grafana, node, cadvisor, loki, alloy); `--web.enable-remote-write-receiver` |
| Alertmanager | 29093 | bản sao `observability/alertmanager/alertmanager.yml` chỉ đổi hai thứ: đường dẫn file secret sang thư mục tạm, và thêm `api_url: http://127.0.0.1:29999` cho Telegram. Route, grouping, inhibition, template giữ nguyên |
| blackbox_exporter | 29115 | `observability/blackbox/blackbox.yml` |
| postgres_exporter, redis_exporter | 29187, 29121 | |
| Receiver giả | 29999 | `packages/dev-tools/src/alert-receiver.ts`: trả lời như Telegram Bot API (`/bot<token>/sendMessage`) và healthchecks.io (`/hc/<uuid>`, `/hc/<uuid>/fail`), ghi mọi request vào JSON lines. Không gọi Telegram hay healthchecks.io thật |

Traffic: k6 `baseline.js` (khoảng 5 request/giây, `WEB_PAGES=false`) từ 04:53:31, và synthetic checkout (`loadtest/synthetic-checkout.js`, có trang web) mỗi **2 phút** bằng một vòng lặp PowerShell làm giống `loadtest/synthetic-runner.sh` (Compose dùng 5 phút; rút ngắn để thấy 2 lần thất bại liên tiếp trong thời gian diễn tập).

Silence `a0703a1f...` cho `CheckoutSuccessRateLow` từ 04:59: baseline cố ý chỉ trả tiền 1 trên 3 đơn nên alert này luôn bắn khi chạy baseline (runbook `CheckoutSuccessRateLow.md`). Không silence alert nào khác.

Trạng thái ổn định trước T0: 15/15 target `up`; 28 nhóm rule, 127 rule, 0 rule lỗi; SLI 5 phút: `browse_availability` 1, `checkout_availability` 1, `browse_latency` 1, `checkout_latency` 1, `payment_confirmation` 0,995; synthetic 4 lần liền thành công (04:53, 04:55, 04:57, 04:59).

## 2. Timeline

| Giờ (UTC) | Sự kiện |
|---|---|
| 05:00:00 | **T0**: `pg_ctl stop -D ...\instances\web\pgdata -m fast` ("server stopped") |
| 05:00:27 | Prometheus: `ProbeFailed` (`/api/public/products` qua Caddy) và `PostgresDown` chuyển pending |
| 05:01:32 | synthetic thất bại ở bước `products` (1 lần liền) |
| **05:01:38** | **Receiver nhận tin Telegram duy nhất của sự cố: FIRING PostgresDown** (MTTD 1 phút 38 giây) |
| 05:02:49 tới 05:03:34 | Prometheus: `JobsFailing`, `BrowseErrorBudgetBurnFast`, `CheckoutErrorBudgetBurnFast`, `SyntheticCheckoutFailing` (2 lần liền lúc 05:03:33) lần lượt firing, đều bị Alertmanager chặn |
| 05:06:49 | Ảnh chụp trạng thái (mục 3) |
| 05:07:05 | **T2**: `infra.ps1 start -Instance web`, PostgreSQL chạy lại |
| 05:07:34 | synthetic thành công lại (0 lần liền) |
| 05:11:38 | Receiver: RESOLVED PostgresDown |
| 05:15:24 | Dừng process worker (phần ServiceDown, mục 5) |
| 05:18:07 | Receiver: FIRING ServiceDown (worker) |

## 3. Chỉ alert gốc tới receiver khi PostgreSQL tắt

Ảnh chụp lúc 05:06:49, PostgreSQL vẫn tắt. Prometheus (`/api/v1/alerts`) có 10 alert, Alertmanager (`/api/v2/alerts`) cho biết alert nào được gửi:

| Alert | Prometheus | Alertmanager | Vì sao |
|---|---|---|---|
| PostgresDown (critical) | firing từ 05:00:28 | **active** | alert gốc |
| Watchdog (none) | firing | active | route riêng tới healthchecks.io |
| ProbeFailed `/api/public/products` (critical, layer=app) | firing | suppressed, `inhibitedBy=1166c88e...` | PostgresDown chặn layer=app cùng env |
| BrowseErrorBudgetBurnFast `browse_availability` (critical) | firing | suppressed, cùng rule | |
| CheckoutErrorBudgetBurnFast `checkout_availability` (critical) | firing | suppressed, cùng rule | |
| SyntheticCheckoutFailing (critical) | firing | suppressed, cùng rule | |
| JobsFailing (warning) | firing | suppressed, cùng rule | job của worker lỗi khi mất database |
| CheckoutSuccessRateLow (warning) | firing | suppressed: inhibited và silenced | |
| BrowseErrorBudgetBurnSlow, CheckoutErrorBudgetBurnSlow | pending (`for: 15m`) | chưa tới | |

`1166c88e63bb7002` là fingerprint của PostgresDown. Burn rate 5 phút lúc đó: `browse_availability` 200, `checkout_availability` 100 (100% lỗi); latency không đổi (0).

Receiver (`received.jsonl`) từ T0 tới lúc PostgreSQL chạy lại: **1 tin Telegram** (PostgresDown) và 7 ping Watchdog tới `/hc/<uuid>`, không request nào khác. Tin nhận được (`chat_id=-1001234567890`, `parse_mode=HTML`, đúng template `flashmart.telegram.message`):

```text
🔥 <b>FIRING</b> <b>PostgresDown</b>
severity <b>critical</b>, env <b>local</b>

• PostgreSQL is down (local)
postgres_exporter on 127.0.0.1:29187 cannot reach PostgreSQL for 1 minute. Orders, payments and admin changes fail; alerts of the application layer are inhibited while this fires.
since 2026-12-22 05:01 UTC
<a href="https://github.com/Chibao78-code/devops4/blob/main/docs/runbooks/PostgresDown.md">Runbook</a> · <a href="http://localhost:3001/d/flashmart-dependencies?var-env=local">Dashboard</a>
```

## 4. Sau khi PostgreSQL chạy lại (phát hiện)

Inhibition chỉ có hiệu lực khi alert gốc còn firing. Khi PostgresDown resolve (khoảng 05:07:20), các alert hệ quả có cửa sổ còn chứa thời gian sự cố vẫn firing thêm vài phút, nên được gửi:

| Giờ | Tin | Hết khi |
|---|---|---|
| 05:08:19 | FIRING JobsFailing (cửa sổ 10 phút) | metric biến mất khi dừng worker lúc 05:15 |
| 05:10:07 | FIRING BrowseErrorBudgetBurnFast | RESOLVED 05:15:07 (cửa sổ 5 phút sạch) |
| 05:10:37 | FIRING CheckoutErrorBudgetBurnFast | RESOLVED 05:15:37 |
| 05:11:38 | RESOLVED PostgresDown (chờ `group_interval` 5 phút) | |
| 05:17:27 | FIRING BrowseErrorBudgetBurnSlow, CheckoutErrorBudgetBurnSlow | khi cửa sổ 30 phút sạch (khoảng 05:37) |

Đây là hành vi đúng của Alertmanager và của burn-rate: 7 phút mất 100% request thật sự đã tiêu budget (mục 6). Nhưng với người trực, đó là 5 tin "dư âm" trong 10 phút sau khi đã sửa xong. Đề xuất cho TL (chưa làm, vì đổi ý nghĩa alert): thêm vào các alert layer=app điều kiện `unless on (env) max_over_time(ALERTS{alertname="PostgresDown", alertstate="firing"}[10m])`, hoặc chấp nhận và ghi vào runbook PostgresDown rằng các tin này sẽ tới rồi tự resolve.

## 5. Route của ServiceDown và Watchdog

**ServiceDown.** Dừng process worker lúc 05:15:24. Ảnh chụp 05:19:54:

| Alert | Prometheus | Alertmanager |
|---|---|---|
| ServiceDown `service=worker`, `instance=127.0.0.1:9703` (critical) | firing | **active** |
| ProbeFailed `http://127.0.0.1:9703/healthz`, `service=worker` (critical, layer=app) | firing | suppressed, `inhibitedBy=8324c8e1...` (ServiceDown của worker: cùng env và service) |

Receiver: FIRING ServiceDown lúc 05:18:07 qua `/bot***/sendMessage` (receiver `telegram`, route `severity="critical"`, `group_wait` 10 giây), không có tin ProbeFailed. Label `service` của probe `/healthz` lấy từ `__probe_service` của file target, nên rule inhibition thứ nhất áp dụng được.

**Watchdog.** 29 ping từ 04:50:05 tới 05:19:19, tất cả tới `/hc/00000000-drill` với `receiver: healthchecks-heartbeat`, không lần nào tới Telegram. Khoảng cách giữa hai ping: lúc đầu 120 giây (`repeat_interval: 1m` rơi vào tick 2 phút); đã sửa thành `repeat_interval: 50s` và nạp lại Alertmanager lúc 04:52, sau đó 60 giây × 24 lần (một lần 74, 63 và 56 giây quanh lần nạp lại). Healthchecks.io (chu kỳ 1 phút, ân hạn 5 phút) chịu được cả hai.

Route của `AlertmanagerNotificationsFailing` (tới `/fail`) và các route khác được kiểm bằng `npm run check:alertmanager-routes` (9 trường hợp, amtool 0.35.1), không diễn tập thật.

## 6. Error budget (S4-09)

`slo:error_budget_remaining:ratio_rate30d` lúc 05:20: `browse_availability` −55,1, `checkout_availability` −28,4, `payment_confirmation` 0,64, hai SLO latency 1. Một sự cố 7 phút trên khoảng 30 phút dữ liệu tiêu hết budget "30 ngày" nhiều lần: đúng giới hạn lab ghi trong `docs/slo.md` mục 6 (mẫu số chỉ là traffic k6). Dashboard SLO đọc đúng các series này; Grafana không chạy trong lần diễn tập (mục 7).

## 7. Không kiểm được trong lần này

- Telegram và healthchecks.io thật (chỉ receiver giả). Acceptance "alert thử tới Telegram đúng định dạng" (S4-05) và "tắt Alertmanager, vài phút sau Telegram báo mất heartbeat" (S4-06) cần tài khoản của product owner: các bước ở `docs/setup/alert-channels.md` mục 6.
- Docker: entrypoint ghi secret của service `alertmanager`, service `blackbox` và `synthetic-checkout` (image `grafana/k6`, `/bin/sh`) chỉ kiểm bằng `docker compose config`.
- Grafana live cho dashboard SLO; Loki và Alloy không chạy (LogPipelineErrors chỉ có unit test với số liệu thật của Loki và Alloy).
- `NodeExporterDown` và rule inhibition thứ ba: chỉ unit test và amtool (node_exporter chỉ có bản Linux).

## 8. Dọn dẹp

Đã dừng đúng các process đã khởi động (api, payment-mock, worker, web, Caddy, 2 exporter, blackbox_exporter, Alertmanager, Prometheus, receiver giả, k6 baseline, vòng synthetic). Không còn cổng nào ở trên lắng nghe. PostgreSQL của instance `web` đang chạy (`infra.ps1 status -Instance web`: pg, redis, smtp, ui `up`).
