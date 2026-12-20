# agent-kit: bộ mẫu quy tắc và chốt chặn cho AI coding agent

Bộ mẫu này dùng để chép sang dự án khác, giúp AI coding agent ít bịa hơn và không tự làm việc nguy hiểm. Gồm 2 lớp:
- **Lớp hướng dẫn:** file `AGENTS.md` nói cho agent biết dự án là gì, lệnh nào có thật, làm việc thế nào, việc gì phải hỏi, việc gì bị cấm.
- **Lớp chặn cứng (Kiro):** một hook chạy trước mỗi lệnh shell và chặn lệnh nguy hiểm, kể cả khi agent quên hoặc làm sai luật.

Bộ mẫu không chứa gì riêng của dự án Splitly. File riêng của dự án đó nằm ở `C:\Devops\AGENTS.md` và `C:\Devops\.kiro\hooks\`.

## Cách dùng nhanh: chép thư mục, AI tự cài

1. Chép **nguyên thư mục** `agent-kit` vào thư mục gốc của dự án mới (ví dụ `D:\du-an-moi\agent-kit\`).
2. Mở dự án bằng Kiro. Kiro tự đọc `agent-kit\AGENTS.md` và AI sẽ hỏi bạn có muốn cài không. Nếu AI không tự hỏi, hoặc bạn dùng công cụ khác, gõ: **"Cài agent-kit theo agent-kit/INSTALL.md"**.
3. AI tự đọc dự án, hỏi bạn tối đa 6 câu, rồi cho bạn xem từng file trước khi ghi:
   - Tạo `AGENTS.md` ở gốc dự án, điền lệnh, stack và quy ước thật lấy từ repo.
   - Chép hook vào `.kiro\hooks\`, điền luật riêng vào `guard-config.json`.
   - Chạy bộ test 41 ca.
4. Mở phiên chat mới để hook bắt đầu chạy. Thử bằng cách nhờ AI chạy `Write-Output "test: git clean -fdx"`. Lệnh này phải bị chặn.
5. Xóa thư mục `agent-kit` khỏi dự án (bạn tự xóa, vì hook chặn AI xóa đệ quy), hoặc thêm `agent-kit/` vào `.gitignore`.

AI biết đã cài hay chưa nhờ dòng `agent-kit: installed` ở đầu `AGENTS.md` của gốc dự án. Có dòng đó thì AI bỏ qua thư mục `agent-kit`. Workspace `C:\Devops` cũng có dòng này, vì đây là nơi lưu bộ mẫu gốc.

Phần "Cách áp dụng thủ công" bên dưới dành cho khi bạn muốn tự làm từng bước.

## Nội dung

| File trong agent-kit | Chức năng | Chép sang dự án mới thành |
|---|---|---|
| `AGENTS.md` | File khởi động nhỏ. AI đọc file này để biết đây là bộ cài và đề nghị cài. Có sẵn vài luật an toàn tối thiểu cho lúc chưa cài | Không chép riêng, đi cùng thư mục `agent-kit` |
| `INSTALL.md` | Hướng dẫn cài từng bước dành cho AI | Không chép riêng, đi cùng thư mục `agent-kit` |
| `AGENTS.template.md` | Mẫu luật cho AI: phạm vi, lệnh, phong cách code, quy trình, chống ảo giác, 3 mức hành động (luôn làm, hỏi trước, không bao giờ), quy ước, mẫu báo cáo | `<dự án>\AGENTS.md` (AI tự điền khi cài) |
| `HANDOFF.template.md` | Mẫu file bàn giao khi chuyển việc sang AI khác hoặc phiên chat mới | `<dự án>\docs\handoff.md` (khi cần) |
| `kiro\hooks\block-dangerous-shell.json` | Khai báo hook của Kiro: chạy script chặn trước mỗi lệnh shell | `<dự án>\.kiro\hooks\` |
| `kiro\hooks\guard-shell.ps1` | Luật chặn dùng chung: xóa đệ quy, force push, reset hard, merge PR, publish package, Terraform apply/destroy, xóa tài nguyên AWS/Azure/GCP, xóa dữ liệu Kubernetes/Docker/database, `curl \| sh`, đọc file credential | `<dự án>\.kiro\hooks\` |
| `kiro\hooks\guard-config.json` | Luật riêng của từng dự án (đường dẫn cấm, cluster production, lệnh cấm thêm). Mặc định để trống | `<dự án>\.kiro\hooks\` |
| `kiro\hooks\guard-shell.tests.ps1` | 41 ca kiểm thử cho script chặn | `<dự án>\.kiro\hooks\` |
| `kiro\permissions.yaml` | Mẫu luật cấm theo cơ chế quyền của Kiro, lớp chặn thứ hai | `C:\Users\<tên-bạn>\.kiro\settings\permissions.yaml` (gộp, không ghi đè) |
| `templates\adr-template.md` | Mẫu ghi một quyết định kỹ thuật | `<dự án>\docs\adr\` |
| `templates\pr-template.md` | Mẫu mô tả Pull Request | `<dự án>\.github\pull_request_template.md` |

Ba điểm đặt tên có chủ ý:
- `agent-kit\AGENTS.md` chỉ là file khởi động, ngắn. Kiro nạp mọi file `AGENTS.md` trong workspace, kể cả ở thư mục con. Nhờ vậy AI ở dự án mới thấy được bộ cài, còn ở dự án đã cài thì AI thấy dòng `agent-kit: installed` và bỏ qua.
- Luật đầy đủ nằm trong `AGENTS.template.md`, không phải `AGENTS.md`, để luật mẫu còn chỗ trống không lẫn vào dự án đang mở.
- Thư mục hook trong bộ mẫu là `kiro\` (không có dấu chấm), để Kiro không coi đây là cấu hình đang chạy. Khi cài thì file được chép vào `.kiro\hooks\`.

## Cách áp dụng thủ công

**1. Chép file.** Tự chạy trong PowerShell của bạn. Hook của dự án Splitly chặn AI chạy lệnh có nhắc tới `.kiro\hooks`, nên bước này bạn phải tự làm. Lệnh dưới đây không ghi đè file đã có:

```powershell
$kit  = 'C:\Devops\agent-kit'
$proj = 'C:\đường\dẫn\dự-án'          # sửa dòng này

if (Test-Path "$proj\AGENTS.md") { Write-Warning 'Dự án đã có AGENTS.md, hãy gộp tay' }
else { Copy-Item "$kit\AGENTS.template.md" "$proj\AGENTS.md" }

New-Item -ItemType Directory -Force "$proj\.kiro\hooks" | Out-Null
Get-ChildItem "$kit\kiro\hooks" -File | ForEach-Object {
    $dest = Join-Path "$proj\.kiro\hooks" $_.Name
    if (Test-Path $dest) { Write-Warning "Đã có $dest, bỏ qua" } else { Copy-Item $_.FullName $dest }
}
```

**2. Điền `AGENTS.md`.** Thay mọi chỗ `<...>`, xóa mục không hợp với dự án (ví dụ không dùng Terraform thì xóa các dòng Terraform), rồi xóa khối chú thích đầu file. Hai phần quan trọng nhất:
- **Bảng lệnh ở mục 2:** chỉ ghi lệnh có thật, đủ flag.
- **Danh sách "Không bao giờ" ở mục 6:** thêm các điều cấm riêng của dự án.

Giữ file ngắn và cụ thể. Agent làm sai ở đâu thì bổ sung luật ở đó.

**3. Điền `guard-config.json`** cho luật riêng của dự án:

```json
{
  "protectedPaths": ["secrets", "D:\\backup"],
  "productionKubeContexts": ["prod-cluster"],
  "blockedCommands": [
    { "name": "deploy to production", "pattern": "\\bmake\\s+deploy-prod\\b" }
  ]
}
```

| Trường | Ý nghĩa |
|---|---|
| `protectedPaths` | Tên hoặc đường dẫn thư mục, file mà agent không được đụng. Lệnh shell nào nhắc tới đều bị chặn. Khớp theo chuỗi, không phân biệt hoa thường, nhận cả `\` lẫn `/`. Nên dùng tên cụ thể, vì tên chung chung như `secret` sẽ chặn nhầm nhiều lệnh |
| `productionKubeContexts` | Tên context Kubernetes của cluster production. Lệnh `kubectl` hoặc `helm` có ghi (apply, delete, scale, upgrade...) mà nhắc tới context này thì bị chặn. Không chặn được nếu agent đổi context trước rồi mới chạy lệnh không ghi tên context, phần đó dựa vào luật trong `AGENTS.md` |
| `blockedCommands` | Lệnh cấm thêm. `name` là mô tả, `pattern` là regex .NET (trong JSON phải viết `\\` cho mỗi dấu `\`) |

Kiểm tra cú pháp file: `Get-Content .kiro\hooks\guard-config.json -Raw | ConvertFrom-Json`. File sai cú pháp thì hook chặn **mọi** lệnh shell để an toàn.

**4. Chạy kiểm thử** trong thư mục dự án (bạn tự chạy):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .kiro\hooks\guard-shell.tests.ps1
```

Kết quả mong đợi: `Failed: 0 of 41`. Bộ test dùng file cấu hình tạm nên kiểm tra script, không kiểm tra `guard-config.json` của bạn. Muốn kiểm tra luật riêng thì thêm ca test vào file test.

**5. Kiểm tra trong Kiro.** Mở dự án, chọn trust workspace (Kiro chỉ nạp steering của workspace đã trust). Hook được nạp khi bắt đầu phiên chat. Thử bằng cách nhờ AI chạy `Write-Output "test: git clean -fdx"`. Lệnh này vô hại nhưng có chữ khớp luật, nên phải bị chặn kèm thông báo `BLOCKED by the guard hook`.

**6. (Tùy chọn) Thêm lớp chặn thứ hai:** gộp nội dung `kiro\permissions.yaml` vào `C:\Users\<tên-bạn>\.kiro\settings\permissions.yaml`. Kiro không cho AI ghi vào thư mục này. Đối chiếu cú pháp với [tài liệu quyền của Kiro](https://kiro.dev/docs/permissions) trước khi dùng.

**7. (Tùy chọn)** Chép `templates\pr-template.md` và `templates\adr-template.md` nếu dự án dùng PR và ADR. Chép `HANDOFF.template.md` khi cần bàn giao.

## Dùng với công cụ khác ngoài Kiro

- **AGENTS.md** là định dạng mở. Theo [agents.md](https://agents.md/), hơn 60.000 dự án đang dùng, và nhiều agent đọc được (OpenAI Codex, Jules của Google, Cursor, Amp, Factory...). Agent đọc file gần nhất trong cây thư mục, lệnh người dùng gõ trong chat được ưu tiên hơn file.
- **Gemini CLI:** thêm vào `.gemini/settings.json`: `{ "context": { "fileName": "AGENTS.md" } }` (theo agents.md).
- **Aider:** thêm vào `.aider.conf.yml`: `read: AGENTS.md` (theo agents.md).
- **Công cụ khác:** xem tài liệu của công cụ, hoặc dặn agent đọc `AGENTS.md` ở câu đầu tiên.
- **Hook chỉ chạy trong Kiro.** Công cụ khác cần cơ chế chặn riêng của nó (danh sách lệnh cấm, sandbox, chế độ hỏi duyệt). Xem tài liệu của từng công cụ. Bộ mẫu này chưa có cấu hình cho các công cụ đó.

## Giới hạn

- Hook chỉ kiểm tra lệnh shell. Việc agent sửa file bằng công cụ ghi file không đi qua hook, phần đó dựa vào `AGENTS.md` và cơ chế hỏi duyệt của Kiro.
- Hook dò theo chữ trong lệnh: chặn nhầm khi lệnh chỉ nhắc tới mẫu nguy hiểm (ví dụ in ra một chuỗi), và agent cố tình mã hóa lệnh vẫn lách được.
- Script viết cho Windows PowerShell 5.1. Trên macOS hoặc Linux có PowerShell 7, đổi lệnh trong `block-dangerous-shell.json` thành `pwsh -NoProfile -File .kiro/hooks/guard-shell.ps1`. Cách này chưa được kiểm thử.
- Tài liệu Kiro chưa thống nhất về mã thoát khác 2. Script luôn dùng mã 2 để chặn, và chặn luôn khi không đọc được lệnh hoặc file cấu hình.
- Lớp chặn quan trọng nhất vẫn nằm ngoài agent: không đưa credential quyền cao cho agent, bật branch protection, bắt duyệt trước khi deploy, giới hạn quyền và chi phí trên cloud.

## Bảo trì

- **Luật dùng chung** (áp cho mọi dự án): sửa `$rules` trong `guard-shell.ps1`, rồi thêm ca test vào `guard-shell.tests.ps1`.
- **Luật riêng của một dự án:** sửa `guard-config.json` của dự án đó, không sửa script.
- File `.ps1` chỉ dùng ký tự ASCII. Windows PowerShell 5.1 đọc file không có BOM theo bảng mã ANSI, nên tiếng Việt có dấu trong script sẽ bị lỗi.
- Sau mỗi lần sửa, chạy lại bộ test và đọc lại danh sách "Không bao giờ" trong `AGENTS.md` cho khớp với luật của hook.

## Nguồn tham khảo

- [agents.md](https://agents.md/): định dạng AGENTS.md, file lồng nhau, thứ tự ưu tiên.
- [GitHub Blog: How to write a great agents.md](https://blog.github.com/ai-and-ml/github-copilot/how-to-write-a-great-agents-md-lessons-from-over-2500-repositories/): bài học từ hơn 2.500 repo. Đưa lệnh lên đầu, có ví dụ code, ranh giới 3 mức, ghi cụ thể stack.
- [Anthropic: Reduce hallucinations](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations): cho phép nói "không biết", dựa vào trích dẫn, kiểm chứng bằng nguồn.
- [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/): cấp ít quyền, bắt người duyệt việc lớn, chặn ở hệ thống bên ngoài thay vì tin agent.
- Tài liệu Kiro: [Steering và AGENTS.md](https://kiro.dev/docs/steering), [Hooks](https://kiro.dev/docs/hooks), [Permissions](https://kiro.dev/docs/permissions).
- AGENTS.md của các dự án mở: [openai/openai-agents-python](https://github.com/openai/openai-agents-python), [apache/airflow](https://github.com/apache/airflow), [getsentry/sentry](https://github.com/getsentry/sentry).
