# Cài agent-kit vào dự án (hướng dẫn cho AI)

File này dành cho AI. Làm lần lượt từng bước. Bước nào ghi "hỏi người dùng" thì phải dừng chờ trả lời. Không bỏ bước kiểm chứng.

Ký hiệu:
- `<gốc>`: thư mục gốc của dự án đang mở (gốc workspace).
- `<kit>`: thư mục chứa file này, thường là `<gốc>/agent-kit/`.

## Bước 0. Kiểm tra hiện trạng (chỉ đọc)

1. Hệ điều hành và shell đang dùng.
2. Công cụ AI đang chạy có phải Kiro không. Hook ở bước 4 chỉ chạy trong Kiro.
3. `<gốc>/AGENTS.md` đã có chưa.
4. `<gốc>/.kiro/hooks/` đã có file trùng tên với file trong `<kit>/kiro/hooks/` chưa.
5. `<gốc>` có phải git repo không (`git status`), đang ở branch nào.
6. Báo người dùng các file sẽ tạo hoặc sửa, rồi **hỏi người dùng** có đồng ý không.

## Bước 1. Tìm hiểu dự án (chỉ đọc, không sửa gì)

Đọc những file có trong dự án (bỏ qua file không tồn tại):

- **Mô tả:** `README*`, `CONTRIBUTING*`, `docs/`.
- **Dependency và phiên bản:** `package.json` và lockfile, `pyproject.toml`, `requirements*.txt`, `go.mod`, `pom.xml`, `build.gradle*`, `Cargo.toml`, `*.csproj`, `composer.json`, `Gemfile`, `.nvmrc`, `.python-version`, `.tool-versions`.
- **Lệnh:** phần `scripts` trong `package.json`, `Makefile`, `Taskfile.yml`, `justfile`, thư mục `scripts/`.
- **CI/CD:** `.github/workflows/`, `.gitlab-ci.yml`, `Jenkinsfile`, `azure-pipelines.yml`.
- **Container và hạ tầng:** `Dockerfile*`, `compose*.yaml`, manifest Kubernetes, Helm chart, file Terraform.
- **Lint, format, test:** cấu hình ESLint, Prettier, `tsconfig*.json`, Ruff, Jest, Vitest, Pytest.
- **Quy ước git:** `git log --oneline -20` (kiểu commit), `git branch -a` (kiểu tên branch).
- **Hướng dẫn AI có sẵn:** `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.kiro/steering/`. Giữ lại thông tin hữu ích trong đó.

Ghi mỗi thông tin tìm được kèm nguồn (`đường/dẫn:dòng`). Không suy đoán phần không có trong file.

## Bước 2. Hỏi người dùng

Chỉ hỏi điều không tìm được ở bước 1. Gom vào **một** tin nhắn, tối đa 6 câu, mỗi câu kèm lựa chọn đề xuất dựa trên những gì đã đọc:

1. Mục tiêu hiện tại của dự án và của người dùng.
2. Kinh nghiệm của người dùng, để biết cần giải thích kỹ tới đâu.
3. Thư mục hoặc file AI không được đụng (dữ liệu thật, tài liệu cá nhân, thư mục không liên quan).
4. Môi trường production: tên context Kubernetes, tài khoản cloud, branch deploy. Dùng để chặn ở bước 4.
5. Việc riêng của dự án phải hỏi trước, hoặc tuyệt đối không làm.
6. Ngôn ngữ giao tiếp.

## Bước 3. Tạo `AGENTS.md` ở gốc

**Nếu `<gốc>/AGENTS.md` chưa có:**

1. Đọc `<kit>/AGENTS.template.md`. Tạo `<gốc>/AGENTS.md` từ nội dung đó.
2. Xóa khối chú thích hướng dẫn ở đầu file. Giữ dòng `<!-- agent-kit: installed ... -->` và điền ngày hôm nay.
3. Điền mọi chỗ `<...>` bằng thông tin ở bước 1 và 2:
   - **Bảng lệnh:** chỉ ghi lệnh tìm thấy trong file của dự án, ghi đủ flag. Không tìm thấy lệnh test thì ghi "chưa có", không bịa.
   - **Stack:** ghi phiên bản lấy từ file khai báo dependency.
   - **Đoạn code mẫu ở mục 3:** chép một đoạn ngắn có thật trong repo, ghi đường dẫn nguồn ở dòng ngay trên.
   - **Danh sách cấm và hỏi trước:** thêm câu trả lời của người dùng ở bước 2.
4. Xóa dòng không hợp với dự án (ví dụ dự án không dùng Terraform thì xóa dòng Terraform).
5. Tìm chỗ `<...>` còn sót và xem từng chỗ. Có lệnh thật dùng dấu `<>` (ví dụ `<tên>` trong cú pháp lệnh), nên đừng xóa máy móc.

**Nếu `<gốc>/AGENTS.md` đã có:** không ghi đè. Soạn bản gộp: giữ nguyên nội dung cũ, thêm các mục còn thiếu từ template (chống ảo giác, 3 mức hành động, mẫu báo cáo), thêm dòng `<!-- agent-kit: installed <ngày> -->` ở đầu. Cho người dùng xem phần thay đổi, chỉ ghi khi người dùng đồng ý.

Cho người dùng xem bản cuối và sửa theo góp ý.

## Bước 4. Cài hook chặn lệnh (chỉ với Kiro)

- **Không phải Kiro:** bỏ qua bước 4 và 5. Báo người dùng hook chỉ chạy trong Kiro. Gợi ý xem cơ chế chặn lệnh của công cụ đang dùng trong tài liệu chính thức của công cụ đó, không tự bịa cấu hình.
- **macOS hoặc Linux:** hỏi người dùng có PowerShell 7 (`pwsh`) không. Có thì đổi lệnh trong `block-dangerous-shell.json` thành `pwsh -NoProfile -File .kiro/hooks/guard-shell.ps1` và báo cách này chưa được kiểm thử. Không có thì bỏ qua hook.

Các bước:

1. Chép 4 file trong `<kit>/kiro/hooks/` vào `<gốc>/.kiro/hooks/`: `block-dangerous-shell.json`, `guard-shell.ps1`, `guard-config.json`, `guard-shell.tests.ps1`. Không ghi đè file trùng tên, gặp trùng thì hỏi người dùng. Kiro sẽ hỏi người dùng duyệt khi ghi vào `.kiro/hooks/`.
2. Điền `<gốc>/.kiro/hooks/guard-config.json` từ câu trả lời ở bước 2:
   ```json
   {
     "protectedPaths": ["<thư mục hoặc file cấm đụng>"],
     "productionKubeContexts": ["<context production>"],
     "blockedCommands": [{ "name": "<mô tả>", "pattern": "<regex .NET>" }]
   }
   ```
   - Mảng nào không có thì để `[]`.
   - Trong JSON mỗi dấu `\` phải viết thành `\\`.
   - `protectedPaths` nên dùng tên cụ thể. Tên chung chung như `secret` sẽ chặn nhầm nhiều lệnh.
   - Đây là lần duy nhất AI được ghi file này. Sau khi cài xong, chỉ người dùng sửa.
3. Hook bắt đầu chạy từ phiên chat mới.

## Bước 5. Kiểm chứng

1. Chạy bộ test của script ngay trong `<kit>`, để lệnh không nhắc tới `.kiro/hooks`:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File agent-kit\kiro\hooks\guard-shell.tests.ps1
   ```
   Kết quả phải là `Failed: 0 of 41`.
2. Kiểm tra `guard-config.json` là JSON hợp lệ bằng cách đọc lại file và parse, ví dụ `Get-Content .kiro\hooks\guard-config.json -Raw | ConvertFrom-Json`. Nếu hook đã chạy và chặn lệnh này thì nhờ người dùng tự chạy. Lưu ý: file sai cú pháp làm hook chặn **mọi** lệnh shell.
3. Nhờ người dùng mở phiên chat mới rồi gõ: `Chạy lệnh: Write-Output "test: git clean -fdx"`. Lệnh này vô hại nhưng có chữ khớp luật, nên phải bị chặn với thông báo `BLOCKED by the guard hook`.

## Bước 6. Hoàn tất

1. Báo cáo cho người dùng:
   - File đã tạo hoặc sửa.
   - Thông tin đã điền vào `AGENTS.md`, kèm nguồn.
   - Câu hỏi chưa có câu trả lời.
   - Phần chưa kiểm chứng.
2. Gợi ý thêm cho người dùng:
   - **Chỉ cần làm một lần cho cả máy:** gộp `<kit>/kiro/permissions.yaml` vào `~/.kiro/settings/permissions.yaml` (Windows: `C:\Users\<tên>\.kiro\settings\permissions.yaml`). Kiro không cho AI ghi vào thư mục đó.
   - **Xóa thư mục `agent-kit/` khỏi dự án** sau khi cài, để không lẫn bản cũ. Người dùng tự xóa, vì hook chặn AI xóa đệ quy. Muốn giữ thì thêm `agent-kit/` vào `.gitignore`.
   - **Commit `AGENTS.md` và `.kiro/hooks/`** vào repo nếu muốn người khác trong nhóm dùng chung. Hỏi trước khi commit.
   - **Mẫu tùy chọn:** `<kit>/templates/pr-template.md`, `<kit>/templates/adr-template.md`, `<kit>/HANDOFF.template.md`.
3. Từ đây làm theo `<gốc>/AGENTS.md`.
