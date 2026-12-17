# ADR-0002: Monorepo với npm workspaces

- **Trạng thái:** Đã chấp nhận
- **Ngày:** 2026-12-17
- **Liên quan:** S0-03, S0-05; architecture.md mục 3.1, 14

## Bối cảnh

- Dự án có 5 app (`web`, `api`, `worker`, `payment-mock`, `freshness-exporter`) và thư viện dùng chung `packages/telemetry` (logger, metrics, request_id, health, tắt máy an toàn, cấu hình, chaos). Tất cả viết bằng TypeScript.
- Một thay đổi quy ước telemetry thường phải sửa cả thư viện lẫn các service. Muốn làm việc đó trong một PR, một lần CI.
- Máy local và CI đã có Node.js 26.15.0 kèm npm 11.21.3 (docs/versions.md).

## Quyết định

- Một repo cho app, hạ tầng, cấu hình observability và tài liệu (cấu trúc ở architecture.md mục 14).
- Dùng npm workspaces với hai nhóm `apps/*` và `packages/*`, một `package-lock.json` chung ở gốc.
- Package nội bộ đặt tên `@flashmart/<tên>`, `private: true`, không publish lên npm.
- Script ở gốc chạy cho mọi workspace, ví dụ `npm run typecheck --workspaces --if-present`.

## Hệ quả

- **Tốt:** không cần cài thêm công cụ; sửa `packages/telemetry` và service trong cùng một PR; một lockfile, một CI, một nơi pin phiên bản.
- **Đánh đổi:**
  - Không có cache kết quả và chạy theo phần thay đổi như Turborepo hay Nx; CI chạy toàn bộ mỗi lần. Chấp nhận được với khoảng 6 package.
  - npm hoisting đưa dependency lên `node_modules` ở gốc, nên một package có thể import thư viện mà nó không khai báo mà vẫn chạy. Cần khai báo đủ dependency trong `package.json` của từng package.
  - Dockerfile của mỗi app phải copy lockfile gốc và cài theo workspace (S1-11).
- **Việc tiếp theo:** S1-01 tạo `packages/telemetry`; S1-11 Dockerfile multi-stage theo workspace.

## Phương án đã cân nhắc

| Phương án | Ưu điểm | Nhược điểm | Lý do không chọn |
|---|---|---|---|
| npm workspaces | Có sẵn trong npm, không thêm công cụ | Không cache task, hoisting dễ che lỗi thiếu dependency | Được chọn |
| pnpm workspaces | Cài nhanh, chặn import dependency không khai báo | Thêm một công cụ phải cài và pin ở máy local, CI và Dockerfile | Lợi ích chưa đáng với quy mô 6 package |
| Turborepo hoặc Nx | Cache, chỉ chạy phần bị ảnh hưởng | Thêm cấu hình và khái niệm mới | Quá mức cần thiết cho repo một người |
| Nhiều repo (polyrepo) | Tách quyền và CI theo service | Phải publish `telemetry`, một thay đổi cần nhiều PR | Chậm và rời rạc cho một người |
