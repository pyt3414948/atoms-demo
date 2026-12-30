// Real deployment integrations for the Atoms Builder cloud runtime (phase 3):
// Vercel deployment, project-level Turso sync and the Turso HTTP pipeline
// client. Pure JS port of app/turso_db.py + app/integrations.py with zero
// third-party dependencies.
//
// Cloud differences from the local Python platform are deliberate and honest:
//   * bundles are built in memory ({relPath: Buffer}) and never written to disk
//     (bundle_dir is null);
//   * Vercel deploys use the published snapshot when one exists, otherwise the
//     current project files;
//   * the project's Atoms Cloud runtime stores data in the platform's Turso
//     (atoms_cloud_* tables); the external project Turso is the sync backup and
//     the database target for Vercel deployments.

import { EngineError } from "./builder-engine.mjs";
import { PYTHON_SOURCES } from "./builder-assets.mjs";
import { STATIC_FILES } from "./builder-static.mjs";
import * as store from "./builder-store.mjs";

export const VERCEL_API_DEFAULT = "https://api.vercel.com";
export const MAX_DEPLOY_HISTORY = 10;
export const TURSO_TABLES = [
  "users",
  "sessions",
  "records",
  "events",
  "objects",
  "api_keys",
  "orders",
  "subscriptions",
];
export const DEFAULT_TURSO_TIMEOUT = 25;

export const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  owner_id TEXT,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_records_collection ON records(collection, owner_id);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  props TEXT NOT NULL,
  user_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS objects (
  id TEXT PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  owner_id TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT UNIQUE NOT NULL,
  label TEXT,
  scopes TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  owner_id TEXT,
  status TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  items TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

// ---------------------------------------------------------------------------
// Turso HTTP pipeline client (app/turso_db.py)
// ---------------------------------------------------------------------------
const schemaCache = new Set();

export function splitStatements(script) {
  const statements = [];
  for (const chunk of String(script || "").split(";")) {
    const statement = chunk.trim();
    if (statement) statements.push(statement);
  }
  return statements;
}

function encodeArg(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "boolean") return { type: "integer", value: value ? "1" : "0" };
  if (typeof value === "bigint") return { type: "integer", value: value.toString() };
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { type: "integer", value: String(value) };
    if (!Number.isFinite(value)) return { type: "null" };
    return { type: "float", value: String(value) };
  }
  if (value instanceof Uint8Array) {
    return { type: "blob", base64: Buffer.from(value).toString("base64") };
  }
  return { type: "text", value: String(value) };
}

function decodeValue(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const kind = raw.type;
  if (kind === "null") return null;
  if (kind === "integer") {
    const num = Number(String(raw.value));
    return Number.isFinite(num) ? Math.trunc(num) : raw.value;
  }
  if (kind === "float") {
    const num = Number(String(raw.value));
    return Number.isFinite(num) ? num : raw.value;
  }
  if (kind === "blob") {
    try {
      return Buffer.from(String(raw.base64 || ""), "base64");
    } catch (_error) {
      return Buffer.alloc(0);
    }
  }
  return raw.value === undefined ? null : raw.value;
}

function reasonOf(error) {
  const cause = error && error.cause ? error.cause : null;
  if (cause) return String(cause.code || cause.message || cause);
  return String(error && error.message ? error.message : error);
}

function statementError(rawError) {
  let error = rawError;
  if (!error || typeof error !== "object" || Array.isArray(error)) error = { message: String(error || "Turso 执行失败") };
  const message = String(error.message || "Turso 执行失败");
  const low = message.toLowerCase();
  if (low.includes("unique constraint failed") || low.includes("constraint failed")) {
    return new EngineError(message, "integrity", 400);
  }
  return new EngineError(`Turso 执行失败：${message}`, "turso_error", 502);
}

export class TursoClient {
  constructor(url, token, timeout = DEFAULT_TURSO_TIMEOUT) {
    this.url = store.normalizeProjectTursoUrl(url);
    this.token = String(token || "").trim();
    this.timeout = timeout;
  }

  async _post(payload) {
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch (_error) {
        /* already aborted */
      }
    }, Math.max(1, Number(this.timeout) || DEFAULT_TURSO_TIMEOUT) * 1000);
    if (timer && typeof timer.unref === "function") timer.unref();
    let response;
    try {
      response = await fetch(`${this.url}/v2/pipeline`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) throw new EngineError("无法连接 Turso：请求超时", "turso_unreachable", 502);
      throw new EngineError(`无法连接 Turso：${reasonOf(error)}`, "turso_unreachable", 502);
    } finally {
      clearTimeout(timer);
    }
    if (response.status >= 400) {
      let detail = "";
      try {
        const body = JSON.parse(await response.text());
        detail = body && typeof body === "object" ? body.message || body.error || "" : "";
        if (detail && typeof detail === "object") detail = detail.message || "";
      } catch (_error) {
        detail = "";
      }
      const hint = response.status === 401 || response.status === 403 ? "请检查 Turso URL 与数据库 Token" : "Turso 请求失败";
      throw new EngineError(
        `${hint}（HTTP ${response.status}）${detail ? `：${String(detail).slice(0, 200)}` : ""}`,
        "turso_error",
        502,
      );
    }
    const raw = await response.text();
    try {
      const parsed = JSON.parse(raw || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_error) {
      throw new EngineError("Turso 返回了无法解析的响应", "turso_error", 502);
    }
  }

  async pipeline(statements) {
    const requests = statements.map(([sql, args]) => ({
      type: "execute",
      stmt: { sql, args: (args || []).map(encodeArg), want_rows: true },
    }));
    requests.push({ type: "close" });
    const data = await this._post({ requests });
    const results = data.results;
    if (!Array.isArray(results)) throw new EngineError("Turso 返回格式不正确", "turso_error", 502);
    const parsed = [];
    for (const item of results) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (item.type === "error") throw statementError(item.error);
      const response = item.response && typeof item.response === "object" ? item.response : null;
      if (!response) continue;
      if (response.type === "error") throw statementError(response.error);
      if (response.type !== "execute") continue;
      const result = response.result && typeof response.result === "object" ? response.result : {};
      const columns = (Array.isArray(result.cols) ? result.cols : [])
        .filter((col) => col && typeof col === "object")
        .map((col) => String(col.name));
      const rows = [];
      for (const row of Array.isArray(result.rows) ? result.rows : []) {
        if (!Array.isArray(row)) continue;
        const mapped = {};
        row.forEach((value, index) => {
          mapped[index < columns.length ? columns[index] : String(index)] = decodeValue(value);
        });
        rows.push(mapped);
      }
      parsed.push({
        rows,
        columns,
        affected: Math.trunc(Number(result.affected_row_count) || 0),
        lastrowid: result.last_insert_rowid === undefined ? null : result.last_insert_rowid,
      });
    }
    return parsed;
  }

  async execute(sql, args = []) {
    const results = await this.pipeline([[sql, args]]);
    if (!results.length) return { rows: [], columns: [], affected: 0, lastrowid: null };
    return results[0];
  }

  async executescript(script) {
    const statements = splitStatements(script).map((statement) => [statement, []]);
    for (let start = 0; start < statements.length; start += 25) {
      await this.pipeline(statements.slice(start, start + 25));
    }
  }

  async ensureSchema(script, { force = false } = {}) {
    const key = `${this.url}|${store.sha256(this.token).slice(0, 16)}`;
    if (!force && schemaCache.has(key)) return;
    await this.executescript(script);
    schemaCache.add(key);
  }

  async ping() {
    const result = await this.execute("SELECT 1 AS ok");
    const first = result.rows[0];
    return { ok: Boolean(first && Number(first.ok) === 1), url: this.url };
  }

  async tableCounts(tables) {
    const names = [...tables];
    const results = await this.pipeline(names.map((table) => [`SELECT COUNT(*) AS n FROM ${table}`, []]));
    const counts = {};
    names.forEach((table, index) => {
      const result = results[index];
      counts[table] = result && result.rows.length ? Number(result.rows[0].n) || 0 : 0;
    });
    return counts;
  }
}

// ---------------------------------------------------------------------------
// Vercel REST client (app/integrations.py)
// ---------------------------------------------------------------------------
function vercelMessage(data, status) {
  if (!data || typeof data !== "object") return `HTTP ${status}`;
  const error = data.error && typeof data.error === "object" && !Array.isArray(data.error) ? data.error : null;
  return String(
    (error && (error.message || error.code)) ||
      (typeof data.error === "string" && data.error) ||
      data.message ||
      `HTTP ${status}`,
  );
}

function extractVercelError(data, status) {
  if (!data || typeof data !== "object") return status;
  if (typeof data.error === "string" && data.error) return data.error;
  if (data.error && typeof data.error === "object" && data.error.message) return data.error.message;
  if (data.message) return data.message;
  return status;
}

async function vercelRequest(method, url, payload, token, timeout = 30) {
  const headers = { Accept: "application/json" };
  const init = { method, headers };
  if (payload !== null && payload !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(payload);
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch (_error) {
      /* already aborted */
    }
  }, Math.max(1, Number(timeout) || 30) * 1000);
  if (timer && typeof timer.unref === "function") timer.unref();
  let response;
  let raw;
  try {
    response = await fetch(url, { ...init, signal: controller.signal });
    raw = await response.text();
  } catch (error) {
    if (timedOut) throw new EngineError("无法连接 Vercel：请求超时", "vercel_unreachable", 502);
    throw new EngineError(`无法连接 Vercel：${reasonOf(error)}`, "vercel_unreachable", 502);
  } finally {
    clearTimeout(timer);
  }
  let parsed = {};
  if (raw) {
    try {
      const json = JSON.parse(raw);
      parsed = json && typeof json === "object" && !Array.isArray(json) ? json : { data: json };
    } catch (_error) {
      parsed = { message: raw.slice(0, 400) };
    }
  }
  return { status: response.status, data: parsed };
}

export class VercelClient {
  constructor(token, team = "", apiBase = VERCEL_API_DEFAULT) {
    this.token = String(token || "").trim();
    this.team = String(team || "").trim();
    this.apiBase = (String(apiBase || VERCEL_API_DEFAULT).trim() || VERCEL_API_DEFAULT).replace(/\/+$/, "");
    if (!this.token) throw new EngineError("请先配置 Vercel Access Token", "vercel_token_required", 400);
  }

  _url(path, query = null) {
    const params = new URLSearchParams();
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) params.set(key, String(value));
      }
    }
    if (this.team) {
      if (this.team.startsWith("team_")) {
        if (!params.has("teamId")) params.set("teamId", this.team);
      } else if (!params.has("slug")) params.set("slug", this.team);
    }
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return `${this.apiBase}${path}${suffix}`;
  }

  async _call(method, path, payload = null, query = null) {
    const { status, data } = await vercelRequest(method, this._url(path, query), payload, this.token);
    if (status >= 400) {
      let message = vercelMessage(data, status);
      if (status === 401 || status === 403) message = `Vercel 鉴权失败：${message}`;
      throw new EngineError(String(message), "vercel_error", status >= 500 ? 502 : 400);
    }
    return data;
  }

  async whoami() {
    const data = await this._call("GET", "/v2/user");
    const user = data.user && typeof data.user === "object" ? data.user : {};
    return {
      username: user.username || user.name || "",
      email: user.email || "",
      name: user.name || "",
    };
  }

  async ensureProject(name) {
    const { status, data } = await vercelRequest(
      "POST",
      this._url("/v11/projects"),
      { name, framework: null },
      this.token,
    );
    if (status < 400) {
      const project = data.project && typeof data.project === "object" ? data.project : data;
      return { id: project.id || name, name: project.name || name, created: true };
    }
    if (status === 409 || (status === 400 && JSON.stringify(data).toLowerCase().includes("exist"))) {
      const second = await vercelRequest("GET", this._url(`/v9/projects/${encodeURIComponent(name)}`), null, this.token);
      if (second.status < 400) {
        const project = second.data.project && typeof second.data.project === "object" ? second.data.project : second.data;
        return { id: project.id || name, name: project.name || name, created: false };
      }
    }
    throw new EngineError(`创建 Vercel 项目失败：${extractVercelError(data, status)}`, "vercel_error", 400);
  }

  async setEnv(project, key, value) {
    const payload = {
      key,
      value,
      type: "encrypted",
      target: ["production", "preview", "development"],
    };
    const { status, data } = await vercelRequest(
      "POST",
      this._url(`/v10/projects/${encodeURIComponent(project)}/env`, { upsert: "true" }),
      payload,
      this.token,
    );
    if (status < 400) return;
    // Older / newer API variants may reject upsert; try patching the existing key.
    const listing = await vercelRequest(
      "GET",
      this._url(`/v9/projects/${encodeURIComponent(project)}/env`),
      null,
      this.token,
    );
    if (listing.status < 400) {
      const envs = Array.isArray(listing.data.envs) ? listing.data.envs : [];
      for (const item of envs) {
        if (item && typeof item === "object" && item.key === key) {
          const patch = await vercelRequest(
            "PATCH",
            this._url(`/v9/projects/${encodeURIComponent(project)}/env/${encodeURIComponent(String(item.id))}`),
            { value, target: ["production", "preview", "development"] },
            this.token,
          );
          if (patch.status < 400) return;
        }
      }
    }
    throw new EngineError(`写入 Vercel 环境变量 ${key} 失败：${extractVercelError(data, status)}`, "vercel_error", 400);
  }

  async createDeployment(name, files) {
    const payloadFiles = Object.keys(files)
      .sort()
      .map((path) => ({
        file: path,
        data: Buffer.from(files[path]).toString("base64"),
        encoding: "base64",
      }));
    const payload = {
      name,
      files: payloadFiles,
      target: "production",
      projectSettings: { framework: null },
    };
    const data = await this._call("POST", "/v13/deployments", payload, {
      forceNew: "1",
      skipAutoDetectionConfirmation: "1",
    });
    let url = String(data.url || "").trim();
    if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
    return {
      id: data.id || "",
      url,
      ready_state: data.readyState || "QUEUED",
      inspector_url: data.inspectorUrl || "",
      aliases: Array.isArray(data.alias) ? data.alias : [],
      target: data.target || "production",
    };
  }

  async deploymentStatus(deploymentId) {
    const data = await this._call("GET", `/v13/deployments/${encodeURIComponent(deploymentId)}`);
    let url = String(data.url || "").trim();
    if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
    return {
      id: data.id || deploymentId,
      url,
      ready_state: data.readyState || "",
      inspector_url: data.inspectorUrl || "",
    };
  }
}

// ---------------------------------------------------------------------------
// Vercel bundle (app/integrations.py build_vercel_bundle)
// ---------------------------------------------------------------------------
export function slugifyProjectName(raw, fallback) {
  let name = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  if (!name) name = fallback;
  name = name.slice(0, 90).replace(/^-+|-+$/g, "");
  return name || fallback;
}

export function injectDeploySdk(html, projectCtx) {
  if (html.includes("data-atoms-deploy")) return html;
  const ctx = JSON.stringify(projectCtx).replace(/<\//g, "<\\/");
  const snippet =
    `<script data-atoms-deploy="1">window.__ATOMS_PROJECT__ = ${ctx};` +
    'window.__ATOMS_RUNTIME_BASE__ = "/api/atoms?p=";</script>' +
    '<script data-atoms-deploy="1" src="/atoms-sdk.js" defer></script>';
  if (/<\/head\s*>/i.test(html)) return html.replace(/<\/head\s*>/i, (match) => snippet + match);
  if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, (match) => snippet + match);
  return snippet + html;
}

export function deployReadme(meta, cloudEnabled, turso) {
  const title = meta && meta.title ? meta.title : "Atoms 应用";
  const lines = [
    `# ${title} · Vercel 部署包`,
    "",
    "这个目录由云端 Atoms Demo 生成，可直接 `vercel deploy --prod`，也可以在 Vercel 控制台导入。",
    "",
    "## 环境变量",
    "",
  ];
  if (cloudEnabled) {
    lines.push(
      "- `TURSO_DATABASE_URL`：Turso 数据库 URL（`libsql://…` 或 `https://…`）",
      "- `TURSO_AUTH_TOKEN`：该数据库的 Token",
      "",
      "云能力（认证 / 数据集合 / 事件 / 本地模拟支付）由 `api/atoms.py` 提供，数据保存在 Turso。",
      "对象存储仍只在平台运行时可用，部署环境会返回 501。",
    );
  } else {
    lines.push("这是一个纯静态站点，不需要环境变量。");
  }
  if (turso && turso.url) {
    lines.push("", `生成时使用的 Turso 数据库：\`${turso.url}\`（Token 不会写入部署包）。`);
  }
  lines.push(
    "",
    "## 说明",
    "",
    "Vercel 部署的是**已发布快照**（项目尚未发布时使用当前版本），不是平台预览目录；后续修改需要重新发布 / 重新部署。",
    "平台 `/builder/p/<slug>/` 与这里的 Vercel 域名互不影响。",
    "",
  );
  return lines.join("\n");
}

export async function buildVercelBundle(env, userId, pid) {
  const { meta, files: currentFiles } = await store.getProjectRecord(env, userId, pid);
  let source = currentFiles || {};
  const published = await store.publishedFilesForProject(env, pid);
  if (published && published.files && typeof published.files["index.html"] === "string") {
    source = published.files;
  }
  if (typeof source["index.html"] !== "string") {
    throw new EngineError("当前项目还没有可部署的 index.html", "not_buildable", 400);
  }
  const files = {};
  for (const [rel, content] of Object.entries(source)) {
    if (typeof content !== "string") continue;
    files[rel] = Buffer.from(content, "utf8");
  }
  const cloudSchema = meta.cloud && typeof meta.cloud === "object" && meta.cloud.enabled ? meta.cloud : null;
  const projectCtx = { id: pid, name: meta.title || "" };
  if (cloudSchema) {
    for (const [rel, content] of Object.entries(files)) {
      const lower = rel.toLowerCase();
      if (!lower.endsWith(".html") && !lower.endsWith(".htm")) continue;
      files[rel] = Buffer.from(injectDeploySdk(content.toString("utf8"), projectCtx), "utf8");
    }
  }

  const sdkAsset = STATIC_FILES["js/atoms-cloud-sdk.js"];
  const sdkText = sdkAsset && sdkAsset.text !== undefined ? sdkAsset.text : "";
  files["atoms-sdk.js"] = Buffer.from(sdkText, "utf8");

  if (!files["vercel.json"]) {
    const defaultVercel = {
      version: 2,
      cleanUrls: true,
      trailingSlash: false,
      headers: [
        { source: "/api/(.*)", headers: [{ key: "Cache-Control", value: "no-store" }] },
        { source: "/(.*)\\.html", headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }] },
      ],
    };
    files["vercel.json"] = Buffer.from(JSON.stringify(defaultVercel, null, 2), "utf8");
  }

  const turso = await store.getProjectTursoConfig(env, pid);
  const config = {
    project_id: pid,
    title: meta.title || "",
    cloud: cloudSchema,
    database: turso.url ? "turso" : "unconfigured",
  };
  files["atoms_config.json"] = Buffer.from(JSON.stringify(config, null, 2), "utf8");

  if (cloudSchema) {
    for (const [rel, content] of Object.entries(PYTHON_SOURCES || {})) {
      files[rel] = Buffer.from(String(content), "utf8");
    }
    try {
      const vercel = JSON.parse(files["vercel.json"].toString("utf8"));
      if (vercel && typeof vercel === "object" && !Array.isArray(vercel)) {
        const functions = vercel.functions && typeof vercel.functions === "object" && !Array.isArray(vercel.functions)
          ? vercel.functions
          : {};
        functions["api/atoms.py"] = { includeFiles: "_atoms/**", maxDuration: 30 };
        vercel.functions = functions;
        files["vercel.json"] = Buffer.from(JSON.stringify(vercel, null, 2), "utf8");
      }
    } catch (_error) {
      /* keep the user-provided vercel.json untouched when it is not valid JSON */
    }
  }

  files["DEPLOY.md"] = Buffer.from(deployReadme(meta, Boolean(cloudSchema), turso), "utf8");
  return files;
}

// ---------------------------------------------------------------------------
// Turso sync (cloud runtime reads from platform atoms_cloud_* tables)
// ---------------------------------------------------------------------------
const SYNC_COLUMNS = {
  users: ["id", "email", "name", "password_hash", "salt", "role", "created_at"],
  sessions: ["token_hash", "user_id", "created_at", "expires_at"],
  records: ["id", "collection", "owner_id", "data", "created_at", "updated_at"],
  events: ["id", "name", "props", "user_id", "created_at"],
  objects: ["id", "key", "owner_id", "mime", "size", "created_at"],
  api_keys: ["id", "key_hash", "label", "scopes", "owner_id", "created_at", "last_used_at"],
  orders: ["id", "number", "owner_id", "status", "amount", "currency", "items", "metadata", "created_at", "updated_at"],
  subscriptions: ["id", "owner_id", "plan", "status", "current_period_end", "created_at", "updated_at"],
};

function utcStamp() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

// External Turso `events.id` is INTEGER PRIMARY KEY AUTOINCREMENT while the
// platform runtime uses string ids like "evt_<12 hex>". Map deterministically
// to a positive safe integer so repeated syncs overwrite the same row.
export function eventIntegerId(rawId) {
  const text = String(rawId === null || rawId === undefined ? "" : rawId).trim();
  if (/^\d+$/.test(text)) {
    const num = parseInt(text.slice(0, 15), 10);
    if (Number.isFinite(num) && num > 0) return num;
  }
  const evt = /^evt[_-]([0-9a-f]+)$/i.exec(text);
  if (evt) {
    const num = parseInt(evt[1].slice(0, 12).padEnd(1, "0"), 16) % 9007199254740991;
    if (Number.isFinite(num) && num > 0) return num;
  }
  const hex = store.sha256(text || "event").slice(0, 13);
  const num = parseInt(hex, 16) % 9007199254740991;
  return num > 0 ? num : 1;
}

async function sourceRows(env, table, pid) {
  const cols = SYNC_COLUMNS[table];
  const selectCols = cols.join(", ");
  const res = await store.query(env, `SELECT ${selectCols} FROM atoms_cloud_${table} WHERE project_id = ?`, [pid]);
  return res.rows || [];
}

export async function syncToTurso(env, userId, pid) {
  const cfg = await store.getProjectTursoConfig(env, pid);
  if (!cfg || !cfg.url || !cfg.token) {
    throw new EngineError("请先配置 Turso 数据库 URL 与 Token", "turso_not_configured", 400);
  }
  const client = new TursoClient(cfg.url, cfg.token);
  await client.ensureSchema(SQLITE_SCHEMA, { force: true });
  const pushed = {};
  for (const table of TURSO_TABLES) {
    let rows;
    try {
      rows = await sourceRows(env, table, pid);
    } catch (_error) {
      continue;
    }
    if (!rows.length) {
      pushed[table] = 0;
      continue;
    }
    const columns = SYNC_COLUMNS[table];
    const columnSql = columns.join(",");
    const placeholders = columns.map(() => "?").join(",");
    const sql = `INSERT OR REPLACE INTO ${table} (${columnSql}) VALUES (${placeholders})`;
    const statements = rows.map((row) => {
      const args = columns.map((column) => {
        if (table === "events" && column === "id") return eventIntegerId(row.id);
        const value = row[column];
        return value === undefined ? null : value;
      });
      return [sql, args];
    });
    for (let start = 0; start < statements.length; start += 40) {
      await client.pipeline(statements.slice(start, start + 40));
    }
    pushed[table] = rows.length;
  }
  const remoteCounts = await client.tableCounts(TURSO_TABLES);
  const result = {
    url: store.normalizeProjectTursoUrl(cfg.url),
    pushed,
    tables: remoteCounts,
    synced_at: utcStamp(),
    note: "同步为按主键覆盖写入（INSERT OR REPLACE），不会删除远端多出的记录。",
  };
  await store.recordDeploy(env, userId, pid, "turso", result);
  return result;
}

export async function vercelStatus(env, userId, pid) {
  const { meta } = await store.getProjectRecord(env, userId, pid);
  const state = meta.deploy && typeof meta.deploy === "object" && !Array.isArray(meta.deploy) ? meta.deploy : {};
  const vercel = state.vercel && typeof state.vercel === "object" && !Array.isArray(state.vercel) ? state.vercel : {};
  return {
    project: vercel.project || "",
    url: vercel.url || "",
    deployment_id: vercel.deployment_id || "",
    ready_state: vercel.ready_state || "",
    deployed_at: vercel.deployed_at || "",
    history: Array.isArray(vercel.history) ? vercel.history : [],
    bundle_dir: null,
    note: "部署使用已发布快照（未发布时使用当前版本）；未配置 Token 或 dry run 时只生成内存部署包（不落盘）。",
  };
}

export async function tursoStatus(env, userId, pid) {
  const { meta } = await store.getProjectRecord(env, userId, pid);
  const cfg = await store.getProjectTursoConfig(env, pid);
  const configured = Boolean(cfg && cfg.url && cfg.token);
  const state = meta.deploy && typeof meta.deploy === "object" && !Array.isArray(meta.deploy) ? meta.deploy : {};
  const turso = configured && state.turso && typeof state.turso === "object" && !Array.isArray(state.turso) ? state.turso : {};
  return {
    configured,
    url: (cfg && cfg.url) || "",
    has_token: Boolean(cfg && cfg.token),
    mode: (cfg && cfg.mode) || "local",
    last_sync: turso.synced_at || "",
    tables: turso.tables && typeof turso.tables === "object" && !Array.isArray(turso.tables) ? turso.tables : {},
    note: "外部 Turso 是本项目的同步备份与 Vercel 部署目标；云端预览与发布站点由平台托管数据库（atoms_cloud_* 表）提供读写，不会直接读写外部 Turso。",
  };
}

export async function recordVercelDeploy(env, userId, pid, deployment, projectName) {
  const { meta } = await store.getProjectRecord(env, userId, pid);
  const state = meta.deploy && typeof meta.deploy === "object" && !Array.isArray(meta.deploy) ? meta.deploy : {};
  const vercel = state.vercel && typeof state.vercel === "object" && !Array.isArray(state.vercel) ? { ...state.vercel } : {};
  let history = Array.isArray(vercel.history) ? vercel.history.slice() : [];
  const entry = {
    id: (deployment && deployment.id) || "",
    url: (deployment && deployment.url) || "",
    ready_state: (deployment && deployment.ready_state) || "QUEUED",
    project: projectName,
    deployed_at: utcStamp(),
  };
  history = history.filter((item) => item && typeof item === "object" && item.id !== entry.id);
  history.push(entry);
  const next = {
    ...vercel,
    project: projectName,
    url: entry.url,
    deployment_id: entry.id,
    ready_state: entry.ready_state,
    deployed_at: entry.deployed_at,
    history: history.slice(-MAX_DEPLOY_HISTORY),
  };
  await store.recordDeploy(env, userId, pid, "vercel", next);
  return next;
}

