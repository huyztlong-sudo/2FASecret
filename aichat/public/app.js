/* =========================================================================
 * Aurora AI — front-end
 * -------------------------------------------------------------------------
 * Điểm khác biệt so với bản gốc:
 *   1. Lưu lịch sử hội thoại (localStorage) + khôi phục khi tải lại.
 *   2. Gửi toàn bộ ngữ cảnh nhiều lượt (có cắt bớt theo ngân sách).
 *   3. Sidebar quản lý hội thoại (tìm kiếm, ghim, đổi tên, xoá, hoàn tác).
 *   4. Sao chép / tạo lại câu trả lời / xuất hội thoại (MD, JSON).
 *   5. Drawer cài đặt AI (model, temperature, token, system prompt, stream…).
 *   6. Studio tạo ảnh FLUX riêng + thư viện ảnh.
 *   7. Markdown được render thành DOM node — KHÔNG dùng innerHTML với dữ liệu
 *      người dùng/model (chặn XSS), link được lọc scheme.
 *   8. Trạng thái lỗi rõ ràng, huỷ yêu cầu, chống gửi trùng, rate-limit message.
 * ========================================================================= */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ */
  /* 0. Hằng số & tiện ích                                              */
  /* ------------------------------------------------------------------ */

  var APP_VERSION = "2.0.0";
  var KEY = {
    settings: "aurora.settings.v1",
    convs: "aurora.convs.v1",
    images: "aurora.images.v1",
    active: "aurora.active.v1"
  };

  var DEFAULT_CHAT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  var DEFAULT_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

  var DEFAULT_SETTINGS = {
    model: DEFAULT_CHAT_MODEL,
    temperature: 0.6,
    maxTokens: 2048,
    topP: 0.95,
    contextTurns: 12,
    system: "",
    stream: true,
    autoTitle: true,
    enterSend: true,
    persist: true,
    theme: "dark"
  };

  var DEFAULT_SYSTEM = [
    "Bạn là trợ lý AI thông minh của Aurora AI, trả lời bằng tiếng Việt (trừ khi người dùng dùng ngôn ngữ khác).",
    "Trả lời chính xác, có cấu trúc rõ ràng bằng Markdown: tiêu đề ngắn, gạch đầu dòng khi liệt kê, bảng khi so sánh.",
    "Khi viết code, luôn dùng khối ba dấu huyền kèm tên ngôn ngữ và giải thích ngắn gọn các phần quan trọng.",
    "Nếu không chắc chắn, hãy nói rõ mức độ chắc chắn thay vì bịa thông tin."
  ].join(" ");

  var SUGGESTIONS = [
    { ico: "💡", title: "Giải thích khái niệm", text: "Giải thích Cloudflare Workers là gì và khi nào nên dùng, kèm ví dụ code tối giản." },
    { ico: "🧑‍💻", title: "Sửa lỗi code", text: "Giúp tôi tìm lỗi trong đoạn code JavaScript sau và giải thích cách sửa:\n\n```js\nconst list = [1,2,3];\nfor (var i = 0; i < list.length; i++) {\n  setTimeout(() => console.log(list[i]), 100);\n}\n```" },
    { ico: "✍️", title: "Viết nội dung", text: "Viết cho tôi một bài đăng ngắn giới thiệu tính năng lưu lịch sử hội thoại của ứng dụng chat AI." },
    { ico: "🗺️", title: "Lên kế hoạch", text: "Lập kế hoạch 7 ngày để học Cloudflare Workers AI cho người mới, mỗi ngày 1 giờ." }
  ];

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function uid(prefix) {
    return (prefix || "id") + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  }

  function clamp(n, min, max) {
    n = Number(n);
    if (!isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function debounce(fn, wait) {
    var t;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function fmtClock(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function startOfDay(d) {
    var x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x.getTime();
  }

  function relGroup(ts) {
    var today = startOfDay(Date.now());
    var day = 86400000;
    if (ts >= today) return "Hôm nay";
    if (ts >= today - day) return "Hôm qua";
    if (ts >= today - 7 * day) return "7 ngày qua";
    if (ts >= today - 30 * day) return "30 ngày qua";
    return "Cũ hơn";
  }

  function fmtDateTime(ts) {
    var d = new Date(ts);
    return pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1) + "/" + d.getFullYear() + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function bytes(n) {
    if (!n) return "0 B";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(2) + " MB";
  }

  function tryStorageSize() {
    var total = 0;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        total += (k ? k.length : 0) + ((localStorage.getItem(k) || "").length);
      }
    } catch (e) { /* ignore */ }
    return total * 2; // UTF-16 xấp xỉ
  }

  /* ---------------------------- Clipboard ---------------------------- */

  function copyText(text, okMessage) {
    var done = function () { toast(okMessage || "Đã sao chép", "ok"); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(function () { legacyCopy(text, done); });
    } else {
      legacyCopy(text, done);
    }
  }

  function legacyCopy(text, done) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-2000px";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) done();
      else toast("Trình duyệt chặn sao chép — hãy chọn nội dung và Ctrl+C", "err");
    } catch (e) {
      toast("Không sao chép được: " + e.message, "err");
    }
  }

  function downloadText(filename, text, mime) {
    try {
      var blob = new Blob([text], { type: (mime || "text/plain") + ";charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        URL.revokeObjectURL(url);
        a.remove();
      }, 400);
      toast("Đã tải " + filename, "ok");
    } catch (e) {
      toast("Không tải được tệp: " + e.message, "err");
    }
  }

  function slugify(s) {
    return String(s || "hoi-thoai")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 48) || "hoi-thoai";
  }

  /* ------------------------------ Toast ------------------------------ */

  function toast(message, type, action) {
    var wrap = $("#toasts");
    var node = el("div", "toast" + (type === "ok" ? " ok" : type === "err" ? " err" : ""));
    node.appendChild(el("span", null, message));
    if (action && action.label) {
      var btn = el("button", "act ok", action.label);
      btn.style.fontWeight = "700";
      btn.addEventListener("click", function () {
        action.onClick();
        kill();
      });
      node.appendChild(btn);
    }
    wrap.appendChild(node);
    var timer = setTimeout(kill, action ? 6000 : 2800);
    function kill() {
      clearTimeout(timer);
      node.classList.add("out");
      setTimeout(function () { node.remove(); }, 240);
    }
    return node;
  }

  /* ------------------------------------------------------------------ */
  /* 1. Lưu trữ                                                          */
  /* ------------------------------------------------------------------ */

  var store = {
    get: function (key, fallback) {
      try {
        var raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
      } catch (e) {
        return fallback;
      }
    },
    set: function (key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (e) {
        if (e && (e.name === "QuotaExceededError" || e.code === 22)) {
          // Giải phóng: xoá ảnh cũ trước, rồi báo người dùng
          if (state.images.length) {
            var removed = state.images.splice(Math.max(0, state.images.length - 6));
            try { localStorage.setItem(KEY.images, JSON.stringify(state.images)); } catch (e2) { /* ignore */ }
            if (removed.length) toast("Bộ nhớ trình duyệt đầy — đã xoá " + removed.length + " ảnh cũ", "err");
            renderGallery();
            return store.set(key, value);
          }
          toast("Bộ nhớ trình duyệt đầy. Hãy xoá bớt hội thoại hoặc tắt lưu lịch sử.", "err");
        }
        return false;
      }
    },
    remove: function (key) {
      try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
    }
  };

  /* ------------------------------------------------------------------ */
  /* 2. Markdown renderer an toàn (DOM, không innerHTML)                 */
  /* ------------------------------------------------------------------ */

  var SAFE_SCHEME = /^(https?:|mailto:|tel:)/i;

  function safeUrl(raw) {
    var url = String(raw || "").trim();
    // loại bỏ ký tự điều khiển có thể dùng để lách, ví dụ "java\tscript:"
    var cleaned = url.replace(/[\u0000-\u001F\u007F\s]+/g, function (m, offset) {
      return offset === 0 ? "" : "";
    });
    if (!SAFE_SCHEME.test(cleaned)) return null;
    return cleaned;
  }

  function codeSpan(text) {
    return el("code", null, text);
  }

  function externalLink(href, labelNodes) {
    var a = el("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    if (Array.isArray(labelNodes)) labelNodes.forEach(function (n) { a.appendChild(n); });
    else a.textContent = String(labelNodes);
    return a;
  }

  /**
   * Inline parser: chạy trên chuỗi thô, tạo text node cho mọi nội dung
   * (do đó không có đường nào để HTML lọt vào DOM).
   */
  function inline(text, depth) {
    depth = depth || 0;
    var frag = document.createDocumentFragment();
    var buf = "";
    var i = 0;
    var len = text.length;

    function flush() {
      if (buf) { frag.appendChild(document.createTextNode(buf)); buf = ""; }
    }

    function rest(n) { return text.slice(i, i + n); }

    if (depth > 6) { frag.appendChild(document.createTextNode(text)); return frag; }

    while (i < len) {
      var ch = text[i];
      var m;

      if (ch === "`") {
        m = /^`([^`\n]+)`/.exec(text.slice(i));
        if (m) { flush(); frag.appendChild(codeSpan(m[1])); i += m[0].length; continue; }
      }

      if (ch === "\\" && i + 1 < len) {
        // escape
        flush();
        frag.appendChild(document.createTextNode(text[i + 1]));
        i += 2;
        continue;
      }

      if (ch === "*" || ch === "_" || ch === "~") {
        var triple = rest(3);
        if (triple === "***" || triple === "___") {
          m = /^(\*\*\*|___)([\s\S]+?)\1/.exec(text.slice(i));
          if (m) {
            flush();
            var bi = el("strong"), ei = el("em");
            ei.appendChild(inline(m[2], depth + 1));
            bi.appendChild(ei);
            frag.appendChild(bi);
            i += m[0].length;
            continue;
          }
        }
        if (rest(2) === "**" || rest(2) === "__") {
          m = /^(\*\*|__)([\s\S]+?)\1/.exec(text.slice(i));
          if (m) { flush(); var s = el("strong"); s.appendChild(inline(m[2], depth + 1)); frag.appendChild(s); i += m[0].length; continue; }
        }
        if (rest(2) === "~~") {
          m = /^~~([\s\S]+?)~~/.exec(text.slice(i));
          if (m) { flush(); var d = el("del"); d.appendChild(inline(m[1], depth + 1)); frag.appendChild(d); i += m[0].length; continue; }
        }
        if (ch === "*" || ch === "_") {
          m = /^(\*|_)([^*_\n]+?)\1/.exec(text.slice(i));
          if (m) { flush(); var em = el("em"); em.appendChild(inline(m[2], depth + 1)); frag.appendChild(em); i += m[0].length; continue; }
        }
      }

      if (ch === "[") {
        m = /^\[([^\]]*)\]\(([^()\s]*)(?:\s+"([^"]*)")?\)/.exec(text.slice(i));
        if (m) {
          var href = safeUrl(m[2]);
          flush();
          if (!href) {
            frag.appendChild(document.createTextNode("[" + m[1] + "](" + m[2] + ")"));
          } else {
            frag.appendChild(externalLink(href, toArray(inline(m[1], depth + 1).childNodes)));
          }
          i += m[0].length;
          continue;
        }
      }

      if (ch === "h" && /^https?:\/\//.test(text.slice(i, i + 8))) {
        m = /^https?:\/\/[^\s<>"')]+/.exec(text.slice(i));
        if (m) {
          flush();
          frag.appendChild(externalLink(m[0], m[0]));
          i += m[0].length;
          continue;
        }
      }

      buf += ch;
      i++;
    }
    flush();
    return frag;
  }

  function toArray(list) {
    return Array.prototype.slice.call(list);
  }

  /* ------------------------------ Blocks ----------------------------- */

  var FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/;

  function codeBlock(code, lang) {
    var wrap = el("div", "code-block");
    var pre = el("pre");
    var codeEl = el("code");
    codeEl.textContent = code.replace(/\n$/, "");
    if (lang) codeEl.className = "lang-" + lang.toLowerCase();
    pre.appendChild(codeEl);

    var head = el("div", "code-head");
    head.appendChild(el("span", null, lang || "code"));
    var copyBtn = el("button", "code-copy", "⧉ Copy");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", function () {
      copyText(code.replace(/\n$/, ""), "Đã sao chép code");
      copyBtn.textContent = "✓ Đã chép";
      setTimeout(function () { copyBtn.textContent = "⧉ Copy"; }, 1600);
    });
    head.appendChild(copyBtn);

    wrap.appendChild(head);
    wrap.appendChild(pre);
    return wrap;
  }

  var BLOCK_START = /^\s*(#{1,6}\s|>|```|~~~|\s*([-*+]|\d+[.)])\s+|\|.*\||(-{3,}|\*{3,}|_{3,})\s*$)/;

  function isListItem(line) {
    return /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.test(line);
  }

  function renderBlocks(text) {
    var frag = document.createDocumentFragment();
    var lines = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];

      // --- blank ---
      if (!line.trim()) { i++; continue; }

      // --- fenced code ---
      var fence = FENCE.exec(line);
      if (fence) {
        var marker = fence[1][0];
        var lang = fence[2] || "";
        var code = [];
        i++;
        while (i < lines.length && !new RegExp("^\\s*" + (marker === "`" ? "```" : "~~~") + "+\\s*$").test(lines[i])) {
          code.push(lines[i]);
          i++;
        }
        i++; // skip closing fence (hoặc hết chuỗi khi stream dở)
        frag.appendChild(codeBlock(code.join("\n"), lang));
        continue;
      }

      // --- heading ---
      var h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        var level = h[1].length;
        var hEl = el("h" + level);
        hEl.appendChild(inline(h[2].replace(/\s+#+\s*$/, "")));
        frag.appendChild(hEl);
        i++;
        continue;
      }

      // --- hr ---
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        frag.appendChild(el("hr"));
        i++;
        continue;
      }

      // --- blockquote ---
      if (/^\s*>/.test(line)) {
        var quoted = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quoted.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        var bq = el("blockquote");
        bq.appendChild(renderBlocks(quoted.join("\n")));
        frag.appendChild(bq);
        continue;
      }

      // --- table ---
      if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]) && /-/.test(lines[i + 1])) {
        var tableLines = [];
        while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) {
          tableLines.push(lines[i]);
          i++;
        }
        frag.appendChild(buildTable(tableLines));
        continue;
      }

      // --- list ---
      if (isListItem(line)) {
        var listRes = buildList(lines, i);
        frag.appendChild(listRes.node);
        i = listRes.next;
        continue;
      }

      // --- paragraph ---
      var para = [];
      while (i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i])) {
        para.push(lines[i]);
        i++;
      }
      if (!para.length) { // phòng trường hợp BLOCK_START khớp nhưng không xử lý được
        para.push(lines[i]);
        i++;
      }
      var p = el("p");
      para.forEach(function (pl, idx) {
        if (idx) p.appendChild(document.createElement("br"));
        p.appendChild(inline(pl.trim()));
      });
      frag.appendChild(p);
    }

    return frag;
  }

  function splitRow(row) {
    var s = row.trim().replace(/^\|/, "").replace(/\|$/, "");
    return s.split("|").map(function (c) { return c.trim(); });
  }

  function buildTable(lines) {
    var table = el("table");
    var thead = el("thead");
    var tbody = el("tbody");
    var head = splitRow(lines[0]);
    var trh = el("tr");
    head.forEach(function (cell) {
      var th = el("th");
      th.appendChild(inline(cell));
      trh.appendChild(th);
    });
    thead.appendChild(trh);
    table.appendChild(thead);

    for (var r = 2; r < lines.length; r++) {
      var cells = splitRow(lines[r]);
      if (!cells.length) continue;
      var tr = el("tr");
      for (var c = 0; c < head.length; c++) {
        var td = el("td");
        td.appendChild(inline(cells[c] || ""));
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  function buildList(lines, start) {
    var root = null;
    var stack = []; // {indent, list}
    var i = start;
    var firstIndent = null;

    while (i < lines.length) {
      var m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
      if (m) {
        var indent = m[1].replace(/\t/g, "    ").length;
        if (firstIndent === null) firstIndent = indent;
        var ordered = /\d/.test(m[2]);
        var text = m[3];
        var task = /^\[( |x|X)\]\s+/.exec(text);
        var checked = null;
        if (task) { checked = task[1].toLowerCase() === "x"; text = text.slice(task[0].length); }

        // lùi cấp
        while (stack.length > 1 && indent < stack[stack.length - 1].indent - 1) {
          stack.pop();
        }
        var top = stack[stack.length - 1];

        if (!top || indent > top.indent + 1) {
          var list = document.createElement(ordered ? "ol" : "ul");
          if (ordered && m[2] !== "1." && m[2] !== "1)") list.start = parseInt(m[2], 10) || 1;
          if (!root) root = list;
          else {
            var parentLi = stack[stack.length - 1].list.lastElementChild;
            if (parentLi) parentLi.appendChild(list);
            else stack[stack.length - 1].list.appendChild(list);
          }
          stack.push({ indent: indent, list: list });
          top = stack[stack.length - 1];
        } else if (top.list.tagName.toLowerCase() !== (ordered ? "ol" : "ul")) {
          var newList = document.createElement(ordered ? "ol" : "ul");
          top.list.parentNode.insertBefore(newList, top.list.nextSibling);
          stack[stack.length - 1] = { indent: top.indent, list: newList };
          top = stack[stack.length - 1];
        }

        var li = el("li");
        if (checked !== null) {
          li.className = "task";
          var cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = checked;
          cb.disabled = true;
          li.appendChild(cb);
          if (checked) li.style.opacity = ".72";
          if (checked) li.style.textDecoration = "line-through";
        }
        li.appendChild(inline(text));
        top.list.appendChild(li);
        i++;
        continue;
      }

      // dòng nối tiếp của item (thụt lề, không phải item mới)
      if (lines[i].trim() && stack.length && /^\s{2,}/.test(lines[i]) && !BLOCK_START.test(lines[i])) {
        var last = stack[stack.length - 1].list.lastElementChild;
        if (last) {
          last.appendChild(document.createElement("br"));
          last.appendChild(inline(lines[i].trim()));
          i++;
          continue;
        }
      }
      break;
    }

    return { node: root || el("ul"), next: i };
  }

  /** Render an toàn: text → DocumentFragment. */
  function renderMarkdown(text) {
    return renderBlocks(text);
  }

  /** Render vào phần tử, xoá nội dung cũ. */
  function mountMarkdown(target, text) {
    target.textContent = "";
    target.appendChild(renderMarkdown(text));
  }

  /* ------------------------------------------------------------------ */
  /* 3. State                                                            */
  /* ------------------------------------------------------------------ */

  var state = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    convs: [],
    images: [],
    activeId: null,
    view: "chat",
    busy: false,
    abort: null,
    searching: "",
    availableModels: [],
    imageModels: [],
    healthy: false
  };

  function activeConv() {
    for (var i = 0; i < state.convs.length; i++) if (state.convs[i].id === state.activeId) return state.convs[i];
    return null;
  }

  function ensureConv() {
    var conv = activeConv();
    if (conv) return conv;
    conv = newConv();
    state.convs.unshift(conv);
    state.activeId = conv.id;
    return conv;
  }

  function newConv() {
    return {
      id: uid("conv"),
      title: "Cuộc trò chuyện mới",
      emoji: "💬",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      model: state.settings.model,
      pinned: false,
      messages: []
    };
  }

  function normalizeConv(c) {
    if (!c || typeof c !== "object" || !Array.isArray(c.messages)) return null;
    return {
      id: typeof c.id === "string" && c.id ? c.id : uid("conv"),
      title: typeof c.title === "string" && c.title.trim() ? c.title.slice(0, 120) : "Hội thoại",
      emoji: typeof c.emoji === "string" && c.emoji ? c.emoji.slice(0, 4) : "💬",
      createdAt: Number(c.createdAt) || Date.now(),
      updatedAt: Number(c.updatedAt) || Number(c.createdAt) || Date.now(),
      model: typeof c.model === "string" ? c.model : DEFAULT_CHAT_MODEL,
      pinned: !!c.pinned,
      messages: c.messages.filter(function (m) {
        return m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string";
      }).map(function (m) {
        return {
          id: typeof m.id === "string" && m.id ? m.id : uid("msg"),
          role: m.role,
          content: m.content,
          model: typeof m.model === "string" ? m.model : null,
          createdAt: Number(m.createdAt) || Date.now(),
          stopped: !!m.stopped,
          error: m.error && m.error.message ? { message: String(m.error.message), code: m.error.code || null } : null,
          usage: m.usage || null,
          imageRef: typeof m.imageRef === "string" ? m.imageRef : null
        };
      })
    };
  }

  function saveConvs() {
    if (!state.settings.persist) return;
    var slim = state.convs.map(function (c) {
      return {
        id: c.id,
        title: c.title,
        emoji: c.emoji,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        model: c.model,
        pinned: !!c.pinned,
        messages: c.messages.map(function (m) {
          return {
            id: m.id,
            role: m.role,
            content: m.content,
            model: m.model || null,
            createdAt: m.createdAt,
            stopped: !!m.stopped,
            error: m.error ? { message: m.error.message, code: m.error.code } : null,
            usage: m.usage || null,
            imageRef: m.imageRef || null
          };
        })
      };
    });
    store.set(KEY.convs, slim);
    store.set(KEY.active, state.activeId);
    updateStorageNote();
  }

  function saveSettings() {
    store.set(KEY.settings, state.settings);
    store.set(KEY.active, state.activeId);
  }

  /* ------------------------------------------------------------------ */
  /* 4. Toast / trạng thái                                               */
  /* ------------------------------------------------------------------ */

  function setStatus(text, mode) {
    var dot = $("#statusDot");
    if (dot) dot.className = "dot" + (mode ? " " + mode : "");
    var meta = $("#threadMeta");
    if (meta) meta.textContent = text;
  }

  function updateStorageNote() {
    var note = $("#storageNote");
    if (!note) return;
    var convCount = state.convs.length;
    var msgCount = state.convs.reduce(function (n, c) { return n + c.messages.length; }, 0);
    var size = tryStorageSize();
    note.textContent = convCount + " hội thoại · " + msgCount + " tin nhắn · " + state.images.length +
      " ảnh · ~" + bytes(size) + (state.settings.persist ? " (đang lưu trên máy)" : " (chỉ trong phiên này)");
  }

  /* ------------------------------------------------------------------ */
  /* 5. API client                                                       */
  /* ------------------------------------------------------------------ */

  function apiError(status, payload, fallback) {
    var message = "";
    if (payload) {
      if (typeof payload.error === "string") message = payload.error;
      else if (payload.error && payload.error.message) message = payload.error.message;
    }
    var err = new Error(message || fallback || ("Lỗi HTTP " + status));
    err.status = status;
    err.code = (payload && payload.code) || (payload && payload.error && payload.error.type) || null;
    return err;
  }

  function friendlyHint(err) {
    if (!err) return "";
    if (err.name === "AbortError") return "";
    if (err.status === 429) return "Bạn đang gửi quá nhanh — chờ khoảng một phút rồi thử lại.";
    if (err.status === 503) return "Model đang quá tải. Thử chọn model nhỏ hơn trong Cài đặt AI.";
    if (err.status === 504) return "Model phản hồi quá lâu. Thử lại hoặc chọn model nhanh hơn.";
    if (err.status === 400 && /model/i.test(err.message)) return "Model không khả dụng trên tài khoản này. Chọn model khác trong Cài đặt.";
    if (err.status >= 500) return "Máy chủ AI gặp sự cố tạm thời. Thử lại sau ít giây.";
    if (/Failed to fetch|NetworkError|load failed/i.test(err.message)) return "Không kết nối được tới máy chủ. Kiểm tra mạng rồi thử lại.";
    return "";
  }

  function buildContext(conv, upToIndex) {
    var s = state.settings;
    var msgs = conv.messages.slice(0, upToIndex == null ? conv.messages.length : upToIndex);
    // bỏ tin nhắn lỗi/rỗng, bỏ ảnh (không phải text cho model)
    var clean = msgs.filter(function (m) {
      return (m.role === "user" || m.role === "assistant") && m.content && !m.error;
    });

    var turns = clamp(s.contextTurns, 2, 40);
    var max = turns * 2;
    if (clean.length > max) clean = clean.slice(clean.length - max);
    // đảm bảo bắt đầu bằng "user"
    while (clean.length && clean[0].role !== "user") clean.shift();

    var out = [];
    var system = (s.system && s.system.trim()) ? s.system.trim() : DEFAULT_SYSTEM;
    out.push({ role: "system", content: system });
    clean.forEach(function (m) {
      out.push({ role: m.role, content: m.content });
    });
    return out;
  }

  async function readErrorBody(res) {
    try {
      var ct = res.headers.get("content-type") || "";
      if (ct.indexOf("application/json") >= 0) return await res.json();
      var txt = await res.text();
      return { error: txt.slice(0, 300) || res.statusText };
    } catch (e) {
      return { error: res.statusText };
    }
  }

  async function streamChat(messages, conv, aiMsg, onDelta) {
    var s = state.settings;
    if (!state.abort) state.abort = new AbortController();

    var res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        messages: messages,
        model: conv.model || s.model,
        temperature: s.temperature,
        max_tokens: s.maxTokens,
        top_p: s.topP,
        stream: true
      }),
      signal: state.abort.signal
    });

    if (!res.ok) throw apiError(res.status, await readErrorBody(res));

    var ct = res.headers.get("content-type") || "";
    if (ct.indexOf("text/event-stream") < 0) {
      // Server không stream: đọc JSON bình thường
      var data = await res.json().catch(function () { return null; });
      if (!data) throw new Error("Phản hồi không hợp lệ từ máy chủ");
      var text = data.response || (data.choices && data.choices[0] && data.choices[0].message.content) || "";
      if (data.error) throw apiError(res.status, data);
      aiMsg.content = text;
      aiMsg.usage = data.usage || null;
      onDelta(text, true);
      return;
    }

    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";
    var got = false;

    while (true) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      var parts = buffer.split(/\n\n/);
      buffer = parts.pop() || "";

      for (var i = 0; i < parts.length; i++) {
        var block = parts[i].trim();
        if (!block) continue;
        var lines = block.split("\n");
        for (var j = 0; j < lines.length; j++) {
          var ln = lines[j];
          if (ln.indexOf("data:") !== 0) continue;
          var payload = ln.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          var evt;
          try { evt = JSON.parse(payload); } catch (e) { continue; }
          if (evt.error) {
            var e2 = new Error(evt.error.message || "Lỗi từ model");
            e2.code = evt.error.code;
            e2.status = evt.error.status || 502;
            throw e2;
          }
          if (evt.meta) {
            if (evt.meta.model) aiMsg.model = evt.meta.model;
            setStatus("Đang trả lời bằng " + shortModel(evt.meta.model), "busy");
            if (evt.meta.skippedModels && evt.meta.skippedModels.length) {
              toast("Model “" + shortModel(evt.meta.requestedModel) + "” không khả dụng — đã chuyển sang " + shortModel(evt.meta.model), "err");
            }
          }
          if (evt.usage) aiMsg.usage = evt.usage;
          if (typeof evt.delta === "string" && evt.delta) {
            got = true;
            aiMsg.content += evt.delta;
            onDelta(evt.delta, false);
          }
        }
      }
    }

    if (!got && !aiMsg.content) {
      aiMsg.content = "_(Model không trả về nội dung. Hãy thử lại hoặc đổi model.)_";
    }
  }

  async function requestTitle(text) {
    var res = await fetch("/api/title", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.slice(0, 1200) })
    });
    if (!res.ok) return "";
    var data = await res.json().catch(function () { return {}; });
    return (data.title || "").trim();
  }

  function shortModel(id) {
    if (!id) return "AI";
    var found = state.availableModels.filter(function (m) { return m.id === id; })[0];
    if (found) return found.label.split("·")[0].trim();
    return id.replace("@cf/", "").split("/").pop().replace(/-instruct.*$/, "");
  }

  /* ------------------------------------------------------------------ */
  /* 6. Hiển thị hội thoại                                               */
  /* ------------------------------------------------------------------ */

  var threadInner, threadEl;

  function msgNode(msg, index) {
    var conv = activeConv();
    var isUser = msg.role === "user";
    var wrap = el("div", "msg " + (isUser ? "user" : "ai"));
    wrap.dataset.id = msg.id;
    wrap.dataset.index = String(index);

    var avatar = el("div", "avatar", isUser ? "B" : "✦");
    avatar.setAttribute("aria-hidden", "true");

    var bubbleWrap = el("div", "bubble-wrap");
    var bubble = el("div", "bubble");

    if (msg.error) {
      bubble.classList.add("error");
      var title = el("div", "error-title");
      title.appendChild(el("span", null, "⚠"));
      title.appendChild(el("span", null, msg.error.message || "Có lỗi xảy ra"));
      bubble.appendChild(title);
      var hint = friendlyHint(msg.error);
      if (hint) bubble.appendChild(el("div", "error-hint", hint));
      if (msg.content) {
        var partial = el("div", "md");
        mountMarkdown(partial, msg.content);
        bubble.appendChild(partial);
      }
    } else if (isUser) {
      bubble.textContent = msg.content;
    } else {
      bubble.className = "bubble md";
      mountMarkdown(bubble, msg.content);

      // Ảnh tạo từ Studio được gắn kèm theo id (không lưu base64 trong lịch sử chat)
      if (msg.imageRef) {
        var img = state.images.filter(function (i) { return i.id === msg.imageRef; })[0];
        if (img && img.dataUrl) {
          var frame = el("div", "bubble-image");
          var thumb = el("img");
          thumb.src = img.dataUrl;
          thumb.alt = img.prompt || "Ảnh AI";
          thumb.loading = "lazy";
          thumb.addEventListener("click", function () { openLightbox(img.dataUrl); });
          frame.appendChild(thumb);
          bubble.appendChild(frame);
        }
      }
    }

    bubbleWrap.appendChild(bubble);

    // meta
    var meta = el("div", "msg-meta");
    if (!isUser && msg.model) {
      var badge = el("span", "badge", shortModel(msg.model));
      meta.appendChild(badge);
    }
    if (msg.stopped) meta.appendChild(el("span", null, "⏹ đã dừng"));
    if (msg.usage && (msg.usage.total_tokens || msg.usage.completion_tokens)) {
      meta.appendChild(el("span", null, (msg.usage.total_tokens || msg.usage.completion_tokens) + " token"));
    }
    meta.appendChild(el("span", null, fmtClock(msg.createdAt || Date.now())));
    bubbleWrap.appendChild(meta);

    // actions
    var actions = el("div", "msg-actions");

    var copyBtn = actionBtn("⧉", "Sao chép", "copy");
    copyBtn.addEventListener("click", function () {
      copyText(msg.content || "", "Đã sao chép tin nhắn");
      copyBtn.classList.add("ok");
    });
    actions.appendChild(copyBtn);

    if (!isUser) {
      var retryBtn = actionBtn("↻", "Tạo lại", "regen");
      retryBtn.addEventListener("click", function () { regenerate(msg.id); });
      actions.appendChild(retryBtn);
    } else {
      var editBtn = actionBtn("✎", "Sửa & gửi lại", "edit");
      editBtn.addEventListener("click", function () { editAndResend(msg.id); });
      actions.appendChild(editBtn);
    }

    var delBtn = actionBtn("🗑", "Xoá tin nhắn", "del");
    delBtn.addEventListener("click", function () { deleteMessage(conv, msg.id); });
    actions.appendChild(delBtn);

    bubbleWrap.appendChild(actions);
    wrap.appendChild(avatar);
    wrap.appendChild(bubbleWrap);
    return wrap;
  }

  function actionBtn(icon, title, act) {
    var b = el("button", "act");
    b.type = "button";
    b.dataset.act = act;
    b.title = title;
    b.setAttribute("aria-label", title);
    b.appendChild(document.createTextNode(icon));
    return b;
  }

  function renderChat(scrollMode) {
    var conv = activeConv();
    threadInner.textContent = "";

    if (!conv || !conv.messages.length) {
      threadInner.appendChild(welcomeNode());
      $("#threadTitle").textContent = conv ? conv.title : "Cuộc trò chuyện mới";
      if (conv) syncModelSelect(conv.model || state.settings.model);
      setStatus(state.healthy ? "Sẵn sàng" : "Chưa kết nối máy chủ", state.healthy ? "" : "off");
      updateThreadMeta();
      return;
    }

    $("#threadTitle").textContent = conv.title;
    conv.messages.forEach(function (m, idx) {
      threadInner.appendChild(msgNode(m, idx));
    });

    updateThreadMeta();
    if (scrollMode !== "keep") scrollToBottom(scrollMode === "smooth" ? "smooth" : "auto");
  }

  function syncModelSelect(model) {
    var sel = $("#modelSelect");
    if (!sel || !model) return;
    if (!Array.prototype.some.call(sel.options, function (o) { return o.value === model; })) {
      var extra = el("option", null, shortModel(model) + " (tuỳ chỉnh)");
      extra.value = model;
      sel.appendChild(extra);
    }
    if (sel.value !== model) sel.value = model;
  }

  function updateThreadMeta() {
    var conv = activeConv();
    if (!conv) return;
    var n = conv.messages.filter(function (m) { return m.role === "user"; }).length;
    if (state.busy) return;
    setStatus(
      (state.healthy ? "Sẵn sàng" : "Chưa kết nối máy chủ") +
      " · " + shortModel(conv.model || state.settings.model) +
      (n ? " · " + n + " lượt hỏi" : ""),
      state.healthy ? "" : "off"
    );
  }

  function welcomeNode() {
    var wrap = el("div", "welcome");
    var orb = el("div", "welcome-orb", "✦");
    orb.setAttribute("aria-hidden", "true");
    wrap.appendChild(orb);
    wrap.appendChild(el("h2", null, "Hôm nay bạn muốn khám phá gì?"));
    wrap.appendChild(el("p", null, "Aurora AI chạy trên Cloudflare Workers AI — hội thoại của bạn được lưu lại, ngữ cảnh được giữ xuyên suốt cuộc trò chuyện."));

    var grid = el("div", "suggest-grid");
    SUGGESTIONS.forEach(function (s) {
      var card = el("button", "suggest");
      card.type = "button";
      var ico = el("div", "s-ico", s.ico);
      var body = el("div");
      body.appendChild(el("b", null, s.title));
      body.appendChild(el("span", null, s.text.replace(/```[\s\S]*?```/g, "đoạn code").slice(0, 86) + (s.text.length > 86 ? "…" : "")));
      card.appendChild(ico);
      card.appendChild(body);
      card.addEventListener("click", function () {
        $("#promptInput").value = s.text;
        autoGrow();
        $("#promptInput").focus();
      });
      grid.appendChild(card);
    });
    wrap.appendChild(grid);
    return wrap;
  }

  function scrollToBottom(behavior) {
    if (!threadEl) return;
    try {
      threadEl.scrollTo({ top: threadEl.scrollHeight, behavior: behavior || "auto" });
    } catch (e) {
      threadEl.scrollTop = threadEl.scrollHeight;
    }
  }

  function nearBottom() {
    if (!threadEl) return true;
    return threadEl.scrollHeight - threadEl.scrollTop - threadEl.clientHeight < 160;
  }

  /* ------------------------------------------------------------------ */
  /* 7. Sidebar                                                          */
  /* ------------------------------------------------------------------ */

  function convPreview(conv) {
    var last = null;
    for (var i = conv.messages.length - 1; i >= 0; i--) {
      if (conv.messages[i].role === "user" && conv.messages[i].content) { last = conv.messages[i].content; break; }
    }
    if (!last) return "Chưa có tin nhắn · " + fmtDateTime(conv.updatedAt || conv.createdAt);
    return last.replace(/\s+/g, " ").slice(0, 64);
  }

  function renderSidebar() {
    var list = $("#convList");
    list.textContent = "";

    var q = state.searching.trim().toLowerCase();
    var convs = state.convs.slice().sort(function (a, b) {
      if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    if (q) {
      convs = convs.filter(function (c) {
        if (c.title.toLowerCase().indexOf(q) >= 0) return true;
        return c.messages.some(function (m) { return (m.content || "").toLowerCase().indexOf(q) >= 0; });
      });
    }

    if (!convs.length) {
      var empty = el("div", "conv-empty");
      empty.appendChild(el("div", null, q ? "🔍 Không tìm thấy hội thoại nào khớp." : "Chưa có hội thoại.\nBấm “Cuộc trò chuyện mới” để bắt đầu."));
      empty.style.whiteSpace = "pre-line";
      list.appendChild(empty);
      return;
    }

    var groups = {};
    var order = [];
    convs.forEach(function (c) {
      var g = c.pinned ? "Đã ghim" : relGroup(c.updatedAt || c.createdAt);
      if (!groups[g]) { groups[g] = []; order.push(g); }
      groups[g].push(c);
    });

    var pinnedFirst = order.indexOf("Đã ghim");
    if (pinnedFirst > 0) { order.splice(pinnedFirst, 1); order.unshift("Đã ghim"); }

    order.forEach(function (g) {
      var label = el("div", "conv-group-label", g);
      list.appendChild(label);
      groups[g].forEach(function (c) {
        list.appendChild(convItem(c));
      });
    });
  }

  function convItem(conv) {
    var item = el("div", "conv-item" + (conv.id === state.activeId ? " active" : ""));
    item.dataset.id = conv.id;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", conv.id === state.activeId ? "true" : "false");
    item.tabIndex = 0;

    var emoji = el("span", "conv-emoji", conv.emoji || "💬");
    var main = el("div", "conv-main");
    main.appendChild(el("div", "conv-title", conv.title));
    main.appendChild(el("div", "conv-sub", convPreview(conv)));

    var menu = el("button", "conv-menu-btn");
    menu.type = "button";
    menu.setAttribute("aria-label", "Tuỳ chọn hội thoại");
    menu.textContent = "⋯";

    item.appendChild(emoji);
    item.appendChild(main);
    item.appendChild(menu);

    function open() {
      if (conv.id === state.activeId && state.view === "chat") { closeSidebarMobile(); return; }
      if (state.busy && conv.id !== state.activeId) {
        stopGeneration();
      }
      state.activeId = conv.id;
      state.view = "chat";
      saveConvs();
      renderAll();
      autoGrow();
      closeSidebarMobile();
    }

    item.addEventListener("click", function (e) {
      if (e.target === menu || menu.contains(e.target)) return;
      open();
    });
    item.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
    item.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      openConvMenu(e.clientX, e.clientY, conv);
    });
    menu.addEventListener("click", function (e) {
      e.stopPropagation();
      var r = menu.getBoundingClientRect();
      openConvMenu(r.left - 150, r.bottom + 4, conv);
    });
    return item;
  }

  /* --------------------------- Context menu -------------------------- */

  function openConvMenu(x, y, conv) {
    var menu = $("#ctxMenu");
    menu.textContent = "";

    function entry(label, icon, cls, fn) {
      var b = el("button", cls || null);
      b.type = "button";
      b.appendChild(el("span", null, icon));
      b.appendChild(el("span", null, label));
      b.addEventListener("click", function () { close(); fn(); });
      menu.appendChild(b);
    }

    entry("Đổi tên", "✎", null, function () { startRename(conv); });
    entry(conv.pinned ? "Bỏ ghim" : "Ghim lên đầu", conv.pinned ? "📍" : "📌", null, function () {
      conv.pinned = !conv.pinned;
      conv.updatedAt = Date.now();
      saveConvs();
      renderSidebar();
      toast(conv.pinned ? "Đã ghim hội thoại" : "Đã bỏ ghim", "ok");
    });
    entry("Nhân bản", "⧉", null, function () {
      var copy = JSON.parse(JSON.stringify(conv));
      copy.id = uid("conv");
      copy.title = conv.title + " (bản sao)";
      copy.pinned = false;
      copy.createdAt = copy.updatedAt = Date.now();
      copy.messages.forEach(function (m) { m.id = uid("msg"); });
      state.convs.unshift(copy);
      state.activeId = copy.id;
      saveConvs();
      renderAll();
      toast("Đã nhân bản hội thoại", "ok");
    });
    entry("Xuất Markdown", "⤓", null, function () { exportConversation(conv); });
    entry("Xoá hội thoại", "🗑", "danger", function () { deleteConversation(conv.id); });

    menu.classList.add("open");
    var rect = menu.getBoundingClientRect();
    var px = Math.min(x, window.innerWidth - rect.width - 10);
    var py = Math.min(y, window.innerHeight - rect.height - 10);
    menu.style.left = Math.max(8, px) + "px";
    menu.style.top = Math.max(8, py) + "px";

    setTimeout(function () {
      document.addEventListener("click", close, { once: true });
      document.addEventListener("scroll", close, { once: true, capture: true });
    }, 0);

    function close() {
      menu.classList.remove("open");
    }
  }

  function startRename(conv) {
    var item = $('#convList .conv-item[data-id="' + conv.id + '"]');
    var main = item && item.querySelector(".conv-main");
    if (!main) return;
    var input = el("input", "rename-input");
    input.value = conv.title;
    input.maxLength = 80;
    main.textContent = "";
    main.appendChild(input);
    input.focus();
    input.select();

    function commit() {
      var v = input.value.trim();
      if (v) {
        conv.title = v;
        conv.updatedAt = Date.now();
        saveConvs();
        renderSidebar();
        if (conv.id === state.activeId) $("#threadTitle").textContent = conv.title;
      } else {
        renderSidebar();
      }
    }
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      if (e.key === "Escape") { e.preventDefault(); renderSidebar(); }
    });
    input.addEventListener("blur", commit);
  }

  function deleteConversation(id) {
    var idx = state.convs.findIndex(function (c) { return c.id === id; });
    if (idx < 0) return;
    if (state.busy && id === state.activeId) {
      toast("Hội thoại đang trả lời — hãy dừng trước khi xoá", "err");
      return;
    }
    var removed = state.convs.splice(idx, 1)[0];

    if (state.activeId === id) {
      state.activeId = state.convs.length ? state.convs[0].id : null;
      if (!state.activeId) {
        var fresh = newConv();
        state.convs.unshift(fresh);
        state.activeId = fresh.id;
      }
    }
    saveConvs();
    renderAll();
    toast("Đã xoá “" + removed.title + "”", "ok", {
      label: "Hoàn tác",
      onClick: function () {
        state.convs.splice(idx, 0, removed);
        state.activeId = removed.id;
        saveConvs();
        renderAll();
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 8. Gửi / tạo lại / sửa                                              */
  /* ------------------------------------------------------------------ */

  function setBusy(busy) {
    state.busy = busy;
    var btn = $("#sendBtn");
    btn.disabled = false;
    btn.classList.toggle("stop", busy);
    btn.title = busy ? "Dừng trả lời" : "Gửi (Enter)";
    btn.setAttribute("aria-label", busy ? "Dừng trả lời" : "Gửi tin nhắn");
    var icon = $("#sendIcon");
    icon.textContent = "";
    if (busy) {
      var rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("x", "7"); rect.setAttribute("y", "7");
      rect.setAttribute("width", "10"); rect.setAttribute("height", "10");
      rect.setAttribute("rx", "2"); rect.setAttribute("fill", "currentColor");
      icon.appendChild(rect);
    } else {
      var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M4.5 12h15M12.5 5l7 7-7 7");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "2");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      icon.appendChild(path);
    }
    if (busy) setStatus("Đang suy nghĩ…", "busy");
    else updateThreadMeta();
  }

  async function sendMessage(rawText) {
    var text = String(rawText || "").trim();
    if (!text || state.busy) return;

    if (!state.healthy) {
      toast("Chưa kết nối được tới máy chủ AI — đang thử lại…", "err");
      var ok = await checkHealth(true);
      if (!ok) return;
    }

    var conv = ensureConv();
    var userMsg = { id: uid("msg"), role: "user", content: text, createdAt: Date.now() };
    conv.messages.push(userMsg);
    conv.updatedAt = Date.now();
    if (conv.title === "Cuộc trò chuyện mới") {
      conv.title = text.replace(/\s+/g, " ").slice(0, 48) + (text.length > 48 ? "…" : "");
      conv.emoji = pickEmoji(text);
    }
    conv.model = conv.model || state.settings.model;

    $("#promptInput").value = "";
    autoGrow();
    saveConvs();
    renderChat("smooth");
    renderSidebar();

    await runAssistant(conv, conv.messages.length, { isFirst: conv.messages.length === 1 });
  }

  function pickEmoji(text) {
    var t = text.toLowerCase();
    if (/code|lỗi|bug|javascript|python|api/.test(t)) return "🧑‍💻";
    if (/ảnh|vẽ|hình|thiết kế|logo/.test(t)) return "🎨";
    if (/dịch|translate|ngôn ngữ/.test(t)) return "🌐";
    if (/kế hoạch|plan|lộ trình|học/.test(t)) return "🗺️";
    if (/viết|bài|content|email/.test(t)) return "✍️";
    if (/toán|tính|số liệu|phân tích/.test(t)) return "📊";
    return "💬";
  }

  /** Gửi request và gắn câu trả lời vào conv. `upTo` = số message dùng làm ngữ cảnh. */
  async function runAssistant(conv, upTo, opts) {
    opts = opts || {};
    var s = state.settings;
    var aiMsg = {
      id: uid("msg"),
      role: "assistant",
      content: "",
      model: conv.model || s.model,
      createdAt: Date.now(),
      usage: null,
      stopped: false,
      error: null
    };
    conv.messages.push(aiMsg);

    var node = msgNode(aiMsg, conv.messages.length - 1);
    if (!threadInner.querySelector(".welcome")) {
      threadInner.appendChild(node);
    } else {
      threadInner.textContent = "";
      conv.messages.forEach(function (m, i) { threadInner.appendChild(msgNode(m, i)); });
      node = threadInner.lastElementChild;
    }

    var bubble = node.querySelector(".bubble");
    bubble.classList.add("streaming");
    var typing = el("div", "typing");
    typing.appendChild(el("i")); typing.appendChild(el("i")); typing.appendChild(el("i"));
    bubble.textContent = "";
    bubble.appendChild(typing);
    scrollToBottom("smooth");

    setBusy(true);
    var pending = false;
    var lastRender = 0;
    var rafId = null;

    function paint() {
      pending = false;
      if (!aiMsg.content) return;
      bubble.classList.add("md");
      mountMarkdown(bubble, aiMsg.content);
      if (nearBottom()) scrollToBottom("auto");
    }

    function onDelta() {
      var now = Date.now();
      if (now - lastRender > 90) {
        lastRender = now;
        paint();
      } else if (!pending) {
        pending = true;
        rafId = setTimeout(paint, 100);
      }
    }

    var messages = buildContext(conv, upTo);
    state.abort = new AbortController();

    try {
      if (s.stream) {
        await streamChat(messages, conv, aiMsg, onDelta);
      } else {
        var res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: messages,
            model: conv.model || s.model,
            temperature: s.temperature,
            max_tokens: s.maxTokens,
            top_p: s.topP
          }),
          signal: state.abort.signal
        });
        if (!res.ok) throw apiError(res.status, await readErrorBody(res));
        var data = await res.json().catch(function () { return null; });
        if (!data) throw new Error("Phản hồi không hợp lệ");
        if (data.error) throw apiError(res.status, data);
        aiMsg.content = data.response || (data.choices && data.choices[0] && data.choices[0].message.content) || "";
        aiMsg.usage = data.usage || null;
        if (data.model) aiMsg.model = data.model;
        if (data.skippedModels && data.skippedModels.length && data.model) {
          toast("Model không khả dụng — đã dùng " + shortModel(data.model), "err");
        }
      }
    } catch (err) {
      if (err && (err.name === "AbortError")) {
        aiMsg.stopped = true;
        if (!aiMsg.content) aiMsg.content = "_(Đã dừng trước khi có nội dung.)_";
      } else {
        aiMsg.error = { message: err.message || "Lỗi không xác định", code: err.code || null, status: err.status || 0 };
        toast(err.status === 429 ? "Bị giới hạn tốc độ — thử lại sau ít phút" : "Không nhận được câu trả lời", "err");
      }
    } finally {
      clearTimeout(rafId);
      state.abort = null;
      setBusy(false);
      conv.updatedAt = Date.now();
      conv.model = conv.model || state.settings.model;
      saveConvs();
      renderChat("keep");
      renderSidebar();
      scrollToBottom("smooth");

      if (!aiMsg.error && aiMsg.content && opts.isFirst && state.settings.autoTitle) {
        maybeAutoTitle(conv, aiMsg);
      }
    }
  }

  async function maybeAutoTitle(conv, aiMsg) {
    if (!state.healthy) return;
    var firstUser = conv.messages.filter(function (m) { return m.role === "user"; })[0];
    if (!firstUser) return;
    try {
      var title = await requestTitle(firstUser.content + "\n\nTrả lời: " + aiMsg.content.slice(0, 400));
      if (!title) return;
      if (conv.title === "Cuộc trò chuyện mới" || conv.messages.length <= 2) {
        conv.title = title.slice(0, 80);
        saveConvs();
        renderSidebar();
        if (conv.id === state.activeId) $("#threadTitle").textContent = conv.title;
      }
    } catch (e) { /* không quan trọng */ }
  }

  function regenerate(msgId) {
    if (state.busy) { toast("Đang có câu trả lời chạy", "err"); return; }
    var conv = activeConv();
    if (!conv) return;
    var idx = conv.messages.findIndex(function (m) { return m.id === msgId; });
    if (idx < 0) return;

    // Xoá câu trả lời hiện tại (và mọi tin sau nó) rồi hỏi lại
    var upTo = idx;
    while (upTo > 0 && conv.messages[upTo - 1].role !== "user") upTo--;
    conv.messages = conv.messages.slice(0, upTo);
    if (!conv.messages.length) return;

    saveConvs();
    renderChat("keep");
    runAssistant(conv, conv.messages.length, { isFirst: false });
  }

  function editAndResend(msgId) {
    if (state.busy) { toast("Đang có câu trả lời chạy", "err"); return; }
    var conv = activeConv();
    if (!conv) return;
    var idx = conv.messages.findIndex(function (m) { return m.id === msgId; });
    if (idx < 0) return;
    var msg = conv.messages[idx];

    var input = $("#promptInput");
    input.value = msg.content;
    autoGrow();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);

    // Cắt bỏ từ tin nhắn này trở đi, người dùng có thể sửa rồi gửi
    conv.messages = conv.messages.slice(0, idx);
    saveConvs();
    renderChat("keep");
    renderSidebar();
    toast("Đã đưa tin nhắn vào ô soạn thảo — sửa rồi gửi lại", "ok");
  }

  function deleteMessage(conv, id) {
    if (!conv) return;
    var idx = conv.messages.findIndex(function (m) { return m.id === id; });
    if (idx < 0) return;
    var removed = conv.messages.splice(idx, 1)[0];
    saveConvs();
    renderChat("keep");
    renderSidebar();
    toast("Đã xoá tin nhắn", "ok", {
      label: "Hoàn tác",
      onClick: function () {
        conv.messages.splice(idx, 0, removed);
        saveConvs();
        renderChat("keep");
      }
    });
  }

  function stopGeneration() {
    if (state.abort) {
      state.abort.abort();
      toast("Đã dừng trả lời", "ok");
    }
  }

  /* ------------------------------------------------------------------ */
  /* 9. Xuất / nhập                                                      */
  /* ------------------------------------------------------------------ */

  function convToMarkdown(conv) {
    var out = [];
    out.push("# " + conv.title);
    out.push("");
    out.push("> Mô hình: `" + (conv.model || "—") + "` · Tạo lúc " + fmtDateTime(conv.createdAt) +
      " · " + conv.messages.length + " tin nhắn");
    out.push("");
    conv.messages.forEach(function (m) {
      if (m.role === "user") {
        out.push("## 👤 Người dùng · " + fmtDateTime(m.createdAt));
        out.push("");
        out.push(m.content);
      } else {
        out.push("## ✦ Aurora AI · " + fmtDateTime(m.createdAt) + (m.model ? " · `" + m.model + "`" : ""));
        out.push("");
        out.push(m.content || (m.error ? "_Lỗi: " + m.error.message + "_" : ""));
      }
      out.push("");
      out.push("---");
      out.push("");
    });
    return out.join("\n");
  }

  function exportConversation(conv) {
    var text = convToMarkdown(conv);
    downloadText("aurora-" + slugify(conv.title) + ".md", text, "text/markdown");
  }

  function exportAllJSON() {
    var payload = {
      app: "Aurora AI",
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      conversations: state.convs.map(function (c) {
        return {
          id: c.id, title: c.title, emoji: c.emoji, createdAt: c.createdAt,
          updatedAt: c.updatedAt, model: c.model, pinned: !!c.pinned,
          messages: c.messages.map(function (m) {
            return { role: m.role, content: m.content, model: m.model || null, createdAt: m.createdAt, error: m.error || null };
          })
        };
      })
    };
    downloadText("aurora-backup-" + new Date().toISOString().slice(0, 10) + ".json", JSON.stringify(payload, null, 2), "application/json");
  }

  function exportAllMarkdown() {
    var parts = ["# Aurora AI — Toàn bộ hội thoại", "", "Xuất lúc " + fmtDateTime(Date.now()), ""];
    state.convs.slice().sort(function (a, b) { return a.createdAt - b.createdAt; }).forEach(function (c) {
      parts.push(convToMarkdown(c));
      parts.push("");
    });
    downloadText("aurora-all-" + new Date().toISOString().slice(0, 10) + ".md", parts.join("\n"), "text/markdown");
  }

  function importData(file) {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) { toast("Tệp quá lớn (tối đa 12 MB)", "err"); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try {
        data = JSON.parse(String(reader.result || ""));
      } catch (e) {
        toast("Tệp không phải JSON hợp lệ", "err");
        return;
      }
      var incoming = [];
      if (Array.isArray(data)) incoming = data;
      else if (data && Array.isArray(data.conversations)) incoming = data.conversations;
      else if (data && Array.isArray(data.messages)) incoming = [data];
      else { toast("Không tìm thấy hội thoại trong tệp", "err"); return; }

      var added = 0;
      incoming.forEach(function (raw) {
        if (!raw || !Array.isArray(raw.messages)) return;
        var msgs = [];
        raw.messages.forEach(function (m) {
          if (!m || (m.role !== "user" && m.role !== "assistant")) return;
          var content = typeof m.content === "string" ? m.content : "";
          if (!content) return;
          msgs.push({
            id: uid("msg"),
            role: m.role,
            content: content,
            model: typeof m.model === "string" ? m.model : null,
            createdAt: Number(m.createdAt) || Date.now(),
            error: m.error && m.error.message ? { message: String(m.error.message) } : null
          });
        });
        if (!msgs.length) return;
        var now = Date.now();
        state.convs.unshift({
          id: uid("conv"),
          title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 80) : "Hội thoại nhập",
          emoji: typeof raw.emoji === "string" ? raw.emoji.slice(0, 4) : "💬",
          createdAt: Number(raw.createdAt) || now,
          updatedAt: Number(raw.updatedAt) || now,
          model: typeof raw.model === "string" ? raw.model : state.settings.model,
          pinned: false,
          messages: msgs
        });
        added++;
      });

      if (!added) { toast("Không có hội thoại hợp lệ để nhập", "err"); return; }
      state.activeId = state.convs[0].id;
      saveConvs();
      renderAll();
      toast("Đã nhập " + added + " hội thoại", "ok");
    };
    reader.onerror = function () { toast("Không đọc được tệp", "err"); };
    reader.readAsText(file, "utf-8");
  }

  /* ------------------------------------------------------------------ */
  /* 10. Studio ảnh                                                      */
  /* ------------------------------------------------------------------ */

  function renderGallery() {
    var gal = $("#gallery");
    if (!gal) return;
    gal.textContent = "";
    var empty = $("#galleryEmpty");
    var sorted = state.images.slice().sort(function (a, b) { return b.createdAt - a.createdAt; });

    if (empty) empty.style.display = sorted.length ? "none" : "grid";
    $("#galleryCount").textContent = String(sorted.length);
    $("#galBadge").textContent = String(sorted.length);

    sorted.forEach(function (img) {
      var card = el("div", "shot");
      card.dataset.id = img.id;

      if (img.pending) {
        var ph = el("div", "ph", "Đang vẽ…");
        card.appendChild(ph);
      } else {
        var image = el("img");
        image.src = img.dataUrl;
        image.alt = img.prompt || "Ảnh AI";
        image.loading = "lazy";
        image.addEventListener("click", function () { openLightbox(img.dataUrl); });
        card.appendChild(image);
      }

      var promptEl = el("div", "shot-prompt", img.prompt || "");
      promptEl.title = img.prompt || "";
      card.appendChild(promptEl);

      var bar = el("div", "shot-bar");
      bar.appendChild(el("span", null, img.model ? shortModel(img.model) : "FLUX"));
      bar.appendChild(el("span", "spacer"));

      if (!img.pending) {
        var dl = el("button", "act", "⤓");
        dl.title = "Tải ảnh";
        dl.addEventListener("click", function () { downloadImage(img); });
        bar.appendChild(dl);
      }
      var copyP = el("button", "act", "⧉");
      copyP.title = "Sao chép prompt";
      copyP.addEventListener("click", function () { copyText(img.prompt || "", "Đã sao chép prompt"); });
      bar.appendChild(copyP);

      var del = el("button", "act", "🗑");
      del.title = "Xoá ảnh";
      del.addEventListener("click", function () { removeImage(img.id); });
      bar.appendChild(del);

      card.appendChild(bar);
      gal.appendChild(card);
    });
  }

  function downloadImage(img) {
    try {
      var a = document.createElement("a");
      a.href = img.dataUrl || img.fullDataUrl;
      a.download = "aurora-" + slugify(img.prompt).slice(0, 32) + "-" + img.createdAt + ".jpg";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      toast("Không tải được ảnh: " + e.message, "err");
    }
  }

  function removeImage(id) {
    var idx = state.images.findIndex(function (i) { return i.id === id; });
    if (idx < 0) return;
    var removed = state.images.splice(idx, 1)[0];
    store.set(KEY.images, state.images);
    renderGallery();
    updateStorageNote();
    toast("Đã xoá ảnh", "ok", {
      label: "Hoàn tác",
      onClick: function () {
        state.images.splice(idx, 0, removed);
        store.set(KEY.images, state.images);
        renderGallery();
      }
    });
  }

  /** Thu nhỏ ảnh trước khi lưu localStorage để không đầy quota. */
  function compressImage(dataUrl, maxSide, quality) {
    return new Promise(function (resolve) {
      var settled = false;
      var finish = function (value) {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        resolve(value);
      };
      var guard = setTimeout(function () { finish(dataUrl); }, 4000);
      var img = new Image();
      img.onload = function () {
        try {
          var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          var w = Math.round(img.width * scale);
          var h = Math.round(img.height * scale);
          var canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          finish(canvas.toDataURL("image/jpeg", quality || 0.86));
        } catch (e) {
          finish(dataUrl);
        }
      };
      img.onerror = function () { finish(dataUrl); };
      img.src = dataUrl;
    });
  }

  async function generateImage() {
    var prompt = $("#imgPrompt").value.trim();
    if (!prompt) {
      toast("Hãy nhập mô tả ảnh trước", "err");
      $("#imgPrompt").focus();
      return;
    }
    var model = $("#imgModel").value;
    var maxSteps = model.indexOf("stable-diffusion") >= 0 ? 20 : 8;
    var steps = clamp(parseInt($("#imgSteps").value, 10) || 4, 1, maxSteps);
    var seedRaw = $("#imgSeed").value.trim();
    var seed = seedRaw === "" ? null : Math.abs(parseInt(seedRaw, 10) || 0);

    if (!state.healthy) {
      var ok = await checkHealth(true);
      if (!ok) return;
    }

    var btn = $("#generateBtn");
    btn.disabled = true;
    btn.textContent = "⏳ Đang vẽ…";

    var draft = {
      id: uid("img"),
      prompt: prompt,
      model: model,
      steps: steps,
      seed: seed,
      createdAt: Date.now(),
      pending: true
    };
    state.images.push(draft);
    renderGallery();
    scrollGalleryIntoView(draft.id);

    try {
      var res = await fetch("/api/draw", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prompt: prompt, model: model, steps: steps, seed: seed, format: "json" })
      });
      if (!res.ok) throw apiError(res.status, await readErrorBody(res));
      var ct = res.headers.get("content-type") || "";
      var dataUrl;
      if (ct.indexOf("application/json") >= 0) {
        var data = await res.json();
        if (!data.image) throw new Error(data.error || "Máy chủ không trả về ảnh");
        dataUrl = data.image.indexOf("data:") === 0 ? data.image : "data:image/jpeg;base64," + data.image;
        draft.seed = data.seed != null ? data.seed : seed;
      } else {
        var blob = await res.blob();
        dataUrl = await blobToDataUrl(blob);
      }

      var compact = await compressImage(dataUrl, 1024, 0.86);
      draft.dataUrl = compact;
      draft.pending = false;

      // xoá draft khỏi mảng rồi lưu bản hoàn chỉnh
      var stillThere = state.images.some(function (i) { return i.id === draft.id; });
      if (!stillThere) { renderGallery(); return; }
      store.set(KEY.images, state.images);
      renderGallery();
      updateStorageNote();
      addImageToChat(draft);
      toast("Đã tạo ảnh xong", "ok", {
        label: "Xem trong chat",
        onClick: function () { setView("chat"); renderChat("smooth"); }
      });
    } catch (err) {
      state.images = state.images.filter(function (i) { return i.id !== draft.id; });
      renderGallery();
      toast(err.message || "Không tạo được ảnh", "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "✨ Tạo ảnh";
    }
  }

  function scrollGalleryIntoView(id) {
    setTimeout(function () {
      var node = $('#gallery .shot[data-id="' + id + '"]');
      if (node && node.scrollIntoView) {
        try { node.scrollIntoView({ behavior: "smooth", block: "nearest" }); } catch (e) { /* ignore */ }
      }
    }, 60);
  }

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result)); };
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
  }

  function addImageToChat(img) {
    var conv = activeConv();
    if (!conv) return;
    conv.messages.push({
      id: uid("msg"),
      role: "assistant",
      content: "🖼 **Ảnh vừa tạo** — " + img.prompt,
      model: img.model,
      createdAt: Date.now(),
      imageRef: img.id
    });
    conv.updatedAt = Date.now();
    saveConvs();
  }

  function openLightbox(src) {
    $("#lightboxImg").src = src;
    $("#lightbox").classList.add("open");
  }

  /* ------------------------------------------------------------------ */
  /* 11. Cài đặt                                                         */
  /* ------------------------------------------------------------------ */

  function fillModelSelects() {
    var models = state.availableModels.length ? state.availableModels : [{ id: DEFAULT_CHAT_MODEL, label: "Llama 3.3 70B" }];
    [$("#modelSelect"), $("#setModel")].forEach(function (sel) {
      var current = sel.id === "setModel" ? state.settings.model : (activeConv() ? activeConv().model : state.settings.model);
      sel.textContent = "";
      models.forEach(function (m) {
        var o = el("option", null, m.label || m.id);
        o.value = m.id;
        sel.appendChild(o);
      });
      var exists = models.some(function (m) { return m.id === current; });
      if (!exists && current) {
        var extra = el("option", null, shortModel(current) + " (tuỳ chỉnh)");
        extra.value = current;
        sel.appendChild(extra);
      }
      sel.value = current || models[0].id;
    });
  }

  function applySettingsToUI() {
    var s = state.settings;
    document.documentElement.setAttribute("data-theme", s.theme);
    $("#themeIco").textContent = s.theme === "dark" ? "🌙" : "☀️";
    $("#themeLabel").textContent = s.theme === "dark" ? "Giao diện tối" : "Giao diện sáng";

    fillModelSelects();
    $("#setTemp").value = s.temperature;
    $("#tempVal").textContent = Number(s.temperature).toFixed(1);
    $("#setTokens").value = s.maxTokens;
    $("#tokensVal").textContent = String(s.maxTokens);
    $("#setTopP").value = s.topP;
    $("#topPVal").textContent = Number(s.topP).toFixed(2);
    $("#setContext").value = s.contextTurns;
    $("#ctxVal").textContent = String(s.contextTurns);
    $("#setSystem").value = s.system || "";
    $("#setStream").checked = !!s.stream;
    $("#setAutoTitle").checked = !!s.autoTitle;
    $("#setEnterSend").checked = !!s.enterSend;
    $("#setPersist").checked = !!s.persist;
    updateStorageNote();
  }

  function bindSettings() {
    var s = state.settings;

    $("#setTemp").addEventListener("input", function () {
      s.temperature = parseFloat(this.value);
      $("#tempVal").textContent = s.temperature.toFixed(1);
      saveSettings();
    });

    $("#setTokens").addEventListener("input", function () {
      s.maxTokens = parseInt(this.value, 10);
      $("#tokensVal").textContent = String(s.maxTokens);
      saveSettings();
    });

    $("#setTopP").addEventListener("input", function () {
      s.topP = parseFloat(this.value);
      $("#topPVal").textContent = s.topP.toFixed(2);
      saveSettings();
    });

    $("#setContext").addEventListener("input", function () {
      s.contextTurns = parseInt(this.value, 10);
      $("#ctxVal").textContent = String(s.contextTurns);
      saveSettings();
    });

    $("#setSystem").addEventListener("input", debounce(function () {
      s.system = this.value;
      saveSettings();
    }, 350));

    $("#setStream").addEventListener("change", function () { s.stream = this.checked; saveSettings(); });
    $("#setAutoTitle").addEventListener("change", function () { s.autoTitle = this.checked; saveSettings(); });
    $("#setEnterSend").addEventListener("change", function () { s.enterSend = this.checked; saveSettings(); });
    $("#setPersist").addEventListener("change", function () {
      s.persist = this.checked;
      saveSettings();
      if (s.persist) {
        saveConvs();
        toast("Đã bật lưu lịch sử trên trình duyệt", "ok");
      } else {
        store.remove(KEY.convs);
        toast("Đã tắt lưu lịch sử — dữ liệu chỉ còn trong phiên này", "err");
      }
      updateStorageNote();
    });

    $("#setModel").addEventListener("change", function () {
      s.model = this.value;
      var conv = activeConv();
      if (conv) conv.model = s.model;
      saveSettings();
      saveConvs();
      fillModelSelects();
      updateThreadMeta();
      toast("Đã đổi mô hình: " + shortModel(s.model), "ok");
    });

    $("#exportJsonBtn").addEventListener("click", exportAllJSON);
    $("#exportMdBtn").addEventListener("click", exportAllMarkdown);

    $("#wipeBtn").addEventListener("click", function () {
      if (!window.confirm("Xoá toàn bộ hội thoại, ảnh và cài đặt trên trình duyệt này?")) return;
      state.convs = [];
      state.images = [];
      var fresh = newConv();
      state.convs.push(fresh);
      state.activeId = fresh.id;
      state.settings = Object.assign({}, DEFAULT_SETTINGS);
      store.remove(KEY.convs);
      store.remove(KEY.images);
      store.remove(KEY.settings);
      store.set(KEY.convs, state.convs);
      applySettingsToUI();
      renderAll();
      toast("Đã xoá toàn bộ dữ liệu", "ok");
    });

    $("#resetSettingsBtn").addEventListener("click", function () {
      state.settings = Object.assign({}, DEFAULT_SETTINGS);
      saveSettings();
      applySettingsToUI();
      toast("Đã khôi phục cài đặt mặc định", "ok");
    });

    $("#setModelDesc").textContent = "Mặc định: Llama 3.3 70B — chất lượng cao, hỗ trợ tiếng Việt tốt.";
  }

  function openSettings(open) {
    var drawer = $("#settingsDrawer");
    var scrim = $("#scrim");
    var isOpen = typeof open === "boolean" ? open : !drawer.classList.contains("open");
    drawer.classList.toggle("open", isOpen);
    drawer.setAttribute("aria-hidden", isOpen ? "false" : "true");
    scrim.classList.toggle("open", isOpen);
    $("#settingsTopBtn").classList.toggle("active", isOpen);
    if (isOpen) {
      updateStorageNote();
      setTimeout(function () { $("#setTemp").focus(); }, 120);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 12. Views & render toàn cục                                         */
  /* ------------------------------------------------------------------ */

  function setView(view) {
    state.view = view;
    $("#chatView").classList.toggle("active", view === "chat");
    $("#studioView").classList.toggle("active", view === "studio");
    $("#studioTopBtn").classList.toggle("active", view === "studio");
    if (view === "studio") {
      $("#threadTitle").textContent = "Studio tạo ảnh";
      setStatus("FLUX.1 Schnell · Workers AI", "");
      setTimeout(function () { $("#imgPrompt").focus(); }, 100);
    } else {
      renderChat("keep");
    }
  }

  function renderAll() {
    renderSidebar();
    setView(state.view);
    renderGallery();
    updateStorageNote();
  }

  function closeSidebarMobile() {
    $("#sidebar").classList.remove("open");
  }

  /* ------------------------------------------------------------------ */
  /* 13. Health check                                                    */
  /* ------------------------------------------------------------------ */

  async function checkHealth(silent) {
    try {
      var res = await fetch("/api/models", { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      var data = await res.json();
      if (!data || !Array.isArray(data.chatModels)) throw new Error("Phản hồi không hợp lệ");
      state.availableModels = data.chatModels;
      state.imageModels = data.imageModels || [];
      state.healthy = true;
      if (data.defaults && data.defaults.chat && !store.get(KEY.settings, null)) {
        state.settings.model = data.defaults.chat;
      }
      fillModelSelects();
      $("#healthNote").textContent = "✅ Worker v" + (data.version || "?") + " đang chạy · Workers AI " +
        (data.ai ? "đã kết nối" : "CHƯA cấu hình binding AI") + " · " + data.chatModels.length + " model chat · " +
        (data.imageModels ? data.imageModels.length : 0) + " model ảnh.";
      if (data.ai === false) {
        state.healthy = false;
        $("#healthNote").textContent = "⚠️ Worker chạy nhưng binding `AI` chưa được khai báo trong wrangler.toml.";
      }
      renderSidebar();
      if (!state.busy) updateThreadMeta();
      return state.healthy;
    } catch (err) {
      state.healthy = false;
      $("#healthNote").textContent = "❌ Không gọi được /api/models (" + err.message + "). Kiểm tra worker hoặc kết nối mạng.";
      setStatus("Chưa kết nối máy chủ AI", "off");
      return false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 14. Composer                                                        */
  /* ------------------------------------------------------------------ */

  function autoGrow() {
    var ta = $("#promptInput");
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(220, Math.max(24, ta.scrollHeight)) + "px";
    var len = ta.value.length;
    var cc = $("#charCount");
    cc.textContent = len ? len + "/12000" : "";
    cc.classList.toggle("warn", len > 10000);
  }

  function submitComposer() {
    if (state.busy) { stopGeneration(); return; }
    sendMessage($("#promptInput").value);
  }

  /* ------------------------------------------------------------------ */
  /* 15. Khởi tạo                                                        */
  /* ------------------------------------------------------------------ */

  function loadState() {
    var savedSettings = store.get(KEY.settings, null);
    state.settings = Object.assign({}, DEFAULT_SETTINGS, savedSettings || {});
    if (!savedSettings) {
      var prefersLight = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
      state.settings.theme = prefersLight ? "light" : "dark";
    }

    var convs = state.settings.persist ? store.get(KEY.convs, []) : [];
    if (!Array.isArray(convs)) convs = [];
    state.convs = convs.map(normalizeConv).filter(Boolean);

    var imgs = store.get(KEY.images, []);
    state.images = Array.isArray(imgs) ? imgs.filter(function (i) { return i && i.dataUrl && !i.pending; }) : [];

    var activeId = store.get(KEY.active, null);
    if (activeId && state.convs.some(function (c) { return c.id === activeId; })) {
      state.activeId = activeId;
    } else if (state.convs.length) {
      state.activeId = state.convs[0].id;
    } else {
      var fresh = newConv();
      state.convs = [fresh];
      state.activeId = fresh.id;
    }
  }

  function bindEvents() {
    threadEl = $("#thread");
    threadInner = $("#threadInner");

    $("#newChatBtn").addEventListener("click", function () {
      if (state.busy) { toast("Đang có câu trả lời chạy — hãy dừng trước", "err"); return; }
      var fresh = newConv();
      state.convs.unshift(fresh);
      state.activeId = fresh.id;
      state.view = "chat";
      saveConvs();
      renderAll();
      closeSidebarMobile();
      $("#promptInput").focus();
    });

    $("#logoHome").addEventListener("click", function (e) {
      e.preventDefault();
      state.view = "chat";
      renderAll();
    });

    $("#composer").addEventListener("submit", function (e) {
      e.preventDefault();
      submitComposer();
    });

    var ta = $("#promptInput");
    ta.addEventListener("input", autoGrow);
    ta.addEventListener("keydown", function (e) {
      var enterSends = state.settings.enterSend;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        if (enterSends || e.ctrlKey || e.metaKey) {
          e.preventDefault();
          submitComposer();
        }
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submitComposer();
      }
    });

    $("#sendBtn").addEventListener("click", function (e) {
      e.preventDefault();
      submitComposer();
    });

    $("#modelSelect").addEventListener("change", function () {
      var conv = activeConv();
      if (conv) { conv.model = this.value; saveConvs(); }
      state.settings.model = this.value;
      saveSettings();
      fillModelSelects();
      updateThreadMeta();
      toast("Mô hình: " + shortModel(this.value), "ok");
      $("#promptInput").focus();
    });

    $("#convSearch").addEventListener("input", debounce(function () {
      state.searching = this.value;
      renderSidebar();
    }, 140));

    $("#openSettingsBtn").addEventListener("click", function () { openSettings(true); closeSidebarMobile(); });
    $("#settingsTopBtn").addEventListener("click", function () { openSettings(); });
    $("#closeSettingsBtn").addEventListener("click", function () { openSettings(false); });
    $("#scrim").addEventListener("click", function () { openSettings(false); });

    $("#openStudioBtn").addEventListener("click", function () { setView("studio"); closeSidebarMobile(); });
    $("#studioTopBtn").addEventListener("click", function () {
      setView(state.view === "studio" ? "chat" : "studio");
    });

    $("#toggleThemeBtn").addEventListener("click", function () {
      state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
      saveSettings();
      applySettingsToUI();
    });

    $("#shareBtn").addEventListener("click", function () {
      var conv = activeConv();
      if (!conv || !conv.messages.length) { toast("Hội thoại còn trống", "err"); return; }
      var menu = $("#ctxMenu");
      menu.textContent = "";
      var rect = this.getBoundingClientRect();
      menu.classList.add("open");
      menu.style.left = Math.max(8, rect.right - 190) + "px";
      menu.style.top = rect.bottom + 6 + "px";
      [
        ["Xuất Markdown (.md)", "⤓", function () { exportConversation(conv); }],
        ["Sao chép Markdown", "⧉", function () { copyText(convToMarkdown(conv), "Đã sao chép hội thoại"); }],
        ["Xuất toàn bộ (JSON)", "🗂", exportAllJSON]
      ].forEach(function (item) {
        var b = el("button");
        b.type = "button";
        b.appendChild(el("span", null, item[1]));
        b.appendChild(el("span", null, item[0]));
        b.addEventListener("click", function () {
          menu.classList.remove("open");
          item[2]();
        });
        menu.appendChild(b);
      });
      setTimeout(function () {
        document.addEventListener("click", function close() { menu.classList.remove("open"); }, { once: true });
      }, 0);
    });

    $("#importBtn").addEventListener("click", function () { $("#importFile").click(); });
    $("#importFile").addEventListener("change", function () {
      importData(this.files && this.files[0]);
      this.value = "";
    });
    $("#exportAllBtn").addEventListener("click", exportAllJSON);

    $("#sidebarToggle").addEventListener("click", function () {
      $("#sidebar").classList.toggle("open");
    });

    // click ra ngoài sidebar trên mobile
    document.addEventListener("click", function (e) {
      if (window.innerWidth > 900) return;
      var sb = $("#sidebar");
      if (!sb.classList.contains("open")) return;
      if (sb.contains(e.target) || e.target.closest("#sidebarToggle")) return;
      closeSidebarMobile();
    });

    // Studio
    $("#generateBtn").addEventListener("click", generateImage);
    $("#imgPrompt").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        generateImage();
      }
    });
    $("#quickImageBtn").addEventListener("click", function () {
      var v = $("#promptInput").value.trim();
      setView("studio");
      if (v) $("#imgPrompt").value = v;
    });
    $("#imgModel").addEventListener("change", function () {
      $("#imgSteps").max = this.value.indexOf("stable-diffusion") >= 0 ? "20" : "8";
      if (this.value.indexOf("stable-diffusion") >= 0) $("#imgSteps").value = "20";
      else $("#imgSteps").value = "4";
    });
    $("#imgClearBtn").addEventListener("click", function () {
      if (!state.images.length) return;
      if (!window.confirm("Xoá toàn bộ " + state.images.length + " ảnh trong thư viện?")) return;
      state.images = [];
      store.set(KEY.images, []);
      renderGallery();
      updateStorageNote();
      toast("Đã xoá thư viện ảnh", "ok");
    });
    $$("#styleChips .chip").forEach(function (chip) {
      chip.addEventListener("click", function () {
        var box = $("#imgPrompt");
        var style = this.dataset.style;
        var on = !chip.classList.contains("active");
        chip.classList.toggle("active", on);
        if (on) {
          box.value = (box.value.trim().replace(/[,\s]+$/, "") + style).trim();
        } else {
          box.value = box.value.split(style).join("").replace(/,\s*,/g, ",").replace(/[,\s]+$/, "").trim();
        }
        box.focus();
      });
    });

    // Lightbox
    $("#lightboxClose").addEventListener("click", function () { $("#lightbox").classList.remove("open"); });
    $("#lightbox").addEventListener("click", function (e) {
      if (e.target === this) this.classList.remove("open");
    });

    // Phím tắt
    document.addEventListener("keydown", function (e) {
      var mod = e.ctrlKey || e.metaKey;
      if (e.key === "Escape") {
        if ($("#lightbox").classList.contains("open")) $("#lightbox").classList.remove("open");
        else if ($("#settingsDrawer").classList.contains("open")) openSettings(false);
        else if ($("#ctxMenu").classList.contains("open")) $("#ctxMenu").classList.remove("open");
        else closeSidebarMobile();
      }
      if (mod && e.shiftKey && (e.key === "o" || e.key === "O")) {
        e.preventDefault();
        $("#newChatBtn").click();
      }
      if (mod && e.key === ",") {
        e.preventDefault();
        openSettings();
      }
      if (mod && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        $("#convSearch").focus();
        $("#convSearch").select();
      }
    });

    // Đồng bộ nhiều tab
    window.addEventListener("storage", function (e) {
      if (e.key !== KEY.convs || state.busy) return;
      var convs = store.get(KEY.convs, null);
      if (!Array.isArray(convs)) return;
      state.convs = convs.map(normalizeConv).filter(Boolean);
      if (!state.convs.some(function (c) { return c.id === state.activeId; })) {
        state.activeId = state.convs.length ? state.convs[0].id : null;
      }
      renderSidebar();
      renderChat("keep");
    });

    window.addEventListener("beforeunload", function (e) {
      if (state.busy) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  function boot() {
    loadState();
    bindEvents();
    bindSettings();
    applySettingsToUI();
    renderAll();
    autoGrow();
    checkHealth(false);
    // cập nhật lại nhóm "Hôm nay/Hôm qua" mỗi phút
    setInterval(function () {
      if (!state.busy && state.convs.length) renderSidebar();
    }, 60000);

    // hiển thị phiên bản trong console để dễ debug
    try {
      console.info("%cAurora AI v" + APP_VERSION + "%c — chat platform", "background:#a855f7;color:#fff;padding:2px 6px;border-radius:4px", "color:#22d3ee");
    } catch (e) { /* ignore */ }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
