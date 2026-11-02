#!/usr/bin/env node
/**
 * Build bản "một tệp" cho Cloudflare Dashboard (Workers › Edit code).
 *
 *   node scripts/build-single.mjs
 *   → dist/worker.single.js
 *
 * Tệp kết quả chứa toàn bộ CSS + JS + HTML nhúng trong worker, nên chỉ cần
 * dán vào editor của Cloudflare và bấm Deploy (không cần wrangler/assets).
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const read = (p) => readFile(path.join(ROOT, p), "utf8");

const [worker, html, css, js] = await Promise.all([
  read("worker.js"),
  read("public/index.html"),
  read("public/styles.css"),
  read("public/app.js"),
]);

let page = html
  .replace('<link rel="stylesheet" href="styles.css">', () => `<style>\n${css}\n</style>`)
  .replace('<script src="app.js"></script>', () => `<script>\n${js}\n</script>`);

if (page.includes('href="styles.css"') || page.includes('src="app.js"')) {
  throw new Error("Không thay được CSS/JS — kiểm tra lại thẻ link/script trong index.html");
}

// tránh đóng sớm template literal trong worker
const escaped = page.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");

const out = worker.replace('const EMBEDDED_HTML = "";', `const EMBEDDED_HTML = \`${escaped}\`;`);

if (out === worker) throw new Error("Không tìm thấy EMBEDDED_HTML trong worker.js");

await mkdir(path.join(ROOT, "dist"), { recursive: true });
await writeFile(path.join(ROOT, "dist/worker.single.js"), out, "utf8");

const kb = (Buffer.byteLength(out) / 1024).toFixed(1);
console.log(`✔ dist/worker.single.js (${kb} KB) — dán vào Cloudflare Dashboard › Workers › Edit code`);
console.log("  Lưu ý: bản một tệp không phục vụ /styles.css hay /app.js riêng lẻ (đã nhúng inline).");
