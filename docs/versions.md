# Phiên bản đã chốt (S0-08)

> Kiểm tra ngày 17/12/2026. Máy staging và monitoring là `t4g.medium` (Graviton, arm64), nên mọi image phải có bản `linux/arm64`.
> Đổi phiên bản: sửa trong file dùng image (compose, Dockerfile, workflow) và sửa bảng này trong cùng một PR.

## 1. Quy tắc

- Không image nào dùng tag `latest` hoặc thiếu tag. Tag phải có ít nhất `major.minor` (ví dụ `18.7-alpine`, không dùng `18-alpine`).
- CI kiểm tra tự động bằng `npm run check:images` (job `lint`). Script quét mọi `image:`, `container:`, `uses: docker://` trong file YAML và mọi dòng `FROM` trong Dockerfile ([packages/dev-tools/src/image-pins.ts](../packages/dev-tools/src/image-pins.ts)).
- Tag dạng biến như `${IMAGE_TAG:?...}` được chấp nhận vì giá trị được chốt lúc deploy; biến có mặc định `latest` thì bị từ chối.
- GitHub Actions được pin bằng commit SHA, kèm chú thích version: `uses: actions/checkout@<sha> # v7.0.1`. Runner dùng `ubuntu-24.04`, không dùng `ubuntu-latest`.
- Dependency npm được pin chính xác (`.npmrc` có `save-exact=true`) và khoá bằng `package-lock.json`.

## 2. Container image

| Thành phần | Image | Phiên bản | arm64 | Dùng từ | Ghi chú |
|---|---|---|---|---|---|
| PostgreSQL | `postgres` | `18.7-alpine` | Có | S0-06 | `19.0` đã có nhưng là bản major đầu tiên; chọn 18.x vì đã qua nhiều bản vá. Từ bản 18, dữ liệu nằm ở `/var/lib/postgresql/18/docker`, volume gắn vào `/var/lib/postgresql` |
| Redis | `redis` | `8.8.6-alpine` | Có | S0-06 | Bản mới nhất của nhánh mới nhất (8.8) |
| Mailpit | `axllent/mailpit` | `v1.35.1` | Có | S0-06 | Image có sẵn healthcheck `/mailpit readyz` |
| Caddy | `caddy` | `2.11.9-alpine` | Có | S1-10 | |
| Node.js (base image của app) | `node` | `26.15.0-alpine` | Có | S1-11 | Cùng bản với `.nvmrc`. Nếu module native lỗi trên musl thì đổi sang `26.15.0-trixie-slim` (cũng có arm64) |
| Prometheus, promtool | `prom/prometheus` | `v3.17.0` | Có | S2-01 | `promtool` có sẵn trong image, dùng cho `check config`, `test rules` (S4-04) |
| Alertmanager, amtool | `prom/alertmanager` | `v0.35.1` | Có | S4-05 | `amtool check-config` dùng cùng image |
| Grafana | `grafana/grafana` | `13.3.3` | Có | S2-04 | |
| Loki | `grafana/loki` | `3.7.11` | Có | S3-01 | |
| Grafana Alloy | `grafana/alloy` | `v1.23.0` | Có | S3-02 | |
| Grafana Tempo | `grafana/tempo` | `3.1.2` | Có | 13.1 (Sprint 3b, D43) | Monolithic, lưu local (volume `tempo-data`, 7 ngày). Tempo 3 bỏ `compactor`: retention nằm ở `backend_worker.compaction.block_retention` |
| node_exporter | `prom/node-exporter` | `v1.13.1` | Có | S2-02 | |
| cAdvisor | `ghcr.io/google/cadvisor` | `v0.61.1` | Có | S2-02 | Bản này chỉ có trên `ghcr.io`. `gcr.io/cadvisor/cadvisor:v0.61.1` không tồn tại (registry trả "not found"), còn `gcr.io/cadvisor/cadvisor:v0.52.1` vẫn có |
| postgres_exporter | `quay.io/prometheuscommunity/postgres-exporter` | `v0.21.1` | Có | S2-02 | Cũng có trên Docker Hub: `prometheuscommunity/postgres-exporter` |
| redis_exporter | `oliver006/redis_exporter` | `v1.100.0` | Có | S2-02 | |
| blackbox_exporter | `prom/blackbox-exporter` | `v0.30.0` | Có | S4-08 | |
| k6 | `grafana/k6` | `2.4.0` | Có | S1-12 | k6 2.x là major mới; nhánh 1.x vẫn có bản vá (`1.8.3` ra ngày 13/11/2026). Kịch bản viết mới nên dùng 2.x |
| gitleaks | `ghcr.io/gitleaks/gitleaks` | `v8.30.1` | Có | S0-07 | Chạy qua `deploy/compose/tools.yaml` |
| actionlint | `rhysd/actionlint` | `1.7.12` | Có | S0-07 | Chạy qua `deploy/compose/tools.yaml` |
| Terraform (dùng trong CI) | `hashicorp/terraform` | `1.17.3` | Có | S5-03 | |

## 3. Công cụ

| Công cụ | Phiên bản | Nguồn chốt | Ghi chú |
|---|---|---|---|
| Node.js | `26.15.0` | `.nvmrc`, `engines` trong `package.json` | CI đọc `.nvmrc` qua `actions/setup-node` |
| npm | `11.21.3` | Bản đi kèm Node trên máy local | |
| TypeScript | `6.0.3` | `package.json` | `7.0.2` đã ra, nhưng `typescript-eslint@8.76.0` chỉ hỗ trợ `typescript >=4.8.4 <6.1.0` (peerDependencies) |
| ESLint | `10.17.0` | `package.json` | Kèm `@eslint/js@10.0.1`, `typescript-eslint@8.76.0`, `eslint-config-prettier@10.2.0`, `globals@17.15.0` |
| Prettier | `3.10.3` | `package.json` | |
| Playwright (`@playwright/test`) | `1.66.1` | `apps/web/package.json` | Chỉ cho test E2E của web (S1-09), không chạy trong `npm test`. Bản mới nhất ngày 21/12/2026 (`npm view @playwright/test version`). Ở local dùng Chrome cài sẵn (`E2E_BROWSER_CHANNEL=chrome`), không tải Chromium của Playwright |
| Caddy (bản portable cho test E2E local) | `2.11.9` | Release `caddyserver/caddy` trên GitHub, SHA-512 khớp file checksums | Cùng phiên bản với image `caddy:2.11.9-alpine` ở mục 2; Caddyfile tạm để ngoài repo |
| `actions/checkout` | `v7.0.1` | SHA `3d3c42e5aac5ba805825da76410c181273ba90b1` | |
| `actions/setup-node` | `v7.2.0` | SHA `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` | |
| `actions/upload-artifact` | `v7.0.2` | SHA `cf430e030ddbb5b0abf93d22962f4752f3646cd9` | images.yml (S5-08) |
| `actions/download-artifact` | `v8.0.2` | SHA `9000827ccba6bdab643e8b6fd33ac0654aef8333` | images.yml (S5-08) |
| `docker/setup-buildx-action` | `v4.4.1` | SHA `f87e5991a6d7451dcb8d9637bfbc97413f497069` | images.yml (S5-08) |
| `docker/login-action` | `v4.8.0` | SHA `8aa5831fb8d48d8f76594c7ddde61ae58019f550` | images.yml (S5-08), GHCR với GITHUB_TOKEN |
| `docker/metadata-action` | `v6.2.0` | SHA `dc802804100637a589fabce1cb79ff13a1411302` | images.yml (S5-08), tag sha-xxxxxxx và semver |
| `docker/build-push-action` | `v7.4.0` | SHA `c3c9e263c25d99ce0380d002d59b67737d91b0dc` | images.yml (S5-08); amd64 trên ubuntu-24.04, arm64 trên ubuntu-24.04-arm, không dùng QEMU |
| `hashicorp/setup-terraform` | `v4.0.1` | SHA `dfe3c3f87815947d99a8997f908cb6525fc44e9e` | terraform.yml (S5-08), Terraform 1.17.3 |
| Runner GitHub Actions | `ubuntu-24.04` | `.github/workflows/ci.yml` | |
| Caddy (binary Windows, chạy và kiểm Caddyfile trên máy không có Docker) | `2.11.9` | Release `v2.11.9` của `caddyserver/caddy`, file `caddy_2.11.9_windows_amd64.zip` | Cùng bản với image. Release chỉ công bố SHA-512 (`caddy_2.11.9_checksums.txt`), đã đối chiếu ngày 21/12/2026 |
| k6 (binary Windows, chạy kịch bản `loadtest/` trên máy không có Docker) | `2.4.0` | Release `v2.4.0` của `grafana/k6`, file `k6-v2.4.0-windows-amd64.zip` | Cùng bản với image `grafana/k6:2.4.0`. SHA256 khớp `k6-v2.4.0-checksums.txt`, kiểm ngày 21/12/2026 |
| Prometheus, promtool (binary Windows, chạy và kiểm cấu hình trên máy không có Docker) | `3.17.0` | Release `v3.17.0` của `prometheus/prometheus`, file `prometheus-3.17.0.windows-amd64.zip` | Cùng bản với image `prom/prometheus:v3.17.0`. SHA256 khớp `sha256sums.txt` của release, kiểm ngày 21/12/2026 (S2-01) |
| Grafana (binary Windows) | `13.3.3` | Trang tải của Grafana Labs, file `grafana_13.3.3_47869993230_windows_amd64.tar.gz` (`dl.grafana.com`) | Cùng bản với image. Release GitHub `v13.3.3` không có file Windows và không có file checksum, chỉ dẫn tới trang tải; SHA256 khớp cả API `grafana.com/api/grafana/versions/13.3.3/packages` lẫn file `.sha256` đi kèm, kiểm ngày 21/12/2026 (S2-04) |
| postgres_exporter (binary Windows) | `0.21.1` | Release `v0.21.1` của `prometheus-community/postgres_exporter`, file `postgres_exporter-0.21.1.windows-amd64.zip` | Cùng bản với image. SHA256 khớp `sha256sums.txt`, kiểm ngày 21/12/2026 (S2-02) |
| redis_exporter (binary Windows) | `1.100.0` | Release `v1.100.0` của `oliver006/redis_exporter`, file `redis_exporter-v1.100.0.windows-amd64.zip` | Cùng bản với image. SHA256 khớp `sha256sums.txt`, kiểm ngày 21/12/2026 (S2-02). node_exporter và cAdvisor chỉ có bản Linux: chạy bằng Docker |
| Loki (binary Windows, chạy và kiểm cấu hình trên máy không có Docker) | `3.7.11` | Release `v3.7.11` của `grafana/loki`, file `loki-windows-amd64.exe.zip` | Cùng bản với image `grafana/loki:3.7.11`. SHA256 khớp `SHA256SUMS` của release, kiểm ngày 22/12/2026 (S3-01). `loki -config.file=... -config.expand-env=true -verify-config` |
| Grafana Alloy (binary Windows, chạy và kiểm cấu hình trên máy không có Docker) | `v1.23.0` | Release `v1.23.0` của `grafana/alloy`, file `alloy-windows-amd64.exe.zip` | Cùng bản với image `grafana/alloy:v1.23.0`. SHA256 khớp `SHA256SUMS` của release, kiểm ngày 22/12/2026 (S3-02). `alloy fmt --test <file>`, `alloy validate <file>`. CI (`observability.yml`, job `alloy-config`) tải `alloy-linux-amd64.zip` cùng release, SHA256 `4f29754b...fea5a7863` ghi trong workflow |
| Alertmanager, amtool (binary Windows, chạy và kiểm cấu hình trên máy không có Docker) | `0.35.1` | Release `v0.35.1` của `prometheus/alertmanager`, file `alertmanager-0.35.1.windows-amd64.zip` | Cùng bản với image `prom/alertmanager:v0.35.1`. SHA256 `89deab50...933cfcf` khớp `sha256sums.txt` của release, kiểm ngày 22/12/2026 (S4-05). CI (`observability.yml`, job `alertmanager-config`) tải `alertmanager-0.35.1.linux-amd64.tar.gz` cùng release, SHA256 `626bb9ae...3775aa069` ghi trong workflow |
| blackbox_exporter (binary Windows) | `0.30.0` | Release `v0.30.0` của `prometheus/blackbox_exporter`, file `blackbox_exporter-0.30.0.windows-amd64.zip` | Cùng bản với image `prom/blackbox-exporter:v0.30.0`. SHA256 `8e003eea...c2ff2ba` khớp `sha256sums.txt` của release, kiểm ngày 22/12/2026 (S4-08) |
| Grafana Tempo (binary Windows, chạy và kiểm cấu hình trên máy không có Docker) | `3.1.2` | Release `v3.1.2` của `grafana/tempo`, file `tempo_3.1.2_windows_amd64.tar.gz` | Cùng bản với image `grafana/tempo:3.1.2`. SHA256 `97002d94...970448575` khớp `SHA256SUMS` của release, kiểm ngày 22/12/2026 (13.1). `tempo -config.file=... -config.expand-env=true -config.verify=true` |
| OpenTelemetry JS (thư viện của `packages/telemetry`) | `@opentelemetry/api` `1.10.0`; `sdk-node`, `exporter-trace-otlp-http`, `instrumentation`, `instrumentation-http` `0.303.0`; `instrumentation-express` `0.75.0`, `instrumentation-pg` `0.80.0`, `instrumentation-ioredis` `0.75.0`, `instrumentation-undici` `0.37.0`; `resources`, `sdk-trace` (chỉ test) `3.2.0` | `npm view <gói> version` ngày 22/12/2026, pin chính xác | Tracing (plan 13.1, D43). `sdk-node` cần `@opentelemetry/api` `>=1.10.0 <1.11.0`. Hook ESM qua `module.register()` của Node: Node 26 báo `DEP0205`: vấn đề đã biết, giữ nguyên (TL quyết định D65, architecture.md mục 7.8) |
| Docker Compose (binary Windows độc lập, chỉ để chạy `docker compose config` trên máy không có Docker) | `v5.8.1` | Release `v5.8.1` của `docker/compose`, file `docker-compose-windows-x86_64.exe` | Cùng bản với Compose của Docker Desktop ở dưới. SHA256 khớp `checksums.txt`, kiểm ngày 21/12/2026. `config` không cần Docker daemon |
| Docker Engine, Compose | `29.10.2`, `v5.8.1` | Máy local | |
| GitHub CLI `gh` | `2.106.1` | Máy local | |
| WSL, Ubuntu | WSL `3.0.5`, Ubuntu `24.04.5 LTS` | Máy local (S0-09) | Cùng bản Ubuntu với EC2 (architecture.md mục 9.2) |
| Terraform | `1.17.3` | Release mới nhất (02/12/2026) | Cài trong Ubuntu WSL ở Sprint 5 |
| Terraform provider `hashicorp/aws` | `6.75.0` | Bản mới nhất trên registry.terraform.io (S5-02) | Pin chính xác (`= 6.75.0`) trong mọi `versions.tf`; hash nằm trong `.terraform.lock.hcl` |
| Terraform provider `hashicorp/random` | `3.9.1` | Bản mới nhất trên registry.terraform.io (S5-07) | Chỉ ở `envs/lab`, sinh giá trị `X-Origin-Verify` |
| AWS CLI v2 | `2.44.2` | Tag mới nhất của `aws/aws-cli` | Cần từ 2.32 trở lên cho `aws login` (S5-01) |
| Docker Engine, Compose plugin trên EC2 | apt `5:29.10.2-1~ubuntu.24.04~noble`, `5.8.1-1~ubuntu.24.04~noble` | Repo apt `download.docker.com`, cài bằng cloud-init (S5-05, `deploy/terraform/modules/host`) | Cùng bản với máy local; `apt-mark hold` để `apt upgrade` không đổi bản |
| AWS CLI v2 trên EC2 | `2.44.2` | `awscli-exe-linux-aarch64-2.44.2.zip`, cài bằng cloud-init (S5-05) | Cùng bản với máy owner |
| AMI của EC2 | Ubuntu 24.04 LTS arm64, gp3 | Parameter công khai `/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id` (S5-05) | Không ghi cứng AMI id; Terraform bỏ qua AMI mới (`ignore_changes`), bản mới chỉ dùng khi dựng lại máy (S5-13) |
| Session Manager plugin | `1.2.936.0` | Release mới nhất (16/12/2026) | Sprint 5 |

## 4. Cách kiểm tra lại

```powershell
# Tag và kiến trúc trên Docker Hub (trường images[].architecture)
Invoke-RestMethod "https://hub.docker.com/v2/repositories/prom/prometheus/tags?page_size=100&ordering=last_updated"

# Image trên ghcr.io, quay.io, gcr.io: liệt kê platform của manifest
docker buildx imagetools inspect ghcr.io/google/cadvisor:v0.61.1

# Release mới nhất trên GitHub
Invoke-RestMethod "https://api.github.com/repos/grafana/loki/releases/latest"

# SHA của tag GitHub Actions
git ls-remote --tags https://github.com/actions/checkout refs/tags/v7.0.1

# Phiên bản và peerDependencies trên npm (PowerShell gọi npm.cmd)
npm.cmd view typescript-eslint peerDependencies
```
