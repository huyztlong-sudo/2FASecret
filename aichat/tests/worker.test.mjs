/**
 * Smoke test cho worker (chạy bằng `node --test`, không cần Cloudflare).
 *   cd aichat && npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const JSON_HEADERS = { "content-type": "application/json" };

function envWith(run) {
  return { AI: { run } };
}

function call(env, path, init) {
  return worker.fetch(new Request("https://ai.test" + path, init), env, {});
}

function post(env, path, body) {
  return call(env, path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
}

const okRun = async (model, opts) => {
  if (String(model).includes("flux")) return { image: "R0lGODlhAQABAAAAACw=" };
  if (String(model).includes("bge")) return { data: [[0.1, 0.2]], shape: [1, 2] };
  if (opts.stream) {
    const enc = new TextEncoder();
    return new ReadableStream({
      start(c) {
        c.enqueue(enc.encode('data: {"response":"Xin "}\n\n'));
        c.enqueue(enc.encode('data: {"response":"chào"}\n\n'));
        c.close();
      },
    });
  }
  return { response: "Xin chào", usage: { total_tokens: 12 } };
};

test("GET /api/models trả danh sách model và cờ AI", async () => {
  const res = await call(envWith(okRun), "/api/models");
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.ai, true);
  assert.ok(Array.isArray(data.chatModels) && data.chatModels.length > 3);
  assert.ok(data.defaults.chat.startsWith("@cf/"));
});

test("POST /api/chat trả về nội dung + model đã dùng", async () => {
  const res = await post(envWith(okRun), "/api/chat", { prompt: "chào" });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.response, "Xin chào");
  assert.ok(data.model);
  assert.equal(data.usage.total_tokens, 12);
});

test("POST /api/chat stream trả SSE có meta/delta/done", async () => {
  const res = await post(envWith(okRun), "/api/chat", {
    messages: [{ role: "user", content: "chào" }],
    stream: true,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /"meta"/);
  assert.match(text, /"delta":"Xin "/);
  assert.match(text, /"done":true/);
  assert.match(text, /\[DONE\]/);
});

test("Model không tồn tại thì fallback sang model kế tiếp", async () => {
  const tried = [];
  const env = envWith(async (model, opts) => {
    tried.push(model);
    if (String(model).includes("llama-3.3")) throw new Error("No such model: " + model);
    return { response: "ok" };
  });
  const res = await post(env, "/api/chat", { prompt: "hi", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.response, "ok");
  assert.equal(tried.length, 2);
  assert.equal(data.skippedModels.length, 1);
  assert.notEqual(data.model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
});

test("Rate limit 429 không fallback và trả thông báo thân thiện", async () => {
  const env = envWith(async () => {
    throw new Error("429 rate limit exceeded");
  });
  const res = await post(env, "/api/chat", { prompt: "hi" });
  assert.equal(res.status, 429);
  const data = await res.json();
  assert.equal(data.code, "rate_limited");
  assert.match(data.error, /giới hạn/i);
});

test("Stream khi model chỉ trả object vẫn được chuyển thành SSE", async () => {
  const env = envWith(async () => ({ response: "không hỗ trợ stream" }));
  const res = await post(env, "/api/chat", { messages: [{ role: "user", content: "x" }], stream: true });
  const text = await res.text();
  assert.match(text, /không hỗ trợ stream/);
  assert.match(text, /"done":true/);
});

test("Chuẩn hoá messages: cắt bớt, bỏ role lạ, luôn có system", async () => {
  let captured;
  const env = envWith(async (model, opts) => {
    captured = opts.messages;
    return { response: "x" };
  });
  const many = Array.from({ length: 100 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "msg" + i }));
  many.push({ role: "tool", content: "bỏ qua" });
  await post(env, "/api/chat", { messages: many });
  assert.equal(captured[0].role, "system");
  assert.ok(captured.length <= 61, "tối đa 60 message + system");
  assert.ok(!captured.some((m) => m.role === "tool"));
});

test("JSON hỏng trả 400 và body quá lớn bị chặn", async () => {
  const env = envWith(okRun);
  const bad = await call(env, "/api/chat", { method: "POST", headers: JSON_HEADERS, body: "không phải json" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, "invalid_json");

  const huge = await post(env, "/api/chat", { prompt: "x".repeat(300 * 1024) });
  // 413 = payload quá lớn (mong đợi); 400 chấp nhận được nếu server kiểm tra khác thứ tự
  assert.ok([400, 413].includes(huge.status), "phải bị từ chối, nhận: " + huge.status);
});

test("Thiếu binding AI trả 503", async () => {
  const res = await post({}, "/api/chat", { prompt: "hi" });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "ai_binding_missing");
});

test("POST /api/draw hỗ trợ JSON, binary và /v1/images/generations", async () => {
  const env = envWith(okRun);

  const asJson = await post(env, "/api/draw", { prompt: "mèo", format: "json" });
  const data = await asJson.json();
  assert.equal(asJson.status, 200);
  assert.match(data.image, /^data:image\//);
  assert.equal(data.steps, 4);

  const asBinary = await call(env, "/api/draw", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "image/*" },
    body: JSON.stringify({ prompt: "mèo" }),
  });
  assert.equal(asBinary.status, 200);
  assert.match(asBinary.headers.get("content-type"), /^image\//);

  const openai = await post(env, "/v1/images/generations", { prompt: "mèo" });
  const oa = await openai.json();
  assert.ok(oa.data[0].b64_json.length > 0);
});

test("Prompt ảnh thiếu hoặc quá dài bị từ chối", async () => {
  const env = envWith(okRun);
  assert.equal((await post(env, "/api/draw", {})).status, 400);
  assert.equal((await post(env, "/api/draw", { prompt: "x".repeat(3000) })).status, 400);
});

test("POST /api/title làm sạch dấu ngoặc kép", async () => {
  const env = envWith(async () => ({ response: '"Tiêu đề hay"\nphần thừa' }));
  const res = await post(env, "/api/title", { text: "nội dung" });
  const data = await res.json();
  assert.equal(data.title, "Tiêu đề hay");
});

test("POST /api/embed trả vector và số lượng", async () => {
  const res = await post(envWith(okRun), "/api/embed", { text: ["a", "b"] });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.count, 1);
  assert.ok(Array.isArray(data.data[0]));

  assert.equal((await post(envWith(okRun), "/api/embed", { text: "" })).status, 400);
});

test("/v1/chat/completions tương thích OpenAI", async () => {
  const res = await post(envWith(okRun), "/v1/chat/completions", { messages: [{ role: "user", content: "hi" }] });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.object, "chat.completion");
  assert.equal(data.choices[0].message.content, "Xin chào");
});

test("Endpoint lạ trả 404 JSON, OPTIONS trả 204", async () => {
  const env = envWith(okRun);
  const notFound = await call(env, "/api/khong-co");
  assert.equal(notFound.status, 404);
  assert.equal((await notFound.json()).code, "not_found");

  const opt = await call(env, "/api/chat", { method: "OPTIONS" });
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
});

test("Trang chủ trả HTML (fallback hoặc bản nhúng)", async () => {
  const res = await call(envWith(okRun), "/");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  const html = await res.text();
  assert.match(html, /<!doctype html>/i);
});
