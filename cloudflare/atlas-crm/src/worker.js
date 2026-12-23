/* Atlas CRM on Cloudflare Workers — static site + Atoms Cloud runtime on Turso.
 *
 * This file is the source template; `python build.py` replaces the two markers
 * below and writes `dist/worker.js` (the deployable single-module Worker).
 * It intentionally contains no credentials: bindings come from Worker secrets
 * (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`).
 */

const CONFIG = __ATLAS_CONFIG__;
const STATIC_FILES = __ATLAS_STATIC_FILES__;

const PID = String(CONFIG.project_id || "project");
const RUNTIME = String(CONFIG.runtime || "cloudflare-workers");
const MAX_BODY_BYTES = 2_000_000;
const SESSION_DAYS = 30;
// Workers Free enforces 10 ms CPU per request; PBKDF2-SHA256 is measured in
// that budget. 30k iterations keeps typical verifies around ~5 ms. WebCrypto
// on Workers rejects PBKDF2 iteration counts above 100k regardless of plan.
const PBKDF2_ITERATIONS = 30_000;
const LEGACY_PBKDF2_ITERATIONS = 120_000;
const PBKDF2_PREFIX = "pbkdf2_sha256$";
const API_KEY_PREFIX = "atoms_sk_";
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const FIELD_TYPES = new Set(["text", "email", "number", "boolean", "date"]);

const SQLITE_SCHEMA = `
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

class AppError extends Error {
  constructor(message, code = "error", status = 400) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
  }

  toJSON() {
    return { error: { message: this.message, code: this.code } };
  }
}

// ------------------------------------------------------------------ encoding
const encoder = new TextEncoder();

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function hexToBytes(hex) {
  const clean = String(hex || "");
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) throw new Error("invalid hex");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64ToBytes(value) {
  const binary = atob(String(value || ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function randomTokenUrlSafe(bytesLength) {
  return bytesToBase64Url(randomBytes(bytesLength));
}

function randomHex(bytesLength) {
  return bytesToHex(randomBytes(bytesLength));
}

function uuidHex(length) {
  return crypto.randomUUID().replace(/-/g, "").slice(0, length);
}

function nowIso() {
  return new Date().toISOString().slice(0, 19) + "+00:00";
}

function isoSeconds(date) {
  return date.toISOString().slice(0, 19) + "+00:00";
}

function timingSafeEqualStr(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(value)));
  return bytesToHex(new Uint8Array(digest));
}

async function hashPassword(password, saltHex, iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(String(password)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: hexToBytes(saltHex), iterations },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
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
  // Legacy hashes created by the Python runtime use 120k iterations, above
  // the Workers WebCrypto hard cap. They cannot be verified inside Workers.
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100_000) return false;
  try {
    const actual = await hashPassword(password, saltHex, iterations);
    return timingSafeEqualStr(expected, actual);
  } catch (_error) {
    return false;
  }
}

// --------------------------------------------------------------- Turso client
function normalizeTursoUrl(raw) {
  let url = String(raw || "").trim();
  if (!url) throw new AppError("部署环境还没有配置 TURSO_DATABASE_URL / TURSO_AUTH_TOKEN", "turso_not_configured", 503);
  if (url.startsWith("libsql://")) url = "https://" + url.slice("libsql://".length);
  else if (url.startsWith("turso://")) url = "https://" + url.slice("turso://".length);
  if (!/^https?:\/\//i.test(url)) throw new AppError("Turso URL 需要以 libsql:// 或 https:// 开头", "turso_url_invalid", 503);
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
    case "blob":
      try {
        return base64ToBytes(raw.base64 || "");
      } catch (_error) {
        return new Uint8Array(0);
      }
    default:
      return raw.value;
  }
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
    response = await fetch(`${base}/v2/pipeline`, {
      method: "POST",
      headers,
      body: JSON.stringify({ requests }),
    });
  } catch (error) {
    throw new AppError(`无法连接 Turso：${error && error.message ? error.message : error}`, "turso_unreachable", 502);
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
    throw new AppError(`${hint}（HTTP ${response.status}）${detail ? "：" + String(detail) : ""}`, "turso_error", 502);
  }
  let data;
  try {
    data = await response.json();
  } catch (_error) {
    throw new AppError("Turso 返回了无法解析的响应", "turso_error", 502);
  }
  if (!Array.isArray(data.results)) throw new AppError("Turso 返回格式不正确", "turso_error", 502);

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

function raiseStatementError(error) {
  const message = error && typeof error === "object" && error.message ? String(error.message) : String(error || "Turso 执行失败");
  throw new AppError(`Turso 执行失败：${message}`, "turso_error", 502);
}

let schemaPromise = null;
let schemaKey = "";

function ensureSchema(env) {
  const url = String(env.TURSO_DATABASE_URL || "").trim();
  if (!url) return Promise.reject(new AppError("部署环境还没有配置 TURSO_DATABASE_URL / TURSO_AUTH_TOKEN", "turso_not_configured", 503));
  if (schemaPromise && schemaKey === url) return schemaPromise;
  schemaKey = url;
  const statements = SQLITE_SCHEMA.split(";").map((part) => part.trim()).filter(Boolean).map((sql) => [sql, []]);
  schemaPromise = tursoPipeline(env, statements).catch((error) => {
    if (schemaKey === url) {
      schemaPromise = null;
      schemaKey = "";
    }
    throw error;
  });
  return schemaPromise;
}

async function query(env, sql, args = []) {
  await ensureSchema(env);
  const results = await tursoPipeline(env, [[sql, args]]);
  return results[0] || { rows: [], columns: [], affected: 0, lastrowid: null };
}

// --------------------------------------------------------------- cloud config
function cloudSchema() {
  const schema = CONFIG.cloud;
  if (!schema || typeof schema !== "object" || !schema.enabled) {
    throw new AppError("这个项目还没有启用 Atoms Cloud 后端", "cloud_disabled", 400);
  }
  return schema;
}

function publicSchema() {
  const schema = CONFIG.cloud;
  if (!schema || typeof schema !== "object") return { enabled: false, auth: false, collections: [] };
  return {
    enabled: true,
    app_name: schema.app_name,
    auth: Boolean(schema.auth),
    collections: (schema.collections || []).map((col) => ({
      name: col.name,
      label: col.label || col.name,
      auth_required: col.auth_required !== false,
      fields: (col.fields || []).map((field) => field.name),
    })),
  };
}

function findCollection(schema, name) {
  for (const col of schema.collections || []) {
    if (col.name === name) return col;
  }
  throw new AppError(`数据集合不存在：${name}`, "collection_not_found", 404);
}

// ---------------------------------------------------------------------- auth
function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    created_at: row.created_at,
  };
}

function isAdmin(user) {
  return Boolean(user && user.role === "owner");
}

function requireUser(user, message = "请先登录") {
  if (!user) throw new AppError(message, "unauthorized", 401);
  return user;
}

async function issueSession(env, userId) {
  const token = randomTokenUrlSafe(32);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await query(
    env,
    "INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)",
    [await sha256Hex(token), userId, isoSeconds(now), isoSeconds(expires)],
  );
  return token;
}

async function register(env, payload) {
  const schema = cloudSchema();
  if (!schema.auth) throw new AppError("这个项目未开启身份验证", "auth_disabled", 400);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new AppError("请求格式不正确");
  const email = String(payload.email || "").trim().toLowerCase();
  const password = String(payload.password || "");
  const name = String(payload.name || "").trim().slice(0, 40) || email.split("@")[0];
  if (!EMAIL_RE.test(email)) throw new AppError("请输入有效的邮箱地址", "invalid_email");
  if (password.length < 6) throw new AppError("密码至少需要 6 位", "weak_password");
  if (password.length > 128) throw new AppError("密码过长", "weak_password");

  const existing = await query(env, "SELECT 1 AS x FROM users WHERE email = ?", [email]);
  if (existing.rows.length) throw new AppError("这个邮箱已经注册过了，请直接登录", "email_exists", 409);
  const countRow = await query(env, "SELECT COUNT(*) AS n FROM users");
  const role = Number(countRow.rows[0] && countRow.rows[0].n) === 0 ? "owner" : "member";
  const userId = "usr_" + uuidHex(10);
  const { salt, stored } = await newPasswordHash(password);
  await query(
    env,
    "INSERT INTO users(id, email, name, password_hash, salt, role, created_at) VALUES (?,?,?,?,?,?,?)",
    [userId, email, name, stored, salt, role, nowIso()],
  );
  const token = await issueSession(env, userId);
  const userRow = await query(env, "SELECT * FROM users WHERE id = ?", [userId]);
  return { token, user: publicUser(userRow.rows[0]) };
}

async function login(env, payload) {
  const schema = cloudSchema();
  if (!schema.auth) throw new AppError("这个项目未开启身份验证", "auth_disabled", 400);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new AppError("请求格式不正确");
  const email = String(payload.email || "").trim().toLowerCase();
  const password = String(payload.password || "");
  const rowRes = await query(env, "SELECT * FROM users WHERE email = ?", [email]);
  const row = rowRes.rows[0];
  const invalid = () => new AppError("邮箱或密码不正确", "invalid_credentials", 401);
  if (!row) throw invalid();
  const ok = await verifyPassword(password, row.salt, row.password_hash);
  if (!ok) throw invalid();
  const token = await issueSession(env, row.id);
  return { token, user: publicUser(row) };
}

async function authenticate(env, token) {
  if (!token) return null;
  const schema = CONFIG.cloud;
  if (!schema || typeof schema !== "object" || !schema.enabled) return null;
  const tokenHash = await sha256Hex(String(token).trim());
  const sessionRes = await query(
    env,
    "SELECT u.*, s.expires_at AS session_expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
    [tokenHash],
  );
  const row = sessionRes.rows[0];
  if (row) {
    if (String(row.session_expires_at) < nowIso()) {
      await query(env, "DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
      return null;
    }
    return publicUser(row);
  }
  const keyRes = await query(env, "SELECT * FROM api_keys WHERE key_hash = ?", [tokenHash]);
  const apiRow = keyRes.rows[0];
  if (!apiRow) return null;
  await query(env, "UPDATE api_keys SET last_used_at = ? WHERE id = ?", [nowIso(), apiRow.id]);
  const userRes = await query(env, "SELECT * FROM users WHERE id = ?", [apiRow.owner_id]);
  const userRow = userRes.rows[0];
  if (!userRow) return null;
  const user = publicUser(userRow);
  user.auth_type = "api_key";
  user.api_key_id = apiRow.id;
  try {
    user.api_scopes = JSON.parse(apiRow.scopes || "[]") || [];
  } catch (_error) {
    user.api_scopes = [];
  }
  return user;
}

async function logout(env, token) {
  cloudSchema();
  if (token) await query(env, "DELETE FROM sessions WHERE token_hash = ?", [await sha256Hex(String(token).trim())]);
  return { ok: true };
}

function requireScope(user, action) {
  if (!user || user.auth_type !== "api_key") return;
  const scopes = user.api_scopes || [];
  if (!scopes.includes(action)) throw new AppError(`这个 API Key 没有「${action}」权限`, "forbidden", 403);
}

// --------------------------------------------------------------- collections
function coerceValue(field, value) {
  const type = field.type;
  if (type === "number") {
    if (typeof value === "boolean" || value === null || value === undefined) {
      if (field.required) throw new AppError(`字段「${field.label}」需要填写数字`);
      return value === null || value === undefined ? 0 : value;
    }
    const number = Number(value);
    if (!Number.isFinite(number)) {
      if (!Number.isNaN(number) || !Number.isFinite(number)) throw new AppError(`字段「${field.label}」需要有效数字`);
      throw new AppError(`字段「${field.label}」需要数字`);
    }
    return Number.isInteger(number) ? number : Math.round(number * 100) / 100;
  }
  if (type === "boolean") {
    if (typeof value === "boolean") return value;
    if (typeof value === "string" && ["true", "false"].includes(value.toLowerCase())) return value.toLowerCase() === "true";
    if (value === 0 || value === 1) return Boolean(value);
    throw new AppError(`字段「${field.label}」需要布尔值`);
  }
  const text = (value === null || value === undefined ? "" : String(value)).trim();
  const limit = type === "email" || type === "date" ? 200 : 4000;
  if (text.length > limit) throw new AppError(`字段「${field.label}」内容过长（最多 ${limit} 字）`);
  if (type === "email" && text && !EMAIL_RE.test(text)) throw new AppError(`字段「${field.label}」不是有效的邮箱地址`);
  if (Array.isArray(field.options) && field.options.length && text && !field.options.includes(text)) {
    throw new AppError(`字段「${field.label}」只能取：${field.options.join("、")}`);
  }
  return text;
}

function validateData(col, payload, partial = false) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new AppError("请求体必须是 JSON 对象");
  const fields = {};
  for (const field of col.fields || []) fields[field.name] = field;
  const ignore = new Set(["id", "owner_id", "_owner", "created_at", "updated_at"]);
  if (col.owner_field) ignore.add(col.owner_field);
  const clean = {};
  for (const [key, value] of Object.entries(payload)) {
    if (ignore.has(key)) continue;
    if (!Object.prototype.hasOwnProperty.call(fields, key)) {
      throw new AppError(`未知字段：${key}（集合 ${col.name} 支持：${Object.keys(fields).join("、")}）`);
    }
    const field = fields[key];
    if (value === null || (typeof value === "string" && value.trim() === "")) {
      if (field.required) throw new AppError(`字段「${field.label}」为必填项`);
      clean[key] = field.type === "number" ? 0 : field.type === "boolean" ? false : "";
    } else {
      clean[key] = coerceValue(field, value);
    }
  }
  if (!partial) {
    for (const field of Object.values(fields)) {
      if (field.required && (!(field.name in clean) || clean[field.name] === "" || clean[field.name] === null)) {
        throw new AppError(`字段「${field.label}」为必填项`);
      }
    }
  }
  return clean;
}

function rowToRecord(row) {
  let data = {};
  try {
    data = JSON.parse(row.data || "{}") || {};
  } catch (_error) {
    data = {};
  }
  const record = { id: row.id, owner_id: row.owner_id };
  Object.assign(record, data);
  record.created_at = row.created_at;
  record.updated_at = row.updated_at;
  return record;
}

async function listRecords(env, name, user, params = {}) {
  const schema = cloudSchema();
  const col = findCollection(schema, name);
  if ((col.auth_required || !col.public_read || col.owner_field) && !user) {
    throw new AppError("请先登录后再查看数据", "unauthorized", 401);
  }
  let sql = "SELECT * FROM records WHERE collection = ?";
  const args = [name];
  if (col.owner_field && !isAdmin(user)) {
    sql += " AND owner_id = ?";
    args.push(user.id);
  }
  const res = await query(env, sql + " ORDER BY created_at DESC, rowid DESC", args);
  let records = res.rows.map(rowToRecord);
  const known = new Set((col.fields || []).map((field) => field.name));
  for (const [key, value] of Object.entries(params || {})) {
    if (key.startsWith("filter.")) {
      const field = key.slice("filter.".length);
      if (known.has(field)) records = records.filter((record) => String(record[field] ?? "") === String(value));
    }
  }
  let limit = parseInt(params && params.limit !== undefined ? params.limit : "500", 10);
  if (!Number.isFinite(limit)) limit = 500;
  limit = Math.max(1, Math.min(500, limit));
  return { records: records.slice(0, limit), total: records.length, collection: name };
}

async function createRecord(env, name, user, payload) {
  const schema = cloudSchema();
  const col = findCollection(schema, name);
  if (col.auth_required || col.owner_field || !(col.public_write && !col.auth_required)) {
    requireUser(user, "请先登录后再写入数据");
  }
  const data = validateData(col, payload, false);
  const recordId = "rec_" + uuidHex(12);
  const now = nowIso();
  await query(
    env,
    "INSERT INTO records(id, collection, owner_id, data, created_at, updated_at) VALUES (?,?,?,?,?,?)",
    [recordId, name, user ? user.id : null, JSON.stringify(data), now, now],
  );
  const rowRes = await query(env, "SELECT * FROM records WHERE id = ?", [recordId]);
  return { record: rowToRecord(rowRes.rows[0]) };
}

async function updateRecord(env, name, recordId, user, payload) {
  const schema = cloudSchema();
  const col = findCollection(schema, name);
  const rowRes = await query(env, "SELECT * FROM records WHERE id = ? AND collection = ?", [recordId, name]);
  const row = rowRes.rows[0];
  if (!row) throw new AppError("记录不存在", "not_found", 404);
  if (col.owner_field) {
    requireUser(user, "请先登录后再修改数据");
    if (row.owner_id !== user.id && !isAdmin(user)) throw new AppError("你没有权限修改这条记录", "forbidden", 403);
  } else if (col.auth_required || !col.public_write) {
    requireUser(user, "请先登录后再修改数据");
  }
  let existing = {};
  try {
    existing = row.data ? JSON.parse(row.data) : {};
  } catch (_error) {
    existing = {};
  }
  const patch = validateData(col, payload, true);
  Object.assign(existing, patch);
  const full = validateData(col, existing, false);
  await query(env, "UPDATE records SET data = ?, updated_at = ? WHERE id = ?", [JSON.stringify(full), nowIso(), recordId]);
  const next = await query(env, "SELECT * FROM records WHERE id = ?", [recordId]);
  return { record: rowToRecord(next.rows[0]) };
}

async function deleteRecord(env, name, recordId, user) {
  const schema = cloudSchema();
  const col = findCollection(schema, name);
  const rowRes = await query(env, "SELECT * FROM records WHERE id = ? AND collection = ?", [recordId, name]);
  const row = rowRes.rows[0];
  if (!row) throw new AppError("记录不存在", "not_found", 404);
  if (col.owner_field) {
    requireUser(user, "请先登录后再删除数据");
    if (row.owner_id !== user.id && !isAdmin(user)) throw new AppError("你没有权限删除这条记录", "forbidden", 403);
  } else if (col.auth_required || !col.public_write) {
    requireUser(user, "请先登录后再删除数据");
  }
  await query(env, "DELETE FROM records WHERE id = ?", [recordId]);
  return { ok: true };
}

// -------------------------------------------------------------------- events
async function trackEvent(env, payload, user = null) {
  cloudSchema();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new AppError("请求格式不正确");
  const name = String(payload.name || "").trim().slice(0, 80);
  if (!name) throw new AppError("事件名称不能为空");
  const props = payload.props && typeof payload.props === "object" && !Array.isArray(payload.props) ? payload.props : {};
  const rawProps = JSON.stringify(props);
  if (rawProps.length > 4000) throw new AppError("事件属性过大");
  await query(
    env,
    "INSERT INTO events(name, props, user_id, created_at) VALUES (?,?,?,?)",
    [name, rawProps, user ? user.id : null, nowIso()],
  );
  return { ok: true };
}

async function eventSummary(env) {
  const res = await query(env, "SELECT name, COUNT(*) AS n FROM events GROUP BY name ORDER BY n DESC");
  return { events: res.rows.map((row) => ({ name: row.name, count: row.n })) };
}

// ------------------------------------------------------------------ API keys
async function createApiKey(env, user, payload) {
  cloudSchema();
  requireUser(user, "请先登录后再创建 API Key");
  payload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const label = String(payload.label || "API Key").trim().slice(0, 40) || "API Key";
  let scopes = payload.scopes;
  if (scopes === undefined || scopes === null) scopes = ["read", "write"];
  if (!Array.isArray(scopes)) throw new AppError("scopes 必须是数组");
  scopes = scopes.map((scope) => String(scope).trim().slice(0, 24)).filter(Boolean);
  if (!scopes.length) throw new AppError("scopes 不能为空");
  const plaintext = API_KEY_PREFIX + randomTokenUrlSafe(24);
  const keyId = "key_" + uuidHex(12);
  const now = nowIso();
  await query(
    env,
    "INSERT INTO api_keys(id, key_hash, label, scopes, owner_id, created_at) VALUES (?,?,?,?,?,?)",
    [keyId, await sha256Hex(plaintext), label, JSON.stringify(scopes), user.id, now],
  );
  return {
    api_key: { id: keyId, label, scopes, owner_id: user.id, created_at: now, secret: plaintext },
  };
}

async function listApiKeys(env, user) {
  cloudSchema();
  requireUser(user, "请先登录后再查看 API Key");
  const res = isAdmin(user)
    ? await query(env, "SELECT * FROM api_keys ORDER BY created_at DESC")
    : await query(env, "SELECT * FROM api_keys WHERE owner_id = ? ORDER BY created_at DESC", [user.id]);
  return {
    api_keys: res.rows.map((row) => {
      let scopes = [];
      try {
        scopes = JSON.parse(row.scopes || "[]") || [];
      } catch (_error) {
        scopes = [];
      }
      return {
        id: row.id,
        label: row.label,
        scopes,
        owner_id: row.owner_id,
        created_at: row.created_at,
        last_used_at: row.last_used_at,
        key_hint: "••••••••" + String(row.key_hash || "").slice(-4),
      };
    }),
  };
}

async function revokeApiKey(env, keyId, user) {
  cloudSchema();
  requireUser(user, "请先登录后再撤销 API Key");
  const res = await query(env, "SELECT * FROM api_keys WHERE id = ?", [keyId]);
  const row = res.rows[0];
  if (!row) throw new AppError("API Key 不存在", "not_found", 404);
  if (row.owner_id !== user.id && !isAdmin(user)) throw new AppError("你没有权限撤销这个 API Key", "forbidden", 403);
  await query(env, "DELETE FROM api_keys WHERE id = ?", [keyId]);
  return { ok: true };
}

// ---------------------------------------------------- payments (simulation)
function orderPayload(row) {
  let items = [];
  let metadata = {};
  try {
    items = JSON.parse(row.items || "[]") || [];
  } catch (_error) {
    items = [];
  }
  try {
    metadata = row.metadata ? JSON.parse(row.metadata) : {};
  } catch (_error) {
    metadata = {};
  }
  return {
    id: row.id,
    number: row.number,
    owner_id: row.owner_id,
    status: row.status,
    amount: row.amount,
    currency: row.currency,
    items,
    metadata,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function createOrder(env, user, payload) {
  cloudSchema();
  requireUser(user, "请先登录后再使用支付功能");
  payload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const items = payload.items;
  if (!Array.isArray(items) || !items.length) throw new AppError("订单 items 不能为空");
  const currency = (String(payload.currency || "usd").toLowerCase().slice(0, 3)) || "usd";
  const cleanItems = [];
  let amount = 0;
  for (const item of items.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const unit = Math.max(0, Math.trunc(Number(item.unit_amount || 0)) || 0);
    const quantity = Math.max(1, Math.trunc(Number(item.quantity || 1)) || 1);
    cleanItems.push({
      sku: String(item.sku || "").trim().slice(0, 80),
      label: String(item.label || "").trim().slice(0, 120),
      unit_amount: unit,
      quantity,
    });
    amount += unit * quantity;
  }
  if (amount <= 0) throw new AppError("订单金额必须大于 0");
  const idempotency = String(payload.idempotency_key || "").trim().slice(0, 120);
  const number = idempotency || "ord_" + uuidHex(12);
  const orderId = "ord_" + uuidHex(12);
  const now = nowIso();
  const existing = await query(env, "SELECT 1 AS x FROM orders WHERE number = ?", [number]);
  if (existing.rows.length) throw new AppError("重复的 idempotency_key，订单已存在", "duplicate_order", 409);
  await query(
    env,
    "INSERT INTO orders(id, number, owner_id, status, amount, currency, items, metadata, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    [
      orderId,
      number,
      user.id,
      "succeeded",
      amount,
      currency,
      JSON.stringify(cleanItems),
      JSON.stringify(payload.metadata && typeof payload.metadata === "object" ? payload.metadata : {}),
      now,
      now,
    ],
  );
  const rowRes = await query(env, "SELECT * FROM orders WHERE id = ?", [orderId]);
  return { order: orderPayload(rowRes.rows[0]), note: "本地模拟支付：未发生真实扣款（官方对应 Stripe）。" };
}

async function listOrders(env, user) {
  cloudSchema();
  requireUser(user, "请先登录后再使用支付功能");
  const res = isAdmin(user)
    ? await query(env, "SELECT * FROM orders ORDER BY created_at DESC")
    : await query(env, "SELECT * FROM orders WHERE owner_id = ? ORDER BY created_at DESC", [user.id]);
  return { orders: res.rows.map(orderPayload) };
}

async function getOrder(env, orderId, user) {
  cloudSchema();
  requireUser(user, "请先登录后再使用支付功能");
  const res = await query(env, "SELECT * FROM orders WHERE id = ?", [orderId]);
  const row = res.rows[0];
  if (!row) throw new AppError("订单不存在", "not_found", 404);
  if (row.owner_id !== user.id && !isAdmin(user)) throw new AppError("你没有权限查看这个订单", "forbidden", 403);
  return { order: orderPayload(row) };
}

function subscriptionPayload(row) {
  return {
    id: row.id,
    owner_id: row.owner_id,
    plan: row.plan,
    status: row.status,
    current_period_end: row.current_period_end,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function createSubscription(env, user, payload) {
  cloudSchema();
  requireUser(user, "请先登录后再使用支付功能");
  payload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const plan = String(payload.plan || "basic").trim().slice(0, 40) || "basic";
  const subId = "sub_" + uuidHex(12);
  const now = new Date();
  const periodEnd = isoSeconds(new Date(now.getTime() + 30 * 86_400_000));
  const nowText = isoSeconds(now);
  await query(
    env,
    "INSERT INTO subscriptions(id, owner_id, plan, status, current_period_end, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    [subId, user.id, plan, "active", periodEnd, nowText, nowText],
  );
  const rowRes = await query(env, "SELECT * FROM subscriptions WHERE id = ?", [subId]);
  return { subscription: subscriptionPayload(rowRes.rows[0]), note: "本地模拟订阅：未发生真实扣款（官方对应 Stripe Billing）。" };
}

async function listSubscriptions(env, user) {
  cloudSchema();
  requireUser(user, "请先登录后再使用支付功能");
  const res = isAdmin(user)
    ? await query(env, "SELECT * FROM subscriptions ORDER BY created_at DESC")
    : await query(env, "SELECT * FROM subscriptions WHERE owner_id = ? ORDER BY created_at DESC", [user.id]);
  return { subscriptions: res.rows.map(subscriptionPayload) };
}

async function cancelSubscription(env, subId, user) {
  cloudSchema();
  requireUser(user, "请先登录后再使用支付功能");
  const res = await query(env, "SELECT * FROM subscriptions WHERE id = ?", [subId]);
  const row = res.rows[0];
  if (!row) throw new AppError("订阅不存在", "not_found", 404);
  if (row.owner_id !== user.id && !isAdmin(user)) throw new AppError("你没有权限取消这个订阅", "forbidden", 403);
  await query(env, "UPDATE subscriptions SET status = ?, updated_at = ? WHERE id = ?", ["canceled", nowIso(), subId]);
  const next = await query(env, "SELECT * FROM subscriptions WHERE id = ?", [subId]);
  return { subscription: subscriptionPayload(next.rows[0]) };
}

// ------------------------------------------------------------------- routing
function decodePart(part) {
  try {
    return decodeURIComponent(part);
  } catch (_error) {
    return part;
  }
}

function splitParts(path) {
  return String(path || "").split("/").filter(Boolean).map(decodePart);
}

function bearerToken(headers) {
  const raw = String((headers && headers.authorization) || "");
  return raw.toLowerCase().startsWith("bearer ") ? raw.slice(7).trim() : "";
}

async function route(method, path, params, body, headers, env) {
  const parts = splitParts(path);
  const token = bearerToken(headers);

  if (parts.length === 1 && parts[0] === "health" && method === "GET") {
    return {
      status: 200,
      body: {
        ok: true,
        project: PID,
        cloud: publicSchema(),
        runtime: RUNTIME,
        database: String(env.TURSO_DATABASE_URL || "").trim() ? "turso" : "unconfigured",
      },
    };
  }

  if (parts.length === 2 && parts[0] === "auth") {
    const action = parts[1];
    if (action === "register" && method === "POST") return { status: 201, body: await register(env, body) };
    if (action === "login" && method === "POST") return { status: 200, body: await login(env, body) };
    if (action === "logout" && method === "POST") return { status: 200, body: await logout(env, token) };
    if (action === "me" && method === "GET") {
      const user = await authenticate(env, token);
      if (!user) throw new AppError("请先登录", "unauthorized", 401);
      return { status: 200, body: { user } };
    }
  }

  if ((parts.length === 2 || parts.length === 3) && parts[0] === "auth" && parts[1] === "api-keys") {
    const user = await authenticate(env, token);
    if (method === "GET" && parts.length === 2) return { status: 200, body: await listApiKeys(env, user) };
    if (method === "POST" && parts.length === 2) {
      requireScope(user, "write");
      return { status: 201, body: await createApiKey(env, user, body) };
    }
    if (method === "DELETE" && parts.length === 3) {
      requireScope(user, "write");
      return { status: 200, body: await revokeApiKey(env, parts[2], user) };
    }
  }

  if ((parts.length === 2 || parts.length === 3) && parts[0] === "collections") {
    const name = parts[1];
    const user = await authenticate(env, token);
    if (parts.length === 2) {
      if (method === "GET") {
        requireScope(user, "read");
        return { status: 200, body: await listRecords(env, name, user, params) };
      }
      if (method === "POST") {
        requireScope(user, "write");
        return { status: 201, body: await createRecord(env, name, user, body) };
      }
    }
    if (parts.length === 3) {
      if (method === "PATCH" || method === "PUT") {
        requireScope(user, "write");
        return { status: 200, body: await updateRecord(env, name, parts[2], user, body) };
      }
      if (method === "DELETE") {
        requireScope(user, "write");
        return { status: 200, body: await deleteRecord(env, name, parts[2], user) };
      }
    }
  }

  if (parts.length === 1 && parts[0] === "events") {
    if (method === "POST") {
      const user = await authenticate(env, token);
      requireScope(user, "write");
      return { status: 201, body: await trackEvent(env, body, user) };
    }
    if (method === "GET") return { status: 200, body: await eventSummary(env) };
  }

  if (parts[0] === "payments") {
    if (parts.length === 2 && parts[1] === "orders") {
      const user = await authenticate(env, token);
      if (method === "GET") {
        requireScope(user, "read");
        return { status: 200, body: await listOrders(env, user) };
      }
      if (method === "POST") {
        requireScope(user, "write");
        return { status: 201, body: await createOrder(env, user, body) };
      }
    }
    if (parts.length === 3 && parts[1] === "orders" && method === "GET") {
      const user = await authenticate(env, token);
      requireScope(user, "read");
      return { status: 200, body: await getOrder(env, parts[2], user) };
    }
    if (parts.length === 2 && parts[1] === "subscriptions") {
      const user = await authenticate(env, token);
      if (method === "GET") {
        requireScope(user, "read");
        return { status: 200, body: await listSubscriptions(env, user) };
      }
      if (method === "POST") {
        requireScope(user, "write");
        return { status: 201, body: await createSubscription(env, user, body) };
      }
    }
    if (parts.length === 4 && parts[1] === "subscriptions" && parts[3] === "cancel" && method === "POST") {
      const user = await authenticate(env, token);
      requireScope(user, "write");
      return { status: 200, body: await cancelSubscription(env, parts[2], user) };
    }
  }

  if (parts[0] === "storage") {
    throw new AppError(
      "云端部署暂不提供对象存储；请在本地预览中使用 Atoms.storage，或接入外部对象存储。",
      "storage_remote_unsupported",
      501,
    );
  }

  throw new AppError("运行时接口不存在", "not_found", 404);
}

async function dispatch(method, path, params, body, headers, env) {
  try {
    return await route(method, path, params, body, headers, env);
  } catch (error) {
    if (error instanceof AppError) return { status: error.status, body: error.toJSON() };
    const message = error && error.message ? error.message : String(error);
    return { status: 500, body: { error: { message: "云端函数内部错误：" + message, code: "internal" } } };
  }
}

// -------------------------------------------------------------- HTTP handlers
const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function staticResponse(request, asset) {
  const headers = {
    "Content-Type": asset.type,
    "Cache-Control": "public, max-age=0, must-revalidate",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };
  const bytes = base64ToBytes(asset.b64);
  headers["Content-Length"] = String(bytes.length);
  return new Response(request.method === "HEAD" ? null : bytes, { status: 200, headers });
}

async function handleRuntime(request, url, env) {
  const method = request.method.toUpperCase();
  const rawPath = url.pathname || "/api/atoms";
  const params = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (key !== "p") params[key] = value;
  }
  let runtimePath;
  if (url.searchParams.has("p")) {
    runtimePath = url.searchParams.getAll("p").slice(-1)[0] || "";
  } else {
    const rest = rawPath.slice("/api/atoms".length).replace(/^\/+/, "");
    runtimePath = "/" + rest;
  }
  runtimePath = "/" + String(runtimePath).replace(/^\/+/, "");

  let rawBody = "";
  try {
    rawBody = await request.text();
  } catch (_error) {
    rawBody = "";
  }
  if (rawBody.length > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: { message: "请求体过大（上限 2 MB）", code: "payload_too_large" } });
  }
  let body = {};
  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed;
    } catch (_error) {
      return jsonResponse(400, { error: { message: "请求体不是有效的 JSON", code: "invalid_json" } });
    }
  }

  const headers = { authorization: request.headers.get("authorization") || "" };
  const result = await dispatch(method, runtimePath, params, body, headers, env);
  return jsonResponse(result.status, result.body);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const rawPath = url.pathname || "/";
    const method = request.method.toUpperCase();

    try {
      if (rawPath === "/healthz" && (method === "GET" || method === "HEAD")) {
        const payload = {
          ok: true,
          service: "atlas-crm",
          runtime: RUNTIME,
          database: String(env.TURSO_DATABASE_URL || "").trim() ? "turso" : "unconfigured",
        };
        if (method === "HEAD") return new Response(null, { status: 200, headers: JSON_HEADERS });
        return jsonResponse(200, payload);
      }

      if (rawPath === "/api/atoms" || rawPath.startsWith("/api/atoms/")) {
        return await handleRuntime(request, url, env);
      }

      if (method !== "GET" && method !== "HEAD") {
        return new Response(
          JSON.stringify({ error: { message: "不支持的请求方法", code: "method_not_allowed" } }),
          { status: 405, headers: { ...JSON_HEADERS, Allow: "GET, HEAD" } },
        );
      }

      const asset = STATIC_FILES[rawPath];
      if (!asset) return jsonResponse(404, { error: { message: "页面不存在", code: "not_found" } });
      return staticResponse(request, asset);
    } catch (_error) {
      return jsonResponse(500, { error: { message: "服务器内部错误", code: "internal" } });
    }
  },
};
