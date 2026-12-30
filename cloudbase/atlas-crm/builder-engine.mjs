// Pure offline engine for the Atoms Builder cloud runtime (phase 2).
//
// This module has no network or database access. It renders the bundled
// templates, builds the deterministic demo team plan, runs the demo
// multi-agent pipeline (with SSE events), performs QA verification, SEO
// injection, pre-publish security scan and store-only ZIP export.
// All bundled template/content data comes from ./builder-assets.mjs, which is
// generated at build time from the repository's app/ modules and static files.

import { DATA, TEMPLATE_SOURCES } from "./builder-assets.mjs";

export class EngineError extends Error {
  constructor(message, code = "error", status = 400) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    this.status = status;
  }
}

export const AGENTS = DATA.agents;
export const MAX_FILES = 60;
export const MAX_FILE_BYTES = 450_000;
export const MAX_TOTAL_BYTES = 1_600_000;
export const MAX_VERSIONS = 12;
export const MAX_PUBLISH_HISTORY = 10;

export const ALLOWED_EXTENSIONS = new Set([
  ".html", ".htm", ".css", ".js", ".mjs", ".json", ".md", ".txt", ".xml",
  ".webmanifest", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".woff2",
]);
const CODE_LANGUAGES = {
  ".html": "html", ".htm": "html", ".css": "css", ".js": "javascript", ".mjs": "javascript",
  ".json": "json", ".md": "markdown", ".txt": "text", ".xml": "xml", ".svg": "xml",
};

export const TEMPLATE_BY_SLUG = Object.fromEntries(DATA.templates.map((t) => [t.slug, t]));

export function nowIso() {
  return new Date().toISOString().slice(0, 19) + "+00:00";
}

// ---------------------------------------------------------------------------
// Atoms Cloud schema normalization (same rules as app/cloud.py)
// ---------------------------------------------------------------------------
export const CLOUD_FIELD_TYPES = new Set(["text", "email", "number", "boolean", "date"]);

function cloudIdent(value, fallback) {
  let cleaned = String(value == null ? "" : value).trim().replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
  if (!cleaned) cleaned = fallback;
  if (/^[0-9]/.test(cleaned)) cleaned = "f_" + cleaned;
  return cleaned.slice(0, 40);
}

export function normalizeCloudField(raw, index) {
  let input = raw;
  if (typeof input === "string") input = { name: input };
  if (!input || typeof input !== "object" || Array.isArray(input)) input = { name: `field${index}` };
  const name = cloudIdent(input.name || `field${index}`, `field${index}`);
  const label = String(input.label || input.name || name).trim().slice(0, 40) || name;
  const type = CLOUD_FIELD_TYPES.has(input.type) ? input.type : "text";
  const field = { name, label, type, required: Boolean(input.required) };
  if (Array.isArray(input.options) && input.options.length) {
    const options = input.options.map((item) => String(item).trim().slice(0, 40)).filter(Boolean).slice(0, 12);
    if (options.length) field.options = options;
  }
  return field;
}

export function normalizeCloudSchema(rawInput, appName = "App") {
  let raw = rawInput;
  if (raw === true) {
    raw = {
      auth: true,
      collections: [{ name: "items", label: "记录", fields: [{ name: "title", label: "标题", type: "text", required: true }] }],
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.enabled === false) return null;
  let collectionsRaw = raw.collections || raw.models || raw.tables || [];
  if (!Array.isArray(collectionsRaw)) collectionsRaw = [];
  let auth = Boolean(raw.auth !== undefined ? raw.auth : (raw.authentication !== undefined ? raw.authentication : true));
  const collections = [];
  for (let rawCol of collectionsRaw.slice(0, 8)) {
    if (typeof rawCol === "string") rawCol = { name: rawCol };
    if (!rawCol || typeof rawCol !== "object" || Array.isArray(rawCol)) continue;
    const name = cloudIdent(rawCol.name || rawCol.label || "items", `collection${collections.length + 1}`);
    if (collections.some((item) => item.name === name)) continue;
    const label = String(rawCol.label || rawCol.name || name).trim().slice(0, 40) || name;
    let fields = (Array.isArray(rawCol.fields) ? rawCol.fields : []).slice(0, 20)
      .filter((field) => typeof field === "string" || (field && typeof field === "object" && !Array.isArray(field)))
      .map((field, idx) => normalizeCloudField(field, idx));
    if (!fields.length) fields = [{ name: "title", label: "标题", type: "text", required: true }];
    let ownerField = rawCol.owner_field;
    if (typeof ownerField === "boolean") ownerField = ownerField ? "owner_id" : null;
    else if (typeof ownerField === "string" && ownerField.trim()) ownerField = cloudIdent(ownerField, "owner_id");
    else ownerField = null;
    let authRequired = Boolean(rawCol.auth_required !== undefined ? rawCol.auth_required : true);
    if (ownerField) authRequired = true;
    const publicRead = Boolean(rawCol.public_read) && !ownerField;
    const publicWrite = Boolean(rawCol.public_write) && !authRequired && !ownerField;
    collections.push({ name, label, auth_required: authRequired, public_read: publicRead, public_write: publicWrite, owner_field: ownerField, fields });
  }
  if (collections.some((col) => col.auth_required)) auth = true;
  if (!collections.length && !auth) return null;
  return {
    enabled: true,
    app_name: String(appName || raw.app_name || "App").trim().slice(0, 60) || "App",
    auth,
    collections,
    runtime: "atoms-cloud-turso",
  };
}

export const CRM_SCHEMA_RAW = {
  auth: true,
  collections: [
    {
      name: "leads",
      label: "客户线索",
      auth_required: true,
      owner_field: "owner_id",
      fields: [
        { name: "name", label: "联系人", type: "text", required: true },
        { name: "company", label: "公司", type: "text", required: true },
        { name: "email", label: "邮箱", type: "email" },
        { name: "phone", label: "电话", type: "text" },
        { name: "stage", label: "阶段", type: "text", required: true, options: ["新线索", "已联系", "方案报价", "已成交", "已流失"] },
        { name: "value", label: "预计金额", type: "number" },
        { name: "next_action", label: "下一步行动", type: "text" },
        { name: "notes", label: "备注", type: "text" },
      ],
    },
  ],
};

export function crmSchema(appName = "Atlas CRM") {
  return normalizeCloudSchema(JSON.parse(JSON.stringify(CRM_SCHEMA_RAW)), appName);
}

export function genericSchema(appName = "App", label = "业务记录") {
  return normalizeCloudSchema({
    auth: true,
    collections: [
      {
        name: "items",
        label,
        auth_required: true,
        owner_field: "owner_id",
        fields: [
          { name: "title", label: "标题", type: "text", required: true },
          { name: "status", label: "状态", type: "text" },
          { name: "amount", label: "金额 / 数量", type: "number" },
          { name: "notes", label: "备注", type: "text" },
        ],
      },
    ],
  }, appName);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}

export function clip(value, limit, fallback = "") {
  const text = String(value == null ? fallback : value);
  return text.slice(0, limit);
}

export function cleanText(value, fallback = "") {
  return String(value == null || value === "" ? fallback : value);
}

// ---------------------------------------------------------------------------
// Paths / payload helpers (same rules as app/project_store.py)
// ---------------------------------------------------------------------------
export function safeRelPath(raw) {
  if (typeof raw !== "string") throw new EngineError("文件路径格式不正确");
  let path = raw.trim().replace(/\\/g, "/");
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/^\/+/, "");
  if (!path || path.length > 160 || path.includes("\0")) throw new EngineError("文件路径不合法");
  const parts = path.split("/");
  if (!parts.length || parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new EngineError(`不安全的文件路径：${raw}`);
  }
  if (parts.some((part) => part.startsWith(".") || part.includes(":"))) {
    throw new EngineError(`不安全的文件路径：${raw}`);
  }
  if (parts.length > 4) throw new EngineError(`目录层级过深：${raw}`);
  const base = parts[parts.length - 1];
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : "";
  if (!ALLOWED_EXTENSIONS.has(ext)) throw new EngineError(`不支持的文件类型：${raw}`);
  return parts.join("/");
}

export function validateFiles(files) {
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new EngineError("没有可保存的文件");
  const entries = Object.entries(files);
  if (!entries.length) throw new EngineError("没有可保存的文件");
  if (entries.length > MAX_FILES) throw new EngineError(`项目文件数量过多（最多 ${MAX_FILES} 个）`);
  const clean = {};
  const encoder = new TextEncoder();
  let total = 0;
  for (const [rawPath, content] of entries) {
    const path = safeRelPath(rawPath);
    if (typeof content !== "string") throw new EngineError(`文件 ${path} 的内容格式不正确`);
    const size = encoder.encode(content).length;
    if (size > MAX_FILE_BYTES) throw new EngineError(`文件 ${path} 过大（${Math.floor(size / 1024)} KB），请让模型精简代码后重试`);
    total += size;
    if (total > MAX_TOTAL_BYTES) throw new EngineError("项目代码总量过大（超过 1.6 MB），请让模型减少文件或精简代码");
    clean[path] = content;
  }
  return clean;
}

export function langFor(path) {
  const base = path.split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return CODE_LANGUAGES[dot > 0 ? base.slice(dot).toLowerCase() : ""] || "text";
}

export function sortPath(a, b) {
  const priority = { "index.html": 0, "styles.css": 1, "app.js": 2, "README.md": 99 };
  const pa = priority[a] ?? 50;
  const pb = priority[b] ?? 50;
  if (pa !== pb) return pa - pb;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortFilePaths(paths) {
  return [...paths].sort(sortPath);
}

export function filesPayload(files, sizes) {
  return Object.keys(files).sort(sortPath).map((path) => {
    const content = files[path];
    const ext = path.includes(".") ? "." + path.split(".").pop().toLowerCase() : "";
    const binary = !CODE_LANGUAGES[ext];
    const size = sizes && sizes[path] != null ? sizes[path] : new TextEncoder().encode(content).length;
    return { path, content: binary ? "" : content, size, language: binary ? "text" : langFor(path), binary };
  });
}

// ---------------------------------------------------------------------------
// Catalog helpers (same behavior as app/catalog.py)
// ---------------------------------------------------------------------------
function hexToRgb(value) {
  let v = String(value || "").trim().replace(/^#/, "");
  if (v.length === 3) v = v.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(v)) return [66, 103, 255];
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

function rgbToHex(rgb) {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("").toUpperCase();
}

function mix(color, other, ratio) {
  const [r, g, b] = hexToRgb(color);
  return rgbToHex([r + (other[0] - r) * ratio, g + (other[1] - g) * ratio, b + (other[2] - b) * ratio]);
}

function luminance(color) {
  const [r, g, b] = hexToRgb(color).map((c) => c / 255);
  const channel = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function normalizeAccent(value, fallback = "#4267FF") {
  const v = String(value || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) return "#" + v.slice(1).split("").map((c) => c + c).join("").toUpperCase();
  return fallback;
}

export function themeCss(accent) {
  const a = normalizeAccent(accent);
  const [r, g, b] = hexToRgb(a);
  const strong = mix(a, [0, 0, 0], 0.18);
  const onAccent = luminance(a) > 0.52 ? "#101010" : "#FFFFFF";
  return (
    "/* atoms-theme:start */" +
    `:root{--accent:${a};--accent-strong:${strong};--accent-soft:rgba(${r},${g},${b},.10);` +
    `--accent-soft-2:rgba(${r},${g},${b},.20);--accent-rgb:${r},${g},${b};--on-accent:${onAccent};}` +
    "/* atoms-theme:end */"
  );
}

const THEME_BLOCK_RE = /\/\* atoms-theme:start \*\/[\s\S]*?\/\* atoms-theme:end \*\//;

export function applyThemeCss(styles, accent) {
  const block = themeCss(accent);
  if (THEME_BLOCK_RE.test(styles)) return styles.replace(THEME_BLOCK_RE, () => block);
  return String(styles).replace(/\s+$/, "") + "\n\n" + block + "\n";
}

function cleanBrand(raw) {
  let brand = String(raw || "").trim().replace(/^[「」“”"'《》『』]+|[「」“”"'《》『』]+$/g, "").trim();
  const stop = new Set(["一个", "一款", "一个网站", "官网", "网站", "落地页", "应用", "app", "项目", "它", "这个", "那个"]);
  if (!brand || stop.has(brand.toLowerCase())) return null;
  if (brand.length > 24) brand = brand.slice(0, 24);
  return brand;
}

export function extractBrand(prompt) {
  const text = String(prompt || "");
  let m = /(?:品牌名?|网站名?|店名|名称|名字|叫做?|名叫|名为|游戏名|看板名)\s*(?:是|为|叫|：|:)?\s*[「“"'《『]([^」”"'》』]{1,24})[」”"'》』]/.exec(text);
  if (m) return cleanBrand(m[1]);
  m = /(?:品牌名?|网站名?|店名|名称|名字|叫做|名叫|名为|游戏名|看板名)\s*(?:是|为|叫|：|:)?\s*([A-Za-z0-9\u4e00-\u9fa5·&]{1,20}?)(?=的|[，,。；;、\s]|$)/.exec(text);
  if (m) return cleanBrand(m[1]);
  m = /叫\s*[「“"'《『]?([A-Za-z0-9\u4e00-\u9fa5·&]{1,16}?)[」”"'》』]?(?=的|[，,。；;、\s]|$)/.exec(text);
  if (m) return cleanBrand(m[1]);
  m = /(?:为|给)\s*[「“"'《『]?([A-Za-z0-9\u4e00-\u9fa5·&]{1,12}?)[」”"'》』]?\s*(?:做|打造|设计|创建|建)/.exec(text);
  if (m) return cleanBrand(m[1]);
  return null;
}

export function findAccent(prompt) {
  const text = String(prompt || "").toLowerCase();
  for (const [pattern, color] of DATA.colorMap) {
    if (new RegExp(pattern).test(text)) return color;
  }
  return null;
}

export function extractAccent(prompt, fallback) {
  return findAccent(prompt) || normalizeAccent(fallback);
}

export function pickDemoSpec(prompt) {
  const text = String(prompt || "").toLowerCase();
  let slug = "nova";
  for (const [candidate, keywords] of DATA.demoTemplateKeywords) {
    if (keywords.some((k) => text.includes(k))) { slug = candidate; break; }
  }
  const meta = TEMPLATE_BY_SLUG[slug];
  const brand = extractBrand(prompt);
  if (slug === "nova") {
    let packKey = "brand";
    for (const [candidate, keywords] of DATA.packByKeyword) {
      if (keywords.some((k) => text.includes(k))) { packKey = candidate; break; }
    }
    const pack = DATA.landingPacks[packKey] || DATA.landingPacks.brand;
    const finalBrand = brand || pack.brand;
    const defaultAccent = packKey !== "brand" ? pack.accent : meta.accent;
    return { slug: "nova", pack: packKey, brand: finalBrand, accent: extractAccent(prompt, defaultAccent) };
  }
  return { slug, pack: null, brand: brand || meta.brand, accent: extractAccent(prompt, meta.accent) };
}

const PLACEHOLDER_RE = /\{\{([A-Z0-9_]+)\}\}/g;

function renderPlaceholders(text, ctx) {
  return String(text).replace(PLACEHOLDER_RE, (_, key) => (ctx[key] != null ? String(ctx[key]) : ""));
}

function iconSvg(name) {
  return DATA.icons[name] || DATA.icons.spark;
}

function novaContext(packKey, brand, accent) {
  const pack = DATA.landingPacks[packKey] || DATA.landingPacks.brand;
  const finalBrand = String(brand || pack.brand).trim() || pack.brand;
  const finalAccent = normalizeAccent(accent || pack.accent, pack.accent);
  const brandHtml = escapeHtml(finalBrand);
  const featuresHtml = pack.features.map(([icon, title, desc]) =>
    `<article class="feature-card reveal"><div class="feature-icon">${iconSvg(icon)}</div>` +
    `<h3>${escapeHtml(title)}</h3><p>${escapeHtml(desc)}</p></article>`).join("\n");
  const statsHtml = pack.stats.map(([value, label]) =>
    `<div class="stat"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`).join("\n");
  const itemsHtml = pack.items.map((item, index) => {
    const [name, desc, price, priceNote, badge, featured, cta, toast] = item;
    const cls = featured ? "offer-card is-featured" : "offer-card";
    return `<article class="${cls} reveal"><div class="offer-top"><span class="offer-badge">${escapeHtml(badge)}</span>` +
      `<span class="offer-index">0${index + 1}</span></div><h3>${escapeHtml(name)}</h3><p>${escapeHtml(desc)}</p>` +
      `<div class="offer-foot"><div class="offer-price">${escapeHtml(price)}<small>${escapeHtml(priceNote)}</small></div>` +
      `<button type="button" class="offer-btn" data-toast="${escapeHtml(toast)}">${escapeHtml(cta)} <span aria-hidden="true">→</span></button></div></article>`;
  }).join("\n");
  const ctx = {
    BRAND: brandHtml,
    PAGE_TITLE: `${brandHtml} — ${escapeHtml(pack.tagline)}`,
    TAGLINE: escapeHtml(pack.tagline),
    HERO_BADGE: escapeHtml(pack.hero_badge),
    HERO_TITLE: pack.hero_title,
    HERO_DESC: escapeHtml(pack.hero_desc),
    CTA_PRIMARY: escapeHtml(pack.cta_primary),
    CTA_SECONDARY: escapeHtml(pack.cta_secondary),
    STATS_HTML: statsHtml,
    FEATURES_BADGE: escapeHtml(pack.features_badge),
    FEATURES_TITLE: escapeHtml(pack.features_title),
    FEATURES_DESC: escapeHtml(pack.features_desc),
    FEATURES_HTML: featuresHtml,
    SHOWCASE_BADGE: escapeHtml(pack.showcase_badge),
    SHOWCASE_TITLE: escapeHtml(pack.showcase_title),
    SHOWCASE_DESC: escapeHtml(pack.showcase_desc),
    ITEMS_HTML: itemsHtml,
    QUOTE: escapeHtml(pack.quote),
    QUOTE_AUTHOR: escapeHtml(pack.quote_author),
    QUOTE_ROLE: escapeHtml(pack.quote_role),
    CTA_TITLE: escapeHtml(pack.cta_title),
    CTA_DESC: escapeHtml(pack.cta_desc),
    CTA_BUTTON: escapeHtml(pack.cta_button),
    FOOTER_DESC: escapeHtml(pack.footer_desc),
    VISUAL_EMOJI: pack.visual_emoji,
    VISUAL_TITLE: escapeHtml(pack.visual_title),
    VISUAL_NOTE: escapeHtml(pack.visual_note),
    YEAR: "2026",
  };
  return [ctx, finalAccent];
}

export function templateFiles(slug, { pack = null, brand = null, accent = null } = {}) {
  const meta = TEMPLATE_BY_SLUG[slug];
  if (!meta) throw new EngineError("模板不存在", "not_found", 404);
  const sources = TEMPLATE_SOURCES[slug];
  if (!sources) throw new EngineError("模板文件缺失", "missing_template", 500);
  const finalBrand = String(brand || meta.brand).trim() || meta.brand;
  let finalAccent = normalizeAccent(accent || meta.accent, meta.accent);
  let ctx;
  let packKey = null;
  if (slug === "nova") {
    packKey = pack && DATA.landingPacks[pack] ? pack : "brand";
    let ctxOut;
    [ctxOut, finalAccent] = novaContext(packKey, brand, accent);
    ctxOut.BRAND = escapeHtml(finalBrand);
    ctx = ctxOut;
  } else {
    ctx = {
      BRAND: escapeHtml(finalBrand),
      TAGLINE: escapeHtml(meta.tagline),
      PAGE_TITLE: `${escapeHtml(finalBrand)} — ${escapeHtml(meta.tagline)}`,
      YEAR: "2026",
    };
  }
  const files = {};
  for (const rel of Object.keys(sources).sort()) {
    let text = renderPlaceholders(sources[rel], ctx);
    if (rel === "styles.css") text = applyThemeCss(text, finalAccent);
    files[rel] = text;
  }
  return [files, { type: "template", slug, pack: packKey, brand: finalBrand, accent: finalAccent }];
}

export function templateDefaultFiles(slug) {
  return templateFiles(slug)[0];
}

export function makeReadme(title, description = "") {
  return [
    `# ${title}`, "",
    description || "由 Atoms Demo 生成的可直接运行的前端项目。", "",
    "## 运行方式", "",
    "直接用浏览器打开 `index.html` 即可，无需安装依赖或执行构建命令。",
    "也可以在本机启动任意静态文件服务器，例如：", "",
    "```bash", "python -m http.server 8080", "```", "",
    "## 文件说明", "",
    "- `index.html`：页面入口",
    "- `styles.css`：页面样式",
    "- `app.js`：交互逻辑", "",
    "---", "由 Atoms Demo 生成。", "",
  ].join("\n");
}

export function publicTemplates(base = "") {
  return DATA.templates.map((item) => ({
    ...item,
    preview_url: `${base}/templates/${item.slug}/index.html`,
  }));
}

// ---------------------------------------------------------------------------
// Team plan (deterministic demo planning, same as app/team.py)
// ---------------------------------------------------------------------------
export function storiesFor(profile, cloudEnabled = false) {
  const features = profile.features || ["核心功能"];
  const stories = [
    {
      id: "US-1", title: "访问首页并看到完整品牌 / 应用首屏",
      as_a: profile.audience, want: "打开页面就能理解产品是什么、能做什么", so_that: "我可以决定是否继续使用",
      acceptance: ["核心页面正常渲染，样式与脚本资源无缺失", "在手机与桌面端都具备响应式布局"],
    },
    {
      id: "US-2", title: `完成核心交互：${features[0]}`,
      as_a: "目标用户", want: `使用「${features[0]}」以及页面上的主要按钮和表单`, so_that: "核心任务可以顺利完成",
      acceptance: ["页面上的主要按钮、表单和筛选控件在点击后都有真实反馈", "关键操作结果会立即反映在当前界面中"],
    },
    {
      id: "US-3", title: "数据在刷新后仍然保留",
      as_a: "回访用户", want: "关闭或刷新页面后仍能看到之前的操作结果", so_that: "不需要每次重新开始",
      acceptance: [cloudEnabled ? "用户数据保存在 Atoms Cloud 服务端数据库（Turso）中，并按登录账号隔离" : "用户产生的状态与数据保存在 localStorage 中，刷新页面后保持同步"],
    },
    {
      id: "US-4", title: "页面具备发布就绪的 SEO 与分享信息",
      as_a: "产品负责人", want: "页面带上标题、描述、结构化数据与 robots / sitemap", so_that: "上线后可以被搜索引擎和社交平台正确理解",
      acceptance: ["生成 robots.txt 与 sitemap.xml，并注入了 Open Graph 等 SEO 元数据"],
    },
  ];
  return stories;
}

function profileFor(spec) {
  const profile = { ...DATA.defaultProfile };
  if (!spec) return profile;
  const slug = spec.slug || "nova";
  const key = slug === "nova" ? `nova:${spec.pack || "brand"}` : slug;
  Object.assign(profile, DATA.baseProfiles[key] || DATA.baseProfiles["nova:brand"]);
  if (spec.brand) profile.brand = spec.brand;
  return profile;
}

export function buildDemoPlan(prompt, spec, cloudSchema = null, mode = "build") {
  const profile = profileFor(spec);
  const brand = profile.brand;
  const title = profile.title.toLowerCase().includes(String(brand).toLowerCase()) ? profile.title : `${brand} · ${profile.title}`;
  const cloudEnabled = !!(cloudSchema && cloudSchema.enabled);
  const stack = [
    "HTML5", "CSS3（Grid / Flex + CSS 变量）", "原生 JavaScript（无构建步骤）",
    cloudEnabled ? "Atoms Cloud 运行时（服务端数据库 + 账号隔离）" : "localStorage 本地持久化",
  ];
  const cloudCollections = cloudEnabled && Array.isArray(cloudSchema.collections) ? cloudSchema.collections : [];
  const brief = {
    title: profile.title, brand, summary: clip(prompt, 260, profile.problem),
    app_type: profile.app_type, audience: profile.audience, goals: profile.goals,
    constraints: ["桌面、平板与手机端响应式布局", "所有主要按钮与表单必须有真实交互反馈", "不依赖需要 API Key 的外部服务", "代码保持原生 HTML/CSS/JS，可直接预览与导出"],
    quality_rules: ["核心流程可完整走通", "无未完成占位符", "用户输入渲染前进行 HTML 转义", "发布前通过静态验证与安全检查"],
    required_specialists: ["Mike", "Iris", "Emma", "Bob", "Alex", "David", "Sarah", "Adrian"],
    needs_backend: cloudEnabled, needs_auth: Boolean(cloudEnabled && cloudSchema.auth), needs_data: cloudEnabled,
    original_prompt: prompt, workflow_mode: mode,
  };
  const research = {
    summary: "基于提示词与模板库生成的本地研究假设（演示引擎未进行实时联网检索）",
    market: `${profile.app_type}的核心用户更关注「${profile.goals[0]}」以及能否立即体验完整流程。`,
    audience: profile.audience,
    competitors: ["通用建站模板：视觉尚可但缺少真实业务交互与数据持久化", "单点工具：只解决一个步骤，需要多个工具拼接", "传统定制开发：交付周期长、修改成本高"],
    opportunity: `用一个定位清晰、可交互并可继续迭代的${profile.app_type}，在首屏就证明价值并承接核心转化动作。`,
    keywords: profile.keywords || [],
    assumptions: ["未接入实时搜索与竞品数据库，以上为基于产品定位的研究假设，发布前建议结合真实用户访谈校验。"],
  };
  const prd = {
    problem: profile.problem, goals: profile.goals, users: [profile.audience],
    in_scope: profile.features,
    out_of_scope: profile.out_of_scope || ["真实支付、第三方账号与外部服务集成"],
    stories: storiesFor(profile, cloudEnabled),
    metrics: ["核心任务完成率", "首屏到核心操作转化率", "回访用户比例"],
    risks: ["首屏信息过载导致价值不清晰", "移动端小屏下核心操作被遮挡", "发布前未完成安全检查导致的合规风险"],
  };
  const cloudModel = cloudCollections.map((col) => ({
    name: col.name,
    label: col.label || col.name,
    fields: (col.fields || []).map((f) => f.name).join("、"),
    storage: "Atoms Cloud（服务端数据库）",
    owner_field: col.owner_field || null,
  }));
  const cloudEndpoints = cloudEnabled
    ? [
        "POST /auth/register · POST /auth/login · GET /auth/me · POST /auth/logout",
        ...cloudCollections.map((col) => `/collections/${col.name}（GET / POST）与 /collections/${col.name}/:id（PATCH / DELETE）`),
      ]
    : ["无后端 API（纯前端静态应用，状态保存在浏览器）"];
  const architecture = {
    summary: cloudEnabled
      ? "采用零构建依赖的原生前端架构，登录与数据通过项目级 Atoms Cloud 运行时（服务端数据库）持久化，便于立即使用与导出。"
      : "采用零构建依赖的原生前端架构，数据保存在浏览器 localStorage，便于立即使用与导出。",
    stack,
    pages: [`index.html — ${profile.title}单页应用`, "styles.css — 设计系统与响应式样式", cloudEnabled ? "app.js — 状态、交互与 Atoms Cloud 接入" : "app.js — 状态、交互与本地持久化"],
    modules: cloudEnabled
      ? ["app.js：集中管理状态与事件委托", "window.Atoms SDK：认证、集合 CRUD 与账号隔离", "Atoms Cloud 运行时：由平台托管，数据写入本项目独立命名空间"]
      : ["app.js：集中管理状态与事件委托", "localStorage：保存用户数据", "CSS 变量：统一主题色与圆角 / 阴影"],
    data_models: cloudEnabled ? cloudModel : (profile.local_model || []),
    api_endpoints: cloudEndpoints,
    decisions: [
      { decision: "使用原生 HTML / CSS / JavaScript，而不是引入构建链", reason: "模板可在浏览器中直接运行，预览、版本快照与 ZIP 导出零依赖", tradeoff: "缺少组件框架的类型与生态支持，大型应用需要自行约束模块边界" },
      cloudEnabled
        ? { decision: "使用 Atoms Cloud 运行时保存账号与业务数据", reason: "由平台提供真实注册 / 登录、数据校验、账号隔离与服务端持久化，无需自建后端", tradeoff: "项目需要由本平台托管（预览或发布地址）；导出的 ZIP 脱离平台后需要提供等价后端" }
        : { decision: "使用 localStorage 保存状态", reason: "无需账号和后端即可立即使用，适合单机工具与官网演示", tradeoff: "数据只存在于当前浏览器，无法跨设备同步" },
      { decision: "SEO 由 Sarah 在代码完成后确定性注入", reason: "不依赖模型自由发挥，保证每次构建都有最小可用的 SEO 元数据与 robots / sitemap", tradeoff: "Canonical 等绝对地址在本地阶段使用占位域名，正式上线后需替换" },
    ],
    non_functional: ["移动端优先的响应式布局", "键盘可操作与可见焦点样式", "所有用户内容经转义后再渲染", "发布前进行静态验证与安全检查"],
    file_structure: { "index.html": "入口 / 样式 / 逻辑 / 文档", "styles.css": "入口 / 样式 / 逻辑 / 文档", "app.js": "入口 / 样式 / 逻辑 / 文档", "README.md": "入口 / 样式 / 逻辑 / 文档" },
  };
  const seo = { title: `${brand} — ${profile.title}`, description: clip(prd.problem, 150), keywords: profile.keywords || [] };
  return { task_brief: brief, research, prd, architecture, seo };
}

export function mergePromptIntoPlan(artifacts, prompt) {
  const updated = JSON.parse(JSON.stringify(artifacts || {}));
  const clean = clip(prompt, 300).trim();
  if (!clean || ["批准计划并开始构建", "批准并开始构建", "开始构建"].includes(clean)) return updated;
  const tb = updated.task_brief || (updated.task_brief = {});
  const goals = Array.isArray(tb.goals) ? tb.goals : [];
  const note = `追加要求：${clean}`;
  if (!goals.includes(note)) goals.push(note.slice(0, 240));
  tb.goals = goals.slice(0, 8);
  return updated;
}

export function buildGrowthPlan(artifacts, { title, brand }) {
  const tb = artifacts.task_brief || {};
  const research = artifacts.research || {};
  const seo = artifacts.seo || {};
  let keywords = seo.keywords || research.keywords || [];
  if (!Array.isArray(keywords)) keywords = [];
  const primary = String(keywords[0] || brand);
  const base = "https://atoms.local/";
  return {
    positioning: `${brand}：${tb.summary || title}`,
    icp: tb.audience || ((artifacts.prd || {}).users || ["目标用户"])[0],
    channels: ["搜索引擎自然流量（SEO 内容页）", "小红书 / 抖音等社媒图文与短视频", "行业社群与种子用户邀请", "Google Ads 搜索广告（品牌词 + 场景词）"],
    ad_variants: [
      { channel: "Google Search", headline: `${brand}｜${primary}在线体验`, body: String(seo.description || "").slice(0, 120), cta: "立即体验" },
      { channel: "社媒图文", headline: `把 ${primary} 这件事，交给更聪明的工具`, body: "不用等排期、不用装一堆软件，打开浏览器就能完成核心任务。", cta: "点击了解" },
      { channel: "社群邀请", headline: "我们在找一个更轻的替代方案", body: `如果你正在关注「${primary}」，欢迎成为第一批体验者并告诉我们你的反馈。`, cta: "申请体验" },
    ],
    utm_links: [
      `${base}?utm_source=google&utm_medium=cpc&utm_campaign=launch_search`,
      `${base}?utm_source=xiaohongshu&utm_medium=social&utm_campaign=launch_content`,
      `${base}?utm_source=community&utm_medium=referral&utm_campaign=seed_users`,
    ],
    events: ["page_view", "cta_click", "sign_up", "core_action_complete"],
    launch_checklist: ["发布前在 Preview 中完整走通一次核心流程", "检查手机与桌面端布局", "确认安全扫描无高风险问题后发布", "发布后为三个渠道生成对应 UTM 链接", "第一周收集 10 位真实用户反馈并回到同一个项目中迭代"],
    summary: "已生成定位、渠道组合、3 条广告文案、UTM 链接与发布检查清单（本地规划，不会自动投放广告）",
  };
}

export function replaceTextDeep(value, oldText, newText) {
  if (!oldText || oldText === newText) return value;
  if (typeof value === "string") return value.split(oldText).join(newText);
  if (Array.isArray(value)) return value.map((item) => replaceTextDeep(item, oldText, newText));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = replaceTextDeep(item, oldText, newText);
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// HTML inspection / QA verification / security scan / SEO (app/verify.py)
// ---------------------------------------------------------------------------
function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(String(raw || "")))) {
    const key = m[1].toLowerCase();
    const value = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "";
    if (!(key in attrs)) attrs[key] = decodeEntities(value);
  }
  return attrs;
}

function decodeEntities(text) {
  return String(text || "")
    .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/gi, "'").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function parseHtml(html) {
  const source = String(html || "");
  const markup = source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => {
    const open = /^<script\b[^>]*>/i.exec(m);
    return open ? open[0] : "";
  }).replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  const page = { ids: [], links: [], scripts: [], anchors: [], images: [], metas: [], buttons: 0, forms: 0, inputs: 0, title: "", lang: "" };
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  page.title = titleMatch ? decodeEntities(titleMatch[1]).trim() : "";
  const htmlTag = /<html\b([^>]*)>/i.exec(markup);
  if (htmlTag) page.lang = parseAttrs(htmlTag[1]).lang || "";
  for (const m of markup.matchAll(/<meta\b([^>]*)\/?>/gi)) page.metas.push(parseAttrs(m[1]));
  for (const m of markup.matchAll(/<link\b([^>]*)\/?>/gi)) {
    const a = parseAttrs(m[1]);
    page.links.push({ rel: a.rel || "", href: a.href || "" });
  }
  for (const m of source.matchAll(/<script\b([^>]*)>/gi)) {
    const a = parseAttrs(m[1]);
    page.scripts.push({ src: a.src || "" });
  }
  for (const m of markup.matchAll(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) page.ids.push(m[1] ?? m[2] ?? m[3] ?? "");
  for (const m of markup.matchAll(/<a\b([^>]*)>/gi)) { const a = parseAttrs(m[1]); page.anchors.push(a.href || ""); }
  for (const m of markup.matchAll(/<img\b([^>]*)\/?>/gi)) page.images.push(parseAttrs(m[1]));
  page.buttons = (markup.match(/<button\b/gi) || []).length;
  page.forms = (markup.match(/<form\b/gi) || []).length;
  page.inputs = (markup.match(/<input\b/gi) || []).length;
  return page;
}

function bracketBalance(code) {
  const stack = [];
  const pairs = { ")": "(", "]": "[", "}": "{" };
  let i = 0;
  const n = code.length;
  let state = "code";
  let quote = "";
  while (i < n) {
    const ch = code[i];
    const nxt = i + 1 < n ? code[i + 1] : "";
    if (state === "code") {
      if (ch === "/" && nxt === "/") { state = "line"; i += 2; continue; }
      if (ch === "/" && nxt === "*") { state = "block"; i += 2; continue; }
      if (ch === "'" || ch === '"' || ch === "`") { state = "string"; quote = ch; i += 1; continue; }
      if ("([{".includes(ch)) stack.push(ch);
      else if (")]}".includes(ch)) {
        if (!stack.length || stack[stack.length - 1] !== pairs[ch]) return [false, `第 ${i + 1} 个字符附近出现不匹配的 “${ch}”`];
        stack.pop();
      }
      i += 1;
    } else if (state === "line") {
      if (ch === "\n") state = "code";
      i += 1;
    } else if (state === "block") {
      if (ch === "*" && nxt === "/") { state = "code"; i += 2; continue; }
      i += 1;
    } else if (state === "string") {
      if (ch === "\\") { i += 2; continue; }
      if (ch === quote) state = "code";
      i += 1;
    }
  }
  if (state === "string") return [false, "存在未闭合的字符串"];
  if (state === "block") return [false, "存在未闭合的块注释"];
  if (stack.length) return [false, `有 ${stack.length} 个未闭合的 “${stack[stack.length - 1]}”`];
  return [true, ""];
}

const STRIP_JS = (code) => String(code).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*$/gm, " ");

function acceptanceStatus(criterion, ctx) {
  const c = criterion.toLowerCase();
  const code = ctx.code.toLowerCase();
  if (["移动", "响应", "手机", "tablet", "mobile", "responsive"].some((k) => c.includes(k))) {
    return ctx.responsive ? ["pass", "已检测到 viewport 与响应式媒体查询"] : ["fail", "缺少 viewport 或响应式样式"];
  }
  if (["登录", "注册", "账号", "身份", "权限", "auth", "login"].some((k) => c.includes(k))) {
    if (["login", "signin", "登录", "register", "注册"].some((k) => code.includes(k))) return ["pass", "已检测到登录/注册相关代码"];
    return ["warn", "未检测到明显的身份验证实现，建议人工确认"];
  }
  if (["数据库", "云", "持久", "保存", "记录", "存储", "同步", "database", "storage"].some((k) => c.includes(k))) {
    if (!ctx.cloudEnabled && code.includes("localstorage")) return ["pass", "已检测到 localStorage 持久化逻辑"];
    if (code.includes("localstorage")) return ["pass", "已检测到 localStorage 持久化逻辑"];
    return ["warn", "未检测到明确的数据持久化代码，建议人工确认"];
  }
  if (["seo", "搜索", "元数据", "sitemap", "robots"].some((k) => c.includes(k))) {
    const ok = Object.prototype.hasOwnProperty.call(ctx.files, "robots.txt") && Object.prototype.hasOwnProperty.call(ctx.files, "sitemap.xml") && code.includes("og:title");
    return ok ? ["pass", "已生成 robots.txt、sitemap.xml、Open Graph 与 JSON-LD"] : ["warn", "SEO 资产将在发布前由 Sarah 处理"];
  }
  if (["按钮", "点击", "交互", "拖拽", "筛选", "搜索", "切换", "播放", "计时", "游戏", "计算", "form", "button"].some((k) => c.includes(k))) {
    return ctx.interactive ? ["pass", "已检测到事件监听与可交互控件"] : ["fail", "页面包含控件但未检测到交互逻辑"];
  }
  if (["导出", "下载", "上传", "导入", "csv"].some((k) => c.includes(k))) {
    if (["blob", "download", "filereader", 'type="file"', "type='file'"].some((k) => code.includes(k))) return ["pass", "已检测到文件导入/导出相关实现"];
    return ["warn", "未检测到明确的上传/导出实现，建议人工确认"];
  }
  return ["pass", "基础验证通过（业务细节建议人工抽查）"];
}

export function verifyProject(files, artifacts = {}, cloud = null) {
  files = files || {};
  artifacts = artifacts || {};
  const checks = [];
  const issues = [];
  const add = (id, label, status, detail, severity = "medium", file = "") => {
    checks.push({ id, label, status, detail, file });
    if (status === "fail") issues.push({ id, severity, title: label, detail, file, source: "verifier" });
    else if (status === "warn") issues.push({ id, severity: "low", title: label, detail, file, source: "verifier" });
  };
  const html = files["index.html"];
  if (!html || !String(html).trim()) {
    add("entry", "入口文件 index.html", "fail", "缺少 index.html 或内容为空", "high", "index.html");
    return { passed: false, score: 0, checks, issues, acceptance: [], summary: "缺少可运行的入口文件" };
  }
  const page = parseHtml(html);
  const htmlIds = new Set(page.ids);
  const duplicateIds = [...new Set(page.ids.filter((id, i, arr) => arr.indexOf(id) !== i))];
  if (duplicateIds.length) add("ids", "HTML ID 唯一性", "warn", `发现重复 ID：${duplicateIds.slice(0, 6).join(", ")}`, "medium", "index.html");
  else add("ids", "HTML ID 唯一性", "pass", "未发现重复 ID");

  const missingAssets = [];
  for (const link of page.links) {
    const href = String(link.href || "").trim();
    if (String(link.rel || "").toLowerCase() === "stylesheet" && href && !/^(https?:|data:|\/\/)/i.test(href)) {
      const target = href.split("?")[0].split("#")[0].replace(/^\.\//, "");
      if (target && !(target in files)) missingAssets.push(target);
    }
  }
  for (const script of page.scripts) {
    const src = String(script.src || "").trim();
    if (src && !/^(https?:|data:|\/\/)/i.test(src)) {
      const target = src.split("?")[0].split("#")[0].replace(/^\.\//, "");
      if (target && !(target in files)) missingAssets.push(target);
    }
  }
  if (missingAssets.length) add("assets", "本地资源引用", "fail", `HTML 引用了不存在的文件：${[...new Set(missingAssets)].sort().join(", ")}`, "high", "index.html");
  else add("assets", "本地资源引用", "pass", "样式与脚本引用均可解析");

  const missingAnchors = [];
  for (const href of page.anchors) {
    if (href.startsWith("#") && href.length > 1 && !href.startsWith("#/") && !htmlIds.has(href.slice(1))) missingAnchors.push(href);
  }
  if (missingAnchors.length) add("anchors", "页面锚点", "warn", `发现指向不存在 ID 的锚点：${[...new Set(missingAnchors)].sort().slice(0, 6).join(", ")}`, "medium", "index.html");
  else add("anchors", "页面锚点", "pass", "页内锚点均可定位");

  const scripts = [];
  for (const m of String(html).matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) scripts.push(m[1]);
  for (const [path, content] of Object.entries(files)) if (/\.(js|mjs)$/.test(path)) scripts.push(content);
  const allJs = scripts.join("\n");
  const jsSearch = STRIP_JS(allJs);
  const inlineHandlers = /\son[a-z]+\s*=\s*["']/i.test(html);
  const interactive = /addEventListener\s*\(/.test(jsSearch) || inlineHandlers || /onclick\s*=/.test(allJs);
  const controls = page.buttons + page.forms + page.inputs;
  if (controls && !interactive) add("interactive", "交互逻辑", "fail", `页面有 ${page.buttons} 个按钮、${page.forms} 个表单，但没有检测到任何事件监听`, "high", "index.html");
  else add("interactive", "交互逻辑", "pass", controls ? "已检测到事件监听与页面控件" : "静态展示页，无未绑定控件");

  const viewport = page.metas.some((m) => Object.entries(m).some(([k, v]) => `${k}=${v}`.toLowerCase().includes("viewport")));
  const cssBlob = Object.entries(files).filter(([k]) => /\.(css|html)$/.test(k)).map(([, v]) => v).join("\n");
  const responsive = viewport && cssBlob.includes("@media");
  if (!responsive) add("responsive", "响应式布局", "fail", "缺少 viewport 声明或 @media 响应式样式", "medium", "index.html");
  else add("responsive", "响应式布局", "pass", "已配置 viewport 与响应式断点");

  const jsFiles = Object.entries(files).filter(([p]) => /\.(js|mjs)$/.test(p));
  const badJs = [];
  for (const [path, content] of jsFiles) {
    if (!String(content).trim()) { badJs.push(`${path}（空文件）`); continue; }
    const [ok, reason] = bracketBalance(content);
    if (!ok) badJs.push(`${path}（${reason}）`);
  }
  if (badJs.length) add("js_syntax", "JavaScript 结构检查", "warn", badJs.slice(0, 4).join("；"), "medium", jsFiles.length ? jsFiles[0][0] : "");
  else add("js_syntax", "JavaScript 结构检查", "pass", `${jsFiles.length} 个脚本括号与字符串闭合正常`);

  const markers = [];
  for (const [path, content] of Object.entries(files)) {
    if (path.toLowerCase() === "readme.md") continue;
    const m = /\b(TODO|FIXME|PLACEHOLDER)\b|[Ll][Oo][Rr][Ee][Mm] [Ii][Pp][Ss][Uu][Mm]/.exec(content);
    if (m) markers.push(`${path}: ${m[0]}`);
  }
  if (markers.length) add("placeholders", "未完成标记", "fail", `发现占位/未完成标记：${markers.slice(0, 4).join("; ")}`, "medium");
  else add("placeholders", "未完成标记", "pass", "未发现 TODO / FIXME / PLACEHOLDER 等未完成标记");

  if (page.title.trim() && page.lang.toLowerCase().startsWith("zh")) add("semantics", "页面语义", "pass", "存在标题与 lang 声明");
  else if (page.title.trim()) add("semantics", "页面语义", "warn", "页面缺少 lang 属性（建议声明页面语言）", "medium", "index.html");
  else add("semantics", "页面语义", "fail", "页面缺少 <title>", "medium", "index.html");
  const noAlt = page.images.filter((img) => !("alt" in img)).map((img) => img.src || "?");
  if (noAlt.length) add("img_alt", "图片替代文本", "warn", `${noAlt.length} 张图片缺少 alt 属性`, "medium", "index.html");
  if (/<script[^>]+src=["']https?:\/\//i.test(html)) add("external_scripts", "外部脚本", "warn", "页面加载了外部脚本，发布前请确认来源可信", "medium", "index.html");

  const failed = checks.filter((c) => c.status === "fail");
  const warned = checks.filter((c) => c.status === "warn");
  const score = Math.max(0, 100 - failed.length * 20 - warned.length * 5);
  const passed = failed.length === 0;
  const stories = (artifacts.prd || {}).stories || [];
  const ctx = { files, code: html + "\n" + allJs, cloudEnabled: !!(cloud && cloud.enabled), auth: !!(cloud && cloud.auth), responsive, interactive };
  const acceptance = [];
  for (const story of stories) {
    const sid = story.id || "US";
    const title = story.title || story.want || "验收项";
    let criteria = story.acceptance || [];
    if (!Array.isArray(criteria)) criteria = [String(criteria)];
    criteria.slice(0, 4).forEach((criterion, idx) => {
      const [status, evidence] = acceptanceStatus(String(criterion), ctx);
      acceptance.push({ story: sid, title, criterion: String(criterion), status, evidence });
    });
  }
  if (!stories.length) acceptance.push({ story: "US-1", title: "页面可运行与可交互", criterion: "页面可正常加载并响应主要交互", status: passed ? "pass" : "fail", evidence: passed ? "静态验证通过" : "存在未通过的验证项" });
  const passedChecks = checks.filter((c) => c.status === "pass").length;
  return { passed, score, checks, issues, acceptance, summary: `${passedChecks}/${checks.length} 项检查通过，得分 ${score}` };
}

const SECRET_PATTERNS = [
  [/sk-[A-Za-z0-9_-]{16,}/g, "疑似 OpenAI / 兼容接口 API Key"],
  [/AKIA[0-9A-Z]{16}/g, "疑似 AWS Access Key"],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "疑似私钥"],
  [/(?:api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*["'][A-Za-z0-9_\-]{16,}["']/gi, "疑似硬编码密钥"],
];

export function securityScan(files, artifacts = {}, cloud = null) {
  files = files || {};
  const issues = [];
  let checked = 0;
  const add = (severity, file, title, detail, fix = "") => {
    issues.push({ id: `sec_${issues.length + 1}`, severity, file, title, detail, fix });
  };
  for (const [path, content] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (path.toLowerCase() === "readme.md" || typeof content !== "string") continue;
    checked += 1;
    for (const [pattern, label] of SECRET_PATTERNS) {
      const matches = content.match(pattern);
      if (matches && matches.length) {
        add("high", path, `疑似敏感凭据泄露：${label}`, `文件中出现 ${matches.length} 处疑似密钥字符串，请立即移除并轮换密钥。`, "移除硬编码凭据，改用环境变量或 Atoms Cloud 密钥。");
      }
    }
    if (/\.(html|htm|js|mjs)$/.test(path)) {
      const code = STRIP_JS(content.replace(/\/\*[\s\S]*?\*\//g, " "));
      for (const [regex, message] of [[/\beval\s*\(/, "使用了 eval()"], [/\bnew\s+Function\s*\(/, "使用了 new Function()"], [/\bdocument\.write\s*\(/, "使用了 document.write()"]]) {
        if (regex.test(code)) add("high", path, `不安全代码：${message}`, "动态执行字符串会放大 XSS 风险，发布前应替换为安全实现。", `移除或替换 ${message} 的实现。`);
      }
      if (/\.(html|htm)$/.test(path)) {
        for (const m of content.matchAll(/<script\b[^>]*\bsrc\s*=\s*["'](http:\/\/[^"']+)/gi)) {
          add("high", path, "混合内容：通过 HTTP 加载脚本", `外部脚本 ${m[1]} 使用明文 HTTP，可能被中间人篡改。`, "改用 HTTPS 或本地打包脚本。");
        }
        if (/target\s*=\s*["']_blank["'](?![^>]*rel\s*=\s*["'][^"']*noopener)/i.test(content)) {
          add("medium", path, "新窗口链接缺少 noopener", 'target="_blank" 建议同时设置 rel="noopener noreferrer"，防止反向标签劫持。', '为外链补充 rel="noopener noreferrer"。');
        }
        if (/<form\b[^>]*\baction\s*=\s*["']http:\/\//i.test(content)) add("high", path, "表单提交到明文 HTTP", "表单 action 使用 HTTP，用户输入可能以明文传输。", "将表单提交地址改为 HTTPS。");
      }
    }
  }
  const html = files["index.html"] || "";
  if (html) {
    const page = parseHtml(html);
    const metaNames = new Set(page.metas.map((m) => String(m.name || "").toLowerCase()));
    if (!metaNames.has("viewport")) add("medium", "index.html", "缺少 viewport 元数据", "移动端将按桌面宽度缩放显示。", "在 <head> 中加入 viewport meta。");
    if (!metaNames.has("description")) add("low", "index.html", "缺少页面描述", "搜索引擎无法展示页面摘要。", "由 Sarah 补充 meta description。");
    add("low", "index.html", "未设置 Content-Security-Policy", "静态站点可通过 CSP 进一步降低脚本注入风险（演示项目默认未配置）。", "可在服务端响应头或 meta 中按需添加 CSP。");
  }
  if (cloud && cloud.enabled && Array.isArray(cloud.collections)) {
    for (const col of cloud.collections) {
      if (col.public_write) {
        add("medium", "cloud", `云集合 ${col.name} 允许匿名写入`, "任何访客都可以直接向这个集合写入记录，请确认这是预期行为。", "关闭 public_write 或启用 auth_required / owner_field。");
      }
      if (!col.auth_required && !col.public_read && !col.public_write && !col.owner_field) {
        add("medium", "cloud", `云集合 ${col.name} 对访客不可访问`, "集合既未开启登录保护，也未允许公开读写，访客无法使用。", "检查 auth_required / public_read / public_write 配置。");
      }
    }
  }
  const high = issues.filter((i) => i.severity === "high");
  const medium = issues.filter((i) => i.severity === "medium");
  return {
    passed: high.length === 0, issues, checked_files: checked,
    summary: high.length === 0 ? "Security checked · 未发现高风险问题" : `发现 ${high.length} 个高风险、${medium.length} 个中风险问题`,
  };
}

const SEO_START = "<!-- atoms-seo:start -->";
const SEO_END = "<!-- atoms-seo:end -->";

export function applySeoAssets(files, artifacts = {}, { title, brand } = {}) {
  artifacts = artifacts || {};
  const out = { ...files };
  const changed = [];
  const html0 = out["index.html"];
  if (!html0) return [out, changed, { files_added: [], files_modified: [], checks: [], keywords: [] }];
  // Strip a previous SEO block first so rebuilds stay idempotent and the
  // injected description is not mistaken for the page's own description.
  let html = html0.replace(new RegExp("\\n?" + SEO_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]*?" + SEO_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\n?", "g"), "");
  const page = parseHtml(html);
  let existingDesc = "";
  for (const meta of page.metas) {
    if (String(meta.name || "").toLowerCase() === "description" && meta.content) { existingDesc = meta.content.trim(); break; }
  }
  const prd = artifacts.prd || {};
  const metaDesc = String(existingDesc || prd.problem || prd.summary || `${brand}：${title}，由 Atoms AI 团队规划、构建与验证。`).replace(/\s+/g, " ").trim().slice(0, 155);
  const seoPlan = artifacts.seo || {};
  const research = artifacts.research || {};
  let rawKeywords = seoPlan.keywords || research.keywords || [];
  if (!Array.isArray(rawKeywords)) rawKeywords = [];
  let keywords = rawKeywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 8);
  if (!keywords.length) keywords = [brand, title, "官方网站", "产品体验"];
  const pageTitle = page.title.trim() || `${brand} — ${title}`;
  const isApp = (artifacts.task_brief || {}).app_type && ["Web 应用", "工具", "SaaS", "CRM"].includes((artifacts.task_brief || {}).app_type);
  const schemaType = isApp ? "SoftwareApplication" : "WebSite";
  const siteUrl = "https://atoms.local/";
  const ld = { "@context": "https://schema.org", "@type": schemaType, name: brand, description: metaDesc, url: siteUrl };
  if (isApp) { ld.applicationCategory = "BusinessApplication"; ld.operatingSystem = "Web"; }
  const ldJson = JSON.stringify(ld).replace(/<\//g, "<\\/");
  const attrDesc = escapeAttr(metaDesc);
  const attrTitle = escapeAttr(pageTitle);
  let block =
    `\n${SEO_START}\n` +
    `<meta property="og:type" content="website">\n` +
    `<meta property="og:title" content="${attrTitle}">\n` +
    `<meta property="og:description" content="${attrDesc}">\n` +
    `<meta name="twitter:card" content="summary_large_image">\n` +
    `<meta name="twitter:title" content="${attrTitle}">\n` +
    `<meta name="twitter:description" content="${attrDesc}">\n` +
    (existingDesc ? "" : `<meta name="description" content="${attrDesc}">\n`) +
    `<meta name="keywords" content="${escapeAttr(keywords.join(", "))}">\n` +
    `<link rel="canonical" href="${siteUrl}">\n` +
    `<script type="application/ld+json">${ldJson}</script>\n` +
    `${SEO_END}\n`;
  if (/<\/head\s*>/i.test(html)) html = html.replace(/<\/head\s*>/i, (m) => block + m);
  else if (/<body\b/i.test(html)) html = html.replace(/<body\b/i, (m) => block + m);
  else html = block + html;
  if (html !== files["index.html"]) { out["index.html"] = html; changed.push("index.html"); }
  const robots = "User-agent: *\nAllow: /\nSitemap: https://atoms.local/sitemap.xml\n";
  const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://atoms.local/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n';
  const added = [];
  for (const [name, content] of [["robots.txt", robots], ["sitemap.xml", sitemap]]) {
    if (out[name] !== content) {
      if (!(name in out)) added.push(name); else changed.push(name);
      out[name] = content;
    }
  }
  const checks = [
    { label: "标题标签", status: "pass", detail: pageTitle },
    { label: "Meta Description", status: existingDesc || metaDesc ? "pass" : "warn", detail: existingDesc ? "已保留现有页面描述" : "已根据 PRD 自动生成" },
    { label: "Open Graph / Twitter Card", status: "pass", detail: "已注入社交分享元数据" },
    { label: "结构化数据", status: "pass", detail: `JSON-LD ${schemaType}` },
    { label: "robots.txt & sitemap.xml", status: "pass", detail: "已生成并随项目一起发布" },
    { label: "规范链接 Canonical", status: "pass", detail: "指向本地发布占位域名（发布后可替换为真实域名）" },
  ];
  const seo = {
    title: pageTitle, description: metaDesc, keywords, schema_type: schemaType,
    files_added: [...new Set(added)].sort(), files_modified: [...new Set(changed.filter((c) => c !== "robots.txt" && c !== "sitemap.xml"))].sort(),
    checks, summary: `注入 ${checks.length} 类 SEO 元数据，新增 ${added.length} 个文件`,
  };
  return [out, [...new Set([...changed, ...added])].sort(), seo];
}

// ---------------------------------------------------------------------------
// Build README / demo engine helpers
// ---------------------------------------------------------------------------
export function buildReadme(title, artifacts, engineMode = "demo", cloud = null) {
  const prd = artifacts.prd || {};
  const arch = artifacts.architecture || {};
  const cloudEnabled = !!(cloud && cloud.enabled);
  const lines = [
    `# ${title}`, "",
    prd.problem || "由 Atoms Demo 生成的可直接运行的前端项目。", "",
    "## 功能范围", "",
    ...(prd.in_scope || []).slice(0, 10).map((item) => `- ${item}`), "",
    "## 技术栈", "",
    ...(arch.stack || []).map((item) => `- ${item}`), "",
    "## 文件说明", "",
    "- `index.html`：页面入口与 SEO 元数据",
    "- `styles.css`：响应式样式与主题变量",
    cloudEnabled ? "- `app.js`：交互逻辑与 Atoms Cloud 接入（window.Atoms SDK）" : "- `app.js`：交互逻辑与本地持久化", "",
  ];
  if (cloudEnabled) {
    lines.push(
      "## Atoms Cloud 运行时", "",
      "这个项目启用了项目级 Atoms Cloud 后端（数据保存在平台 Turso 的 atoms_cloud_* 表中，按项目隔离）：",
      `- 身份验证：${cloud.auth ? "开启（注册 / 登录 / 会话 / 退出 / API Key）" : "关闭"}`,
      ...((cloud.collections || []).map((col) => `- 数据集合：${col.label || col.name}（${col.name}），字段：${(col.fields || []).map((f) => f.name).join("、")}`)),
      "- 预览与发布站点由平台自动注入 window.Atoms SDK 与运行时地址；同一项目的预览与线上共享数据，恢复代码版本不会回滚数据。",
      "- 部署到 Vercel 时会附带 Python 云端函数（api/atoms.py）：需要配置 TURSO_DATABASE_URL 与 TURSO_AUTH_TOKEN 环境变量指向外部 Turso 数据库；也可用项目部署面板把平台托管的数据同步到外部 Turso。",
      "- 导出的 ZIP 脱离平台后不包含运行时，需要自行提供等价后端（或使用 Vercel 部署包）才能使用登录与数据接口。", "",
    );
  }
  lines.push(
    "## 运行方式", "",
    cloudEnabled
      ? "在 Atoms Demo 平台的预览或发布地址中运行（平台会自动注入运行时 SDK）；纯页面文件也可直接用浏览器打开查看界面。"
      : "直接用浏览器打开 `index.html` 即可，无需安装依赖或执行构建命令。", "",
    "---", "",
    engineMode === "demo" ? "由 Atoms Demo 演示引擎生成（离线模板与确定性流水线）。" : "由 Atoms Demo 真实 LLM 多智能体流水线生成。", "",
  );
  return lines.join("\n");
}

const REFINE_BRAND_RES = [
  /(?:品牌名?|网站名?|店名|名称|名字|游戏名|看板名|标题)\s*(?:改为|改成|换成|替换为|设为|设置成|设为|变为|叫)\s*[「“"'《『]?([^」”"'》』，,。；;\s]{1,24})/,
  /(?:改名为|重命名为|更名为)\s*[「“"'《『]?([^」”"'》』，,。；;\s]{1,24})/,
];

function extractRefineBrand(prompt) {
  const text = prompt || "";
  for (const pattern of REFINE_BRAND_RES) {
    const m = pattern.exec(text);
    if (m) {
      let brand = m[1].trim().replace(/^[「」“”"'《》『』]+|[「」“”"'《》『』]+$/g, "").trim();
      brand = brand.replace(/(?:并|且|然后)$/, "").trim();
      if (brand && !["这个", "那个", "它", "什么"].includes(brand)) return brand.slice(0, 24);
    }
  }
  return null;
}

export function deriveName(spec) {
  const slug = spec.slug;
  const meta = TEMPLATE_BY_SLUG[slug] || TEMPLATE_BY_SLUG.nova;
  const brand = spec.brand || meta.brand;
  if (slug === "nova") {
    const pack = spec.pack || "brand";
    if (pack === "brand" && brand === meta.brand) return meta.name;
    const label = DATA.packNames[pack] || "品牌官网";
    return `${brand} · ${label}`.slice(0, 30);
  }
  if (brand === meta.brand) return meta.name;
  return `${brand} · ${DATA.demoKindLabels[slug] || meta.category}`.slice(0, 30);
}

export function runDemoRefine(prompt, engine, existingFiles, currentTitle = "") {
  const spec = { ...(engine || {}) };
  let slug = spec.slug;
  if (!TEMPLATE_BY_SLUG[slug]) slug = "nova";
  const meta = TEMPLATE_BY_SLUG[slug];
  const oldBrand = String(spec.brand || meta.brand);
  const oldAccent = normalizeAccent(String(spec.accent || meta.accent));
  let newBrand = extractRefineBrand(prompt);
  const requestedAccent = findAccent(prompt);
  const newFiles = {};
  const notes = [];
  const brandChanged = !!(newBrand && newBrand !== oldBrand);
  const accentChanged = !!(requestedAccent && requestedAccent.toUpperCase() !== oldAccent.toUpperCase());
  if (brandChanged) {
    const candidates = [oldBrand, escapeHtml(oldBrand)];
    const replacements = [newBrand, escapeHtml(newBrand)];
    let seen = false;
    for (const [path, content] of Object.entries(existingFiles || {})) {
      if (path.toLowerCase() === "readme.md") continue;
      let updated = content;
      for (let i = 0; i < candidates.length; i += 1) {
        if (candidates[i]) updated = updated.split(candidates[i]).join(replacements[i]);
      }
      if (updated !== content) { newFiles[path] = updated; seen = true; }
    }
    if (seen) notes.push(`品牌名已从「${oldBrand}」更新为「${newBrand}」，页面中的相关文案已同步替换`);
    else notes.push(`品牌名已更新为「${newBrand}」`);
  } else {
    newBrand = oldBrand;
  }
  let finalAccent = requestedAccent || oldAccent;
  if (accentChanged && existingFiles && existingFiles["styles.css"] != null) {
    const updatedCss = applyThemeCss(existingFiles["styles.css"], finalAccent);
    if (updatedCss !== existingFiles["styles.css"]) {
      newFiles["styles.css"] = updatedCss;
      const colorName = DATA.accentNames[finalAccent.toUpperCase()] || finalAccent.toUpperCase();
      notes.push(`主题色已切换为${colorName}（${finalAccent.toUpperCase()}），按钮、标签与高亮区域已同步更新`);
    }
  }
  if (requestedAccent == null) finalAccent = oldAccent;
  const newEngine = {
    ...spec, type: spec.type || "template", slug,
    pack: slug === "nova" ? spec.pack : null, brand: newBrand, accent: finalAccent,
  };
  if (!Object.keys(newFiles).length) {
    return {
      name: null, mode: "demo", engine: newEngine, files: {}, delete: [], summary: "未改动文件",
      reply: "本次没有改动任何文件。内置演示引擎目前支持两类离线修改：\n\n• **更换品牌名**：例如「把品牌名改为『山雾咖啡』」\n• **更换主题色**：例如「主色换成森林绿 / 日落橙 / 莓果粉 / 极光青」\n\n更自由的结构、功能与文案修改，请在「LLM 配置」中接入真实模型后再试。",
    };
  }
  let newTitle = null;
  if (brandChanged) {
    if (currentTitle && currentTitle.includes(oldBrand)) newTitle = currentTitle.split(oldBrand).join(newBrand).slice(0, 60);
    else if (!currentTitle || currentTitle === meta.name || currentTitle === "未命名项目") newTitle = deriveName({ slug, pack: spec.pack, brand: newBrand });
  }
  return {
    name: newTitle, reply: `演示引擎已完成修改：${notes.join("；")}。\n\n预览已刷新，改动已保存为新版本。`,
    summary: notes.join("；").slice(0, 80), files: newFiles, delete: [], engine: newEngine, mode: "demo",
  };
}

// ---------------------------------------------------------------------------
// Demo multi-agent pipeline
// ---------------------------------------------------------------------------
// Dynamic when an LLM settings object is passed (same formula as
// app/generator.py prompt_char_limit); the fixed 40000 keeps the demo path and
// older tests unchanged.
export function promptCharLimit(settings = null) {
  if (settings && typeof settings === "object") {
    const raw = settings.max_input_tokens === undefined ? 128000 : settings.max_input_tokens;
    let tokens;
    if (typeof raw === "number") tokens = Number.isFinite(raw) ? Math.trunc(raw) : NaN;
    else if (typeof raw === "string" && raw.trim() !== "") {
      const num = Number(raw);
      tokens = Number.isFinite(num) ? Math.trunc(num) : NaN;
    } else tokens = NaN;
    if (!Number.isFinite(tokens)) tokens = 128000;
    tokens = Math.max(4096, Math.min(1000000, tokens));
    return Math.max(8000, Math.min(160000, Math.trunc(tokens * 0.5)));
  }
  return 40000;
}

export function deriveInitialTitle(prompt) {
  let clean = String(prompt || "").replace(/\s+/g, " ").trim().replace(/^[，。,.!！?？\s]+|[，。,.!！?？\s]+$/g, "");
  if (!clean) return "新项目";
  return clean.slice(0, 22) + (clean.length > 22 ? "…" : "");
}

export function promptLimitError(limit) {
  return `需求描述太长了，请精简到 ${limit.toLocaleString("en-US")} 字以内`;
}

export function isApprovalPrompt(prompt) {
  const clean = String(prompt || "").replace(/[\s。.!！,，]/g, "");
  if (clean.startsWith("批准")) return true;
  return ["批准计划并开始构建", "批准并开始构建", "开始构建", "开始构建吧", "批准", "同意", "同意并开始构建"]
    .map((p) => p.replace(/[\s。.!！,，]/g, "")).includes(clean);
}

export function demoAskAnswer(prompt, files, artifacts, cloud = null) {
  const q = String(prompt || "").toLowerCase();
  const arts = artifacts || {};
  if (!Object.keys(arts).length && !Object.keys(files || {}).length) {
    return "当前项目还没有生成任何内容。请切换到「构建」模式描述你想做的产品，团队会先给出计划与实现；也可以先用「仅规划」模式查看任务简报、PRD 与架构。";
  }
  const tb = arts.task_brief || {};
  const arch = arts.architecture || {};
  const qa = arts.qa || {};
  const parts = [];
  if (["技术栈", "技术", "架构", "怎么实现", "如何实现", "stack"].some((k) => q.includes(k))) {
    parts.push(`这个项目由 Bob 设计、Alex 实现，当前技术栈是：${(arch.stack || ["HTML5/CSS3/原生 JavaScript"]).join("、")}。`);
    parts.push("架构摘要：" + clip(arch.summary, 180, "零构建原生前端架构"));
    if (arch.decisions && arch.decisions[0]) {
      const d = arch.decisions[0];
      parts.push(`关键决策：${d.decision || ""}（原因：${d.reason || ""}；代价：${d.tradeoff || ""}）。`);
    }
  } else if (["发布", "上线", "publish", "部署"].some((k) => q.includes(k))) {
    parts.push("点击工作台右上角的「发布」按钮即可把当前版本发布为独立的线上快照（地址形如 /builder/p/<站点名>/）。发布前会运行安全扫描；如果之后继续修改了代码，需要再次点击发布面板里的「更新线上站点」才会同步，预览与线上是分开的。");
  } else if (["云", "数据库", "登录", "注册", "auth", "cloud", "sqlite", "后端"].some((k) => q.includes(k))) {
    if (cloud && cloud.enabled) {
      const cols = (cloud.collections || []).map((c) => `${c.label || c.name}(${c.name})`).join("、");
      parts.push(`已启用项目级 Atoms Cloud 后端：${cloud.auth ? "邮箱注册 / 登录与会话" : "无认证"}，数据集合：${cols || "无"}。数据保存在平台 Turso 数据库的 atoms_cloud_* 表中，按项目隔离，并由运行时校验字段与归属权限；预览与线上共享同一项目的数据，恢复代码版本不会回滚数据。`);
    } else {
      parts.push("当前项目是纯前端应用，没有启用 Atoms Cloud 后端，数据保存在浏览器 localStorage。如果你需要真实登录、服务端数据库和多用户数据隔离，可以在工作台使用 Atlas CRM 模板（演示引擎仅该模板内置云后端），或从本地迁移带云 Schema 的项目。");
    }
  } else if (["测试", "验证", "qa", "质量", "检查", "验收"].some((k) => q.includes(k))) {
    if (Object.keys(qa).length) {
      parts.push(`David 的 QA 结果：${qa.passed ? "通过" : "仍有待处理项"}，得分 ${qa.score || 0}，共 ${(qa.checks || []).length} 项确定性检查，AI 审查与自动修复共 ${qa.rounds || 0} 轮。`);
      if (qa.summary) parts.push("摘要：" + clip(qa.summary, 220));
    } else {
      parts.push("当前计划阶段还没有执行 QA；批准构建后 David 会运行确定性检查并对照 PRD 验收标准。");
    }
  } else if (["文件", "代码", "源码", "file"].some((k) => q.includes(k))) {
    const names = Object.keys(files || {}).filter((p) => p.toLowerCase() !== "readme.md");
    parts.push("当前项目包含这些文件：" + (names.length ? names.join("、") : "还没有代码文件") + "。可以在右侧「代码」标签逐个查看、复制或下载；" + (Object.prototype.hasOwnProperty.call(files || {}, "robots.txt") ? "其中 robots.txt 与 sitemap.xml 由 Sarah 的 SEO 步骤自动生成。" : ""));
  } else if (["计划", "prd", "架构", "范围", "做了什么", "进度"].some((k) => q.includes(k))) {
    const stories = (arts.prd || {}).stories || [];
    const workflow = arts.workflow || {};
    parts.push(`团队任务：${tb.summary || "—"}`);
    parts.push(`PRD 包含 ${stories.length} 条用户故事、${stories.reduce((sum, s) => sum + ((s.acceptance || []).length), 0)} 条验收标准；架构：${(arch.stack || []).slice(0, 3).join("、")}。完整内容在「团队」标签中。`);
  } else {
    parts.push(`这个项目是「${tb.brand || ""} ${tb.title || ""}」：${clip(tb.summary, 160)}`);
    if (Object.keys(qa).length) parts.push(`当前 QA 得分 ${qa.score || 0}（${qa.passed ? "通过" : "有待处理项"}）。`);
    parts.push("你可以继续在「构建」模式下提出具体修改；如果是关于技术栈、发布、QA 或文件的问题，也可以直接问我。");
  }
  return parts.join("\n\n");
}

export function agentEvent(emit, stepId, agent, status, title, summary = "", tools = null) {
  const meta = AGENTS[agent] || { role: "AI 团队成员" };
  const payload = { step_id: stepId, agent, role: meta.role, status, title };
  if (summary) payload.summary = summary;
  if (tools && tools.length) payload.tools = tools.slice(0, 8).map((t) => String(t).slice(0, 180));
  if (emit) emit("agent", payload);
}

export function teamResult({ name, reply, summary, files, delete: del, artifacts, cloud, workflow, engine, mode, cancelled, agents, verification, stage, planReady, noVersion, warnings, runId, startTime }) {
  const extra = {
    agents: agents || [], stage, plan_ready: !!planReady, no_version: !!noVersion,
    version_label: noVersion ? null : (summary || "更新项目"), engine_mode: mode,
  };
  if (verification) extra.verification = verification;
  if (warnings && warnings.length) extra.warnings = warnings.slice(0, 5).map((w) => String(w).slice(0, 220));
  return {
    name: name || null, reply: reply || "已完成。", summary: summary || "更新项目",
    files: files || {}, delete: del || [], artifacts: artifacts || {}, cloud: cloud ?? null,
    workflow: workflow || { stage: "idle", plan_approved: false, last_mode: null },
    engine: engine ?? null, mode, cancelled: !!cancelled, plan_ready: !!planReady, stage, no_version: !!noVersion,
    extra_message: extra, run_id: runId, duration_ms: Math.round((Date.now() - startTime)),
  };
}

export function cancelledResult({ state, prevArtifacts, prevWorkflow, prevCloud, existingEngine, engineMode, runId, startTime, agents, prompt, message = "" }) {
  const artifacts = state && state.artifacts && Object.keys(state.artifacts).length ? JSON.parse(JSON.stringify(state.artifacts)) : JSON.parse(JSON.stringify(prevArtifacts || {}));
  const planDone = !!(state && state.planDone && artifacts.prd && artifacts.architecture && state.phase !== "ask");
  let workflow;
  let reply;
  let summary;
  let stage;
  let planReady;
  if (planDone) {
    workflow = { stage: "planned", plan_approved: false, last_mode: "build", cancelled: true, original_prompt: (artifacts.task_brief || {}).original_prompt || prompt };
    artifacts.last_run = { run_id: runId, mode: "build", engine: engineMode, status: "cancelled", duration_ms: Date.now() - startTime, agents, finished_at: nowIso() };
    reply = "已停止生成。团队已经完成计划（任务简报、研究假设、PRD 与架构）并保存为待确认状态；点击「批准计划并开始构建」或继续发送消息即可从当前计划继续。";
    summary = "已停止：已保留团队计划"; stage = "planned"; planReady = true;
  } else {
    workflow = JSON.parse(JSON.stringify(prevWorkflow || { stage: "idle", plan_approved: false, last_mode: null }));
    reply = message || "已停止生成。当前项目内容保持不变。";
    summary = "已停止"; stage = workflow.stage || "idle"; planReady = false;
  }
  const cloud = state && state.cloud !== undefined && state.cloud !== null ? state.cloud : (prevCloud ?? null);
  return teamResult({
    name: null, reply, summary, files: {}, delete: [], artifacts, cloud, workflow,
    engine: existingEngine ?? null, mode: engineMode, cancelled: true, agents, verification: null,
    stage, planReady, noVersion: true, warnings: ["用户停止了本次生成"], runId, startTime,
  });
}

const DEMO_TEAM_STEPS = [
  { step: "mike-plan", agent: "Mike" },
  { step: "iris-research", agent: "Iris" },
  { step: "emma-prd", agent: "Emma" },
  { step: "bob-arch", agent: "Bob" },
];

export async function runDemoPipeline({
  prompt, mode = "build", approvePlan = false, existingFiles = {},
  existingArtifacts = {}, existingWorkflow = {}, existingEngine = null, cloud = null,
  currentTitle = "", emit = null, runId = "", isCancelled = () => false, delayMs = 160,
} = {}) {
  const startTime = Date.now();
  mode = ["build", "plan", "ask"].includes(mode) ? mode : "build";
  prompt = String(prompt || "").trim();
  const engineMode = "demo";
  const checkCancel = () => { if (isCancelled()) { const err = new Error("cancelled"); err.code = "cancelled"; throw err; } };
  // Demo pacing: keep the agent timeline readable while staying well inside
  // short HTTP gateway / cloud-function timeouts (Turso round-trips add latency).
  const pace = ms => Math.round(ms * 0.45);
  const wait = async (ms = delayMs) => { const delay = pace(ms); if (delay > 0) await sleep(delay); checkCancel(); };
  const prevArtifacts = JSON.parse(JSON.stringify(existingArtifacts || {}));
  const prevWorkflow = JSON.parse(JSON.stringify(existingWorkflow || { stage: "idle", plan_approved: false, last_mode: null }));
  const prevCloud = cloud ?? null;
  const hasCode = Object.keys(existingFiles || {}).length > 0;
  const agentsUsed = [];
  const warnings = [];
  const record = (agent, summary) => {
    const entry = { name: agent, role: (AGENTS[agent] || {}).role || "AI 团队成员", summary: String(summary || "").slice(0, 150) };
    const index = agentsUsed.findIndex((a) => a.name === agent);
    if (index >= 0) agentsUsed[index] = entry; else agentsUsed.push(entry);
  };

  // ---------------------------------------------------------------- ask
  if (mode === "ask") {
    const agents = [{ name: "Mike", role: AGENTS.Mike.role, summary: "结合项目工件回答问题" }];
    const state = { artifacts: JSON.parse(JSON.stringify(prevArtifacts)), cloud: prevCloud, planDone: false, phase: "ask" };
    try {
      agentEvent(emit, "mike-ask", "Mike", "working", "理解问题并检索项目上下文", "", ["读取团队工件", "检查文件与云配置"]);
      await wait(180);
      const reply = demoAskAnswer(prompt, existingFiles, state.artifacts, state.cloud);
      agentEvent(emit, "mike-ask", "Mike", "done", "已回答", reply.slice(0, 110), ["引用团队工件与文件"]);
      return teamResult({
        name: null, reply, summary: "问答", files: {}, delete: [], artifacts: state.artifacts, cloud: prevCloud,
        workflow: prevWorkflow, engine: existingEngine, mode: engineMode, cancelled: false, agents,
        verification: null, stage: "ask", planReady: false, noVersion: true, warnings: [], runId, startTime,
      });
    } catch (err) {
      if (err && err.code === "cancelled") {
        return cancelledResult({ state, prevArtifacts, prevWorkflow, prevCloud, existingEngine, engineMode, runId, startTime, agents, prompt, message: "已停止回答，当前项目内容保持不变。" });
      }
      throw err;
    }
  }

  // -------------------------------------------------------------- plan/build
  const state = { artifacts: JSON.parse(JSON.stringify(prevArtifacts)), cloud: prevCloud, workflow: JSON.parse(JSON.stringify(prevWorkflow)), planDone: false, phase: "planning" };
  try {
    const reusePlan = !!(prevArtifacts.prd && prevArtifacts.architecture && prevWorkflow.stage === "planned");
    let spec = null;
    let effectivePrompt = prompt;
    let artifacts = state.artifacts;
    if (reusePlan) {
      agentEvent(emit, "mike-plan", "Mike", "working", "确认已批准计划并同步最新要求", "", ["读取已批准计划"]);
      await wait(140);
      state.artifacts = mergePromptIntoPlan(prevArtifacts, prompt);
      const storedPrompt = (prevArtifacts.task_brief || {}).original_prompt || prompt;
      const approval = isApprovalPrompt(prompt);
      effectivePrompt = approval ? storedPrompt : prompt;
      agentEvent(emit, "mike-plan", "Mike", "done", "复用已批准计划", `按已批准的 PRD 与架构开始构建；范围：${clip(effectivePrompt, 90)}`, []);
      record("Mike", "复用已批准计划并同步要求");
      if (hasCode && existingEngine && TEMPLATE_BY_SLUG[existingEngine.slug]) {
        const meta = TEMPLATE_BY_SLUG[existingEngine.slug];
        spec = { slug: existingEngine.slug, pack: existingEngine.pack, brand: existingEngine.brand || meta.brand, accent: existingEngine.accent || meta.accent };
      }
    } else {
      agentEvent(emit, "mike-plan", "Mike", "working", "拆解需求，制定任务简报", "", ["解析用户目标与约束", "确定需要的专家与质量门槛"]);
      await wait(200);
      if (hasCode && existingEngine && TEMPLATE_BY_SLUG[existingEngine.slug]) {
        const meta = TEMPLATE_BY_SLUG[existingEngine.slug];
        spec = { slug: existingEngine.slug, pack: existingEngine.pack, brand: existingEngine.brand || meta.brand, accent: existingEngine.accent || meta.accent };
      } else {
        spec = pickDemoSpec(prompt);
      }
      const planCloud = prevCloud || (spec.slug === "atlas-crm" ? crmSchema(spec.brand || TEMPLATE_BY_SLUG["atlas-crm"].brand || "Atlas CRM") : null);
      const planArtifacts = buildDemoPlan(prompt, spec, planCloud, mode);
      agentEvent(emit, "mike-plan", "Mike", "done", "任务简报已生成", clip(planArtifacts.task_brief.summary, 100), ["匹配交付模板与专家", "确定质量门槛"]);
      record("Mike", "拆解需求：" + planArtifacts.task_brief.summary);
      agentEvent(emit, "iris-research", "Iris", "working", "整理目标人群、替代方案与关键词");
      await wait(180);
      agentEvent(emit, "iris-research", "Iris", "done", "研究假设已产出", clip(planArtifacts.research.summary, 110), ["基于提示词与模板库（未联网）", "提炼 SEO 关键词"]);
      record("Iris", planArtifacts.research.summary);
      agentEvent(emit, "emma-prd", "Emma", "working", "编写 PRD 与验收标准");
      await wait(180);
      const stories = planArtifacts.prd.stories;
      const acceptanceCount = stories.reduce((sum, s) => sum + (s.acceptance || []).length, 0);
      agentEvent(emit, "emma-prd", "Emma", "done", `PRD 已就绪（${stories.length} 条用户故事）`, `范围：${planArtifacts.prd.in_scope.slice(0, 3).join("、")}`, [`验收标准 ${acceptanceCount} 条`, "明确范围外事项"]);
      record("Emma", `PRD：${stories.length} 条用户故事`);
      agentEvent(emit, "bob-arch", "Bob", "working", "设计技术栈与数据模型");
      await wait(180);
      const planCloudLabel = planCloud && planCloud.enabled ? "Atoms Cloud" : "localStorage";
      agentEvent(emit, "bob-arch", "Bob", "done", "架构方案已确定", `${planArtifacts.architecture.stack.slice(0, 3).join(" / ")} · ${planCloudLabel}`, ["选择技术栈并记录权衡", "设计数据模型与 API 边界"]);
      record("Bob", `架构：${planArtifacts.architecture.stack.slice(0, 3).join(" / ")}；${planCloudLabel}`);
      state.artifacts = { ...JSON.parse(JSON.stringify(prevArtifacts)), ...planArtifacts };
      state.cloud = planCloud;
      state.workflow = { stage: "planned", plan_approved: false, last_mode: mode === "plan" ? "plan" : "build", planned_at: nowIso(), original_prompt: state.artifacts.task_brief.original_prompt || prompt };
    }
    artifacts = state.artifacts;
    state.planDone = true;
    state.artifacts.workflow = state.workflow;

    if (mode === "plan") {
      agentEvent(emit, "mike-plan-ready", "Mike", "done", "计划已就绪，等待你的批准", "任务简报、研究假设、PRD 与架构已保存；批准后 Alex 才会开始写代码。");
      record("Mike", "计划已就绪，等待用户批准");
      state.workflow = { stage: "planned", plan_approved: false, last_mode: "plan", planned_at: nowIso(), original_prompt: artifacts.task_brief.original_prompt || prompt };
      artifacts.workflow = state.workflow;
      artifacts.last_run = { run_id: runId, mode: "plan", engine: engineMode, status: "completed", duration_ms: Date.now() - startTime, agents: agentsUsed, warnings, finished_at: nowIso() };
      const stories = artifacts.prd.stories || [];
      const storyCount = stories.length;
      const criteriaCount = stories.reduce((sum, s) => sum + (s.acceptance || []).length, 0);
      const reply =
        "团队计划已经完成并保存：\n\n" +
        `• **任务简报**：${clip(artifacts.task_brief.summary, 120)}\n` +
        `• **PRD**：${storyCount} 条用户故事，${criteriaCount} 条验收标准\n` +
        `• **架构**：${(artifacts.architecture.stack || []).slice(0, 3).join(" / ")}\n` +
        `• **数据持久化**：${state.cloud && state.cloud.enabled ? "Atoms Cloud 服务端数据库（登录 / 集合 CRUD / 账号隔离）" : "localStorage（未启用云后端）"}\n` +
        "\n请打开右侧「团队」标签查看完整计划。确认无误后点击「批准计划并开始构建」，Alex 才会开始实现；也可以在下方追加修改意见。";
      return teamResult({
        name: null, reply, summary: "团队计划已就绪", files: {}, delete: [], artifacts, cloud: state.cloud,
        workflow: state.workflow, engine: existingEngine, mode: engineMode, cancelled: false, agents: agentsUsed,
        verification: null, stage: "planned", planReady: true, noVersion: true, warnings, runId, startTime,
      });
    }

    // -------------------------------------------------------------- Alex build
    state.phase = "build";
    agentEvent(emit, "alex-build", "Alex", "working", "读取 PRD 与架构，编写完整代码", "", ["读取团队计划", "实现页面 / 样式 / 交互"]);
    await wait(220);
    if (!spec) {
      if (hasCode && existingEngine && TEMPLATE_BY_SLUG[existingEngine.slug]) {
        const meta = TEMPLATE_BY_SLUG[existingEngine.slug];
        spec = { slug: existingEngine.slug, pack: existingEngine.pack, brand: existingEngine.brand || meta.brand, accent: existingEngine.accent || meta.accent };
      } else {
        spec = pickDemoSpec(effectivePrompt);
      }
    }
    if (!state.cloud && spec.slug === "atlas-crm") state.cloud = crmSchema(spec.brand || "Atlas CRM");
    const cloudSchema = state.cloud;
    let engineOut;
    let engineRes;
    if (!hasCode) {
      let filesNew;
      let engineSpec;
      [filesNew, engineSpec] = templateFiles(spec.slug, { pack: spec.pack, brand: spec.brand, accent: spec.accent });
      engineSpec = { ...engineSpec, type: "demo" };
      if (spec.slug === "atlas-crm") engineSpec.brand = spec.brand || "Atlas CRM";
      const demoName = deriveName(spec);
      let baseReply = DATA.demoReplies[spec.slug] || "已生成项目。";
      if (spec.slug === "atlas-crm") {
        baseReply = `已生成「${spec.brand || "Atlas CRM"}」客户管理 CRM：包含邮箱注册 / 登录、客户线索增删改查、销售阶段推进与账号数据隔离。登录与客户数据由项目级 Atoms Cloud 运行时真实持久化（数据保存在平台 Turso 数据库的 atoms_cloud_* 表中，按项目隔离）；第一位注册用户会成为该项目的团队管理员（owner）。`;
      }
      baseReply = baseReply.replace("{brand}", spec.brand || "");
      engineRes = { name: demoName, reply: baseReply + "\n\n团队已完成任务规划、PRD、架构、实现、QA 验证、SEO 资产与增长方案；详情见「团队」标签。演示引擎不需要 API Key。", summary: `生成${demoName}`, files: filesNew, delete: [] };
      engineOut = engineSpec;
    } else {
      let demoEngine = existingEngine && typeof existingEngine === "object" ? { ...existingEngine } : { type: "template", slug: "nova" };
      if (!TEMPLATE_BY_SLUG[demoEngine.slug] && TEMPLATE_BY_SLUG[spec.slug]) {
        demoEngine = { type: "template", slug: spec.slug, pack: spec.pack, brand: spec.brand, accent: spec.accent };
      }
      const ref = runDemoRefine(effectivePrompt, demoEngine, existingFiles, currentTitle);
      engineRes = { name: ref.name, reply: ref.reply || "演示引擎已处理完成。", summary: ref.summary || "更新项目", files: ref.files || {}, delete: ref.delete || [] };
      engineOut = ref.engine || demoEngine;
    }
    const changedNow = { ...(engineRes.files || {}) };
    const deleteNow = [...(engineRes.delete || [])];
    if (engineMode === "demo" && engineOut && engineOut.brand) {
      const oldBrand = (artifacts.task_brief || {}).brand;
      const newBrand = engineOut.brand;
      if (oldBrand && newBrand && oldBrand !== newBrand) {
        artifacts = replaceTextDeep(artifacts, oldBrand, newBrand);
        state.artifacts = artifacts;
      }
    }
    let fullFiles = { ...(existingFiles || {}), ...changedNow };
    for (const p of deleteNow) delete fullFiles[p];

    if (hasCode && !Object.keys(changedNow).length && !deleteNow.length) {
      agentEvent(emit, "alex-build", "Alex", "done", "本次没有需要修改的代码", clip(engineRes.summary, 110));
      record("Alex", "本次没有需要修改的代码");
      agentEvent(emit, "mike-final", "Mike", "done", "已回复，无需改动代码", "保留现有文件与版本；本次请求已记录到对话与团队工件。");
      record("Mike", "已回复，无需改动代码");
      const keepArtifacts = JSON.parse(JSON.stringify(prevArtifacts));
      keepArtifacts.last_run = { run_id: runId, mode: "build", engine: engineMode, status: "no_changes", duration_ms: Date.now() - startTime, agents: agentsUsed, warnings, finished_at: nowIso() };
      const workflow = prevWorkflow.stage === "built" ? JSON.parse(JSON.stringify(prevWorkflow)) : { stage: "built", plan_approved: true, last_mode: "build", built_at: nowIso() };
      return teamResult({
        name: null, reply: engineRes.reply || "本次没有修改代码。", summary: engineRes.summary || "未改动文件",
        files: {}, delete: [], artifacts: keepArtifacts, cloud: cloudSchema, workflow, engine: null, mode: engineMode,
        cancelled: false, agents: agentsUsed, verification: null, stage: "built", planReady: false, noVersion: true, warnings, runId, startTime,
      });
    }

    agentEvent(emit, "alex-build", "Alex", "done", `已写入 ${Object.keys(changedNow).length} 个文件`, clip(engineRes.summary, 110), Object.entries(changedNow).slice(0, 4).map(([p, c]) => `${p}（${c.length.toLocaleString("en-US")} 字符）`));
    record("Alex", `实现 ${Object.keys(changedNow).length} 个文件：${clip(engineRes.summary, 100)}`);
    if (!hasCode) fullFiles["README.md"] = buildReadme(engineRes.name || artifacts.task_brief.title, artifacts, engineMode, cloudSchema);
    artifacts.workflow = state.workflow;
    fillFileStructureArtifacts(artifacts, fullFiles);

    // -------------------------------------------------------------- David QA
    state.phase = "qa";
    await wait(180);
    agentEvent(emit, "david-verify-1", "David", "working", "运行确定性验证并映射 PRD 验收标准", "", ["资源 / 锚点 / 响应式检查", "JS 结构检查", "验收标准映射"]);
    await wait(220);
    let verification = verifyProject(fullFiles, artifacts, cloudSchema);
    let qa = { ...verification, rounds: 0, warnings };
    agentEvent(emit, "david-verify-1", "David", "done", "确定性验证：" + verification.summary, "", verification.checks.slice(0, 6).map((c) => `${c.label}：${c.status}`));
    record("David", "验证：" + verification.summary);
    artifacts.qa = qa;

    // -------------------------------------------------------------- Sarah SEO
    state.phase = "seo";
    await wait(160);
    agentEvent(emit, "sarah-seo", "Sarah", "working", "注入 SEO 元数据并生成 robots.txt / sitemap.xml", "", ["补充 Open Graph / Twitter Card", "注入 JSON-LD 结构化数据", "生成 robots.txt 与 sitemap.xml"]);
    await wait(200);
    const brandName = artifacts.task_brief.brand || engineRes.name || artifacts.task_brief.title;
    const titleHint = engineRes.name || artifacts.task_brief.title;
    const seoBefore = artifacts.seo || {};
    let seoChanged;
    let seoResult;
    [fullFiles, seoChanged, seoResult] = applySeoAssets(fullFiles, artifacts, { title: titleHint, brand: brandName });
    artifacts.seo = { ...seoBefore, ...seoResult };
    agentEvent(emit, "sarah-seo", "Sarah", "done", "SEO 资产已就绪", clip(seoResult.summary, 110), [`关键词：${(seoResult.keywords || []).slice(0, 4).join("、")}`, `新增文件：${(seoResult.files_added || []).join("、") || "无"}`]);
    record("Sarah", seoResult.summary || "SEO 资产已生成");

    // -------------------------------------------------------------- Adrian growth
    state.phase = "growth";
    await wait(160);
    agentEvent(emit, "adrian-growth", "Adrian", "working", "制定定位、渠道组合、广告文案与 UTM 方案", "", ["定位与 ICP", "渠道与 3 条广告文案", "UTM 链接与转化事件"]);
    await wait(200);
    const growth = buildGrowthPlan(artifacts, { title: titleHint, brand: brandName });
    artifacts.growth = growth;
    agentEvent(emit, "adrian-growth", "Adrian", "done", "增长方案已生成", growth.summary, ["渠道组合与广告文案", "UTM 链接与转化事件", "发布检查清单"]);
    record("Adrian", growth.summary);

    // -------------------------------------------------------------- Mike finalize
    let finalChanged;
    let finalDeleted;
    if (hasCode) {
      finalChanged = {};
      for (const [p, c] of Object.entries(fullFiles)) if (existingFiles[p] !== c) finalChanged[p] = c;
      finalDeleted = Object.keys(existingFiles).filter((p) => !(p in fullFiles));
    } else {
      finalChanged = { ...fullFiles };
      finalDeleted = [];
    }
    const summaryText = clip(engineRes.summary || `生成 ${titleHint}`, 80, "更新项目");
    artifacts.last_run = { run_id: runId, mode: "build", engine: engineMode, status: "completed", duration_ms: Date.now() - startTime, agents: agentsUsed, warnings, finished_at: nowIso() };
    state.workflow = { stage: "built", plan_approved: true, last_mode: "build", built_at: nowIso(), original_prompt: artifacts.task_brief.original_prompt || prompt };
    artifacts.workflow = state.workflow;
    const verificationPayload = {
      passed: qa.passed, score: qa.score, summary: qa.summary || "", rounds: 0,
      checks_total: verification.checks.length,
      checks_passed: verification.checks.filter((c) => c.status === "pass").length,
      issues_open: (qa.issues || []).filter((i) => ["high", "medium"].includes(i.severity)).length,
    };
    agentEvent(emit, "mike-final", "Mike", "working", "汇总变更、验证结果与版本卡片");
    await wait(150);
    agentEvent(emit, "mike-final", "Mike", "done", `交付完成 · ${summaryText}`, `QA ${qa.passed ? "通过" : "仍有待处理项"}（${qa.score} 分，修复 0 轮）· 修改 ${Object.keys(finalChanged).length} 个文件`);
    record("Mike", "汇总交付结果并生成版本卡片");
    let reply = (engineRes.reply || "已完成。").replace(/\s+$/, "");
    reply += `\n\n**团队验证**：${qa.summary || ""}。Sarah 已注入 SEO 元数据、robots.txt 与 sitemap.xml，Adrian 已生成增长方案，完整工件见右侧「团队」标签。`;
    if (!qa.passed) {
      const openTitles = (qa.issues || []).filter((i) => ["high", "medium"].includes(i.severity)).map((i) => i.title || "");
      if (openTitles.length) reply += ` 仍有待处理项：${openTitles.slice(0, 3).join("；")}。可在发布面板查看，或继续发送消息让团队修复。`;
    }
    const newName = engineRes.name || (hasCode ? null : artifacts.task_brief.title);
    return teamResult({
      name: newName, reply, summary: summaryText, files: finalChanged, delete: finalDeleted,
      artifacts, cloud: cloudSchema, workflow: state.workflow, engine: engineOut, mode: engineMode,
      cancelled: false, agents: agentsUsed, verification: verificationPayload, stage: "built",
      planReady: false, noVersion: !(Object.keys(finalChanged).length || finalDeleted.length),
      warnings, runId, startTime,
    });
  } catch (err) {
    if (err && err.code === "cancelled") {
      return cancelledResult({
        state, prevArtifacts, prevWorkflow, prevCloud, existingEngine, engineMode, runId, startTime,
        agents: agentsUsed, prompt,
      });
    }
    throw err;
  }
}

export function fillFileStructureArtifacts(artifacts, files) {
  const arch = artifacts.architecture;
  if (!arch || !arch.file_structure) return;
  const structure = {};
  for (const path of Object.keys(files).sort(sortPath)) structure[path] = "项目文件";
  arch.file_structure = structure;
}

// ---------------------------------------------------------------------------
// Store-only ZIP export (UTF-8 filenames, no external dependencies)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const time = ((date.getUTCHours() & 31) << 11) | ((date.getUTCMinutes() & 63) << 5) | ((Math.floor(date.getUTCSeconds() / 2)) & 31);
  const day = (((year - 1980) & 127) << 9) | (((date.getUTCMonth() + 1) & 15) << 5) | (date.getUTCDate() & 31);
  return { time, day };
}

export function createZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { time, day } = dosDateTime(new Date());
  const names = Object.keys(files).sort(sortPath);
  for (const name of names) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(String(files[name]));
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, day, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    localParts.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, day, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, names.length, true);
  ev.setUint16(10, names.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, end]) { out.set(part, pos); pos += part.length; }
  return out;
}
