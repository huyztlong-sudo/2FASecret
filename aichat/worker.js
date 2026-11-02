/**
 * AI Chat Platform — Cloudflare Worker (Workers AI)
 * -------------------------------------------------
 * Nâng cấp từ bản `aichat_cloudflare.txt` (chat + FLUX + embeddings) thành nền tảng chat:
 *   • /api/chat            — chat có streaming (SSE), giữ ngữ cảnh nhiều lượt, fallback model
 *   • /api/title           — tự sinh tiêu đề hội thoại
 *   • /api/draw            — tạo ảnh FLUX.1 Schnell (JSON base64 hoặc binary)
 *   • /api/embed           — embeddings
 *   • /api/models, /api/health
 *   • /v1/chat/completions, /v1/images/generations — tương thích chuẩn OpenAI
 *   • Giao diện (public/) do Workers Assets phục vụ; nếu không có assets thì worker vẫn
 *     trả về trang HTML tối giản hướng dẫn (không bao giờ trả 404 trần).
 *
 * Không đổi tên biến môi trường: chỉ cần binding `AI` (Workers AI) như trước.
 */

const VERSION = "2.0.0";

/**
 * HTML của giao diện được nhúng sẵn khi build bản "một tệp"
 * (`npm run build:single`). Khi triển khai cùng Workers Assets, hằng này
 * để trống và giao diện được phục vụ từ thư mục ./public.
 */
const EMBEDDED_HTML = "";

const DEFAULT_CHAT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const TITLE_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
const EMBED_MODEL = "@cf/baai/bge-base-en-v1.5";

/** Danh sách model gợi ý cho UI (id phải là model có trên Workers AI). */
const CHAT_MODELS = [
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", label: "Llama 3.3 70B · mạnh, đa năng", tier: "flagship", ctx: 24000 },
  { id: "@cf/meta/llama-3.1-8b-instruct-fast", label: "Llama 3.1 8B · nhanh, tiết kiệm", tier: "fast", ctx: 8000 },
  { id: "@cf/openai/gpt-oss-120b", label: "GPT-OSS 120B · suy luận sâu", tier: "flagship", ctx: 24000 },
  { id: "@cf/openai/gpt-oss-20b", label: "GPT-OSS 20B · cân bằng", tier: "balanced", ctx: 16000 },
  { id: "@cf/qwen/qwq-32b", label: "QwQ 32B · suy luận từng bước", tier: "reasoning", ctx: 16000 },
  { id: "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b", label: "DeepSeek R1 Distill 32B · suy luận", tier: "reasoning", ctx: 16000 },
  { id: "@cf/qwen/qwen3.8-27b", label: "Qwen 3.8 27B", tier: "balanced", ctx: 16000 },
  { id: "@cf/zai-org/glm-4.7-flash", label: "GLM 4.7 Flash · nhanh", tier: "fast", ctx: 16000 },
  { id: "@cf/google/gemma-3-12b-it", label: "Gemma 3 12B", tier: "balanced", ctx: 12000 },
  { id: "@cf/meta/llama-3.2-3b-instruct", label: "Llama 3.2 3B · siêu nhanh", tier: "fast", ctx: 8000 },
];

const IMAGE_MODELS = [
  { id: IMAGE_MODEL, label: "FLUX.1 Schnell", maxSteps: 8, defaultSteps: 4 },
  { id: "@cf/stabilityai/stable-diffusion-xl-base-1.0", label: "Stable Diffusion XL", maxSteps: 20, defaultSteps: 20 },
];

const FALLBACK_CHAIN = [
  DEFAULT_CHAT_MODEL,
  "@cf/meta/llama-3.1-8b-instruct-fast",
  "@cf/meta/llama-3.2-3b-instruct",
];

const MAX_BODY_BYTES = 256 * 1024;
const MAX_MESSAGES = 60;
const MAX_MESSAGE_CHARS = 24000;
const MAX_CONTEXT_CHARS = 48000;

/* ------------------------------------------------------------------ */
/* Tiện ích HTTP                                                       */
/* ------------------------------------------------------------------ */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
      ...extra,
    },
  });
}

function fail(message, status = 400, code = "bad_request", extra = {}) {
  return json({ error: message, code, ...extra }, status);
}

function sseResponse(stream) {
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...CORS_HEADERS,
    },
  });
}

async function readJson(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    const err = new Error("Nội dung yêu cầu quá lớn (giới hạn 256 KB)");
    err.status = 413;
    err.code = "payload_too_large";
    throw err;
  }
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    const err = new Error("JSON không hợp lệ");
    err.status = 400;
    err.code = "invalid_json";
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Rate limit đơn giản theo IP (mỗi isolate)                           */
/* ------------------------------------------------------------------ */

const buckets = new Map();

function rateLimit(request, key, limit, windowMs = 60_000) {
  const ip =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "anon";
  const id = `${key}:${ip}`;
  const now = Date.now();
  const bucket = buckets.get(id) || { hits: [], blockedUntil: 0 };

  if (bucket.blockedUntil > now) {
    return Math.ceil((bucket.blockedUntil - now) / 1000);
  }
  bucket.hits = bucket.hits.filter((t) => now - t < windowMs);
  if (bucket.hits.length >= limit) {
    bucket.blockedUntil = now + windowMs;
    buckets.set(id, bucket);
    return Math.ceil(windowMs / 1000);
  }
  bucket.hits.push(now);
  buckets.set(id, bucket);

  if (buckets.size > 5000) {
    for (const [k, b] of buckets) {
      if (b.hits.length === 0 && b.blockedUntil < now) buckets.delete(k);
    }
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Chuẩn hoá messages                                                  */
/* ------------------------------------------------------------------ */

const ROLES = new Set(["system", "user", "assistant"]);

function contentToText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (!part || typeof part !== "object") return "";
        if (typeof part.text === "string") return part.text;
        if (part.type === "image_url") return "[ảnh đính kèm không được hỗ trợ ở model này]";
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (content && typeof content === "object" && typeof content.text === "string") return content.text;
  return "";
}

function normalizeMessages(input) {
  if (!Array.isArray(input)) return [];
  return input
    .slice(-MAX_MESSAGES)
    .map((m) => {
      if (!m || typeof m !== "object") return null;
      const role = ROLES.has(m.role) ? m.role : "user";
      // Bỏ qua image_url… tránh làm hỏng payload các model text-only
      let text = contentToText(m.content);
      if (text.length > MAX_MESSAGE_CHARS) text = text.slice(0, MAX_MESSAGE_CHARS) + "\n…(đã cắt bớt)";
      if (!text.trim()) return null;
      return { role, content: text };
    })
    .filter(Boolean);
}

/**
 * Cắt bớt ngữ cảnh theo ngân sách ký tự, luôn giữ system + các lượt gần nhất
 * và đảm bảo hội thoại vẫn bắt đầu bằng một message "user".
 */
function trimContext(messages, budget = MAX_CONTEXT_CHARS) {
  if (!messages.length) return messages;
  const system = messages.filter((m) => m.role === "system");
  const rest = messages.filter((m) => m.role !== "system");

  const kept = [];
  let used = system.reduce((n, m) => n + m.content.length, 0);
  for (let i = rest.length - 1; i >= 0; i--) {
    const len = rest[i].content.length;
    if (used + len > budget && kept.length > 0) break;
    kept.unshift(rest[i]);
    used += len;
  }
  while (kept.length && kept[0].role !== "user") kept.shift();
  return [...system, ...kept];
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/* ------------------------------------------------------------------ */
/* Gọi Workers AI                                                      */
/* ------------------------------------------------------------------ */

function extractText(res) {
  if (res == null) return "";
  if (typeof res === "string") return res;
  if (typeof res.response === "string") return res.response;
  if (typeof res.text === "string") return res.text;
  if (res.response && typeof res.response === "object") {
    if (typeof res.response.response === "string") return res.response.response;
    try {
      return JSON.stringify(res.response);
    } catch {
      return "";
    }
  }
  if (Array.isArray(res.choices) && res.choices[0]?.message?.content) return String(res.choices[0].message.content);
  return "";
}

function extractUsage(res) {
  if (!res || typeof res !== "object") return undefined;
  return res.usage || res.usage_info || undefined;
}

const MODEL_ERROR_RE = /(no such model|model.*not (found|supported|available)|unknown model|not found.*model|unsupported model|4006)/i;

function looksLikeModelError(message) {
  return MODEL_ERROR_RE.test(String(message || ""));
}

/**
 * Chạy model với chuỗi fallback: { result, usedModel, skipped }.
 * Chỉ fallback khi lỗi liên quan tới model (model không tồn tại/không hỗ trợ);
 * các lỗi khác (rate limit, timeout, OOM…) được ném ra ngay cho client.
 */
async function withFallback(models, attempt) {
  const skipped = [];
  let lastError;
  for (const model of models) {
    try {
      const result = await attempt(model);
      return { result, usedModel: model, skipped };
    } catch (err) {
      lastError = err;
      const message = err?.message || String(err);
      if (!looksLikeModelError(message)) throw err;
      skipped.push({ model, reason: message.slice(0, 160) });
    }
  }
  throw lastError || new Error("Không gọi được model");
}

function friendlyError(err, status) {
  const message = String(err?.message || err || "Lỗi không xác định");
  if (status === 429 || /rate limit|too many requests|429/i.test(message)) {
    return { status: 429, code: "rate_limited", error: "Đã vượt giới hạn gọi AI. Vui lòng thử lại sau ít phút." };
  }
  if (/out of memory|memory/i.test(message)) {
    return { status: 503, code: "model_oom", error: "Model tạm quá tải (hết bộ nhớ). Hãy thử model nhỏ hơn." };
  }
  if (/quota|neurons|exceeded/i.test(message)) {
    return { status: 429, code: "quota_exceeded", error: "Tài khoản Cloudflare đã dùng hết hạn mức AI hôm nay." };
  }
  if (/timeout|timed out|aborted/i.test(message)) {
    return { status: 504, code: "timeout", error: "AI phản hồi quá lâu. Hãy thử lại hoặc chọn model nhanh hơn." };
  }
  if (looksLikeModelError(message)) {
    return { status: 400, code: "model_unavailable", error: `Model không khả dụng: ${message}` };
  }
  return { status: 502, code: "upstream_error", error: message };
}

/**
 * Khi model không hỗ trợ `stream: true` (hoặc trả về object thay vì stream),
 * giả lập stream để client luôn nhận cùng một giao thức SSE.
 */
function stringAsStream(text) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      // chia nhỏ để hiệu ứng chữ chạy tự nhiên
      const chunks = String(text).match(/[\s\S]{1,24}/g) || [""];
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ response: chunk })}\n\n`));
      }
      controller.close();
    },
  });
}

/** Đọc stream của Workers AI và chuyển thành các "delta" text. */
async function* chunkToDeltas(readable) {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let idleTimer;
  const IDLE_MS = 45_000;

  const idleGuard = new Promise((_, reject) => {
    idleTimer = setTimeout(() => reject(new Error("timeout: model không phản hồi trong 45s")), IDLE_MS);
  });
  idleGuard.catch(() => {});

  try {
    while (true) {
      const read = reader.read();
      const result = await Promise.race([read, idleGuard]);
      if (result.done) break;
      clearTimeout(idleTimer);
      buffer += decoder.decode(result.value, { stream: true });

      // Workers AI trả về SSE (`data: {...}`) — cũng có thể trả text thô.
      const parts = buffer.split(/\n\n/);
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const line = part.trim();
        if (!line) continue;
        if (line.startsWith("data:")) {
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const obj = JSON.parse(payload);
            const delta = typeof obj.response === "string" ? obj.response : obj.choices?.[0]?.delta?.content;
            if (delta) yield { delta };
            if (obj.usage) yield { usage: obj.usage };
          } catch {
            yield { delta: payload };
          }
        } else {
          yield { delta: part };
        }
      }
    }
    if (buffer.trim() && !buffer.trim().startsWith("data:")) yield { delta: buffer };
  } finally {
    clearTimeout(idleTimer);
    try {
      reader.releaseLock();
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

function buildChatOptions(body) {
  const temperature = clampNumber(body.temperature, 0, 2, 0.6);
  const max_tokens = Math.round(clampNumber(body.max_tokens ?? body.maxTokens, 64, 8192, 2048));
  const top_p = clampNumber(body.top_p ?? body.topP, 0.05, 1, 0.95);
  return { temperature, max_tokens, top_p };
}

async function handleChat(request, env, { openaiCompat = false } = {}) {
  if (!env.AI) return fail("Binding `AI` chưa được cấu hình cho Worker này.", 503, "ai_binding_missing");

  const limited = rateLimit(request, "chat", Number(env.RATE_LIMIT_CHAT || 40));
  if (limited) {
    return fail(`Bạn gửi quá nhanh. Thử lại sau ${limited}s.`, 429, "rate_limited", { retryAfter: limited });
  }

  let body;
  try {
    body = await readJson(request);
  } catch (err) {
    return fail(err.message, err.status || 400, err.code || "invalid_body");
  }

  let messages = normalizeMessages(body.messages);
  if (!messages.length && typeof body.prompt === "string" && body.prompt.trim()) {
    messages = normalizeMessages([{ role: "user", content: body.prompt }]);
  }
  if (!messages.length) {
    return fail("Thiếu `messages` hoặc `prompt`.", 400, "missing_messages");
  }

  if (!messages.some((m) => m.role === "system")) {
    const system = typeof body.system === "string" && body.system.trim()
      ? body.system.trim()
      : "Bạn là trợ lý AI thông minh, trả lời bằng tiếng Việt chu đáo, chính xác, có cấu trúc Markdown rõ ràng. Khi viết code, luôn dùng khối ``` kèm tên ngôn ngữ.";
    messages = [{ role: "system", content: system.slice(0, 4000) }, ...messages];
  }

  messages = trimContext(messages, Number(env.MAX_CONTEXT_CHARS || MAX_CONTEXT_CHARS));

  const requested = typeof body.model === "string" && body.model.trim() ? body.model.trim() : DEFAULT_CHAT_MODEL;
  if (!requested.startsWith("@") && !requested.includes("/")) {
    return fail("`model` không hợp lệ. Dùng id dạng @cf/… ", 400, "invalid_model");
  }

  const chain = [requested, ...FALLBACK_CHAIN.filter((m) => m !== requested)];
  const wantStream = Boolean(body.stream);
  const options = buildChatOptions(body);

  if (!wantStream) {
    try {
      const { result, usedModel, skipped } = await withFallback(
        chain,
        (model) => env.AI.run(model, { messages, ...options })
      );
      const text = extractText(result) || "_(Model không trả về nội dung.)_";
      if (openaiCompat) {
        return json({
          id: "chatcmpl-" + Date.now(),
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: usedModel,
          choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
          usage: extractUsage(result) || {},
        });
      }
      return json({
        response: text,
        model: usedModel,
        requestedModel: requested,
        skippedModels: skipped,
        usage: extractUsage(result) || null,
      });
    } catch (err) {
      const f = friendlyError(err);
      return openaiCompat
        ? json({ error: { message: f.error, type: f.code } }, f.status)
        : fail(f.error, f.status, f.code);
    }
  }

  // ----- Streaming -----
  const encoder = new TextEncoder();
  let model = requested;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        send({ done: true, model });
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      };

      try {
        let usage = null;
        const picked = await withFallback(
          chain,
          (m) => env.AI.run(m, { messages, ...options, stream: true })
        );
        const result = picked.result;
        model = picked.usedModel;
        send({ meta: { model: picked.usedModel, requestedModel: requested, skippedModels: picked.skipped, startedAt: Date.now() } });

        const readable =
          result instanceof ReadableStream
            ? result
            : new Response(JSON.stringify(result ?? {})).body;

        if (!(result instanceof ReadableStream)) {
          const text = extractText(result);
          if (text) send({ delta: text });
          usage = extractUsage(result) || null;
        } else {
          for await (const item of chunkToDeltas(readable)) {
            if (item.delta) send({ delta: item.delta });
            if (item.usage) usage = item.usage;
          }
        }
        send({ usage });
        close();
      } catch (err) {
        const f = friendlyError(err);
        try {
          send({ error: { message: f.error, code: f.code, status: f.status } });
          close();
        } catch {
          try {
            controller.close();
          } catch {}
        }
      }
    },
  });

  return sseResponse(stream);
}

async function handleTitle(request, env) {
  if (!env.AI) return json({ title: "" }, 200);
  let body;
  try {
    body = await readJson(request);
  } catch (err) {
    return fail(err.message, err.status || 400, err.code);
  }
  const text = String(body.text || "").trim().slice(0, 2000);
  if (!text) return json({ title: "" });

  try {
    const result = await env.AI.run(body.model || TITLE_MODEL, {
      messages: [
        {
          role: "system",
          content:
            "Nhiệm vụ: đặt tiêu đề cực ngắn cho hội thoại. Trả về DUY NHẤT một dòng, tối đa 8 từ, không dấu ngoặc kép, không giải thích, cùng ngôn ngữ với nội dung.",
        },
        { role: "user", content: text },
      ],
      max_tokens: 48,
      temperature: 0.2,
    });
    const raw = extractText(result);
    const firstLine = raw.split("\n").map((l) => l.trim()).find(Boolean) || "";
    const title = firstLine
      .replace(/^[\s"'“”«»*_`#-]+/, "")
      .replace(/[\s"'“”«»*_`]+$/, "")
      .replace(/[.。]+$/, "")
      .slice(0, 90)
      .trim();
    return json({ title });
  } catch (err) {
    return json({ title: "", warning: String(err?.message || err) });
  }
}

function detectImageMime(base64, fallback = "image/png") {
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("iVBOR")) return "image/png";
  if (base64.startsWith("UklGR")) return "image/webp";
  if (base64.startsWith("R0lGOD")) return "image/gif";
  if (base64.startsWith("PHN2Zy") || base64.startsWith("PD94bWw")) return "image/svg+xml";
  return fallback;
}

async function handleDraw(request, env) {
  if (!env.AI) return fail("Binding `AI` chưa được cấu hình cho Worker này.", 503, "ai_binding_missing");

  const limited = rateLimit(request, "draw", Number(env.RATE_LIMIT_DRAW || 10));
  if (limited) return fail(`Bạn tạo ảnh quá nhanh. Thử lại sau ${limited}s.`, 429, "rate_limited");

  let body;
  try {
    body = await readJson(request);
  } catch (err) {
    return fail(err.message, err.status || 400, err.code);
  }

  const prompt = String(body.prompt || "").trim();
  if (!prompt) return fail("Vui lòng cung cấp `prompt`.", 400, "missing_prompt");
  if (prompt.length > 2048) return fail("Prompt quá dài (tối đa 2048 ký tự).", 400, "prompt_too_long");

  const model = IMAGE_MODELS.some((m) => m.id === body.model) ? body.model : IMAGE_MODEL;
  const meta = IMAGE_MODELS.find((m) => m.id === model) || IMAGE_MODELS[0];
  const steps = Math.round(clampNumber(body.steps, 1, meta.maxSteps, meta.defaultSteps));
  const seed = Number.isFinite(Number(body.seed)) ? Math.floor(Number(body.seed)) : undefined;

  const started = Date.now();
  try {
    const payload = { prompt, steps };
    if (seed !== undefined) payload.seed = Math.abs(seed) % 2147483647;
    if (body.negative_prompt && model.includes("stable-diffusion")) {
      payload.negative_prompt = String(body.negative_prompt).slice(0, 1024);
    }

    const result = await env.AI.run(model, payload);

    let base64 = "";
    if (typeof result === "string") base64 = result;
    else if (result?.image) base64 = result.image;
    else if (result instanceof ReadableStream) {
      const buf = await new Response(result).arrayBuffer();
      let binary = "";
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      base64 = btoa(binary);
    } else if (result instanceof ArrayBuffer) {
      let binary = "";
      const bytes = new Uint8Array(result);
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      base64 = btoa(binary);
    }

    if (!base64) return fail("Model không trả về ảnh.", 502, "empty_image");

    const mime = detectImageMime(base64);
    const wantsBinary =
      body.format === "binary" ||
      (body.format !== "json" && (/^image\//.test(request.headers.get("Accept") || "") || new URL(request.url).searchParams.get("raw") === "1"));

    if (wantsBinary) {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Response(bytes, {
        headers: { "Content-Type": mime, "Cache-Control": "no-store", ...CORS_HEADERS },
      });
    }

    return json({
      image: `data:${mime};base64,${base64}`,
      mime,
      prompt,
      model,
      steps,
      seed: seed ?? null,
      elapsed_ms: Date.now() - started,
      created: Math.floor(Date.now() / 1000),
    });
  } catch (err) {
    const f = friendlyError(err);
    return fail(f.error, f.status, f.code);
  }
}

async function handleEmbed(request, env) {
  if (!env.AI) return fail("Binding `AI` chưa được cấu hình cho Worker này.", 503, "ai_binding_missing");
  let body;
  try {
    body = await readJson(request);
  } catch (err) {
    return fail(err.message, err.status || 400, err.code);
  }
  const input = body.text ?? body.input ?? body.texts;
  const list = (Array.isArray(input) ? input : [input])
    .map((t) => String(t ?? "").trim())
    .filter(Boolean)
    .slice(0, 32);
  if (!list.length) return fail("Vui lòng cung cấp `text` (chuỗi hoặc mảng).", 400, "missing_text");

  try {
    const result = await env.AI.run(EMBED_MODEL, { text: list, pooling: body.pooling || "mean" });
    const vectors = result?.data || result?.embeddings || [];
    return json({ model: EMBED_MODEL, count: vectors.length, data: vectors, shape: result?.shape || null });
  } catch (err) {
    const f = friendlyError(err);
    return fail(f.error, f.status, f.code);
  }
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "SAMEORIGIN",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      // ---------- API ----------
      if (url.pathname === "/api/health" || url.pathname === "/api/models") {
        return json({
          ok: true,
          version: VERSION,
          ai: Boolean(env.AI),
          chatModels: CHAT_MODELS,
          imageModels: IMAGE_MODELS,
          defaults: {
            chat: DEFAULT_CHAT_MODEL,
            image: IMAGE_MODEL,
            embed: EMBED_MODEL,
          },
          limits: {
            maxMessages: MAX_MESSAGES,
            maxContextChars: Number(env.MAX_CONTEXT_CHARS || MAX_CONTEXT_CHARS),
            chatPerMinute: Number(env.RATE_LIMIT_CHAT || 40),
            drawPerMinute: Number(env.RATE_LIMIT_DRAW || 10),
          },
        });
      }

      if (request.method === "POST" && (url.pathname === "/api/chat" || url.pathname === "/api/chat/completions")) {
        return await handleChat(request, env);
      }

      if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
        return await handleChat(request, env, { openaiCompat: true });
      }

      if (request.method === "POST" && url.pathname === "/api/title") {
        return await handleTitle(request, env);
      }

      if (request.method === "POST" && (url.pathname === "/api/draw" || url.pathname === "/v1/images/generations")) {
        if (url.pathname === "/v1/images/generations") {
          const cloned = request.clone();
          const body = await readJson(cloned).catch(() => ({}));
          const resp = await handleDraw(
            new Request(request.url, {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify({ ...body, format: "json" }),
            }),
            env
          );
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) return json({ error: data.error || "Không tạo được ảnh" }, resp.status);
          return json({ created: data.created, data: [{ b64_json: String(data.image || "").split(",")[1] || "" }] });
        }
        return await handleDraw(request, env);
      }

      if (request.method === "POST" && url.pathname === "/api/embed") {
        return await handleEmbed(request, env);
      }

      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")) {
        return fail(`Không tìm thấy endpoint ${url.pathname}`, 404, "not_found");
      }

      // ---------- Tài nguyên tĩnh ----------
      if (request.method !== "GET" && request.method !== "HEAD") {
        return fail("Phương thức không được hỗ trợ", 405, "method_not_allowed");
      }

      if (env.ASSETS) {
        const assetResponse = await env.ASSETS.fetch(request);
        if (assetResponse.status !== 404) {
          const headers = new Headers(assetResponse.headers);
          for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
          return new Response(assetResponse.body, { status: assetResponse.status, headers });
        }
        // SPA fallback
        const index = await env.ASSETS.fetch(new Request(new URL("/index.html", url), request));
        if (index.status === 200) {
          const headers = new Headers(index.headers);
          for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
          return new Response(index.body, { status: 200, headers });
        }
      }

      if (url.pathname === "/" || url.pathname === "/index.html") {
        return new Response(EMBEDDED_HTML || fallbackHtml(), {
          headers: { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS },
        });
      }

      return fail("Không tìm thấy tài nguyên", 404, "not_found");
    } catch (err) {
      console.error("Unhandled error:", err);
      return fail("Lỗi máy chủ không mong đợi: " + (err?.message || err), 500, "internal_error");
    }
  },
};

/** Trang dự phòng khi triển khai worker mà chưa bật Workers Assets. */
function fallbackHtml() {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>AI Chat · API đang chạy</title>
<style>body{font-family:system-ui,sans-serif;background:#0a0912;color:#ece9f7;display:grid;place-items:center;min-height:100vh;margin:0}
.card{max-width:560px;padding:32px;border:1px solid #251f38;border-radius:16px;background:#12101c}
h1{font-size:20px;margin:0 0 8px;background:linear-gradient(90deg,#a855f7,#22d3ee);-webkit-background-clip:text;background-clip:text;color:transparent}
code{background:#1c1730;padding:2px 6px;border-radius:6px;color:#c4b5fd}</style></head>
<body><div class="card"><h1>Worker API đang chạy</h1>
<p>Giao diện chưa được đính kèm. Hãy bật Workers Assets:</p>
<pre><code>[assets]
directory = "./public"</code></pre>
<p>Các endpoint: <code>/api/chat</code>, <code>/api/draw</code>, <code>/api/embed</code>, <code>/api/models</code>.</p>
</div></body></html>`;
}
