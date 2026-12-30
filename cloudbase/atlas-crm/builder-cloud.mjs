// Project-level Atoms Cloud runtime for the Atoms Builder cloud function (phase 2).
//
// Semantics mirror app/cloud.py (the local SQLite runtime), but every project's
// data lives in shared Turso tables with the `atoms_cloud_` prefix and is always
// scoped by project_id. No CRM table (users/sessions/records/...) is touched.
//
// Endpoints are mounted by builder.mjs under /builder/runtime:
//   * /builder/runtime/preview/<pid>/api/...  owner-authenticated preview
//   * /builder/runtime/p/<slug>/api/...       public only while publish is live
// The runtime itself authenticates project users with bearer tokens (sessions
// or atoms_sk_ API keys); platform login is only the preview gateway.

import { pbkdf2 as pbkdf2Callback, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

import { EngineError, nowIso } from "./builder-engine.mjs";
import { batch, query, sha256 } from "./builder-store.mjs";

const pbkdf2 = promisify(pbkdf2Callback);

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 120_000;
const PBKDF2_PREFIX = "pbkdf2_sha256$";
const MAX_OBJECT_BYTES = 2_000_000;
const MAX_TOTAL_OBJECT_BYTES = 30_000_000;
const STORAGE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const API_KEY_PREFIX = "atoms_sk_";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function cloudError(message, code = "error", status = 400) {
  return new EngineError(message, code, status);
}

function randomHex(length) {
  return randomBytes(length).toString("hex");
}

function uuidHex(length) {
  return randomHex(Math.ceil(length / 2)).slice(0, length);
}

function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64url");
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

async function hashPassword(password, saltHex, iterations = PBKDF2_ITERATIONS) {
  const derived = await pbkdf2(String(password), Buffer.from(saltHex, "hex"), iterations, 32, "sha256");
  return derived.toString("hex");
}

async function newPasswordHash(password) {
  const salt = randomHex(16);
  const hash = await hashPassword(password, salt, PBKDF2_ITERATIONS);
  // Same storage format as app/cloud.py (plain hex PBKDF2-SHA256 with 120k iterations).
  return { salt, stored: hash };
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

function bearerToken(request) {
  const authz = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authz);
  return match ? match[1].trim() : "";
}

async function readJsonBody(request) {
  const text = await request.text();
  if (!text || !text.trim()) return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch (_error) {
    throw cloudError("请求体不是合法的 JSON", "invalid_json", 400);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw cloudError("请求体必须是 JSON 对象", "invalid_json", 400);
  }
  return data;
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function publicUser(row) {
  return { id: row.id, email: row.email, name: row.name, role: row.role, created_at: row.created_at };
}

function parseJsonValue(raw, fallback) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  try {
    const value = JSON.parse(raw);
    return value === null || value === undefined ? fallback : value;
  } catch (_error) {
    return fallback;
  }
}

export function publicCloudSchema(schema) {
  if (!schema || typeof schema !== "object" || !schema.enabled) return { enabled: false, auth: false, collections: [] };
  return {
    enabled: true,
    app_name: schema.app_name || "App",
    auth: Boolean(schema.auth),
    collections: (schema.collections || []).map((col) => ({
      name: col.name,
      label: col.label || col.name,
      auth_required: col.auth_required !== false,
      fields: (col.fields || []).map((f) => f.name),
    })),
  };
}

function ensureEnabled(schema) {
  if (!schema || !schema.enabled) throw cloudError("这个项目还没有启用 Atoms Cloud 后端", "cloud_disabled", 400);
  return schema;
}

function collectionOf(schema, name) {
  for (const col of schema.collections || []) {
    if (col.name === name) return col;
  }
  throw cloudError(`数据集合不存在：${name}`, "collection_not_found", 404);
}

function requireUser(user, message = "请先登录") {
  if (!user) throw cloudError(message, "unauthorized", 401);
  return user;
}

function isAdmin(user) {
  return Boolean(user && user.role === "owner");
}

function requireScope(user, action) {
  if (!user || user.auth_type !== "api_key") return;
  const scopes = Array.isArray(user.api_scopes) ? user.api_scopes : [];
  if (!scopes.includes(action)) throw cloudError(`这个 API Key 没有「${action}」权限`, "forbidden", 403);
}

// ---------------------------------------------------------------------------
// Runtime auth (project-level users, sessions, API keys)
// ---------------------------------------------------------------------------
async function issueSession(env, pid, userId) {
  const token = base64Url(randomBytes(32));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await query(
    env,
    "INSERT INTO atoms_cloud_sessions(project_id, token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?,?)",
    [pid, sha256(token), userId, isoSeconds(now), isoSeconds(expires)],
  );
  return token;
}

export async function cloudAuthenticate(env, pid, token) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  const tokenHash = sha256(raw);
  const sessionRes = await query(
    env,
    "SELECT u.*, s.expires_at AS session_expires_at FROM atoms_cloud_sessions s JOIN atoms_cloud_users u ON u.project_id = s.project_id AND u.id = s.user_id WHERE s.project_id = ? AND s.token_hash = ?",
    [pid, tokenHash],
  );
  const row = sessionRes.rows[0];
  if (row) {
    if (String(row.session_expires_at) < nowIso()) {
      await query(env, "DELETE FROM atoms_cloud_sessions WHERE project_id = ? AND token_hash = ?", [pid, tokenHash]).catch(() => {});
      return null;
    }
    return publicUser(row);
  }
  const keyRes = await query(env, "SELECT * FROM atoms_cloud_api_keys WHERE project_id = ? AND key_hash = ?", [pid, tokenHash]);
  const apiRow = keyRes.rows[0];
  if (!apiRow) return null;
  await query(env, "UPDATE atoms_cloud_api_keys SET last_used_at = ? WHERE project_id = ? AND id = ?", [nowIso(), pid, apiRow.id]);
  const userRes = await query(env, "SELECT * FROM atoms_cloud_users WHERE project_id = ? AND id = ?", [pid, apiRow.owner_id]);
  const userRow = userRes.rows[0];
  if (!userRow) return null;
  const user = publicUser(userRow);
  user.auth_type = "api_key";
  user.api_key_id = apiRow.id;
  const scopes = parseJsonValue(apiRow.scopes, []);
  user.api_scopes = Array.isArray(scopes) ? scopes : [];
  return user;
}

async function register(env, pid, schema, payload) {
  if (!schema.auth) throw cloudError("这个项目未开启身份验证", "auth_disabled", 400);
  const email = String(payload.email || "").trim().toLowerCase();
  const password = String(payload.password || "");
  const name = String(payload.name || "").trim().slice(0, 40) || email.split("@")[0];
  if (!EMAIL_RE.test(email)) throw cloudError("请输入有效的邮箱地址", "invalid_email", 400);
  if (password.length < 6) throw cloudError("密码至少需要 6 位", "weak_password", 400);
  if (password.length > 128) throw cloudError("密码过长", "weak_password", 400);
  const existing = await query(env, "SELECT 1 AS x FROM atoms_cloud_users WHERE project_id = ? AND email = ?", [pid, email]);
  if (existing.rows.length) throw cloudError("这个邮箱已经注册过了，请直接登录", "email_exists", 409);
  const countRes = await query(env, "SELECT COUNT(*) AS n FROM atoms_cloud_users WHERE project_id = ?", [pid]);
  const role = Number(countRes.rows[0] && countRes.rows[0].n) === 0 ? "owner" : "member";
  const userId = "usr_" + uuidHex(10);
  const { salt, stored } = await newPasswordHash(password);
  const stamp = nowIso();
  const token = base64Url(randomBytes(32));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  try {
    await batch(env, [
      [
        "INSERT INTO atoms_cloud_users(project_id, id, email, name, password_hash, salt, role, created_at) VALUES (?,?,?,?,?,?,?,?)",
        [pid, userId, email, name, stored, salt, role, stamp],
      ],
      [
        "INSERT INTO atoms_cloud_sessions(project_id, token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?,?)",
        [pid, sha256(token), userId, isoSeconds(now), isoSeconds(expires)],
      ],
    ]);
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) throw cloudError("这个邮箱已经注册过了，请直接登录", "email_exists", 409);
    throw error;
  }
  return { token, user: { id: userId, email, name, role, created_at: stamp } };
}

async function login(env, pid, schema, payload) {
  if (!schema.auth) throw cloudError("这个项目未开启身份验证", "auth_disabled", 400);
  const email = String(payload.email || "").trim().toLowerCase();
  const password = String(payload.password || "");
  const res = await query(env, "SELECT * FROM atoms_cloud_users WHERE project_id = ? AND email = ?", [pid, email]);
  const row = res.rows[0];
  const invalid = () => cloudError("邮箱或密码不正确", "invalid_credentials", 401);
  if (!row) throw invalid();
  const ok = await verifyPassword(password, row.salt, row.password_hash);
  if (!ok) throw invalid();
  const token = await issueSession(env, pid, row.id);
  return { token, user: publicUser(row) };
}

// ---------------------------------------------------------------------------
// Records / collections
// ---------------------------------------------------------------------------
function coerceValue(field, value) {
  const ftype = field.type;
  const name = field.name;
  if (ftype === "number") {
    if (value === null || typeof value === "boolean") {
      if (field.required) throw cloudError(`字段「${field.label}」需要填写数字`, "error", 400);
      return value === null || value === undefined ? 0 : value;
    }
    const raw = typeof value === "string" && value.trim() === "" ? NaN : value;
    const number = typeof raw === "number" ? raw : Number(raw);
    if (Number.isNaN(number)) throw cloudError(`字段「${field.label}」需要数字`, "error", 400);
    if (!Number.isFinite(number)) throw cloudError(`字段「${field.label}」需要有效数字`, "error", 400);
    if (Number.isInteger(number)) return number;
    return Math.round(number * 100) / 100;
  }
  if (ftype === "boolean") {
    if (typeof value === "boolean") return value;
    if (typeof value === "string" && ["true", "false"].includes(value.toLowerCase())) return value.toLowerCase() === "true";
    if (value === 0 || value === 1) return Boolean(value);
    throw cloudError(`字段「${field.label}」需要布尔值`, "error", 400);
  }
  const text = value === null || value === undefined ? "" : String(value).trim();
  const limit = ftype === "email" || ftype === "date" ? 200 : 4000;
  if (text.length > limit) throw cloudError(`字段「${field.label}」内容过长（最多 ${limit} 字）`, "error", 400);
  if (ftype === "email" && text && !EMAIL_RE.test(text)) throw cloudError(`字段「${field.label}」不是有效的邮箱地址`, "error", 400);
  if (Array.isArray(field.options) && field.options.length && text && !field.options.includes(text)) {
    throw cloudError(`字段「${field.label}」只能取：${field.options.join("、")}`, "error", 400);
  }
  return text;
}

function validateData(col, payload, partial = false) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw cloudError("请求体必须是 JSON 对象", "error", 400);
  const fields = {};
  for (const field of col.fields || []) fields[field.name] = field;
  const ignore = new Set(["id", "owner_id", "_owner", "created_at", "updated_at"]);
  if (col.owner_field) ignore.add(col.owner_field);
  const clean = {};
  for (const [key, value] of Object.entries(payload)) {
    if (ignore.has(key)) continue;
    if (!Object.prototype.hasOwnProperty.call(fields, key)) {
      throw cloudError(`未知字段：${key}（集合 ${col.name} 支持：${Object.keys(fields).join("、")}）`, "error", 400);
    }
    const field = fields[key];
    if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
      if (field.required) throw cloudError(`字段「${field.label}」为必填项`, "error", 400);
      clean[key] = field.type === "number" ? 0 : (field.type === "boolean" ? false : "");
    } else {
      clean[key] = coerceValue(field, value);
    }
  }
  if (!partial) {
    for (const field of Object.values(fields)) {
      if (field.required && (!Object.prototype.hasOwnProperty.call(clean, field.name) || clean[field.name] === "" || clean[field.name] === null)) {
        throw cloudError(`字段「${field.label}」为必填项`, "error", 400);
      }
    }
  }
  return clean;
}

function rowToRecord(row) {
  const data = parseJsonValue(row.data, {});
  const record = { id: row.id, owner_id: row.owner_id };
  if (data && typeof data === "object" && !Array.isArray(data)) Object.assign(record, data);
  record.created_at = row.created_at;
  record.updated_at = row.updated_at;
  return record;
}

async function listRecords(env, pid, schema, name, user, params) {
  const col = collectionOf(schema, name);
  if ((col.auth_required || !col.public_read || col.owner_field) && !user) {
    throw cloudError("请先登录后再查看数据", "unauthorized", 401);
  }
  let sql = "SELECT * FROM atoms_cloud_records WHERE project_id = ? AND collection = ?";
  const args = [pid, name];
  if (col.owner_field && !isAdmin(user)) {
    sql += " AND owner_id = ?";
    args.push(user.id);
  }
  const res = await query(env, `${sql} ORDER BY created_at DESC, rowid DESC`, args);
  let records = res.rows.map(rowToRecord);
  const known = new Set((col.fields || []).map((f) => f.name));
  const stringify = (value) => {
    if (value === null || value === undefined) return "";
    if (value === true) return "True";
    if (value === false) return "False";
    return String(value);
  };
  for (const [key, value] of Object.entries(params || {})) {
    if (!key.startsWith("filter.")) continue;
    const field = key.slice("filter.".length);
    if (!known.has(field)) continue;
    records = records.filter((r) => stringify(r[field]) === String(value));
  }
  const rawLimit = params && params.limit !== undefined ? String(params.limit).trim() : "500";
  let limit = /^[-+]?\d+$/.test(rawLimit) ? Number.parseInt(rawLimit, 10) : 500;
  limit = Math.max(1, Math.min(500, limit));
  return { records: records.slice(0, limit), total: records.length, collection: name };
}

async function createRecord(env, pid, schema, name, user, payload) {
  const col = collectionOf(schema, name);
  if (col.auth_required || col.owner_field || !(col.public_write && !col.auth_required)) {
    requireUser(user, "请先登录后再写入数据");
  }
  const data = validateData(col, payload, false);
  const recordId = "rec_" + uuidHex(12);
  const now = nowIso();
  await query(
    env,
    "INSERT INTO atoms_cloud_records(project_id, id, collection, owner_id, data, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    [pid, recordId, name, user ? user.id : null, JSON.stringify(data), now, now],
  );
  const res = await query(env, "SELECT * FROM atoms_cloud_records WHERE project_id = ? AND id = ?", [pid, recordId]);
  return { record: rowToRecord(res.rows[0]) };
}

async function updateRecord(env, pid, schema, name, recordId, user, payload) {
  const col = collectionOf(schema, name);
  const res = await query(env, "SELECT * FROM atoms_cloud_records WHERE project_id = ? AND id = ? AND collection = ?", [pid, recordId, name]);
  const row = res.rows[0];
  if (!row) throw cloudError("记录不存在", "not_found", 404);
  if (col.owner_field) {
    requireUser(user, "请先登录后再修改数据");
    if (row.owner_id !== user.id && !isAdmin(user)) throw cloudError("你没有权限修改这条记录", "forbidden", 403);
  } else if (col.auth_required || !col.public_write) {
    requireUser(user, "请先登录后再修改数据");
  }
  const existing = parseJsonValue(row.data, {});
  const patch = validateData(col, payload, true);
  const merged = { ...(existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {}), ...patch };
  const full = validateData(col, merged, false);
  const now = nowIso();
  await query(env, "UPDATE atoms_cloud_records SET data = ?, updated_at = ? WHERE project_id = ? AND id = ?", [JSON.stringify(full), now, pid, recordId]);
  const updated = await query(env, "SELECT * FROM atoms_cloud_records WHERE project_id = ? AND id = ?", [pid, recordId]);
  return { record: rowToRecord(updated.rows[0]) };
}

async function deleteRecord(env, pid, schema, name, recordId, user) {
  const col = collectionOf(schema, name);
  const res = await query(env, "SELECT * FROM atoms_cloud_records WHERE project_id = ? AND id = ? AND collection = ?", [pid, recordId, name]);
  const row = res.rows[0];
  if (!row) throw cloudError("记录不存在", "not_found", 404);
  if (col.owner_field) {
    requireUser(user, "请先登录后再删除数据");
    if (row.owner_id !== user.id && !isAdmin(user)) throw cloudError("你没有权限删除这条记录", "forbidden", 403);
  } else if (col.auth_required || !col.public_write) {
    requireUser(user, "请先登录后再删除数据");
  }
  await query(env, "DELETE FROM atoms_cloud_records WHERE project_id = ? AND id = ?", [pid, recordId]);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
async function trackEvent(env, pid, payload, user) {
  const name = String(payload.name || "").trim().slice(0, 80);
  if (!name) throw cloudError("事件名称不能为空", "error", 400);
  const props = payload.props && typeof payload.props === "object" && !Array.isArray(payload.props) ? payload.props : {};
  const rawProps = JSON.stringify(props);
  if (rawProps.length > 4000) throw cloudError("事件属性过大", "error", 400);
  await query(
    env,
    "INSERT INTO atoms_cloud_events(project_id, id, name, props, user_id, created_at) VALUES (?,?,?,?,?,?)",
    [pid, "evt_" + uuidHex(12), name, rawProps, user ? user.id : null, nowIso()],
  );
  return { ok: true };
}

async function eventSummary(env, pid) {
  const res = await query(env, "SELECT name, COUNT(*) AS n FROM atoms_cloud_events WHERE project_id = ? GROUP BY name ORDER BY n DESC", [pid]);
  return { events: res.rows.map((row) => ({ name: row.name, count: Number(row.n) || 0 })) };
}

// ---------------------------------------------------------------------------
// Object storage (small files stored base64 in Turso)
// ---------------------------------------------------------------------------
function safeObjectKey(rawKey) {
  const key = String(rawKey === null || rawKey === undefined ? "" : rawKey).trim().replace(/^\/+/, "");
  if (!STORAGE_KEY_RE.test(key) || key.includes("..")) {
    throw cloudError("对象 key 不合法（允许字母、数字、.、_、/、-，且不能以 / 或 .. 开头）", "error", 400);
  }
  return key;
}

function objectUrl(baseUrl, key) {
  return `${baseUrl}/storage/${key}`;
}

async function putObject(env, pid, user, payload, baseUrl) {
  requireUser(user, "请先登录后再上传文件");
  const key = safeObjectKey(payload.key);
  const mime = String(payload.mime || "application/octet-stream").slice(0, 120);
  const rawB64 = payload.data_base64;
  if (typeof rawB64 !== "string") throw cloudError("缺少 data_base64 字段", "error", 400);
  let data;
  try {
    data = Buffer.from(rawB64, "base64");
  } catch (_error) {
    throw cloudError("data_base64 不是合法的 base64 编码", "error", 400);
  }
  if (data.length > MAX_OBJECT_BYTES) throw cloudError("单个文件过大（最多 2 MB）", "error", 413);
  const totalRes = await query(env, "SELECT COALESCE(SUM(size), 0) AS n FROM atoms_cloud_objects WHERE project_id = ?", [pid]);
  const total = Number(totalRes.rows[0] && totalRes.rows[0].n) || 0;
  if (total + data.length > MAX_TOTAL_OBJECT_BYTES) throw cloudError("项目存储空间不足（总量最多 30 MB）", "error", 413);
  const objectId = "obj_" + uuidHex(12);
  try {
    await query(
      env,
      "INSERT INTO atoms_cloud_objects(project_id, id, key, owner_id, mime, size, data_b64, created_at) VALUES (?,?,?,?,?,?,?,?)",
      [pid, objectId, key, user.id, mime, data.length, data.toString("base64"), nowIso()],
    );
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) throw cloudError("该 key 已存在，请改用新 key 或先删除", "object_exists", 409);
    throw error;
  }
  return { object: { id: objectId, key, size: data.length, mime, owner_id: user.id, url: objectUrl(baseUrl, key) } };
}

async function listObjects(env, pid, user, params, baseUrl) {
  requireUser(user, "请先登录后再查看文件");
  let sql = "SELECT * FROM atoms_cloud_objects WHERE project_id = ?";
  const args = [pid];
  if (!isAdmin(user)) {
    sql += " AND owner_id = ?";
    args.push(user.id);
  }
  const prefix = String((params && params.prefix) || "").replace(/^\/+/, "");
  if (prefix) {
    sql += " AND key LIKE ?";
    args.push(prefix + "%");
  }
  const res = await query(env, `${sql} ORDER BY created_at DESC`, args);
  const objects = res.rows.map((row) => ({
    id: row.id,
    key: row.key,
    owner_id: row.owner_id,
    mime: row.mime,
    size: Number(row.size) || 0,
    created_at: row.created_at,
    url: objectUrl(baseUrl, row.key),
  }));
  return { objects, total: objects.length };
}

async function getObject(env, pid, rawKey) {
  const key = safeObjectKey(rawKey);
  const res = await query(env, "SELECT mime, data_b64 FROM atoms_cloud_objects WHERE project_id = ? AND key = ?", [pid, key]);
  const row = res.rows[0];
  if (!row) throw cloudError("对象不存在", "not_found", 404);
  return { data: Buffer.from(String(row.data_b64 || ""), "base64"), mime: row.mime || "application/octet-stream", key };
}

async function deleteObject(env, pid, user, rawKey) {
  requireUser(user, "请先登录后再删除文件");
  const key = safeObjectKey(rawKey);
  const res = await query(env, "SELECT owner_id FROM atoms_cloud_objects WHERE project_id = ? AND key = ?", [pid, key]);
  const row = res.rows[0];
  if (!row) throw cloudError("对象不存在", "not_found", 404);
  if (row.owner_id !== user.id && !isAdmin(user)) throw cloudError("你没有权限删除这个文件", "forbidden", 403);
  await query(env, "DELETE FROM atoms_cloud_objects WHERE project_id = ? AND key = ?", [pid, key]);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------
async function listApiKeys(env, pid, user) {
  requireUser(user, "请先登录后再查看 API Key");
  const res = isAdmin(user)
    ? await query(env, "SELECT * FROM atoms_cloud_api_keys WHERE project_id = ? ORDER BY created_at DESC", [pid])
    : await query(env, "SELECT * FROM atoms_cloud_api_keys WHERE project_id = ? AND owner_id = ? ORDER BY created_at DESC", [pid, user.id]);
  const keys = res.rows.map((row) => {
    const scopes = parseJsonValue(row.scopes, []);
    return {
      id: row.id,
      label: row.label,
      scopes: Array.isArray(scopes) ? scopes : [],
      owner_id: row.owner_id,
      created_at: row.created_at,
      last_used_at: row.last_used_at,
      key_hint: "••••••••" + String(row.key_hash || "").slice(-4),
    };
  });
  return { api_keys: keys };
}

async function createApiKey(env, pid, user, payload) {
  requireUser(user, "请先登录后再创建 API Key");
  const input = payload && typeof payload === "object" ? payload : {};
  const label = String(input.label || "API Key").trim().slice(0, 40) || "API Key";
  let scopes = input.scopes;
  if (scopes === undefined || scopes === null) scopes = ["read", "write"];
  if (!Array.isArray(scopes)) throw cloudError("scopes 必须是数组", "error", 400);
  scopes = scopes.map((s) => String(s).trim().slice(0, 24)).filter(Boolean);
  if (!scopes.length) throw cloudError("scopes 不能为空", "error", 400);
  const plaintext = API_KEY_PREFIX + randomBytes(24).toString("base64url");
  const keyId = "key_" + uuidHex(12);
  const stamp = nowIso();
  await query(
    env,
    "INSERT INTO atoms_cloud_api_keys(project_id, id, key_hash, label, scopes, owner_id, created_at) VALUES (?,?,?,?,?,?,?)",
    [pid, keyId, sha256(plaintext), label, JSON.stringify(scopes), user.id, stamp],
  );
  return { api_key: { id: keyId, label, scopes, owner_id: user.id, created_at: stamp, secret: plaintext } };
}

async function revokeApiKey(env, pid, user, keyId) {
  requireUser(user, "请先登录后再撤销 API Key");
  const res = await query(env, "SELECT * FROM atoms_cloud_api_keys WHERE project_id = ? AND id = ?", [pid, keyId]);
  const row = res.rows[0];
  if (!row) throw cloudError("API Key 不存在", "not_found", 404);
  if (row.owner_id !== user.id && !isAdmin(user)) throw cloudError("你没有权限撤销这个 API Key", "forbidden", 403);
  await query(env, "DELETE FROM atoms_cloud_api_keys WHERE project_id = ? AND id = ?", [pid, keyId]);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Payments (explicit simulations, no real charge)
// ---------------------------------------------------------------------------
function toInt(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.trunc(num);
}

function orderPayload(row) {
  const items = parseJsonValue(row.items, []);
  const metadata = parseJsonValue(row.metadata, {});
  return {
    id: row.id,
    number: row.number,
    owner_id: row.owner_id,
    status: row.status,
    amount: Number(row.amount) || 0,
    currency: row.currency,
    items: Array.isArray(items) ? items : [],
    metadata,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function createOrder(env, pid, user, payload) {
  requireUser(user, "请先登录后再使用支付功能");
  const items = payload.items;
  if (!Array.isArray(items) || !items.length) throw cloudError("订单 items 不能为空", "error", 400);
  const currency = (String(payload.currency || "usd").toLowerCase().slice(0, 3)) || "usd";
  const cleanItems = [];
  let amount = 0;
  for (const item of items.slice(0, 50)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const unit = Math.max(0, toInt(item.unit_amount || 0, 0));
    const quantity = Math.max(1, toInt(item.quantity || 1, 1));
    cleanItems.push({
      sku: String(item.sku || "").trim().slice(0, 80),
      label: String(item.label || "").trim().slice(0, 120),
      unit_amount: unit,
      quantity,
    });
    amount += unit * quantity;
  }
  if (amount <= 0) throw cloudError("订单金额必须大于 0", "error", 400);
  const idempotency = String(payload.idempotency_key || "").trim().slice(0, 120);
  const number = idempotency || "ord_" + uuidHex(12);
  const orderId = "ord_" + uuidHex(12);
  const stamp = nowIso();
  const existing = await query(env, "SELECT 1 AS x FROM atoms_cloud_orders WHERE project_id = ? AND number = ?", [pid, number]);
  if (existing.rows.length) throw cloudError("重复的 idempotency_key，订单已存在", "duplicate_order", 409);
  try {
    await query(
      env,
      "INSERT INTO atoms_cloud_orders(project_id, id, number, owner_id, status, amount, currency, items, metadata, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      [pid, orderId, number, user.id, "succeeded", amount, currency, JSON.stringify(cleanItems), JSON.stringify(payload.metadata || {}), stamp, stamp],
    );
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) throw cloudError("重复的 idempotency_key，订单已存在", "duplicate_order", 409);
    throw error;
  }
  const res = await query(env, "SELECT * FROM atoms_cloud_orders WHERE project_id = ? AND id = ?", [pid, orderId]);
  return { order: orderPayload(res.rows[0]), note: "模拟支付：未发生真实扣款（官方对应 Stripe）。" };
}

async function listOrders(env, pid, user) {
  requireUser(user, "请先登录后再使用支付功能");
  const res = isAdmin(user)
    ? await query(env, "SELECT * FROM atoms_cloud_orders WHERE project_id = ? ORDER BY created_at DESC", [pid])
    : await query(env, "SELECT * FROM atoms_cloud_orders WHERE project_id = ? AND owner_id = ? ORDER BY created_at DESC", [pid, user.id]);
  return { orders: res.rows.map(orderPayload) };
}

async function getOrder(env, pid, user, orderId) {
  requireUser(user, "请先登录后再使用支付功能");
  const res = await query(env, "SELECT * FROM atoms_cloud_orders WHERE project_id = ? AND id = ?", [pid, orderId]);
  const row = res.rows[0];
  if (!row) throw cloudError("订单不存在", "not_found", 404);
  if (row.owner_id !== user.id && !isAdmin(user)) throw cloudError("你没有权限查看这个订单", "forbidden", 403);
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

async function createSubscription(env, pid, user, payload) {
  requireUser(user, "请先登录后再使用支付功能");
  const plan = String(payload.plan || "basic").trim().slice(0, 40) || "basic";
  const subId = "sub_" + uuidHex(12);
  const now = new Date();
  const periodEnd = isoSeconds(new Date(now.getTime() + 30 * 86_400_000));
  const stamp = isoSeconds(now);
  await query(
    env,
    "INSERT INTO atoms_cloud_subscriptions(project_id, id, owner_id, plan, status, current_period_end, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
    [pid, subId, user.id, plan, "active", periodEnd, stamp, stamp],
  );
  const res = await query(env, "SELECT * FROM atoms_cloud_subscriptions WHERE project_id = ? AND id = ?", [pid, subId]);
  return { subscription: subscriptionPayload(res.rows[0]), note: "模拟订阅：未发生真实扣款（官方对应 Stripe Billing）。" };
}

async function listSubscriptions(env, pid, user) {
  requireUser(user, "请先登录后再使用支付功能");
  const res = isAdmin(user)
    ? await query(env, "SELECT * FROM atoms_cloud_subscriptions WHERE project_id = ? ORDER BY created_at DESC", [pid])
    : await query(env, "SELECT * FROM atoms_cloud_subscriptions WHERE project_id = ? AND owner_id = ? ORDER BY created_at DESC", [pid, user.id]);
  return { subscriptions: res.rows.map(subscriptionPayload) };
}

async function cancelSubscription(env, pid, user, subId) {
  requireUser(user, "请先登录后再使用支付功能");
  const res = await query(env, "SELECT * FROM atoms_cloud_subscriptions WHERE project_id = ? AND id = ?", [pid, subId]);
  const row = res.rows[0];
  if (!row) throw cloudError("订阅不存在", "not_found", 404);
  if (row.owner_id !== user.id && !isAdmin(user)) throw cloudError("你没有权限取消这个订阅", "forbidden", 403);
  await query(env, "UPDATE atoms_cloud_subscriptions SET status = ?, updated_at = ? WHERE project_id = ? AND id = ?", ["canceled", nowIso(), pid, subId]);
  const updated = await query(env, "SELECT * FROM atoms_cloud_subscriptions WHERE project_id = ? AND id = ?", [pid, subId]);
  return { subscription: subscriptionPayload(updated.rows[0]) };
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------
export async function handleCloudRuntime(request, env, { projectId, schema, rest, method, baseUrl }) {
  const m = method === "HEAD" ? "GET" : method;
  const params = {};
  for (const [key, value] of new URL(request.url).searchParams) params[key] = value;
  const pid = projectId;
  const token = bearerToken(request);
  const authenticate = async () => {
    if (!schema || !schema.enabled) return null;
    return cloudAuthenticate(env, pid, token);
  };

  if (rest.length === 1 && rest[0] === "health" && m === "GET") {
    return jsonResponse(200, { ok: true, project: pid, cloud: publicCloudSchema(schema) });
  }

  // auth
  if (rest.length === 2 && rest[0] === "auth") {
    const action = rest[1];
    if (action === "register" && m === "POST") {
      ensureEnabled(schema);
      return jsonResponse(201, await register(env, pid, schema, await readJsonBody(request)));
    }
    if (action === "login" && m === "POST") {
      ensureEnabled(schema);
      return jsonResponse(200, await login(env, pid, schema, await readJsonBody(request)));
    }
    if (action === "logout" && m === "POST") {
      ensureEnabled(schema);
      if (token) await query(env, "DELETE FROM atoms_cloud_sessions WHERE project_id = ? AND token_hash = ?", [pid, sha256(token.trim())]);
      return jsonResponse(200, { ok: true });
    }
    if (action === "me" && m === "GET") {
      const user = await authenticate();
      if (!user) throw cloudError("请先登录", "unauthorized", 401);
      return jsonResponse(200, { user });
    }
  }

  // API keys
  if (rest[0] === "auth" && rest[1] === "api-keys" && (rest.length === 2 || rest.length === 3)) {
    if (m === "GET" && rest.length === 2) {
      ensureEnabled(schema);
      const user = await authenticate();
      return jsonResponse(200, await listApiKeys(env, pid, user));
    }
    if (m === "POST" && rest.length === 2) {
      ensureEnabled(schema);
      const user = await authenticate();
      requireScope(user, "write");
      return jsonResponse(201, await createApiKey(env, pid, user, await readJsonBody(request)));
    }
    if (m === "DELETE" && rest.length === 3) {
      ensureEnabled(schema);
      const user = await authenticate();
      requireScope(user, "write");
      return jsonResponse(200, await revokeApiKey(env, pid, user, rest[2]));
    }
  }

  // storage
  if (rest[0] === "storage") {
    if (rest.length === 1) {
      if (m === "GET") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "read");
        return jsonResponse(200, await listObjects(env, pid, user, params, baseUrl));
      }
      if (m === "POST") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "write");
        return jsonResponse(201, await putObject(env, pid, user, await readJsonBody(request), baseUrl));
      }
    }
    if (rest.length >= 2) {
      const key = rest.slice(1).join("/");
      if (m === "GET") {
        ensureEnabled(schema);
        const obj = await getObject(env, pid, key);
        const filename = String(obj.key.split("/").pop() || "file").replace(/["\r\n]/g, "");
        return new Response(obj.data, {
          status: 200,
          headers: {
            "Content-Type": obj.mime || "application/octet-stream",
            "Content-Disposition": `inline; filename="${filename}"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (m === "DELETE") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "write");
        return jsonResponse(200, await deleteObject(env, pid, user, key));
      }
    }
  }

  // payments
  if (rest[0] === "payments") {
    if (rest.length === 2 && rest[1] === "orders") {
      if (m === "GET") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "read");
        return jsonResponse(200, await listOrders(env, pid, user));
      }
      if (m === "POST") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "write");
        return jsonResponse(201, await createOrder(env, pid, user, await readJsonBody(request)));
      }
    }
    if (rest.length === 3 && rest[1] === "orders" && m === "GET") {
      ensureEnabled(schema);
      const user = await authenticate();
      requireScope(user, "read");
      return jsonResponse(200, await getOrder(env, pid, user, rest[2]));
    }
    if (rest.length === 2 && rest[1] === "subscriptions") {
      if (m === "GET") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "read");
        return jsonResponse(200, await listSubscriptions(env, pid, user));
      }
      if (m === "POST") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "write");
        return jsonResponse(201, await createSubscription(env, pid, user, await readJsonBody(request)));
      }
    }
    if (rest.length === 4 && rest[1] === "subscriptions" && rest[3] === "cancel" && m === "POST") {
      ensureEnabled(schema);
      const user = await authenticate();
      requireScope(user, "write");
      return jsonResponse(200, await cancelSubscription(env, pid, user, rest[2]));
    }
  }

  // events
  if (rest[0] === "events" && rest.length === 1) {
    if (m === "POST") {
      ensureEnabled(schema);
      const user = await authenticate();
      requireScope(user, "write");
      return jsonResponse(201, await trackEvent(env, pid, await readJsonBody(request), user));
    }
    if (m === "GET") {
      return jsonResponse(200, await eventSummary(env, pid));
    }
  }

  // collections
  if (rest[0] === "collections" && (rest.length === 2 || rest.length === 3)) {
    const name = rest[1];
    if (rest.length === 2) {
      if (m === "GET") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "read");
        return jsonResponse(200, await listRecords(env, pid, schema, name, user, params));
      }
      if (m === "POST") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "write");
        return jsonResponse(201, await createRecord(env, pid, schema, name, user, await readJsonBody(request)));
      }
    }
    if (rest.length === 3) {
      const rid = rest[2];
      if (m === "PATCH" || m === "PUT") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "write");
        return jsonResponse(200, await updateRecord(env, pid, schema, name, rid, user, await readJsonBody(request)));
      }
      if (m === "DELETE") {
        ensureEnabled(schema);
        const user = await authenticate();
        requireScope(user, "write");
        return jsonResponse(200, await deleteRecord(env, pid, schema, name, rid, user));
      }
    }
  }

  throw cloudError("运行时接口不存在", "not_found", 404);
}
