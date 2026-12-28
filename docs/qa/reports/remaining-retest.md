# Kiểm lại các bản sửa còn lại (REM-01..06) và BUG-008, BUG-009 (tester)

> Người viết: tester. Branch `qa/sprint-1`, gốc `38a3d73`, đã merge `feat/sprint-7` (`f7c0ca0`, fast-forward; có
> REM-01..06, `b08e285`, `9d95f97`, D83 tới D87). Brief: `remaining-retest.md`, luật chung `audit-common.md`, luật Docker
> `tester-wave-4.md`. Giờ trong báo cáo là UTC (máy ở UTC+7), ngày 28/12/2026 theo UTC.
> Trạng thái: ĐANG LÀM (mục 1 và 2 một phần).

## 0. Môi trường

- Windows 11, PowerShell 5.1, Node.js 26.15.1, Docker Desktop engine 29.10.2. `npm.cmd ci` exit 0 (`added 368 packages,
  and audited 377 packages`).
- Instance portable `tester`: PostgreSQL 55440, Redis 56380 (test dùng db 15), SMTP 56025, Mailpit 58025.
- Docker: chỉ project Compose `flashmart-audit-final`, tạo mới (trước `up` không có container, volume, network hay image
  nào tên `flashmart-audit*`, không tiến trình nào nghe trên các cổng của project; network `app` 10.89.0.0/24 không trùng
  `bridge` 172.17/16, `kind` 172.20/16, `splitly-feat-kubernetes-deploy_default` 172.19/16). `--profile app --profile
  observability`, `PROMETHEUS_MODE=full`, `CHAOS_ENABLED=true`, tracing tới Tempo. Cổng host 127.0.0.1 như lần trước
  (Caddy 8180/9280, api 9502, payment-mock 9504, Prometheus 29090, Loki 29131, Alertmanager 29193, fake webhook 29150...).
- Script và file sinh ra ở `C:\Users\a\.flashmart-dev\audit-final\` (ngoài repo, dùng lại từ lần trước): `prepare.ps1`,
  `dc.ps1`, `override.yaml`, `chaos.ps1`, `q.mjs`, `loki.mjs`; mới cho lần này: `fake-webhook.mjs` (viết lại),
  `fake-selftest.mjs`, `tg.mjs`, `tgfull.mjs`, `am.mjs`, `qr.mjs`, `rem01.mjs`, `rem01-check.mjs`, `rem01-render.ps1`,
  `rem03-inhibit.mjs`, `rem04.mjs`; ghi chép và kết quả thô ở `audit-final\rt\`.
- Khác cấu hình thật, chỉ để chạy dưới tên project khác và không gửi gì ra ngoài: filter Alloy và rule keep cAdvisor đổi
  `flashmart` thành `flashmart-audit-final`; Alertmanager có `global.telegram_api_url: http://fake-webhook:8080/telegram`,
  `HEALTHCHECKS_PING_URL` trỏ `http://fake-webhook:8080/hc/audit-final-check`, `extra_hosts` đặt `api.telegram.org` và
  `hc-ping.com` về 127.0.0.1; synthetic checkout mỗi 60 s.
- Fake Telegram (`fake-webhook.mjs`) làm như Telegram với `parse_mode=HTML`: chỉ nhận thẻ `b`, `strong`, `i`, `em`, `u`,
  `ins`, `s`, `strike`, `del`, `a`, `code`, `pre`, `tg-spoiler`, `blockquote`, mọi thẻ đóng đúng thứ tự, entity `&lt;`,
  `&gt;`, `&amp;`, `&quot;` và entity số, chữ hiển thị 1 tới 4096 ký tự (đếm UTF-16 như Telegram); sai thì trả 400
  `{"ok":false,"error_code":400,"description":"Bad Request: can't parse entities: ..."}` hoặc `message is too long`. Mọi
  request được ghi lại (kể cả 4xx, 5xx và `/hc/...`). `POST /__mode?telegram=500` hoặc `?hc=500` làm endpoint trả 500.
  Tự kiểm trước khi dùng: `fake-selftest.mjs` 16 trường hợp (thẻ hở, sai thứ tự, `span`, `div`, `&` trần, `&nbsp;`, `<`
  trần, 4096 và 4097 ký tự, entity đếm 1 ký tự, tin rỗng), `16 cases, 0 failed`.
- Secret: file env dùng một lần `C:\Users\a\.flashmart-dev\tester-stack.env` dựng từ `.env.example`, giá trị ngẫu nhiên,
  Telegram và healthchecks giả. Không in, không commit, xoá cuối đợt.
- `dc.ps1 up --build -d --wait`: exit 0 sau 122 s; 22 container (21 service + `fake-webhook`), `migrate` Exited (0);
  15:09:16 Prometheus `count(up == 1)` 20/20.
- Tải nền: k6 2.4.0 `loadtest/baseline.js` (`DURATION=130m`) chạy từ 15:10:05, synthetic checkout bật.

## 1. BUG-008 và BUG-009 (bản sửa D48, D51, D52, D59, D60), chạy lại bước tái hiện gốc

### BUG-008: `CheckoutSuccessRateLow` với baseline

Pha 1, chỉ baseline và synthetic, 15:10:05 tới 15:36:21 (26 phút):

- `ALERTS{alertname="CheckoutSuccessRateLow"}` (range query bước 15 s, gồm cả `pending`): không có series nào từ 15:10:05
  tới 15:36:14.
- Fake Telegram: 0 tin có `CheckoutSuccessRateLow` từ 15:10.
- Lúc 15:36: `env:flashmart_orders_paid_per_payment_completed:ratio_rate30m` (đầu vào mới, D59) = 1,0018;
  `env:flashmart_orders_paid_per_created:ratio_rate30m` (đầu vào cũ) = 0,3482, tức biểu thức cũ sẽ bắn như lần báo lỗi
  (0,349); 420 thanh toán hoàn tất trong 30 phút (`status="failed"` 0), trên ngưỡng 20.
- Trong pha này các drill REM-01..05 chạy song song (alert giả, dừng exporter, Loki, Alloy, fake Telegram 500); không
  drill nào đụng đơn hàng hay thanh toán.

Pha 2, sự cố thật: (đang chạy)

## 2. Các bản sửa REM, kiểm trực tiếp trên stack

### REM-01: tin Telegram của nhóm lớn (D84)

Cách kiểm: `rem01.mjs` POST lên `/api/v2/alerts` của Alertmanager 30 alert `RemBigGroup<tag>` (cùng `alertname`,
`env=local`, `severity=warning`, mô tả 600 ký tự có `&<>"'` và `&<>` ngay trước vị trí cắt 400, `runbook_url`,
`dashboard_url`, `generatorURL` 150 ký tự có `&`) và 1 alert thường `RemSingle<tag>`; `startsAt` = now − 5 s, `endsAt` =
now + 6 phút để có cả tin RESOLVED.

| Lần | Template | Tin fake Telegram nhận | Kết quả |
|---|---|---|---|
| `a` 15:11:14 | mới (worktree) | 15:11:44, 200: dòng đầu `🔥 <b>FIRING</b> <b>RemBigGroupa</b>`, dòng 2 `severity warning, env local, 30 firing`, đúng 5 alert (`flashmart-svc-01` tới `-05`), mỗi mô tả hiển thị 401 ký tự (400 + `…`, kết thúc `&<>…`), dòng cuối `+ 25 more in this group, see Alertmanager or Grafana`; 5231 byte, 2646 ký tự hiển thị; 0 cảnh báo; không có "could not be sent" | PASS |
| `a`, RESOLVED 15:18:43 | mới | 200: `✅ RESOLVED`, 5 alert `◦`, `+ 25 more`, 5321 byte, 2736 ký tự | PASS |
| `oldtmpl` 15:12:52 | cũ (`38a3d73`), đặt tạm vào bản sao config, `POST /-/reload` | 15:13:22: `Alertmanager notification could not be sent: message length exceeds Telegram limits.` (153 byte) | lỗi gốc tái hiện được |
| `c` 15:13:46 | mới, đặt lại (SHA256 `FA2E517A0BF0…` = file trong worktree), reload | 15:14:16, 200: giống lần `a` (5231 byte, 2646 ký tự, `+ 25 more`); RESOLVED 15:24:16 200 | PASS |

Nhóm 1 alert: tin `RemSinglea` (15:11:44, 200, 444 byte, 229 ký tự) có header, summary, mô tả, `since ... UTC`, link
Runbook và Dashboard. `rem01-render.ps1` render cùng dữ liệu bằng amtool 0.35.1 (`template render --template.type=html`)
với template cũ (`38a3d73`) và template mới: hai kết quả và text fake Telegram nhận giống hệt nhau (SHA256
`676AA6A76A8AB216…`, 438 ký tự). Nhóm nhỏ trông như trước. **REM-01: PASS.**

### REM-02: kênh báo lỗi không là chính kênh đang hỏng (D86)

| Kiểm | Cách làm | Kết quả |
|---|---|---|
| healthchecks.io hỏng | `POST /__mode?hc=500` lúc 15:14:29 (Watchdog ping mỗi phút nhận 500), trả lại 200 lúc 15:22:05 (7,5 phút) | `AlertmanagerNotificationsFailing{integration="webhook"}` pending ~15:16, firing ~15:21; fake Telegram 15:21:08 FIRING "Alertmanager cannot deliver webhook notifications" (200), RESOLVED 15:27:08 (200). Không request `/hc/.../fail` nào mang alert này trong khoảng 15:14:29 tới 15:28 |
| Telegram hỏng | `POST /__mode?telegram=500` lúc 15:28:06, cộng một alert giả critical `RemTelegramDown` để Alertmanager luôn có tin cần gửi; trả lại 200 lúc 15:36:13 (8 phút) | 128 request Telegram trong khoảng, đều nhận 500, không request nào có chữ `AlertmanagerNotificationsFailing`. `AlertmanagerNotificationsFailing{integration="telegram"}` firing ~15:34; `POST /hc/audit-final-check/fail` lúc 15:34:38, body `receiver=healthchecks-fail`, `status=firing`, `alertname=AlertmanagerNotificationsFailing`, `integration=telegram` |

**REM-02: PASS.**

### REM-03: TargetDown (D85, `b08e285`)

| Kiểm | Cách làm | Kết quả |
|---|---|---|
| Exporter chết | `dc.ps1 stop postgres-exporter` 15:14:33 | `TargetDown{job="postgres", instance="postgres-exporter:9187"}` pending ~15:15, firing 15:20:08 (5,5 phút sau khi dừng); fake Telegram 15:20:38 FIRING "Target postgres-exporter:9187 of job postgres is down" (200). `pg_up` không còn mẫu sau 15:14:33; `ALERTS{alertname="PostgresDown"}` không có series nào từ 15:14:33 tới 15:22:21 |
| App alert không bị chặn | Alert giả `RemAppLayerCheck{layer="app", env="local", service="api"}` lúc 15:20:31, khi TargetDown đang firing | `active`, không `inhibitedBy`; Telegram 15:21:07 FIRING, RESOLVED 15:26:07 |
| Chạy lại | `dc.ps1 start postgres-exporter loki alloy` 15:22:07 | 20/20 target `up`; Telegram 15:25:38 RESOLVED TargetDown (200) |
| Loki và Alloy chết | `dc.ps1 stop loki alloy` 15:14:33 (cùng lúc với exporter) | `LogPipelineErrors{reason="down"}` cho `loki` và `alloy` firing 15:20:08, Telegram 15:20:38 "2 firing", RESOLVED 15:25:38. Không có series `ALERTS{alertname="TargetDown", job=~"loki\|alloy"}` nào trong cả khoảng |
| Vượt `sample_limit` (như AUD-obs-01) | Bản sao `prometheus.yml`: `sample_limit` của job `grafana` 6000 → 1000, `docker kill -s HUP` Prometheus 15:14:55; đặt lại 6000 và HUP 15:22:34 | `instance:scrape_samples_per_sample_limit:ratio{job="grafana"}` = 2,134, `up{job="grafana"}` 0; `ScrapeSampleLimitHit` firing 15:15:40 tới khi đặt lại, Telegram 15:16:08 FIRING, 15:26:08 RESOLVED. `TargetDown{job="grafana"}` không bao giờ firing, không tin Telegram; chỉ `pending` ở 2 lần đánh giá 15:15:10 và 15:15:25 (xem ghi chú) |
| Inhibition `NodeExporterDown` | `rem03-inhibit.mjs`: alert giả `env="remtest"`: `NodeExporterDown{job="node"}` và `TargetDown` cho job `cadvisor`, `postgres`, `redis`, `caddy`, `grafana`, `alertmanager` | `TargetDown` của `cadvisor`, `postgres`, `redis`, `caddy`: `suppressed`, `inhibitedBy` = fingerprint của NodeExporterDown (`9c00a31e`); của `grafana` và `alertmanager`: `active`. Telegram 15:16:14 FIRING TargetDown `remtest` "2 firing": chỉ alertmanager và grafana |

Ghi chú REM-03:

1. Pending thoáng qua của `TargetDown{job="grafana"}`: nhóm `meta-alerts` đánh giá ở giây :08/:38, nhóm `meta-scrape`
   (rule `instance:scrape_samples_per_sample_limit:ratio`) ở :09,5/:39,5, cùng chu kỳ 30 s. Lần đánh giá đầu sau lần scrape
   bị từ chối thấy `up == 0` nhưng tỉ lệ còn là giá trị cũ, nên `unless` chưa khớp; lần sau thì khớp. Với `for: 5m` alert
   không thể bắn; không phải bug.
2. Tin RESOLVED 15:21:14 của nhóm giả `TargetDown` `remtest` (khi mọi alert giả cùng hết hạn) liệt kê cả 6 alert, gồm 4
   alert từng bị chặn và chưa bao giờ được gửi FIRING (`+ 1 more`). Đây là cách Alertmanager làm: khi nhóm đã có tin
   trước đó, alert resolved không còn bị chặn vì alert nguồn cũng đã resolved. Ghi nhận ở mục 5, không phải bug của repo.

**REM-03: PASS.**

### REM-04: Alloy che e-mail và số điện thoại dạng URL-encoded

`rem04.mjs` qua Caddy 8180: `GET /products/x?mail=a.b%40example.com&tel=%2B84912345678&t=%2B84%20912%20345%20678` → 404,
`request_id` `c63b19a7-7f39-4ad4-b92b-6b40d48eb04e`; `GET /products/c5efde70-ce8a-43b0-8938-e412e7e19e10` → 200, `request_id`
`7ff822a8-4ac8-4e8a-9454-7d59f1100b00`.

- Log gốc của container caddy (`docker logs`, chỉ grep dòng đó): `uri` `/products/x?mail=a.b%40example.com&tel=%2B84912345678&t=%2B84%20912%20345%20678`.
- Loki, `{service="caddy"}`: dòng `c63b19a7…` có `"uri":"/products/x?mail=[EMAIL]&tel=[PHONE]&t=[PHONE]"`.
- Loki, mọi service, 15 phút, regex `a\.b(%40|@)example|912345678|912%20345|912 345|%2B84|\+84`: 0 dòng.
- Dòng thường `7ff822a8…`: `uri` `/products/c5efde70-ce8a-43b0-8938-e412e7e19e10` giữ nguyên, label `request_id` và trường
  `request_id` trong dòng đều là `7ff822a8-4ac8-4e8a-9454-7d59f1100b00`.

**REM-04: PASS.**

### REM-05: checkout không bị chặn khi đang tạo flash sale cùng sản phẩm

- Test tích hợp mới (`apps/api/test/integration/audit-backend.test.ts`, "a checkout of the product completes while a sale
  creation holds the product lock") chạy trong bộ tích hợp trên instance `tester`: kết quả ở mục 3.
- Trên stack (`rem05-stack.mjs`, sản phẩm FM-0040): một phiên `psql` trong container postgres giữ
  `LOCK TABLE flash_sales IN SHARE MODE` 15 s (15:31:21); `POST /api/admin/flash-sales` qua Caddy (admin thật, `starts_at`
  sau 3 giờ, `per_order_limit` 2) dừng ở INSERT: `pg_stat_activity` thấy `Lock:relation insert into "flash_sales" ...`.
  Lúc đó `POST /api/orders` một đơn FM-0040 → **201 sau 19 ms** (15:31:22.888). Lệnh tạo sale → 201 sau 13 654 ms, ngay
  khi phiên giữ khoá kết thúc (15:31:34.86). (Hai lần chạy trước của script sai body: login thiếu `username` → 400, sale
  thiếu `per_order_limit` → 400; không phải lỗi của api.)

**REM-05: PASS** (phần stack; phần test tích hợp ở mục 3).

### REM-06: BR-P18 so với `apps/payment-mock/src/callbacks.ts` (chỉ tài liệu, D83)

`docs/specs/payments-and-jobs.md:131` (BR-P18) và bảng sự kiện dòng 482, so với code:

- "trong lúc drain HTTP (tối đa 20 giây), request đang chạy được làm xong và có thể lên lịch callback": `main.ts:52-57`
  đăng ký `mock.callbacks.close()` là cleanup của `GracefulShutdown`; `packages/telemetry/src/shutdown.ts:65-74` drain mọi
  server (`DRAIN_TIMEOUT_MS = 20_000`) rồi mới chạy cleanup. Đúng.
- "lần gửi đang chạy dở được làm xong": `close()` (dòng 166-175) gọi `#stop.abort()`, nhưng `#send` (dòng 231-271) không
  nhận `signal` nên request đang bay chạy tới khi xong hoặc hết `timeoutMs`; `close()` chờ `idle()`. Đúng.
- "callback còn chờ delay hoặc chờ lần thử lại bị bỏ, không lần gửi nào bắt đầu nữa": `sleep(delayMs | latency | next,
  { signal })` (dòng 181, 185, 209) ném lỗi khi đã abort, `signal.throwIfAborted()` trước mỗi lần gửi (dòng 186); catch
  dòng 211-215 tăng `#abandoned`. Đúng.
- "một dòng `payment.callback.abandoned` ghi số callback bị bỏ (`count`)": dòng 169-174, mức warn, chỉ khi `count > 0`;
  bảng sự kiện ghi "còn callback chờ...", khớp.
- Chi tiết nhỏ, không trái spec: lần gửi đang bay mà thất bại lúc tắt máy ghi `payment.callback.attempt_failed` có
  `next_attempt_in_ms` dù không có lần thử sau, rồi được đếm vào `abandoned`.

**REM-06: PASS** (tài liệu khớp code).
