#!/usr/bin/env node
// Migrate the 4 locally generated Atoms Demo projects into a phase-2 platform
// (CloudBase /builder or a local mock server) through the authenticated HTTP API.
//
// Zero dependencies. Default is a dry-run; pass --apply with a target and the
// target platform account to actually import. Local-only deployment artifacts
// (deploy/, published/ unless --with-publish, integrations.json, cloud.sqlite3,
// __pycache__) are ignored; the online CRM tables in Turso are never touched.
//
// Usage:
//   node cloudbase/atlas-crm/migrate-local.mjs
//   node cloudbase/atlas-crm/migrate-local.mjs --target http://localhost:9000 --with-publish
//   node cloudbase/atlas-crm/migrate-local.mjs --target https://<env>.tcloudbaseapp.com \
//        --email <platform-account> --password <password> --with-publish --apply
//   (or set ATOMS_EMAIL / ATOMS_PASSWORD instead of --email / --password)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const PROJECT_ID_RE = /^p_[a-z0-9]{6,24}$/;
const IGNORED_NAMES = new Set([".DS_Store", "__pycache__", "cloud.sqlite3", "integrations.json"]);

function printHelp() {
  console.log(`用法：node cloudbase/atlas-crm/migrate-local.mjs [选项]

选项：
  --source <目录>       项目来源（默认仓库根目录或 data/projects）
  --target <地址>       目标平台地址（如 http://localhost:9000 或 https://<CloudBase 默认域名>）
  --email <邮箱>        目标平台登录邮箱（或环境变量 ATOMS_EMAIL）
  --password <密码>     目标平台登录密码（或环境变量 ATOMS_PASSWORD）
  --with-publish        同时恢复本地已发布（live）的快照与 slug（默认不导入发布状态）
  --overwrite           目标账号已存在同 ID 项目时覆盖（默认遇到 ID 冲突会分配新 ID）
  --only <id,id>        只迁移指定项目 ID，可重复传入
  --apply               真正写入（默认只做 dry-run 预览，不连接目标）
  --dry-run             显式 dry-run（默认行为）
  --help               显示帮助

安全说明：
  * 只调用 /builder/api/auth/login、/api/auth/me、/api/import/project；不会访问或改动 CRM 表。
  * 密码只用于本次登录，不写入任何文件、不打印；不会读取 .secrets/ 或任何本地凭证。
  * 目标必须是 https://，或本机模拟的 http://localhost / http://127.0.0.1。`);
}

function parseArgs(argv) {
  const opts = {
    source: "",
    target: "",
    email: "",
    password: "",
    withPublish: false,
    overwrite: false,
    apply: false,
    dryRunFlag: false,
    only: [],
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      return argv[i];
    };
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--source") opts.source = next();
    else if (arg === "--target") opts.target = next();
    else if (arg === "--email") opts.email = next();
    else if (arg === "--password") opts.password = next();
    else if (arg === "--with-publish") opts.withPublish = true;
    else if (arg === "--overwrite") opts.overwrite = true;
    else if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.dryRunFlag = true;
    else if (arg === "--only") {
      for (const item of next().split(",")) {
        const id = item.trim();
        if (id) opts.only.push(id);
      }
    } else {
      throw new Error(`未知参数：${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function resolveProjectsDir(source) {
  const base = path.resolve(source || REPO_ROOT);
  const candidates = [
    path.join(base, "data", "projects"),
    base,
    path.join(base, "projects"),
  ];
  for (const dir of candidates) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    const hasProject = fs
      .readdirSync(dir, { withFileTypes: true })
      .some((entry) => entry.isDirectory() && PROJECT_ID_RE.test(entry.name) && fs.existsSync(path.join(dir, entry.name, "meta.json")));
    if (hasProject) return dir;
  }
  throw new Error(`在 ${base} 下找不到 data/projects 或项目目录（需要 p_* 项目及 meta.json）`);
}

function normalizeTarget(raw) {
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch (_error) {
    throw new Error("--target 不是合法 URL，例如 https://<CloudBase 默认域名> 或 http://localhost:9000");
  }
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("目标地址必须使用 https://；只有本机模拟服务允许 http://localhost 或 http://127.0.0.1");
  }
  let prefix = url.pathname.replace(/\/+$/, "");
  if (!prefix.endsWith("/builder")) prefix += "/builder";
  return url.origin + prefix;
}

function readTextFile(file) {
  const text = fs.readFileSync(file, "utf8");
  return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function readFilesDir(dir) {
  const out = {};
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return out;
  const walk = (current, relBase) => {
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (IGNORED_NAMES.has(entry.name) || entry.name.endsWith(".pyc")) continue;
      const abs = path.join(current, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile()) out[rel] = readTextFile(abs);
    }
  };
  walk(dir, "");
  return out;
}

function listVersionDirs(versionsDir) {
  if (!fs.existsSync(versionsDir) || !fs.statSync(versionsDir).isDirectory()) return [];
  const items = [];
  for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = /^v(\d+)$/.exec(entry.name);
    if (!match) continue;
    items.push({ version: Number(match[1]), dir: path.join(versionsDir, entry.name) });
  }
  items.sort((a, b) => a.version - b.version);
  return items;
}

function collectProject(projectDir, { withPublish = false } = {}) {
  const metaPath = path.join(projectDir, "meta.json");
  if (!fs.existsSync(metaPath)) throw new Error(`项目缺少 meta.json：${projectDir}`);
  const meta = JSON.parse(readTextFile(metaPath));
  const id = PROJECT_ID_RE.test(String(meta.id || "")) ? meta.id : path.basename(projectDir);
  const title = String(meta.title || "未命名项目").trim() || "未命名项目";
  const ignored = [];
  for (const name of ["deploy", "integrations.json", "cloud.sqlite3"]) {
    if (fs.existsSync(path.join(projectDir, name))) ignored.push(name + (name === "deploy" ? "/" : ""));
  }
  if (fs.existsSync(path.join(projectDir, "published")) && !withPublish) ignored.push("published/（未开启 --with-publish）");

  const warnings = [];
  const siteDir = path.join(projectDir, "site");
  let files = readFilesDir(siteDir);
  let version = Math.max(0, Math.trunc(Number(meta.version) || 0));
  const metaVersions = new Map();
  for (const entry of Array.isArray(meta.versions) ? meta.versions : []) {
    if (!entry || typeof entry !== "object") continue;
    const num = Math.trunc(Number(entry.version));
    if (Number.isFinite(num) && num >= 1) metaVersions.set(num, entry);
  }
  const versions = [];
  for (const item of listVersionDirs(path.join(projectDir, "versions"))) {
    const vFiles = readFilesDir(item.dir);
    if (!Object.keys(vFiles).length) {
      warnings.push(`versions/v${String(item.version).padStart(4, "0")} 为空，已跳过`);
      continue;
    }
    const info = metaVersions.get(item.version) || {};
    versions.push({
      version: item.version,
      label: String(info.label || `版本 v${item.version}`).slice(0, 80),
      created_at: info.created_at || meta.updated_at || meta.created_at || null,
      files: vFiles,
    });
  }
  if (Object.keys(files).length && version < 1) version = 1;
  if (!Object.keys(files).length) {
    const fallback = [...versions].reverse().find((v) => v.version === version) || versions[versions.length - 1];
    if (fallback) {
      files = fallback.files;
      version = fallback.version;
      warnings.push("site/ 为空，改用最近版本快照作为当前文件");
    } else {
      throw new Error(`项目 ${id} 没有 site/ 或 versions/ 文件`);
    }
  }
  if (!versions.some((v) => v.version === version)) {
    const info = metaVersions.get(version) || {};
    versions.push({
      version,
      label: String(info.label || `版本 v${version}`).slice(0, 80),
      created_at: info.created_at || meta.updated_at || meta.created_at || null,
      files,
    });
    versions.sort((a, b) => a.version - b.version);
  } else {
    // Current site/ files win for the current version.
    const current = versions.find((v) => v.version === version);
    current.files = files;
  }
  for (const v of metaVersions.keys()) {
    if (!versions.some((item) => item.version === v)) warnings.push(`meta.json 记录了 v${v} 但缺少快照目录，已跳过`);
  }

  const metaOut = {
    id,
    title,
    created_at: meta.created_at || null,
    updated_at: meta.updated_at || null,
    version,
    versions: versions.map((v) => ({ version: v.version, label: v.label, created_at: v.created_at })),
    messages: Array.isArray(meta.messages) ? meta.messages : [],
    engine: meta.engine || { type: "none" },
    artifacts: meta.artifacts && typeof meta.artifacts === "object" && !Array.isArray(meta.artifacts) ? meta.artifacts : {},
    cloud: meta.cloud && typeof meta.cloud === "object" && !Array.isArray(meta.cloud) ? meta.cloud : null,
    workflow: meta.workflow && typeof meta.workflow === "object" && !Array.isArray(meta.workflow) ? meta.workflow : {},
  };

  let publish = null;
  const localPublish = meta.publish && typeof meta.publish === "object" && meta.publish.slug ? meta.publish : null;
  if (localPublish && withPublish) {
    let publishedFiles = readFilesDir(path.join(projectDir, "published"));
    if (!Object.keys(publishedFiles).length) {
      const liveVersion = Math.trunc(Number(localPublish.live_version ?? version) || version);
      const snap = versions.find((v) => v.version === liveVersion);
      if (snap) {
        publishedFiles = snap.files;
        warnings.push("published/ 目录为空，发布快照使用对应版本的文件");
      } else {
        publishedFiles = files;
        warnings.push("published/ 目录为空，发布快照使用当前 site/ 文件");
      }
    }
    publish = {
      slug: String(localPublish.slug || "").trim().toLowerCase(),
      status: localPublish.status || "live",
      live_version: Number(localPublish.live_version ?? version) || version,
      live_title: localPublish.live_title || title,
      published_at: localPublish.published_at || null,
      updated_at: localPublish.updated_at || null,
      files: publishedFiles,
    };
  } else if (localPublish && !withPublish) {
    warnings.push(`本地存在发布状态（${localPublish.slug} / ${localPublish.status}），未传 --with-publish，导入后为未发布`);
  }

  const payload = {
    id,
    title,
    version,
    meta: metaOut,
    files,
    versions,
  };
  if (publish) payload.publish = publish;

  const cloudEnabled = Boolean(metaOut.cloud && metaOut.cloud.enabled);
  return {
    id,
    title,
    payload,
    warnings,
    ignored,
    summary: {
      id,
      title,
      version,
      files: Object.keys(files).length,
      versions: versions.map((v) => v.version),
      cloud: cloudEnabled ? `${metaOut.cloud.runtime || "atoms-cloud"} · ${(metaOut.cloud.collections || []).length} 集合` : "无",
      publish: publish ? `${publish.status} · ${publish.slug}` : (localPublish ? "跳过（未开启 --with-publish）" : "未发布"),
      payload_bytes: Buffer.byteLength(JSON.stringify(payload), "utf8"),
    },
  };
}

function collectProjects(opts) {
  const projectsDir = resolveProjectsDir(opts.source);
  const only = new Set(opts.only);
  const entries = fs
    .readdirSync(projectsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && PROJECT_ID_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!entries.length) throw new Error(`目录 ${projectsDir} 下没有 p_* 项目`);
  const missing = [...only].filter((id) => !entries.includes(id));
  if (missing.length) throw new Error(`--only 指定的项目不存在：${missing.join(", ")}`);
  const selected = only.size ? entries.filter((name) => only.has(name)) : entries;
  const items = [];
  for (const name of selected) items.push(collectProject(path.join(projectsDir, name), { withPublish: opts.withPublish }));
  return { projectsDir, items };
}

function extractSessionCookie(headers) {
  const values = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie")].filter(Boolean);
  for (const raw of values) {
    const match = /(?:^|[,\s])atoms_session=([^;,\s]*)/.exec(String(raw || ""));
    if (match && match[1]) return `atoms_session=${match[1]}`;
  }
  return "";
}

async function login(platformBase, email, password) {
  let res;
  try {
    res = await fetch(`${platformBase}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch (error) {
    throw new Error(`无法连接目标平台 ${platformBase}：${error && error.message ? error.message : error}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`登录失败（HTTP ${res.status}）：${(data && data.error && data.error.message) || "请检查邮箱、密码与目标地址"}`);
  }
  const cookie = extractSessionCookie(res.headers);
  if (!cookie) throw new Error("登录响应没有返回 atoms_session Cookie，无法继续");
  return { cookie, user: data.user || null };
}

async function verifySession(platformBase, cookie) {
  const res = await fetch(`${platformBase}/api/auth/me`, { headers: { Accept: "application/json", Cookie: cookie } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.user) throw new Error(`登录态校验失败（HTTP ${res.status}）`);
  return data.user;
}

async function importOne(platformBase, cookie, item, overwrite) {
  const payload = { ...item.payload };
  if (overwrite) payload.overwrite = true;
  const res = await fetch(`${platformBase}/api/import/project`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data && data.error && data.error.message) || `HTTP ${res.status}`;
    const code = (data && data.error && data.error.code) || "error";
    const error = new Error(`导入 ${item.id} 失败（HTTP ${res.status} / ${code}）：${message}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(String(error.message || error));
    process.exit(1);
    return;
  }
  if (opts.help) {
    printHelp();
    return;
  }
  const apply = opts.apply && !opts.dryRunFlag;
  const { projectsDir, items } = collectProjects(opts);
  const targetRaw = opts.target ? normalizeTarget(opts.target) : "";
  const email = opts.email || process.env.ATOMS_EMAIL || "";
  const password = opts.password || process.env.ATOMS_PASSWORD || "";
  if (apply) {
    if (!targetRaw) throw new Error("--apply 需要同时指定 --target（https://... 或本机模拟 http://localhost:...）");
    if (!email || !password) throw new Error("--apply 需要目标平台账号：--email/--password 或环境变量 ATOMS_EMAIL/ATOMS_PASSWORD");
  }

  console.log(`${apply ? "迁移模式（写入）" : "Dry-run（不会连接目标或写入数据）"}`);
  console.log(`来源目录：${projectsDir}`);
  console.log(`目标平台：${targetRaw || "(未指定；dry-run 不需要)"}`);
  console.log(`项目数量：${items.length}${opts.withPublish ? "（包含已发布快照）" : "（不导入本地发布状态）"}`);
  console.log("");

  for (const item of items) {
    const s = item.summary;
    console.log(`- ${s.id} · ${s.title}`);
    console.log(`  当前版本 v${s.version}，${s.files} 个文件，历史版本：${s.versions.join(", ") || "无"}`);
    console.log(`  Atoms Cloud：${s.cloud}；发布：${s.publish}；请求体约 ${s.payload_bytes} 字节`);
    for (const note of item.ignored) console.log(`  忽略本地产物：${note}`);
    for (const warning of item.warnings) console.log(`  提示：${warning}`);
    if (s.payload_bytes > 1_900_000) console.log("  注意：接近平台 2 MB 请求体上限，导入可能被拒绝");
  }
  console.log("");

  if (!apply) {
    console.log("Dry-run 完成，未写入任何数据。确认无误后追加 --target https://<默认域名> --email <账号> --password <密码> --apply 执行导入。");
    if (opts.withPublish) console.log("已开启 --with-publish：写入时会恢复 live 发布快照与 slug；若 slug 被占用，平台会自动改名并在警告中说明。");
    return;
  }

  const session = await login(targetRaw, email, password);
  const user = await verifySession(targetRaw, session.cookie);
  console.log(`已登录目标平台账号：${user.email || user.id || "(未知)"}${user.name ? `（${user.name}）` : ""}`);
  console.log("");

  let failed = 0;
  const imported = [];
  for (const item of items) {
    try {
      const result = await importOne(targetRaw, session.cookie, item, opts.overwrite);
      const project = result.project || {};
      const info = result.import || {};
      const pub = project.publish || null;
      imported.push({ source: item.id, result });
      console.log(`✓ ${item.id} → ${project.id || info.id || "?"} · ${project.title || item.title}`);
      console.log(`  版本：${(info.versions || []).join(", ") || "无"}；Atoms Cloud：${info.cloud_enabled ? "已启用" : "未启用"}；发布：${pub ? `${pub.status} · ${pub.slug}` : "未发布"}`);
      if (pub && pub.slug) console.log(`  公开地址：${targetRaw}/p/${encodeURIComponent(pub.slug)}/`);
      for (const warning of result.warnings || []) console.log(`  警告：${warning.message || warning.code}`);
    } catch (error) {
      failed += 1;
      console.error(`✗ ${error.message || error}`);
    }
  }
  console.log("");
  console.log(`完成：成功 ${imported.length} 个，失败 ${failed} 个。`);
  if (failed) process.exitCode = 1;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((error) => {
    console.error(`错误：${error && error.message ? error.message : error}`);
    process.exitCode = 1;
  });
}

export { collectProject, collectProjects, normalizeTarget, parseArgs };
