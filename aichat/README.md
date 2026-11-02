# Aurora AI — Nền tảng AI Chat trên Cloudflare Workers AI

Nâng cấp từ bản `aichat_cloudflare.txt` (một worker trả HTML + 3 API) thành một nền tảng chat hoàn chỉnh,
giao diện mới theo bảng màu **tím violet + cyan** (thay cho xanh dương cũ).

```
aichat/
├── worker.js               # Worker: chat (stream), title, FLUX, embeddings, OpenAI compat
├── wrangler.toml           # binding AI + Workers Assets
├── public/
│   ├── index.html          # khung giao diện
│   ├── styles.css          # theme "Aurora" (tím/cyan), light + dark
│   └── app.js              # state, sidebar, Markdown renderer an toàn, streaming
├── scripts/
│   ├── dev-server.mjs      # xem trước + AI giả lập (không cần tài khoản CF)
│   └── build-single.mjs    # đóng gói thành 1 tệp dán vào Dashboard
├── tests/worker.test.mjs   # 16 smoke test (node:test, không cần Cloudflare)
└── dist/worker.single.js   # (sinh ra) bản một tệp
```

## Chạy thử ngay

```bash
cd aichat
node scripts/dev-server.mjs        # http://localhost:8080  (AI giả lập, có streaming)
npm test                           # 16 smoke test cho worker
```

## Triển khai

**Cách A — Workers Assets (khuyến nghị, đầy đủ tính năng)**

```bash
cd aichat
npx wrangler login
npx wrangler deploy
```

**Cách B — dán một tệp vào Cloudflare Dashboard** (giống cách bạn đang dùng)

```bash
cd aichat
node scripts/build-single.mjs      # → dist/worker.single.js
```

Mở *Cloudflare Dashboard → Workers & Pages → chọn worker → Edit code*, dán toàn bộ `dist/worker.single.js`,
bấm **Deploy**. Bản này nhúng sẵn CSS/JS nên không cần `ASSETS`.

> Không đổi biến môi trường: worker vẫn chỉ cần binding `AI` như bản cũ.

## Đã khắc phục 8 điểm yếu của bản gốc

| # | Vấn đề bản cũ | Cách xử lý |
| --- | --- | --- |
| 1 | Tải lại trang là mất hội thoại | Lưu `localStorage` (hội thoại, tin nhắn, ảnh, cài đặt, hội thoại đang mở), khôi phục khi tải lại; có tuỳ chọn tắt lưu; đồng bộ giữa nhiều tab; cảnh báo khi bộ nhớ đầy và tự dọn ảnh cũ |
| 2 | Chỉ gửi câu hỏi hiện tại | `buildContext()` gửi `system` + N lượt gần nhất (mặc định 12 lượt, chỉnh trong Cài đặt), server cắt thêm theo ngân sách 48k ký tự và luôn bắt đầu bằng `user` |
| 3 | Không có sidebar | Sidebar: tạo mới, tìm kiếm (theo tiêu đề **và** nội dung), nhóm Hôm nay/Hôm qua/7 ngày/30 ngày, ghim, đổi tên tại chỗ, nhân bản, xoá + **Hoàn tác** |
| 4 | Không copy / tạo lại / xuất | Mỗi tin nhắn có Sao chép, Tạo lại (regenerate), Sửa & gửi lại, Xoá; mỗi khối code có nút Copy riêng; xuất hội thoại ra **Markdown** hoặc **JSON**, xuất toàn bộ, và **nhập** lại từ JSON |
| 5 | Không có cài đặt | Drawer cài đặt: model, temperature, max tokens, top-p, số lượt ngữ cảnh, system prompt, bật/tắt stream, tự đặt tiêu đề, Enter để gửi, lưu lịch sử, theme, thống kê dung lượng, khôi phục mặc định, xoá dữ liệu |
| 6 | Tạo ảnh lẫn trong chat | **Studio tạo ảnh** riêng: prompt + chip phong cách, chọn model (FLUX.1 Schnell / SDXL), steps, seed, thư viện ảnh lưu trên máy, lightbox, tải ảnh, chép prompt, và ảnh được gắn vào hội thoại đang mở |
| 7 | XSS qua `innerHTML` | **Không còn `innerHTML` với dữ liệu người dùng/model.** Markdown được parse thành **DOM node** (`createTextNode`, `textContent`); link chỉ cho `http(s)/mailto/tel` (chặn `javascript:`, kể cả biến thể `JaVaScRiPt:` / có ký tự điều khiển); `target=_blank` + `rel="noopener noreferrer nofollow"`; không render HTML thô, không `eval` |
| 8 | Không có xử lý lỗi / quản lý request | `AbortController` (nút Dừng), chống gửi trùng, timeout 45s khi model “im lặng”, thông báo lỗi thân thiện theo mã (429/503/504/model không tồn tại), nút thử lại, fallback model tự động ở server, rate-limit theo IP, giới hạn kích thước body/prompt/số message, health-check `/api/models` |

## API

| Endpoint | Mô tả |
| --- | --- |
| `POST /api/chat` | Chat. Hỗ trợ `messages[]` (chuẩn OpenAI) hoặc `prompt`, `model`, `temperature`, `max_tokens`, `top_p`, `stream`. Stream trả **SSE**: `{"meta":…}`, `{"delta":"…"}`, `{"usage":…}`, `{"error":…}`, `{"done":true}` |
| `POST /api/title` | Sinh tiêu đề ngắn cho hội thoại |
| `POST /api/draw` | Tạo ảnh. `format:"json"` → `{image: "data:image/…;base64,…"}`; mặc định trả binary (hoặc `?raw=1`) |
| `POST /api/embed` | Embeddings (`text` chuỗi hoặc mảng) |
| `GET /api/models` · `/api/health` | Danh sách model + cấu hình giới hạn |
| `POST /v1/chat/completions` | Tương thích OpenAI (không stream ở chế độ này) |
| `POST /v1/images/generations` | Tương thích OpenAI (`b64_json`) |

Ví dụ:

```bash
curl -N https://ai.example.com/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"Xin chào"}],"model":"@cf/meta/llama-3.3-70b-instruct-fp8-fast","stream":true}'
```

## Ghi chú kỹ thuật

- **Model mặc định**: `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (hỗ trợ tiếng Việt tốt, có free tier).
  Danh sách gợi ý nằm ở `CHAT_MODELS` trong `worker.js`; id cũ `deepseek-r1-distill-qwen-32b`,
  `qwen3.8-27b`, `glm-4.7-flash` vẫn được giữ trong danh sách.
- **Fallback**: nếu model được chọn không tồn tại/không hỗ trợ, worker tự chuyển sang Llama và trả về
  `skippedModels` để UI báo cho người dùng. Lỗi rate limit/timeout **không** bị fallback.
- **Bảo mật**: thêm `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`; API có CORS cho phép
  gọi từ nơi khác; dữ liệu hội thoại **chỉ nằm trong trình duyệt**, không gửi lên server lưu trữ.
- **Giới hạn**: body ≤ 256 KB, ≤ 60 message/lần, ≤ 24k ký tự/message, prompt ảnh ≤ 2048 ký tự,
  40 request chat/phút và 10 ảnh/phút mỗi IP (chỉnh bằng `RATE_LIMIT_CHAT`, `RATE_LIMIT_DRAW`).

### Kiểm thử

`npm test` chạy 16 test bằng `node:test` (không cần wrangler, không cần tài khoản): chuẩn hoá messages,
streaming SSE, fallback model, rate limit, body quá lớn, tạo ảnh JSON/binary/OpenAI, embeddings, title,
404/OPTIONS.

### Phím tắt

`Ctrl/⌘ + Shift + O` hội thoại mới · `Ctrl/⌘ + K` tìm hội thoại · `Ctrl/⌘ + ,` cài đặt ·
`Enter` gửi (tắt được) · `Shift + Enter` xuống dòng · `Esc` đóng panel.
