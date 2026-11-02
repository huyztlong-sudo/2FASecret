#!/usr/bin/env node
/**
 * Dev server cho Aurora AI — KHÔNG phụ thuộc package ngoài.
 *
 *   node scripts/dev-server.mjs            # cổng 8080, AI giả lập
 *   PORT=3000 node scripts/dev-server.mjs
 *
 * Mục đích: xem trước giao diện + kiểm thử luồng streaming, lịch sử hội thoại,
 * tạo ảnh mà không cần tài khoản Cloudflare.
 *
 * Nếu bạn đã deploy worker thật và muốn dev server chuyển tiếp sang đó:
 *   AICHAT_UPSTREAM=https://ai.example.com node scripts/dev-server.mjs
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");
const PORT = Number(process.env.PORT || 8080);
const UPSTREAM = process.env.AICHAT_UPSTREAM || "";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const CHAT_MODELS = [
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", label: "Llama 3.3 70B · mạnh, đa năng" },
  { id: "@cf/meta/llama-3.1-8b-instruct-fast", label: "Llama 3.1 8B · nhanh, tiết kiệm" },
  { id: "@cf/openai/gpt-oss-120b", label: "GPT-OSS 120B · suy luận sâu" },
  { id: "@cf/openai/gpt-oss-20b", label: "GPT-OSS 20B · cân bằng" },
  { id: "@cf/qwen/qwq-32b", label: "QwQ 32B · suy luận từng bước" },
  { id: "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b", label: "DeepSeek R1 Distill 32B · suy luận" },
  { id: "@cf/qwen/qwen3.8-27b", label: "Qwen 3.8 27B" },
  { id: "@cf/zai-org/glm-4.7-flash", label: "GLM 4.7 Flash · nhanh" },
  { id: "@cf/google/gemma-3-12b-it", label: "Gemma 3 12B" },
  { id: "@cf/meta/llama-3.2-3b-instruct", label: "Llama 3.2 3B · siêu nhanh" },
];

const IMAGE_MODELS = [
  { id: "@cf/black-forest-labs/flux-1-schnell", label: "FLUX.1 Schnell" },
  { id: "@cf/stabilityai/stable-diffusion-xl-base-1.0", label: "Stable Diffusion XL" },
];

/* ------------------------------------------------------------------ */
/* Mock AI                                                             */
/* ------------------------------------------------------------------ */

function pickReply(messages) {
  const users = messages.filter((m) => m.role === "user");
  const lastUser = users[users.length - 1]?.content || "";
  const turns = users.length;
  const lower = lastUser.toLowerCase();

  const contextLine =
    turns > 1
      ? `> 🧠 **Đang giữ ngữ cảnh:** ${turns} lượt hỏi trong cuộc trò chuyện này (system prompt + ${messages.length - 1} tin nhắn được gửi kèm).`
      : "> 🧠 Đây là lượt hỏi đầu tiên — các lượt sau mình sẽ nhớ nội dung trước đó.";

  if (/xin chào|hello|hi\b|chào/i.test(lower) && lastUser.length < 40) {
    return [
      "### Xin chào 👋",
      "",
      "Mình là **Aurora AI**, trợ lý chạy trên Cloudflare Workers AI.",
      "",
      contextLine,
      "",
      "Bạn có thể thử:",
      "- Hỏi một khái niệm kỹ thuật",
      "- Nhờ viết / sửa code",
      "- Mở **Studio tạo ảnh** để vẽ bằng FLUX.1 Schnell",
      "",
      "> Mẹo: dùng `Ctrl + K` để tìm hội thoại, `Ctrl + ,` để mở cài đặt.",
    ].join("\n");
  }

  if (/code|javascript|lỗi|bug|python|api/i.test(lower)) {
    return [
      "## Phân tích",
      "",
      `Bạn đang hỏi về: _${lastUser.replace(/\n+/g, " ").slice(0, 120)}${lastUser.length > 120 ? "…" : ""}_`,
      "",
      contextLine,
      "",
      "Vấn đề thường gặp trong đoạn code trên là **closure giữ biến `var`** — tất cả callback cùng tham chiếu một biến duy nhất, nên khi `setTimeout` chạy thì vòng lặp đã kết thúc.",
      "",
      "### Cách sửa",
      "",
      "```js",
      "const list = [1, 2, 3];",
      "",
      "// Dùng let để mỗi vòng lặp có binding riêng",
      "for (let i = 0; i < list.length; i++) {",
      "  setTimeout(() => console.log(list[i]), 100);",
      "}",
      "```",
      "",
      "| Cách làm | Kết quả | Ghi chú |",
      "| --- | --- | --- |",
      "| `var` | `undefined ×3` | binding dùng chung |",
      "| `let` | `1, 2, 3` | binding theo block |",
      "| `forEach` | `1, 2, 3` | tham số riêng mỗi lần gọi |",
      "",
      "**Tóm lại:** ưu tiên `let`/`const`, tránh `var` trong vòng lặp có async.",
      "",
      "> Nếu bạn dán thêm log lỗi thực tế, mình sẽ chỉ đúng dòng.",
    ].join("\n");
  }

  if (/kế hoạch|plan|lộ trình|học/i.test(lower)) {
    return [
      "## Kế hoạch 7 ngày",
      "",
      contextLine,
      "",
      "1. **Ngày 1** — Cài `wrangler`, tạo worker Hello World, chạy `wrangler dev`.",
      "2. **Ngày 2** — Gọi `env.AI.run()` với một model chat, in kết quả ra JSON.",
      "3. **Ngày 3** — Thêm streaming SSE và giao diện chat tối giản.",
      "4. **Ngày 4** — Lưu lịch sử hội thoại ở `localStorage`, gửi kèm ngữ cảnh.",
      "5. **Ngày 5** — Thêm tạo ảnh FLUX và embeddings.",
      "6. **Ngày 6** — Xử lý lỗi: rate limit 429, timeout, model không tồn tại.",
      "7. **Ngày 7** — Deploy, đặt custom domain, viết README.",
      "",
      "- [x] Chuẩn bị tài khoản Cloudflare",
      "- [ ] Hoàn thành bài tập mỗi ngày",
      "- [ ] Viết ghi chú tổng kết",
      "",
      "**Thời lượng:** ~1 giờ/ngày · **Mức độ:** người mới đã biết JavaScript.",
    ].join("\n");
  }

  return [
    "### Trả lời",
    "",
    `Mình đã nhận được: **${lastUser.replace(/\n+/g, " ").slice(0, 160)}${lastUser.length > 160 ? "…" : ""}**`,
    "",
    contextLine,
    "",
    "Đây là môi trường **dev giả lập** (không gọi Cloudflare thật), nên câu trả lời được sinh sẵn để bạn kiểm tra giao diện:",
    "",
    "- ✅ Lịch sử hội thoại được lưu và khôi phục sau khi tải lại trang",
    "- ✅ Ngữ cảnh nhiều lượt được gửi kèm mỗi request",
    "- ✅ Markdown render an toàn (không `innerHTML`)",
    "- ✅ Nút sao chép / tạo lại / xuất hội thoại",
    "- ✅ Streaming từng ký tự",
    "",
    "```js",
    "// Gọi API thật sau khi deploy:",
    "const res = await fetch('/api/chat', {",
    "  method: 'POST',",
    "  headers: { 'Content-Type': 'application/json' },",
    "  body: JSON.stringify({ messages, model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', stream: true }),",
    "});",
    "```",
    "",
    "> Deploy bằng `npx wrangler deploy` trong thư mục `aichat/` để dùng model thật.",
  ].join("\n");
}

/** Sinh ảnh SVG gradient (thay cho FLUX khi dev) rồi trả về data URL. */
function mockImage(prompt, seed) {
  const s = Number(seed) || Math.floor(Math.random() * 1e6);
  const rand = (i) => {
    const x = Math.sin(s * 12.9898 + i * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  const hue = Math.floor(rand(1) * 360);
  const hue2 = (hue + 70 + Math.floor(rand(2) * 180)) % 360;
  const blobs = Array.from({ length: 5 }, (_, i) => {
    const cx = 100 + Math.floor(rand(10 + i) * 824);
    const cy = 100 + Math.floor(rand(20 + i) * 824);
    const r = 120 + Math.floor(rand(30 + i) * 320);
    const h = (hue + i * 47) % 360;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="hsl(${h} 85% 60%)" opacity="0.42"/>`;
  }).join("");
  const safe = String(prompt).slice(0, 64).replace(/[<>&"]/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue} 48% 14%)"/>
      <stop offset="1" stop-color="hsl(${hue2} 55% 26%)"/>
    </linearGradient>
    <filter id="b"><feGaussianBlur stdDeviation="70"/></filter>
  </defs>
  <rect width="1024" height="1024" fill="url(#bg)"/>
  <g filter="url(#b)">${blobs}</g>
  <rect width="1024" height="1024" fill="none" stroke="hsl(${hue} 90% 70%)" stroke-opacity="0.25" stroke-width="3"/>
  <text x="512" y="930" text-anchor="middle" font-family="system-ui,sans-serif" font-size="30"
        fill="rgba(255,255,255,.72)">${safe}</text>
  <text x="512" y="975" text-anchor="middle" font-family="system-ui,sans-serif" font-size="20"
        fill="rgba(255,255,255,.42)">⚠ Ảnh giả lập cho dev · seed ${s}</text>
</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 512 * 1024) {
        reject(new Error("payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid json"));
      }
    });
    req.on("error", reject);
  });
}

async function proxy(req, res, url) {
  const target = new URL(req.url, UPSTREAM);
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers: { "Content-Type": req.headers["content-type"] || "application/json" },
      body: req.method === "POST" ? await readBodyText(req) : undefined,
    });
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") || "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    if (upstream.body) {
      for await (const chunk of upstream.body) res.write(chunk);
    }
    res.end();
  } catch (err) {
    json(res, { error: "Không chuyển tiếp được tới " + UPSTREAM + ": " + err.message }, 502);
  }
  void url;
}

function readBodyText(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => resolve(raw));
  });
}

/* ------------------------------------------------------------------ */
/* Static                                                              */
/* ------------------------------------------------------------------ */

async function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  let full = path.resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  if (!existsSync(full)) {
    full = path.join(PUBLIC_DIR, "index.html");
  }
  try {
    const buf = await readFile(full);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(full).toLowerCase()] || "application/octet-stream",
      "Content-Length": buf.length,
      "Cache-Control": "no-store",
    });
    res.end(buf);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
  }
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    }).end();
    return;
  }

  // Nếu có upstream thật → chuyển tiếp toàn bộ /api và /v1
  if (UPSTREAM && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/"))) {
    return proxy(req, res, url).catch(() => json(res, { error: "proxy error" }, 502));
  }

  if (url.pathname === "/api/health" || url.pathname === "/api/models") {
    return json(res, {
      ok: true,
      version: "2.0.0-dev",
      ai: true,
      mock: true,
      chatModels: CHAT_MODELS,
      imageModels: IMAGE_MODELS,
      defaults: {
        chat: CHAT_MODELS[0].id,
        image: IMAGE_MODELS[0].id,
        embed: "@cf/baai/bge-base-en-v1.5",
      },
      limits: { maxMessages: 60, maxContextChars: 48000, chatPerMinute: 40, drawPerMinute: 10 },
    });
  }

  if (req.method === "POST" && (url.pathname === "/api/chat" || url.pathname === "/v1/chat/completions")) {
    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      return json(res, { error: err.message, code: "invalid_body" }, 400);
    }
    const messages = Array.isArray(body.messages)
      ? body.messages
      : body.prompt
        ? [{ role: "user", content: body.prompt }]
        : [];
    if (!messages.length) return json(res, { error: "Thiếu messages", code: "missing_messages" }, 400);

    const text = pickReply(messages);
    const openai = url.pathname === "/v1/chat/completions";

    if (!body.stream || openai) {
      return json(res, openai
        ? {
            id: "chatcmpl-" + Date.now(),
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: body.model,
            choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
            usage: { prompt_tokens: 120, completion_tokens: text.length / 4, total_tokens: 120 + text.length / 4 },
          }
        : { response: text, model: body.model, usage: { total_tokens: Math.round(120 + text.length / 4) }, fallbacks: [] });
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });

    let closed = false;
    req.on("close", () => (closed = true));

    const write = (obj) => {
      if (!closed) res.write(`data: ${JSON.stringify(obj)}\n\n`);
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    write({ meta: { model: body.model, fallbacks: [] } });
    // chia theo từ để hiệu ứng gõ tự nhiên
    const tokens = text.match(/\s*\S+/g) || [text];
    for (const t of tokens) {
      if (closed) break;
      write({ delta: t });
      await sleep(t.length > 12 ? 16 : 22);
    }
    write({ usage: { total_tokens: Math.round(120 + text.length / 4) } });
    write({ done: true });
    if (!closed) res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/title") {
    let body = {};
    try {
      body = await readBody(req);
    } catch {
      /* ignore */
    }
    const t = String(body.text || "").replace(/[#*`>\n]/g, " ").replace(/\s+/g, " ").trim();
    return json(res, { title: t.slice(0, 42) || "" });
  }

  if (req.method === "POST" && (url.pathname === "/api/draw" || url.pathname === "/v1/images/generations")) {
    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      return json(res, { error: err.message }, 400);
    }
    if (!body.prompt) return json(res, { error: "Vui lòng cung cấp prompt", code: "missing_prompt" }, 400);
    const image = mockImage(body.prompt, body.seed);
    await new Promise((r) => setTimeout(r, 900)); // giả lập độ trễ
    if (url.pathname === "/v1/images/generations") {
      return json(res, {
        created: Math.floor(Date.now() / 1000),
        data: [{ b64_json: image.split(",")[1] }],
      });
    }
    if (body.format === "binary" || (req.headers.accept || "").startsWith("image/")) {
      const b64 = image.split(",")[1];
      const buf = Buffer.from(b64, "base64");
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Content-Length": buf.length });
      return res.end(buf);
    }
    return json(res, {
      image,
      mime: "image/svg+xml",
      prompt: body.prompt,
      model: body.model || IMAGE_MODELS[0].id,
      steps: body.steps || 4,
      seed: body.seed ?? null,
      elapsed_ms: 900,
      created: Math.floor(Date.now() / 1000),
    });
  }

  if (req.method === "POST" && url.pathname === "/api/embed") {
    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      return json(res, { error: err.message }, 400);
    }
    const list = Array.isArray(body.text) ? body.text : body.text ? [body.text] : [];
    if (!list.length) return json(res, { error: "Thiếu text" }, 400);
    return json(res, {
      model: "@cf/baai/bge-base-en-v1.5",
      count: list.length,
      data: list.map((t, idx) =>
        Array.from({ length: 8 }, (_, i) => Math.sin(String(t).length + idx + i) / 2)
      ),
      shape: [list.length, 768],
    });
  }

  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")) {
    return json(res, { error: "Không tìm thấy endpoint " + url.pathname, code: "not_found" }, 404);
  }

  return serveStatic(req, res, url.pathname);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Aurora AI dev server → http://0.0.0.0:${PORT}`);
  console.log(UPSTREAM ? `Chuyển tiếp /api → ${UPSTREAM}` : "Chế độ AI giả lập (không gọi Cloudflare).");
});
