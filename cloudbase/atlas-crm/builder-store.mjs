// Turso-backed storage + authentication for the Atoms Builder cloud runtime (phase 2).
//
// Every table created here uses the `atoms_` prefix so it can live safely next
// to the existing Atlas CRM tables in the same Turso database. Platform tables
// store users/settings/projects/versions/publishes; project-level Atoms Cloud
// runtime data lives in the `atoms_cloud_*` tables (all keyed by project_id).
// Credentials come only from the CloudBase function environment:
//   TURSO_DATABASE_URL / TURSO_AUTH_TOKEN

import { createHash, pbkdf2 as pbkdf2Callback, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { gzipSync, gunzipSync } from "node:zlib";

import { DATA } from "./builder-assets.mjs";
import {
  EngineError,
  MAX_PUBLISH_HISTORY,
  MAX_VERSIONS,
  filesPayload,
  makeReadme,
  nowIso,
  publicTemplates,
  safeRelPath,
  securityScan,
  sortPath,
  templateFiles,
  createZip,
  crmSchema,
  normalizeCloudSchema,
  validateFiles,
} from "./builder-engine.mjs";

const pbkdf2 = promisify(pbkdf2Callback);

const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 120_000;
const PBKDF2_PREFIX = "pbkdf2_sha256$";
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PROJECT_ID_RE = /^p_[a-z0-9]{6,24}$/;
const PUBLISH_SLUG_RE = /^[a-z0-9][a-z0-9-]{5,29}$/;

const PROVIDERS = DATA.providers || {};
const DEFAULT_SETTINGS = DATA.defaultSettings || {};
const MAX_MESSAGES = 240;

// ---------------------------------------------------------------------------
// Schema (only atoms_* tables)
// ---------------------------------------------------------------------------
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS atoms_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS atoms_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS atoms_settings (
  user_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS atoms_projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL,
  files_gz TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_atoms_projects_user ON atoms_projects(user_id, updated_at);
CREATE TABLE IF NOT EXISTS atoms_versions (
  project_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  files_gz TEXT NOT NULL,
  PRIMARY KEY (project_id, version)
);
CREATE TABLE IF NOT EXISTS atoms_publishes (
  slug TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  files_gz TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS atoms_publish_versions (
  project_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  files_gz TEXT NOT NULL,
  PRIMARY KEY (project_id, version)
);
CREATE TABLE IF NOT EXISTS atoms_cloud_users (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, email)
);
CREATE TABLE IF NOT EXISTS atoms_cloud_sessions (
  project_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (project_id, token_hash)
);
CREATE TABLE IF NOT EXISTS atoms_cloud_records (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  collection TEXT NOT NULL,
  owner_id TEXT,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX IF NOT EXISTS idx_atoms_cloud_records_col ON atoms_cloud_records(project_id, collection, owner_id);
CREATE TABLE IF NOT EXISTS atoms_cloud_events (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  props TEXT NOT NULL,
  user_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX IF NOT EXISTS idx_atoms_cloud_events_name ON atoms_cloud_events(project_id, name);
CREATE TABLE IF NOT EXISTS atoms_cloud_objects (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  key TEXT NOT NULL,
  owner_id TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, key)
);
CREATE TABLE IF NOT EXISTS atoms_cloud_api_keys (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  label TEXT,
  scopes TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, key_hash)
);
CREATE TABLE IF NOT EXISTS atoms_cloud_orders (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  number TEXT NOT NULL,
  owner_id TEXT,
  status TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  items TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, number)
);
CREATE TABLE IF NOT EXISTS atoms_cloud_subscriptions (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  owner_id TEXT,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
CREATE TABLE IF NOT EXISTS atoms_project_integrations (
  project_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  turso_url TEXT NOT NULL,
  turso_token TEXT NOT NULL,
  turso_mode TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function encoder() {
  return new TextEncoder();
}

function sha256Hex(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

function randomHex(length) {
  return randomBytes(length).toString("hex");
}

function uuidHex(length) {
  return randomHex(Math.ceil(length / 2)).slice(0, length);
}

function isoSeconds(date) {
  return date.toISOString().slice(0, 19) + "+00:00";
}

function timingSafeEqualStr(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function keyHint(key) {
  if (!key) return "";
  if (key.length >= 10) return "••••••••" + key.slice(-4);
  return "••••••••";
}

function gzJson(value) {
  return gzipSync(Buffer.from(JSON.stringify(value), "utf8")).toString("base64");
}

function gunzipJson(blob) {
  return JSON.parse(gunzipSync(Buffer.from(String(blob || ""), "base64")).toString("utf8"));
}

function filesFromGz(blob) {
  try {
    const parsed = gunzipJson(blob);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_error) {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Turso HTTP pipeline client (same wire protocol as cloudflare/.../worker.js)
// ---------------------------------------------------------------------------
function normalizeTursoUrl(raw) {
  let url = String(raw || "").trim();
  if (!url) throw new EngineError("云函数还没有配置 TURSO_DATABASE_URL / TURSO_AUTH_TOKEN", "turso_not_configured", 503);
  if (url.startsWith("libsql://")) url = "https://" + url.slice("libsql://".length);
  else if (url.startsWith("turso://")) url = "https://" + url.slice("turso://".length);
  if (!/^https?:\/\//i.test(url)) throw new EngineError("Turso URL 需要以 libsql:// 或 https:// 开头", "turso_url_invalid", 503);
  return url.replace(/\/+$/, "");
}

function encodeArg(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "boolean") return { type: "integer", value: value ? "1" : "0" };
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { type: "integer", value: String(value) };
    return { type: "float", value: String(value) };
  }
  return { type: "text", value: String(value) };
}

function decodeValue(raw) {
  if (!raw || typeof raw !== "object") return raw;
  switch (raw.type) {
    case "null":
      return null;
    case "integer": {
      const value = parseInt(raw.value, 10);
      return Number.isNaN(value) ? raw.value : value;
    }
    case "float": {
      const value = parseFloat(raw.value);
      return Number.isNaN(value) ? raw.value : value;
    }
    case "blob": {
      try {
        return Buffer.from(raw.base64 || "", "base64");
      } catch (_error) {
        return Buffer.alloc(0);
      }
    }
    default:
      return raw.value;
  }
}

function raiseStatementError(error) {
  const message = error && typeof error === "object" && error.message ? String(error.message) : String(error || "Turso 执行失败");
  throw new EngineError(`Turso 执行失败：${message}`, "turso_error", 502);
}

async function tursoPipeline(env, statements) {
  const base = normalizeTursoUrl(env.TURSO_DATABASE_URL);
  const token = String(env.TURSO_AUTH_TOKEN || "").trim();
  const requests = statements.map(([sql, args]) => ({
    type: "execute",
    stmt: { sql, args: (args || []).map(encodeArg), want_rows: true },
  }));
  requests.push({ type: "close" });
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (token) headers.Authorization = "Bearer " + token;

  let response;
  try {
    response = await fetch(`${base}/v2/pipeline`, { method: "POST", headers, body: JSON.stringify({ requests }) });
  } catch (error) {
    throw new EngineError(`无法连接 Turso：${error && error.message ? error.message : error}`, "turso_unreachable", 502);
  }
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      detail = (body && (body.message || (body.error && (body.error.message || body.error)))) || "";
    } catch (_error) {
      detail = "";
    }
    const hint = response.status === 401 || response.status === 403 ? "请检查 Turso URL 与数据库 Token" : "Turso 请求失败";
    throw new EngineError(`${hint}（HTTP ${response.status}）${detail ? "：" + String(detail) : ""}`, "turso_error", 502);
  }
  let data;
  try {
    data = await response.json();
  } catch (_error) {
    throw new EngineError("Turso 返回了无法解析的响应", "turso_error", 502);
  }
  if (!Array.isArray(data.results)) throw new EngineError("Turso 返回格式不正确", "turso_error", 502);

  const parsed = [];
  for (const item of data.results) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "error") raiseStatementError(item.error);
    const res = item.response || {};
    if (res.type === "error") raiseStatementError(res.error);
    if (res.type !== "execute") continue;
    const result = res.result || {};
    const columns = (result.cols || []).filter((col) => col && typeof col === "object").map((col) => String(col.name));
    const rows = [];
    for (const row of result.rows || []) {
      if (!Array.isArray(row)) continue;
      const obj = {};
      row.forEach((value, index) => {
        obj[index < columns.length ? columns[index] : String(index)] = decodeValue(value);
      });
      rows.push(obj);
    }
    parsed.push({
      rows,
      columns,
      affected: Number(result.affected_row_count || 0),
      lastrowid: result.last_insert_rowid,
    });
  }
  return parsed;
}

let schemaPromise = null;
let schemaKey = "";

async function ensureSchema(env) {
  const url = String(env.TURSO_DATABASE_URL || "").trim();
  if (!url) throw new EngineError("云函数还没有配置 TURSO_DATABASE_URL / TURSO_AUTH_TOKEN", "turso_not_configured", 503);
  if (schemaPromise && schemaKey === url) return schemaPromise;
  schemaKey = url;
  const statements = SCHEMA_SQL.split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((sql) => [sql, []]);
  schemaPromise = tursoPipeline(env, statements).catch((error) => {
    if (schemaKey === url) {
      schemaPromise = null;
      schemaKey = "";
    }
    throw error;
  });
  return schemaPromise;
}

export async function query(env, sql, args = []) {
  await ensureSchema(env);
  const results = await tursoPipeline(env, [[sql, args]]);
  return results[0] || { rows: [], columns: [], affected: 0, lastrowid: null };
}

export async function batch(env, statements) {
  await ensureSchema(env);
  if (!statements.length) return [];
  return tursoPipeline(env, statements);
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
async function hashPassword(password, saltHex, iterations) {
  const derived = await pbkdf2(String(password), Buffer.from(saltHex, "hex"), iterations, 32, "sha256");
  return derived.toString("hex");
}

async function newPasswordHash(password) {
  const salt = randomHex(16);
  const hash = await hashPassword(password, salt, PBKDF2_ITERATIONS);
  return { salt, stored: `${PBKDF2_PREFIX}${PBKDF2_ITERATIONS}$${hash}` };
}

async function verifyPassword(password, saltHex, stored) {
  let iterations = PBKDF2_ITERATIONS;
  let expected = String(stored || "");
  const match = /^pbkdf2_sha256\$(\d+)\$([0-9a-f]+)$/.exec(expected);
  if (match) {
    iterations = Number(match[1]);
    expected = match[2];
  }
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1_000_000) return false;
  try {
    const actual = await hashPassword(password, saltHex, iterations);
    return timingSafeEqualStr(expected, actual);
  } catch (_error) {
    return false;
  }
}

export function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    created_at: row.created_at,
  };
}

async function issueSession(env, userId) {
  const token = base64Url(randomBytes(32));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await query(env, "INSERT INTO atoms_sessions(token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)", [
    sha256Hex(token),
    userId,
    isoSeconds(now),
    isoSeconds(expires),
  ]);
  return token;
}

export async function registerUser(env, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new EngineError("请求格式不正确");
  const email = String(payload.email || "").trim().toLowerCase();
  const password = String(payload.password || "");
  const name = String(payload.name || "").trim().slice(0, 40) || email.split("@")[0];
  if (!EMAIL_RE.test(email)) throw new EngineError("请输入有效的邮箱地址", "invalid_email");
  if (password.length < 8) throw new EngineError("密码至少需要 8 位", "weak_password");
  if (password.length > 128) throw new EngineError("密码过长", "weak_password");

  await ensureSchema(env);
  const existing = await query(env, "SELECT 1 AS x FROM atoms_users WHERE email = ?", [email]);
  if (existing.rows.length) throw new EngineError("这个邮箱已经注册过了，请直接登录", "email_exists", 409);
  const countRow = await query(env, "SELECT COUNT(*) AS n FROM atoms_users");
  const role = Number(countRow.rows[0] && countRow.rows[0].n) === 0 ? "owner" : "member";
  const userId = "usr_" + uuidHex(10);
  const { salt, stored } = await newPasswordHash(password);
  try {
    await query(env, "INSERT INTO atoms_users(id, email, name, password_hash, salt, role, created_at) VALUES (?,?,?,?,?,?,?)", [
      userId,
      email,
      name,
      stored,
      salt,
      role,
      nowIso(),
    ]);
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) throw new EngineError("这个邮箱已经注册过了，请直接登录", "email_exists", 409);
    throw error;
  }
  const token = await issueSession(env, userId);
  return { token, user: { id: userId, email, name, role, created_at: nowIso() } };
}

export async function loginUser(env, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new EngineError("请求格式不正确");
  const email = String(payload.email || "").trim().toLowerCase();
  const password = String(payload.password || "");
  if (!email || !password) throw new EngineError("请填写邮箱和密码", "invalid_credentials", 401);
  const rowRes = await query(env, "SELECT * FROM atoms_users WHERE email = ?", [email]);
  const row = rowRes.rows[0];
  const invalid = () => new EngineError("邮箱或密码不正确", "invalid_credentials", 401);
  if (!row) throw invalid();
  const ok = await verifyPassword(password, row.salt, row.password_hash);
  if (!ok) throw invalid();
  const token = await issueSession(env, row.id);
  return { token, user: publicUser(row) };
}

export async function authenticateToken(env, token) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  const tokenHash = sha256Hex(raw);
  const sessionRes = await query(
    env,
    "SELECT u.*, s.expires_at AS session_expires_at FROM atoms_sessions s JOIN atoms_users u ON u.id = s.user_id WHERE s.token_hash = ?",
    [tokenHash],
  );
  const row = sessionRes.rows[0];
  if (!row) return null;
  if (String(row.session_expires_at) < nowIso()) {
    await query(env, "DELETE FROM atoms_sessions WHERE token_hash = ?", [tokenHash]).catch(() => {});
    return null;
  }
  return publicUser(row);
}

export async function logoutToken(env, token) {
  const raw = String(token || "").trim();
  if (raw) await query(env, "DELETE FROM atoms_sessions WHERE token_hash = ?", [sha256Hex(raw)]);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Settings (per user; mirrors app/settings_store.py)
// ---------------------------------------------------------------------------
const MIN_MAX_INPUT_TOKENS = 4096;
const MAX_MAX_INPUT_TOKENS = 1_000_000;
const MIN_MAX_OUTPUT_TOKENS = 512;
const MAX_MAX_OUTPUT_TOKENS = 1_000_000;
const VERCEL_API_DEFAULT = "https://api.vercel.com";

function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function cleanBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function validateUrl(value) {
  const url = cleanBaseUrl(value);
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_error) {
    parsed = null;
  }
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new EngineError("Base URL 需要以 http:// 或 https:// 开头，例如 https://api.openai.com/v1");
  }
  return url;
}

// Python float()/int() reject "", " " and non-numeric strings; JS Number() would
// silently turn them into 0, so parse strictly before clamping.
function strictNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return NaN;
    const num = Number(text);
    return Number.isFinite(num) ? num : NaN;
  }
  return NaN;
}

function normalizeRawSettings(input) {
  const data = { ...DEFAULT_SETTINGS, ...(input && typeof input === "object" ? input : {}) };
  if (!Object.prototype.hasOwnProperty.call(PROVIDERS, data.provider)) data.provider = "custom";
  if (!["demo", "llm"].includes(data.mode)) data.mode = "demo";
  const temp = strictNumber(data.temperature);
  data.temperature = Number.isFinite(temp) ? Math.max(0, Math.min(2, temp)) : 0.6;
  data.max_tokens = clampInt(data.max_tokens, 8192, MIN_MAX_OUTPUT_TOKENS, MAX_MAX_OUTPUT_TOKENS);
  data.max_input_tokens = clampInt(data.max_input_tokens, 128000, MIN_MAX_INPUT_TOKENS, MAX_MAX_INPUT_TOKENS);
  data.base_url = cleanBaseUrl(data.base_url);
  data.model = String(data.model || "").trim();
  data.api_key = String(data.api_key || "").trim();
  data.vercel_token = String(data.vercel_token || "").trim();
  data.vercel_team = String(data.vercel_team || "").trim();
  try {
    data.vercel_api_base = validateUrl(String(data.vercel_api_base || VERCEL_API_DEFAULT));
  } catch (_error) {
    data.vercel_api_base = VERCEL_API_DEFAULT;
  }
  return data;
}

export function publicSettings(raw) {
  const data = { ...raw };
  const key = data.api_key || "";
  const vercelToken = data.vercel_token || "";
  delete data.api_key;
  delete data.vercel_token;
  data.has_key = Boolean(key);
  data.key_hint = keyHint(key);
  data.has_vercel_token = Boolean(vercelToken);
  data.vercel_token_hint = keyHint(vercelToken);
  data.vercel = {
    connected: Boolean(vercelToken),
    team: data.vercel_team || "",
    token_hint: keyHint(vercelToken),
    api_base: data.vercel_api_base || VERCEL_API_DEFAULT,
  };
  data.providers = Object.entries(PROVIDERS).map(([id, p]) => ({
    id,
    label: p.label,
    base_url: p.base_url,
    models: p.models || [],
    requires_key: Boolean(p.requires_key),
    description: p.description || "",
    mark: p.mark || "",
  }));
  data.cloud_phase = {
    phase: 3,
    engine: "llm+demo",
    llm_enabled: true,
    deploy_enabled: true,
    project_cloud_enabled: true,
    project_cloud_runtime: "turso",
    note: "云端三期已支持真实 LLM 配置与流式生成、Vercel 部署与项目级外部 Turso 同步；项目级 Atoms Cloud 运行时由平台 Turso 托管（atoms_cloud_* 表，按项目隔离），外部 Turso 是同步备份与 Vercel 部署目标。LLM / Vercel / Turso Token 只保存在服务端，不会返回给浏览器。",
  };
  return data;
}

export async function loadRawSettings(env, userId) {
  const res = await query(env, "SELECT data FROM atoms_settings WHERE user_id = ?", [userId]);
  const row = res.rows[0];
  if (!row) return normalizeRawSettings(null);
  let parsed = null;
  try {
    parsed = JSON.parse(row.data);
  } catch (_error) {
    parsed = null;
  }
  return normalizeRawSettings(parsed);
}

export async function loadPublicSettings(env, userId) {
  return publicSettings(await loadRawSettings(env, userId));
}

export async function saveSettings(env, userId, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new EngineError("配置格式不正确");
  const current = await loadRawSettings(env, userId);
  const mode = payload.mode === undefined ? current.mode : payload.mode;
  if (!["demo", "llm"].includes(mode)) throw new EngineError("未知的运行模式");
  const provider = payload.provider === undefined ? current.provider : payload.provider;
  if (!Object.prototype.hasOwnProperty.call(PROVIDERS, provider)) throw new EngineError("未知的模型服务商");
  const preset = PROVIDERS[provider];

  let baseUrl = cleanBaseUrl(String(payload.base_url === undefined ? current.base_url : payload.base_url ?? ""));
  if (!baseUrl && mode === "llm") baseUrl = preset.base_url || "";
  const model = String(payload.model === undefined ? current.model : payload.model ?? "").trim();
  if (mode === "llm") {
    baseUrl = validateUrl(baseUrl);
    if (!model) throw new EngineError("请填写模型名称，例如 deepseek-chat");
  } else if (baseUrl) {
    baseUrl = validateUrl(baseUrl);
  }

  let apiKey;
  if (payload.clear_key) apiKey = "";
  else if (Object.prototype.hasOwnProperty.call(payload, "api_key") && payload.api_key !== null && payload.api_key !== undefined && String(payload.api_key) !== "") {
    apiKey = String(payload.api_key).trim();
  } else apiKey = current.api_key || "";

  if (mode === "llm" && preset.requires_key && !apiKey) {
    throw new EngineError(`${preset.label} 需要 API Key，请填写后再保存`);
  }

  let vercelToken;
  if (payload.clear_vercel_token) vercelToken = "";
  else if (Object.prototype.hasOwnProperty.call(payload, "vercel_token") && payload.vercel_token !== null && payload.vercel_token !== undefined && String(payload.vercel_token) !== "") {
    vercelToken = String(payload.vercel_token).trim();
  } else vercelToken = current.vercel_token || "";
  const vercelTeam = String(payload.vercel_team === undefined ? current.vercel_team || "" : payload.vercel_team ?? "").trim();
  let vercelApiBase = cleanBaseUrl(String(payload.vercel_api_base === undefined ? current.vercel_api_base || VERCEL_API_DEFAULT : payload.vercel_api_base ?? ""));
  if (!vercelApiBase) vercelApiBase = VERCEL_API_DEFAULT;
  vercelApiBase = validateUrl(vercelApiBase);

  const temperatureRaw = parseFloatStrict(payload.temperature === undefined ? current.temperature : payload.temperature);
  if (!Number.isFinite(temperatureRaw)) throw new EngineError("Temperature 必须是数字");
  const temperature = Math.max(0, Math.min(2, temperatureRaw));

  const maxTokensRaw = intStrict(payload.max_tokens === undefined ? current.max_tokens : payload.max_tokens);
  if (!Number.isFinite(maxTokensRaw)) throw new EngineError("最大输出 Tokens 必须是整数");
  const maxTokens = Math.max(MIN_MAX_OUTPUT_TOKENS, Math.min(MAX_MAX_OUTPUT_TOKENS, maxTokensRaw));

  const maxInputRaw = intStrict(payload.max_input_tokens === undefined ? current.max_input_tokens ?? 128000 : payload.max_input_tokens);
  if (!Number.isFinite(maxInputRaw)) throw new EngineError("最大输入 Tokens 必须是整数");
  const maxInputTokens = Math.max(MIN_MAX_INPUT_TOKENS, Math.min(MAX_MAX_INPUT_TOKENS, maxInputRaw));

  const next = normalizeRawSettings({
    mode,
    provider,
    base_url: baseUrl,
    api_key: apiKey,
    model,
    temperature: Math.round(temperature * 100) / 100,
    max_tokens: maxTokens,
    max_input_tokens: maxInputTokens,
    vercel_token: vercelToken,
    vercel_team: vercelTeam,
    vercel_api_base: vercelApiBase,
  });
  await query(
    env,
    "INSERT INTO atoms_settings(user_id, data, updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
    [userId, JSON.stringify(next), nowIso()],
  );
  return publicSettings(next);
}

function parseFloatStrict(value) {
  const num = strictNumber(value);
  return num;
}

function intStrict(value) {
  const num = strictNumber(value);
  if (!Number.isFinite(num)) return NaN;
  return Math.trunc(num);
}

// Resolve full runtime settings for real calls. With a draft (settings modal
// "test connection"), a saved key is reused only when the endpoint matches so a
// key is never silently sent to a new host.
export async function resolveRuntimeSettings(env, userId, draft) {
  const saved = await loadRawSettings(env, userId);
  if (!draft || typeof draft !== "object" || Array.isArray(draft) || !Object.keys(draft).length) return saved;
  const provider = draft.provider === undefined ? saved.provider : draft.provider;
  if (!Object.prototype.hasOwnProperty.call(PROVIDERS, provider)) throw new EngineError("未知的模型服务商");
  const preset = PROVIDERS[provider];
  let baseUrl = cleanBaseUrl(String(draft.base_url === undefined ? saved.base_url : draft.base_url ?? "")) || preset.base_url || "";
  baseUrl = validateUrl(baseUrl);
  const model = String(draft.model === undefined ? saved.model : draft.model ?? "").trim();
  if (!model) throw new EngineError("请填写模型名称");
  const draftKey = String(draft.api_key || "").trim();
  let apiKey;
  if (draftKey) apiKey = draftKey;
  else if (baseUrl === saved.base_url && provider === saved.provider) apiKey = saved.api_key || "";
  else apiKey = "";
  if (preset.requires_key && !apiKey) throw new EngineError(`${preset.label} 需要 API Key，请填写后再测试连接`);
  let temperature = parseFloatStrict(draft.temperature === undefined ? saved.temperature : draft.temperature);
  if (!Number.isFinite(temperature)) temperature = saved.temperature;
  temperature = Math.max(0, Math.min(2, temperature));
  let maxTokens = intStrict(draft.max_tokens === undefined ? saved.max_tokens : draft.max_tokens);
  if (!Number.isFinite(maxTokens)) maxTokens = saved.max_tokens;
  maxTokens = Math.max(MIN_MAX_OUTPUT_TOKENS, Math.min(MAX_MAX_OUTPUT_TOKENS, maxTokens));
  let maxInputTokens = intStrict(draft.max_input_tokens === undefined ? (saved.max_input_tokens ?? 128000) : draft.max_input_tokens);
  if (!Number.isFinite(maxInputTokens)) maxInputTokens = saved.max_input_tokens ?? 128000;
  maxInputTokens = Math.max(MIN_MAX_INPUT_TOKENS, Math.min(MAX_MAX_INPUT_TOKENS, maxInputTokens));
  return {
    mode: "llm",
    provider,
    base_url: baseUrl,
    api_key: apiKey,
    model,
    temperature,
    max_tokens: maxTokens,
    max_input_tokens: maxInputTokens,
  };
}

export function engineLabel(settings) {
  const data = settings && typeof settings === "object" ? settings : {};
  if (data.mode === "demo") return "演示引擎";
  const provider = (PROVIDERS[data.provider] || {}).label || "自定义";
  return `${provider} · ${data.model || "未设置模型"}`;
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------
function validPid(pid) {
  if (typeof pid !== "string" || !PROJECT_ID_RE.test(pid)) throw new EngineError("项目不存在或已被删除", "not_found", 404);
  return pid;
}

function newProjectId() {
  return "p_" + randomHex(5);
}

function baseMeta(pid, title, engine) {
  const stamp = nowIso();
  return {
    id: pid,
    title: String(title || "未命名项目").trim().slice(0, 60) || "未命名项目",
    created_at: stamp,
    updated_at: stamp,
    version: 0,
    versions: [],
    messages: [],
    engine: engine || { type: "none" },
    artifacts: {},
    cloud: null,
    workflow: { stage: "idle", plan_approved: false, last_mode: null },
    publish: null,
    publish_history: [],
    deploy: {},
  };
}

function publishSummary(meta, base) {
  const pub = meta.publish;
  if (!pub || typeof pub !== "object" || !pub.slug) return null;
  const version = Number(meta.version || 0);
  const liveVersion = pub.live_version;
  const upToDate = pub.status === "live" && liveVersion === version;
  return {
    slug: pub.slug,
    status: pub.status || "unpublished",
    live_version: liveVersion,
    current_version: version,
    url: `${base}/p/${pub.slug}/`,
    path: `${base}/p/${pub.slug}/`,
    published_at: pub.published_at || null,
    updated_at: pub.updated_at || null,
    up_to_date: upToDate,
    has_unpublished_changes: Boolean(pub.status === "live" && liveVersion !== version),
  };
}

function projectSummary(meta, base) {
  const workflow = meta.workflow && typeof meta.workflow === "object" ? meta.workflow : {};
  const artifacts = meta.artifacts && typeof meta.artifacts === "object" ? meta.artifacts : {};
  const engine = meta.engine && typeof meta.engine === "object" ? meta.engine : {};
  return {
    id: meta.id,
    title: meta.title || "未命名项目",
    created_at: meta.created_at,
    updated_at: meta.updated_at,
    version: Number(meta.version || 0),
    has_site: Number(meta.version || 0) > 0,
    has_artifacts: Boolean(artifacts.prd || artifacts.task_brief),
    stage: workflow.stage || "idle",
    cloud_enabled: Boolean(meta.cloud && meta.cloud.enabled),
    template: engine.slug || null,
    engine_type: engine.type || "none",
    publish: publishSummary(meta, base),
  };
}

async function loadRow(env, userId, pid) {
  validPid(pid);
  const res = await query(env, "SELECT id, user_id, title, data, files_gz, created_at, updated_at FROM atoms_projects WHERE id = ? AND user_id = ?", [pid, userId]);
  const row = res.rows[0];
  if (!row) throw new EngineError("项目不存在或已被删除", "not_found", 404);
  let meta;
  try {
    meta = JSON.parse(row.data);
  } catch (_error) {
    throw new EngineError("项目数据读取失败", "store_error", 500);
  }
  return { row, meta };
}

export async function listProjects(env, userId, base) {
  const res = await query(env, "SELECT data FROM atoms_projects WHERE user_id = ? ORDER BY updated_at DESC", [userId]);
  const items = [];
  for (const row of res.rows) {
    try {
      const meta = JSON.parse(row.data);
      items.push(projectSummary(meta, base));
    } catch (_error) {
      /* skip corrupt rows */
    }
  }
  items.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
  return items;
}

function projectDetail(meta, files, base) {
  return { ...meta, summary: projectSummary(meta, base), files: filesPayload(files || {}) };
}

export async function getProject(env, userId, pid, base) {
  const { row, meta } = await loadRow(env, userId, pid);
  return projectDetail(meta, filesFromGz(row.files_gz), base);
}

export async function getProjectRecord(env, userId, pid) {
  const { row, meta } = await loadRow(env, userId, pid);
  return { meta, files: filesFromGz(row.files_gz) };
}

export async function getProjectFiles(env, userId, pid) {
  return (await getProjectRecord(env, userId, pid)).files;
}

export async function createProject(env, userId, title, engine) {
  const pid = newProjectId();
  const meta = baseMeta(pid, title, engine);
  await query(
    env,
    "INSERT INTO atoms_projects(id, user_id, title, data, files_gz, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    [pid, userId, meta.title, JSON.stringify(meta), gzJson({}), meta.created_at, meta.updated_at],
  );
  return meta;
}

function templateGreeting(meta, slug) {
  let text =
    `已载入模板 **${meta.name}**：${meta.tagline}。\n\n` +
    "右侧可以直接体验完整功能，切换到「代码」标签可以查看全部源码。\n\n" +
    `${meta.starter}\n\n` +
    "默认使用内置演示引擎，可离线修改品牌名与主题色；在「LLM 配置」中开启真实 LLM 并填写接口后即可用模型继续迭代。";
  if (slug === "atlas-crm") {
    text +=
      "\n\n这个模板已接入项目级 **Atoms Cloud** 运行时：预览与发布站点会自动注入 `window.Atoms` SDK，可真实注册 / 登录并把客户数据写入平台 Turso 数据库的 atoms_cloud_* 表中（按项目隔离，同一项目的预览与线上共享数据）；第一位注册用户是该项目的团队管理员（owner）。";
  }
  return text;
}

export async function createFromTemplate(env, userId, slug, base) {
  const metaInfo = publicTemplates("").find((item) => item.slug === slug);
  if (!metaInfo) throw new EngineError("模板不存在", "not_found", 404);
  let files;
  let engine;
  try {
    [files, engine] = templateFiles(slug);
  } catch (error) {
    if (error instanceof EngineError && error.code === "not_found") throw error;
    throw new EngineError("模板文件缺失", "missing_template", 500);
  }
  files = { ...files, "README.md": makeReadme(metaInfo.name, metaInfo.description) };
  const clean = validateFiles(files);
  const pid = newProjectId();
  const meta = baseMeta(pid, metaInfo.name, engine);
  const stamp = meta.created_at;
  meta.version = 1;
  if (slug === "atlas-crm") meta.cloud = crmSchema(meta.title || metaInfo.name || "Atlas CRM");
  meta.versions = [{ version: 1, label: "从模板创建", created_at: stamp }];
  meta.messages = [
    {
      id: uuidHex(12),
      role: "assistant",
      content: templateGreeting(metaInfo, slug),
      ts: stamp,
      files: Object.keys(clean).sort(sortPath),
      summary: "已载入模板",
      mode: "template",
    },
  ];
  const filesBlob = gzJson(clean);
  await batch(env, [
    [
      "INSERT INTO atoms_projects(id, user_id, title, data, files_gz, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      [pid, userId, meta.title, JSON.stringify(meta), filesBlob, meta.created_at, meta.updated_at],
    ],
    [
      "INSERT INTO atoms_versions(project_id, version, label, created_at, files_gz) VALUES (?,?,?,?,?)",
      [pid, 1, "从模板创建", stamp, filesBlob],
    ],
  ]);
  return projectDetail(meta, clean, base);
}

export async function writeTurn(env, userId, pid, input) {
  const { row, meta } = await loadRow(env, userId, pid);
  const currentFiles = filesFromGz(row.files_gz);
  let nextFiles = currentFiles;
  let changedPaths = [];
  const stamp = nowIso();
  const statements = [];

  const filesIn = input.files && typeof input.files === "object" && Object.keys(input.files).length ? input.files : null;
  const deleteIn = Array.isArray(input.delete) && input.delete.length ? input.delete : null;
  if (filesIn || deleteIn) {
    const incoming = filesIn ? validateFiles(filesIn) : {};
    const combined = { ...currentFiles, ...incoming };
    for (const rawPath of deleteIn || []) {
      const rel = safeRelPath(rawPath);
      if (rel === "index.html") throw new EngineError("入口文件 index.html 不能被删除", "invalid_operation", 400);
      delete combined[rel];
    }
    if (!combined["index.html"]) throw new EngineError("项目必须保留入口文件 index.html", "invalid_operation", 400);
    validateFiles(combined);
    nextFiles = combined;
    changedPaths = Object.keys(incoming).sort(sortPath);
    const nextVersion = Number(meta.version || 0) + 1;
    const label = String(input.versionLabel || input.summary || "更新项目").slice(0, 80) || "更新项目";
    const entry = { version: nextVersion, label, created_at: stamp };
    let versions = [...(meta.versions || []).filter((v) => Number(v.version) !== nextVersion), entry].sort((a, b) => Number(a.version) - Number(b.version));
    const removed = [];
    if (versions.length > MAX_VERSIONS) {
      removed.push(...versions.slice(0, versions.length - MAX_VERSIONS));
      versions = versions.slice(versions.length - MAX_VERSIONS);
    }
    meta.versions = versions;
    meta.version = nextVersion;
    const filesBlob = gzJson(nextFiles);
    statements.push([
      "INSERT OR REPLACE INTO atoms_versions(project_id, version, label, created_at, files_gz) VALUES (?,?,?,?,?)",
      [pid, nextVersion, label, stamp, filesBlob],
    ]);
    for (const old of removed) {
      statements.push(["DELETE FROM atoms_versions WHERE project_id = ? AND version = ?", [pid, Number(old.version)]]);
    }
  }

  if (input.title) meta.title = String(input.title).trim().slice(0, 60) || meta.title;
  if (input.engine !== undefined && input.engine !== null) meta.engine = input.engine;
  if (input.artifacts !== undefined && input.artifacts !== null) meta.artifacts = input.artifacts;
  if (input.cloudUpdate !== undefined) meta.cloud = input.cloudUpdate;
  if (input.workflow !== undefined && input.workflow !== null) meta.workflow = input.workflow;

  const messages = Array.isArray(meta.messages) ? meta.messages : [];
  messages.push({ id: uuidHex(12), role: "user", content: String(input.userContent || ""), ts: stamp });
  const assistantMsg = {
    id: uuidHex(12),
    role: "assistant",
    content: String(input.assistantContent || "已完成。"),
    ts: nowIso(),
    files: changedPaths,
    summary: input.summary || "更新项目",
    mode: input.mode || "demo",
    project_version: Number(meta.version || 0),
    version_created: changedPaths.length > 0,
  };
  if (input.extraMessage && typeof input.extraMessage === "object") Object.assign(assistantMsg, input.extraMessage);
  messages.push(assistantMsg);
  meta.messages = messages.slice(-MAX_MESSAGES);
  meta.updated_at = nowIso();

  const filesBlob = gzJson(nextFiles);
  statements.push([
    "UPDATE atoms_projects SET title = ?, data = ?, files_gz = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    [meta.title, JSON.stringify(meta), filesBlob, meta.updated_at, pid, userId],
  ]);
  await batch(env, statements);
  return projectDetail(meta, nextFiles, input.base || "/builder");
}

function sanitizeErrorMessageInput(input) {
  const src = input && typeof input === "object" ? input : {};
  const content = String(src.content || "").trim().slice(0, 2000) || "生成失败，请稍后重试。";
  const code = String(src.code || "").trim().slice(0, 64);
  const requestId = String(src.requestId || src.request_id || "").trim().slice(0, 64);
  const statusNum = Number(src.status);
  const status = Number.isFinite(statusNum) && statusNum > 0 ? Math.trunc(statusNum) : 0;
  const retryPrompt = String(src.retryPrompt || src.retry_prompt || "").trim().slice(0, 4000);
  const retryModeRaw = String(src.retryMode || src.retry_mode || "build");
  const retryMode = ["build", "plan", "ask"].includes(retryModeRaw) ? retryModeRaw : "build";
  const retryApprove = Boolean(src.retryApprovePlan !== undefined ? src.retryApprovePlan : src.retry_approve_plan);
  return { content, code, requestId, status, retryPrompt, retryMode, retryApprove };
}

// Persist a failed generation turn so the error card survives page reloads.
// Both the server (on stream failure) and the client (on network/gateway
// failure) may report the same failure, so identical errors within 2 minutes
// are deduplicated and return the already stored message.
export async function appendErrorMessage(env, userId, pid, input) {
  const { meta } = await loadRow(env, userId, pid);
  const payload = sanitizeErrorMessageInput(input);
  const messages = Array.isArray(meta.messages) ? meta.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const prev = messages[i];
    if (!prev || typeof prev !== "object" || !prev.error) continue;
    const prevTs = Date.parse(prev.ts || "");
    const age = Number.isFinite(prevTs) ? Date.now() - prevTs : Infinity;
    if (prev.code === payload.code && String(prev.content || "") === payload.content && age >= 0 && age < 120000) {
      return { message: prev, deduped: true };
    }
  }
  const msg = {
    id: uuidHex(12),
    role: "assistant",
    error: true,
    content: payload.content,
    code: payload.code,
    ts: nowIso(),
  };
  if (payload.requestId) msg.requestId = payload.requestId;
  if (payload.status) msg.status = payload.status;
  if (payload.retryPrompt) {
    msg.retryPrompt = payload.retryPrompt;
    msg.retryMeta = { mode: payload.retryMode, approve_plan: payload.retryApprove };
  }
  messages.push(msg);
  meta.messages = messages.slice(-MAX_MESSAGES);
  meta.updated_at = nowIso();
  await query(env, "UPDATE atoms_projects SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?", [
    JSON.stringify(meta),
    meta.updated_at,
    pid,
    userId,
  ]);
  return { message: msg, deduped: false };
}

export async function deleteErrorMessage(env, userId, pid, mid) {
  const { meta } = await loadRow(env, userId, pid);
  const messages = Array.isArray(meta.messages) ? meta.messages : [];
  const index = messages.findIndex((item) => item && item.id === mid);
  if (index < 0) throw new EngineError("消息不存在", "not_found", 404);
  if (!messages[index].error) throw new EngineError("只能删除生成失败记录", "invalid_operation", 400);
  messages.splice(index, 1);
  meta.messages = messages;
  meta.updated_at = nowIso();
  await query(env, "UPDATE atoms_projects SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?", [
    JSON.stringify(meta),
    meta.updated_at,
    pid,
    userId,
  ]);
  return { ok: true, id: mid };
}

export async function renameProject(env, userId, pid, title, base) {
  const { row, meta } = await loadRow(env, userId, pid);
  const clean = String(title || "").trim().slice(0, 60);
  if (!clean) throw new EngineError("项目名称不能为空");
  meta.title = clean;
  meta.updated_at = nowIso();
  if (meta.publish && typeof meta.publish === "object") meta.publish.live_title = meta.publish.live_title || clean;
  await query(env, "UPDATE atoms_projects SET title = ?, data = ?, updated_at = ? WHERE id = ? AND user_id = ?", [
    meta.title,
    JSON.stringify(meta),
    meta.updated_at,
    pid,
    userId,
  ]);
  return projectDetail(meta, filesFromGz(row.files_gz), base);
}

export async function restoreProject(env, userId, pid, versionInput, base) {
  const { row, meta } = await loadRow(env, userId, pid);
  const version = Number(versionInput);
  if (!Number.isFinite(version) || !Number.isInteger(version) || version < 1) throw new EngineError("版本号不正确");
  const snap = await query(env, "SELECT files_gz FROM atoms_versions WHERE project_id = ? AND version = ?", [pid, version]);
  if (!snap.rows.length) throw new EngineError("该历史版本已不存在", "not_found", 404);
  const files = filesFromGz(snap.rows[0].files_gz);
  if (!files["index.html"]) throw new EngineError("历史版本缺少入口文件，无法恢复");

  const stamp = nowIso();
  const nextVersion = Number(meta.version || 0) + 1;
  const label = `恢复自 v${version}`;
  let versions = [...(meta.versions || []), { version: nextVersion, label, created_at: stamp }].sort((a, b) => Number(a.version) - Number(b.version));
  const removed = [];
  if (versions.length > MAX_VERSIONS) {
    removed.push(...versions.slice(0, versions.length - MAX_VERSIONS));
    versions = versions.slice(versions.length - MAX_VERSIONS);
  }
  meta.versions = versions;
  meta.version = nextVersion;
  meta.updated_at = stamp;
  const filesBlob = gzJson(files);
  const statements = [
    ["INSERT OR REPLACE INTO atoms_versions(project_id, version, label, created_at, files_gz) VALUES (?,?,?,?,?)", [pid, nextVersion, label, stamp, filesBlob]],
  ];
  for (const old of removed) statements.push(["DELETE FROM atoms_versions WHERE project_id = ? AND version = ?", [pid, Number(old.version)]]);
  statements.push([
    "UPDATE atoms_projects SET data = ?, files_gz = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    [JSON.stringify(meta), filesBlob, stamp, pid, userId],
  ]);
  await batch(env, statements);
  return projectDetail(meta, files, base);
}

const CLOUD_DATA_TABLES = [
  "atoms_cloud_users",
  "atoms_cloud_sessions",
  "atoms_cloud_records",
  "atoms_cloud_events",
  "atoms_cloud_objects",
  "atoms_cloud_api_keys",
  "atoms_cloud_orders",
  "atoms_cloud_subscriptions",
];

export async function deleteProject(env, userId, pid) {
  await loadRow(env, userId, pid);
  const statements = [
    ["DELETE FROM atoms_versions WHERE project_id = ?", [pid]],
    ["DELETE FROM atoms_publish_versions WHERE project_id = ?", [pid]],
    ["DELETE FROM atoms_publishes WHERE project_id = ?", [pid]],
    ["DELETE FROM atoms_project_integrations WHERE project_id = ?", [pid]],
    ...CLOUD_DATA_TABLES.map((table) => [`DELETE FROM ${table} WHERE project_id = ?`, [pid]]),
    ["DELETE FROM atoms_projects WHERE id = ? AND user_id = ?", [pid, userId]],
  ];
  await batch(env, statements);
  return { ok: true, id: pid };
}

export async function exportProjectZip(env, userId, pid) {
  const { meta, files } = await getProjectRecord(env, userId, pid);
  if (!(Number(meta.version || 0) > 0) || !Object.keys(files).length) {
    throw new EngineError("项目还没有生成任何代码，无法导出", "not_buildable", 400);
  }
  const zip = createZip(files);
  return { data: zip, filename: `atoms-${pid}.zip` };
}

// ---------------------------------------------------------------------------
// Publish / live snapshots
// ---------------------------------------------------------------------------
export function validatePublishSlug(slug) {
  const clean = String(slug || "").trim().toLowerCase();
  if (!PUBLISH_SLUG_RE.test(clean) || clean.includes("--")) {
    throw new EngineError("站点地址需为 6–30 个字符，只能包含小写字母、数字和连字符，且不能以连字符开头", "invalid_slug", 400);
  }
  return clean;
}

async function slugOwner(env, slug) {
  const res = await query(env, "SELECT project_id FROM atoms_publishes WHERE slug = ?", [slug]);
  return res.rows[0] ? res.rows[0].project_id : null;
}

export async function publishCheck(env, userId, pid, rawSlug, base) {
  const { meta } = await loadRow(env, userId, pid);
  const files = filesFromGz((await query(env, "SELECT files_gz FROM atoms_projects WHERE id = ? AND user_id = ?", [pid, userId])).rows[0]?.files_gz);
  const existingPub = meta.publish && typeof meta.publish === "object" ? meta.publish : {};
  const suggested = existingPub.slug || "app-" + pid.slice(2, 10);
  const raw = String(rawSlug || "").trim().toLowerCase();
  const slug = raw || suggested;
  let clean = slug;
  let slugValid = true;
  let slugMessage = "";
  try {
    clean = validatePublishSlug(slug);
  } catch (error) {
    slugValid = false;
    slugMessage = error.message;
  }
  let available = false;
  if (slugValid) {
    const owner = await slugOwner(env, clean);
    available = owner === null || owner === pid;
    if (!available) slugMessage = "这个站点地址已被其他项目占用，请更换一个名称";
  }
  const scan = securityScan(files, meta.artifacts || {}, meta.cloud);
  return {
    slug: clean,
    slug_valid: slugValid,
    slug_available: available,
    slug_message: slugMessage,
    suggested_slug: suggested,
    version: Number(meta.version || 0),
    publish: publishSummary(meta, base),
    security: scan,
    checked_at: nowIso(),
  };
}

export async function publishProject(env, userId, pid, body, base) {
  const { row, meta } = await loadRow(env, userId, pid);
  if (Number(meta.version || 0) < 1) throw new EngineError("项目还没有生成可发布的代码，请先完成一次构建", "not_buildable", 400);
  const files = filesFromGz(row.files_gz);
  if (!files["index.html"]) throw new EngineError("当前版本缺少 index.html，无法发布", "not_buildable", 400);
  const existingPub = meta.publish && typeof meta.publish === "object" ? meta.publish : {};
  const slug = validatePublishSlug(body.slug || existingPub.slug || "");
  const owner = await slugOwner(env, slug);
  if (owner && owner !== pid) throw new EngineError("这个站点地址已被其他项目占用，请更换一个名称", "slug_taken", 409);

  const scan = securityScan(files, meta.artifacts || {}, meta.cloud);
  const force = Boolean(body.force);
  if (!scan.passed && !force) {
    const high = (scan.issues || []).filter((item) => item.severity === "high");
    const detail = high[0] ? high[0].title || "" : "";
    throw new EngineError(
      `发布前安全检查发现 ${high.length} 个高风险问题${detail ? `（${detail}）` : ""}。请先修复，或在发布面板确认「仍然发布」。`,
      "security_issues",
      409,
    );
  }

  const stamp = nowIso();
  const currentVersion = Number(meta.version || 0);
  let history = Array.isArray(meta.publish_history) ? [...meta.publish_history] : [];
  const statements = [];
  const pruned = [];

  // Archive the previously live snapshot so rollback can restore it later.
  if (existingPub.live_version !== undefined && existingPub.live_version !== null) {
    const prevPubRes = await query(env, "SELECT files_gz FROM atoms_publishes WHERE project_id = ?", [pid]);
    const prevPubRow = prevPubRes.rows[0];
    if (prevPubRow && prevPubRow.files_gz) {
      const pv = Number(existingPub.live_version) || 0;
      statements.push([
        "INSERT OR REPLACE INTO atoms_publish_versions(project_id, version, label, created_at, files_gz) VALUES (?,?,?,?,?)",
        [pid, pv, existingPub.live_title || "", existingPub.updated_at || existingPub.published_at || stamp, prevPubRow.files_gz],
      ]);
      history = history.filter((entry) => Number(entry.project_version) !== pv);
      history.push({ project_version: pv, published_at: existingPub.updated_at || existingPub.published_at || stamp, label: existingPub.live_title || "" });
      history.sort((a, b) => Number(a.project_version) - Number(b.project_version));
      if (history.length > MAX_PUBLISH_HISTORY) {
        const removed = history.slice(0, history.length - MAX_PUBLISH_HISTORY);
        history = history.slice(history.length - MAX_PUBLISH_HISTORY);
        for (const old of removed) {
          pruned.push(Number(old.project_version));
          statements.push(["DELETE FROM atoms_publish_versions WHERE project_id = ? AND version = ?", [pid, Number(old.project_version)]]);
        }
      }
    }
  }

  const filesBlob = gzJson(files);
  statements.push(["DELETE FROM atoms_publishes WHERE project_id = ?", [pid]]);
  statements.push([
    "INSERT INTO atoms_publishes(slug, project_id, user_id, status, files_gz, updated_at) VALUES (?,?,?,?,?,?)",
    [slug, pid, userId, "live", filesBlob, stamp],
  ]);

  meta.publish = {
    slug,
    status: "live",
    live_version: currentVersion,
    live_title: meta.title || "",
    published_at: existingPub.slug === slug && existingPub.published_at ? existingPub.published_at : stamp,
    updated_at: stamp,
  };
  meta.publish_history = history;
  meta.updated_at = stamp;
  statements.push([
    "UPDATE atoms_projects SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    [JSON.stringify(meta), stamp, pid, userId],
  ]);
  try {
    await batch(env, statements);
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) throw new EngineError("这个站点地址已被其他项目占用，请更换一个名称", "slug_taken", 409);
    throw error;
  }
  return { project: projectDetail(meta, files, base), security: scan };
}

export async function setPublishStatus(env, userId, pid, status, base) {
  if (!["live", "paused", "unpublished"].includes(status)) throw new EngineError("不支持的发布状态");
  const { meta } = await loadRow(env, userId, pid);
  const pub = meta.publish;
  if (!pub || typeof pub !== "object" || !pub.slug) throw new EngineError("项目还没有发布过", "not_published", 404);
  if (status === "live") {
    const existing = await query(env, "SELECT files_gz FROM atoms_publishes WHERE project_id = ?", [pid]);
    if (!existing.rows.length || !existing.rows[0].files_gz) throw new EngineError("已发布的快照不存在，请重新发布", "not_published", 404);
  }
  const stamp = nowIso();
  pub.status = status;
  pub.updated_at = stamp;
  meta.updated_at = stamp;
  await batch(env, [
    ["UPDATE atoms_publishes SET status = ?, updated_at = ? WHERE project_id = ?", [status, stamp, pid]],
    ["UPDATE atoms_projects SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?", [JSON.stringify(meta), stamp, pid, userId]],
  ]);
  const row = await query(env, "SELECT files_gz FROM atoms_projects WHERE id = ? AND user_id = ?", [pid, userId]);
  return projectDetail(meta, filesFromGz(row.rows[0] && row.rows[0].files_gz), base);
}

export async function publishHistory(env, userId, pid) {
  const { meta } = await loadRow(env, userId, pid);
  return Array.isArray(meta.publish_history) ? meta.publish_history.map((item) => ({ ...item })) : [];
}

export async function rollbackPublish(env, userId, pid, versionInput, base) {
  const { meta } = await loadRow(env, userId, pid);
  const pub = meta.publish;
  if (!pub || typeof pub !== "object" || !pub.slug) throw new EngineError("项目还没有发布过", "not_published", 404);
  const version = Number(versionInput);
  if (!Number.isFinite(version) || !Number.isInteger(version)) throw new EngineError("版本号不正确");
  const snap = await query(env, "SELECT files_gz FROM atoms_publish_versions WHERE project_id = ? AND version = ?", [pid, version]);
  if (!snap.rows.length || !snap.rows[0].files_gz) throw new EngineError("该发布版本的历史快照不存在", "not_found", 404);
  const stamp = nowIso();
  const statements = [];
  let history = Array.isArray(meta.publish_history) ? [...meta.publish_history] : [];
  const currentVersion = Number(pub.live_version);
  // Archive the snapshot that is live right now so the rollback can itself be undone.
  if (Number.isFinite(currentVersion) && currentVersion !== version) {
    const currentRes = await query(env, "SELECT files_gz FROM atoms_publishes WHERE project_id = ?", [pid]);
    const currentRow = currentRes.rows[0];
    if (currentRow && currentRow.files_gz) {
      statements.push([
        "INSERT OR REPLACE INTO atoms_publish_versions(project_id, version, label, created_at, files_gz) VALUES (?,?,?,?,?)",
        [pid, currentVersion, pub.live_title || "", pub.updated_at || pub.published_at || stamp, currentRow.files_gz],
      ]);
      history = history.filter((entry) => Number(entry.project_version) !== currentVersion);
      history.push({ project_version: currentVersion, published_at: pub.updated_at || pub.published_at || stamp, label: pub.live_title || "" });
      history.sort((a, b) => Number(a.project_version) - Number(b.project_version));
      if (history.length > MAX_PUBLISH_HISTORY) {
        const removed = history.slice(0, history.length - MAX_PUBLISH_HISTORY);
        history = history.slice(history.length - MAX_PUBLISH_HISTORY);
        for (const old of removed) {
          statements.push(["DELETE FROM atoms_publish_versions WHERE project_id = ? AND version = ?", [pid, Number(old.project_version)]]);
        }
      }
    }
  }
  pub.status = "live";
  pub.live_version = version;
  pub.updated_at = stamp;
  for (const entry of history) {
    if (Number(entry.project_version) === version && entry.label) {
      pub.live_title = entry.label;
      break;
    }
  }
  meta.publish_history = history;
  meta.updated_at = stamp;
  statements.push(["UPDATE atoms_publishes SET status = ?, files_gz = ?, updated_at = ? WHERE project_id = ?", ["live", snap.rows[0].files_gz, stamp, pid]]);
  statements.push(["UPDATE atoms_projects SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?", [JSON.stringify(meta), stamp, pid, userId]]);
  await batch(env, statements);
  const row = await query(env, "SELECT files_gz FROM atoms_projects WHERE id = ? AND user_id = ?", [pid, userId]);
  return projectDetail(meta, filesFromGz(row.rows[0] && row.rows[0].files_gz), base);
}

export async function publishedStatus(env, slug) {
  const clean = String(slug || "").trim().toLowerCase();
  const res = await query(env, "SELECT project_id, status FROM atoms_publishes WHERE slug = ?", [clean]);
  const row = res.rows[0];
  return row ? { project_id: row.project_id, status: row.status } : null;
}

export async function publishedFiles(env, slug) {
  const clean = String(slug || "").trim().toLowerCase();
  const res = await query(env, "SELECT project_id, status, files_gz FROM atoms_publishes WHERE slug = ?", [clean]);
  const row = res.rows[0];
  if (!row) return null;
  return { project_id: row.project_id, status: row.status, files: filesFromGz(row.files_gz) };
}

export async function getProjectMetaById(env, pid) {
  const res = await query(env, "SELECT data FROM atoms_projects WHERE id = ?", [pid]);
  const row = res.rows[0];
  if (!row) return null;
  try {
    return JSON.parse(row.data);
  } catch (_error) {
    return null;
  }
}

async function pickImportProjectId(env, userId, requested, overwrite) {
  const replacement = () => "p_" + randomHex(5);
  if (typeof requested !== "string" || !PROJECT_ID_RE.test(requested)) return { id: replacement(), warning: null };
  const res = await query(env, "SELECT id, user_id FROM atoms_projects WHERE id = ?", [requested]);
  const row = res.rows[0];
  if (!row) return { id: requested, warning: null };
  if (row.user_id === userId && overwrite) {
    return { id: requested, warning: { code: "overwritten", message: `已覆盖同账号下的项目 ${requested}` }, overwrite: true };
  }
  // Keep the import usable on ID collision without touching somebody else's project.
  for (let i = 0; i < 20; i += 1) {
    const candidate = replacement();
    const exists = await query(env, "SELECT 1 AS x FROM atoms_projects WHERE id = ?", [candidate]);
    if (!exists.rows.length) {
      return { id: candidate, warning: { code: "id_remapped", message: `项目 ID ${requested} 已被占用，导入为新 ID ${candidate}` } };
    }
  }
  throw new EngineError("无法分配新的项目 ID", "store_error", 500);
}

function freeImportSlug(desired, pid) {
  try {
    return { slug: validatePublishSlug(desired), remapped: false };
  } catch (_error) {
    return { slug: "app-" + pid.replace(/^p_/, "").slice(0, 8), remapped: true };
  }
}

function safeImportTime(value, fallback) {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(text)) return text.slice(0, 32);
  return fallback;
}

// Import a locally generated project (migration helper). Keeps the project ID
// when free, restores version snapshots, cloud schema, team artifacts/messages
// and (only when provided explicitly) the published snapshot/status. Local-only
// artifacts such as deploy/, integrations.json or cloud.sqlite3 are never sent
// or stored; runtime data for the imported project starts empty.
export async function importProject(env, userId, payload, base) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new EngineError("导入数据格式不正确", "invalid_import", 400);
  }
  const metaIn = payload.meta && typeof payload.meta === "object" && !Array.isArray(payload.meta) ? payload.meta : {};
  const overwrite = Boolean(payload.overwrite);
  const pick = await pickImportProjectId(env, userId, payload.id || metaIn.id || payload.project_id, overwrite);
  const pid = pick.id;
  const warnings = pick.warning ? [pick.warning] : [];
  const stamp = nowIso();
  const title = String(payload.title || metaIn.title || "未命名项目").trim().slice(0, 60) || "未命名项目";

  const rawFiles = payload.files && typeof payload.files === "object" && !Array.isArray(payload.files) ? payload.files : {};
  let files = {};
  let version = Math.max(0, Math.trunc(Number(payload.version ?? metaIn.version) || 0));
  if (Object.keys(rawFiles).length) {
    files = validateFiles(rawFiles);
    if (!files["index.html"]) throw new EngineError("导入项目缺少入口文件 index.html", "invalid_import", 400);
    if (version < 1) version = 1;
  }

  // Version snapshots: [{ version, label, created_at, files }]
  const versionsIn = Array.isArray(payload.versions) ? payload.versions : [];
  const versions = [];
  const versionMap = new Map();
  for (const item of versionsIn.slice(-MAX_VERSIONS)) {
    if (!item || typeof item !== "object") continue;
    const v = Math.trunc(Number(item.version));
    if (!Number.isFinite(v) || v < 1 || versionMap.has(v)) continue;
    const raw = item.files && typeof item.files === "object" && !Array.isArray(item.files) ? item.files : null;
    if (!raw || !Object.keys(raw).length) continue;
    const clean = validateFiles(raw);
    if (!clean["index.html"]) continue;
    const label = String(item.label || `版本 v${v}`).slice(0, 80) || `版本 v${v}`;
    const created = safeImportTime(item.created_at, stamp);
    versionMap.set(v, { version: v, label, created_at: created });
    versions.push({ version: v, label, created_at: created, files: clean });
  }
  if (Object.keys(files).length) {
    if (!versionMap.has(version)) {
      let label = "导入的当前版本";
      for (const entry of Array.isArray(metaIn.versions) ? metaIn.versions : []) {
        if (Number(entry && entry.version) === version && entry.label) {
          label = String(entry.label).slice(0, 80);
          break;
        }
      }
      const created = safeImportTime(metaIn.updated_at, stamp);
      versionMap.set(version, { version, label, created_at: created });
      versions.push({ version, label, created_at: created, files });
    } else {
      // The current site files are authoritative for the current version.
      const entry = versions.find((v) => v.version === version);
      entry.files = files;
    }
    versions.sort((a, b) => a.version - b.version);
    while (versions.length > MAX_VERSIONS) versions.shift();
    version = versions[versions.length - 1].version;
  } else if (versions.length) {
    versions.sort((a, b) => a.version - b.version);
    while (versions.length > MAX_VERSIONS) versions.shift();
    version = versions[versions.length - 1].version;
    files = versions[versions.length - 1].files;
  }

  let cloud = null;
  if (metaIn.cloud && typeof metaIn.cloud === "object" && !Array.isArray(metaIn.cloud)) {
    cloud = normalizeCloudSchema(metaIn.cloud, metaIn.cloud.app_name || title);
  }
  const engine = metaIn.engine && typeof metaIn.engine === "object" && !Array.isArray(metaIn.engine) ? metaIn.engine : { type: "none" };
  const artifacts = metaIn.artifacts && typeof metaIn.artifacts === "object" && !Array.isArray(metaIn.artifacts) ? metaIn.artifacts : {};
  const workflowIn = metaIn.workflow && typeof metaIn.workflow === "object" && !Array.isArray(metaIn.workflow) ? metaIn.workflow : {};
  const workflow = { stage: "idle", plan_approved: false, last_mode: null, ...workflowIn };
  const messages = Array.isArray(metaIn.messages)
    ? metaIn.messages.filter((m) => m && typeof m === "object" && !Array.isArray(m)).slice(-MAX_MESSAGES)
    : [];
  const createdAt = safeImportTime(metaIn.created_at, stamp);
  const updatedAt = safeImportTime(metaIn.updated_at, createdAt);
  const meta = {
    id: pid,
    title,
    created_at: createdAt,
    updated_at: updatedAt,
    version,
    versions: versions.map((v) => ({ version: v.version, label: v.label, created_at: v.created_at })),
    messages,
    engine,
    artifacts,
    cloud,
    workflow,
    publish: null,
    publish_history: [],
    deploy: {},
  };

  // Optional live snapshot (only present when the caller explicitly opts in).
  const publishIn = payload.publish && typeof payload.publish === "object" && !Array.isArray(payload.publish) ? payload.publish : null;
  let publishFiles = null;
  let publishSlug = null;
  if (publishIn) {
    const pubRaw = publishIn.files && typeof publishIn.files === "object" && !Array.isArray(publishIn.files) ? publishIn.files : null;
    if (!pubRaw || !Object.keys(pubRaw).length) {
      throw new EngineError("导入的发布快照缺少文件", "invalid_import", 400);
    }
    publishFiles = validateFiles(pubRaw);
    if (!publishFiles["index.html"]) throw new EngineError("导入的发布快照缺少入口文件 index.html", "invalid_import", 400);
    const desiredSlug = String(publishIn.slug || "").trim().toLowerCase();
    const slugPick = freeImportSlug(desiredSlug, pid);
    publishSlug = slugPick.slug;
    if (slugPick.remapped) {
      warnings.push({ code: "slug_remapped", message: `站点地址 ${desiredSlug || "(空)"} 不合法，已改为 ${publishSlug}` });
    }
    let owner = await slugOwner(env, publishSlug);
    let attempt = 0;
    while (owner && owner !== pid) {
      attempt += 1;
      const tail = "-" + pid.replace(/^p_/, "").slice(0, 4) + attempt;
      publishSlug = publishSlug.slice(0, 30 - tail.length).replace(/-+$/, "") + tail;
      owner = await slugOwner(env, publishSlug);
      if (attempt === 1) {
        warnings.push({ code: "slug_remapped", message: `站点地址 ${desiredSlug} 已被占用，已改为 ${publishSlug}` });
      }
    }
    const status = ["live", "paused", "unpublished"].includes(publishIn.status) ? publishIn.status : "live";
    const liveVersion = Math.max(1, Math.trunc(Number(publishIn.live_version ?? version) || version || 1));
    const publishedAt = safeImportTime(publishIn.published_at, updatedAt);
    meta.publish = {
      slug: publishSlug,
      status,
      live_version: liveVersion,
      live_title: String(publishIn.live_title || title).slice(0, 80) || title,
      published_at: publishedAt,
      updated_at: safeImportTime(publishIn.updated_at, publishedAt),
    };
    meta.publish_history = [];
  }

  const filesBlob = gzJson(files);
  const statements = [];
  if (pick.overwrite) {
    statements.push(["DELETE FROM atoms_versions WHERE project_id = ?", [pid]]);
    statements.push(["DELETE FROM atoms_publish_versions WHERE project_id = ?", [pid]]);
    statements.push(["DELETE FROM atoms_publishes WHERE project_id = ?", [pid]]);
    for (const table of CLOUD_DATA_TABLES) statements.push([`DELETE FROM ${table} WHERE project_id = ?`, [pid]]);
    statements.push(["DELETE FROM atoms_projects WHERE id = ? AND user_id = ?", [pid, userId]]);
  }
  statements.push([
    "INSERT INTO atoms_projects(id, user_id, title, data, files_gz, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    [pid, userId, meta.title, JSON.stringify(meta), filesBlob, meta.created_at, meta.updated_at],
  ]);
  for (const v of versions) {
    statements.push([
      "INSERT INTO atoms_versions(project_id, version, label, created_at, files_gz) VALUES (?,?,?,?,?)",
      [pid, v.version, v.label, v.created_at, gzJson(v.files)],
    ]);
  }
  if (publishFiles && publishSlug) {
    statements.push([
      "INSERT INTO atoms_publishes(slug, project_id, user_id, status, files_gz, updated_at) VALUES (?,?,?,?,?,?)",
      [publishSlug, pid, userId, meta.publish.status, gzJson(publishFiles), meta.publish.updated_at],
    ]);
  }
  try {
    await batch(env, statements);
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) {
      throw new EngineError("导入冲突：站点地址或项目 ID 已被占用，请重试", "import_conflict", 409);
    }
    throw error;
  }
  return {
    ok: true,
    project: projectDetail(meta, files, base),
    import: {
      requested_id: payload.id || metaIn.id || null,
      id: pid,
      versions: versions.map((v) => v.version),
      cloud_enabled: Boolean(cloud && cloud.enabled),
      publish_slug: publishSlug,
      publish_status: meta.publish ? meta.publish.status : null,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Deploy state + per-project Turso config (mirrors app/project_store.py)
// ---------------------------------------------------------------------------
const PROJECT_TURSO_MODES = ["local", "turso"];

export function normalizeProjectTursoUrl(raw) {
  let url = String(raw || "").trim();
  if (!url) {
    throw new EngineError("请先填写 Turso 数据库 URL，例如 libsql://my-app-org.turso.io", "turso_url_required", 400);
  }
  if (url.startsWith("libsql://")) url = "https://" + url.slice("libsql://".length);
  else if (url.startsWith("turso://")) url = "https://" + url.slice("turso://".length);
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    throw new EngineError("Turso URL 需要以 libsql:// 或 https:// 开头", "turso_url_invalid", 400);
  }
  return url.replace(/\/+$/, "");
}

// The per-project Turso token lives in its own table and is never included in
// project meta / API responses.
export async function getProjectTursoConfig(env, pid) {
  const res = await query(env, "SELECT turso_url, turso_token, turso_mode FROM atoms_project_integrations WHERE project_id = ?", [pid]);
  const row = res.rows[0];
  if (!row || !row.turso_url || !row.turso_token) return {};
  return { url: String(row.turso_url), token: String(row.turso_token), mode: row.turso_mode || "local" };
}

export async function saveProjectTursoConfig(env, pid, userId, url, token, mode = "local") {
  const current = await getProjectTursoConfig(env, pid);
  const cleanUrl = normalizeProjectTursoUrl(url);
  const cleanMode = PROJECT_TURSO_MODES.includes(mode) ? mode : "local";
  const savedToken = String(token || "").trim() || current.token || "";
  if (!savedToken) throw new EngineError("请填写 Turso 数据库 Token", "turso_token_required", 400);
  await query(
    env,
    "INSERT INTO atoms_project_integrations(project_id, user_id, turso_url, turso_token, turso_mode, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET turso_url = excluded.turso_url, turso_token = excluded.turso_token, turso_mode = excluded.turso_mode, updated_at = excluded.updated_at",
    [pid, userId, cleanUrl, savedToken, cleanMode, nowIso()],
  );
  return { url: cleanUrl, token: savedToken, mode: cleanMode };
}

export async function setProjectTursoMode(env, pid, mode) {
  const current = await getProjectTursoConfig(env, pid);
  if (!current.url || !current.token) throw new EngineError("请先配置 Turso 数据库", "turso_not_configured", 400);
  if (!PROJECT_TURSO_MODES.includes(mode)) throw new EngineError("数据库模式不正确");
  await query(env, "UPDATE atoms_project_integrations SET turso_mode = ?, updated_at = ? WHERE project_id = ?", [mode, nowIso(), pid]);
  return { ...current, mode };
}

export async function clearProjectTursoConfig(env, pid) {
  await query(env, "DELETE FROM atoms_project_integrations WHERE project_id = ?", [pid]);
}

export async function recordDeploy(env, userId, pid, section, data) {
  if (!["vercel", "turso"].includes(section)) throw new EngineError("未知的部署类型");
  const { meta } = await loadRow(env, userId, pid);
  const state = meta.deploy && typeof meta.deploy === "object" && !Array.isArray(meta.deploy) ? meta.deploy : {};
  state[section] = data && typeof data === "object" ? { ...data } : {};
  meta.deploy = state;
  meta.updated_at = nowIso();
  await query(
    env,
    "UPDATE atoms_projects SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    [JSON.stringify(meta), meta.updated_at, pid, userId],
  );
  return state;
}

export async function publishedFilesForProject(env, pid) {
  const res = await query(env, "SELECT slug, status, files_gz FROM atoms_publishes WHERE project_id = ?", [pid]);
  const row = res.rows[0];
  if (!row) return null;
  return { slug: row.slug, status: row.status, files: filesFromGz(row.files_gz) };
}

// Small utility reused by tests / routes.
export function sha256(value) {
  return sha256Hex(value);
}

export { encoder };
