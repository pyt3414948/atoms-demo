// End-to-end smoke test for dist/worker.js against the real Turso database.
// Run with a Node.js 22+ (only needed for testing; the Worker itself has no
// npm dependencies):
//
//   node cloudflare/atlas-crm/test-smoke.mjs
//   set ATLAS_TEST_BASE_URL=https://atlas-crm-pyt3414948.<sub>.workers.dev
//   node cloudflare/atlas-crm/test-smoke.mjs      (tests a live deployment over HTTP)
//
// Reads Turso credentials from env or from the git-ignored .secrets/ files,
// never prints them, and removes every row it created before exiting.

import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const DIST = path.join(HERE, "dist", "worker.js");

function secretFile(name) {
  try {
    return readFileSync(path.join(REPO, ".secrets", name), "utf8").trim();
  } catch {
    return "";
  }
}

const env = {
  TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL || secretFile("turso_url.txt"),
  TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN || secretFile("turso_token.txt"),
};

if (!env.TURSO_DATABASE_URL || !env.TURSO_AUTH_TOKEN) {
  console.error("missing Turso credentials (env or .secrets/)");
  process.exit(2);
}

const worker = process.env.ATLAS_TEST_BASE_URL
  ? null
  : (await import(pathToFileURL(DIST).href)).default;
const LIVE_BASE = (process.env.ATLAS_TEST_BASE_URL || "").trim().replace(/\/+$/, "");
const BASE = LIVE_BASE || "https://atlas-crm.test";

async function send(pathname, init) {
  if (LIVE_BASE) return fetch(LIVE_BASE + pathname, init);
  return worker.fetch(new Request(BASE + pathname, init), env);
}

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${detail !== undefined ? " :: " + JSON.stringify(detail) : ""}`);
  }
}

async function call(method, pathname, { body, token, rawBody, headers } = {}) {
  const init = { method, headers: { ...(headers || {}) } };
  if (token) init.headers.Authorization = "Bearer " + token;
  if (rawBody !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await send(pathname, init);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

const rt = (p, extra = "") => `/api/atoms?p=${encodeURIComponent(p)}${extra}`;
const stamp = Date.now().toString(36);
const email1 = `smoke1_${stamp}@example.com`;
const email2 = `smoke2_${stamp}@example.com`;
const password = "SmokeTest-Pass-123";

// ---------------------------------------------------------------- Turso cleanup
function normalizeUrl(raw) {
  let url = String(raw || "").trim();
  if (url.startsWith("libsql://")) url = "https://" + url.slice("libsql://".length);
  return url.replace(/\/+$/, "");
}

async function turso(statements) {
  const requests = statements.map(([sql, args = []]) => ({
    type: "execute",
    stmt: {
      sql,
      args: args.map((value) =>
        value === null || value === undefined
          ? { type: "null" }
          : typeof value === "number"
            ? { type: "float", value: String(value) }
            : { type: "text", value: String(value) },
      ),
      want_rows: true,
    },
  }));
  requests.push({ type: "close" });
  const res = await fetch(normalizeUrl(env.TURSO_DATABASE_URL) + "/v2/pipeline", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.TURSO_AUTH_TOKEN },
    body: JSON.stringify({ requests }),
  });
  if (!res.ok) throw new Error("turso cleanup HTTP " + res.status);
  return res.json();
}

const TABLES = ["records", "sessions", "api_keys", "events", "orders", "subscriptions", "users"];

async function cleanup() {
  for (const table of TABLES) {
    await turso([[`DELETE FROM ${table}`, []]]);
  }
}

async function tableCounts() {
  const data = await turso(TABLES.map((table) => [`SELECT COUNT(*) AS n FROM ${table}`, []]));
  const counts = {};
  data.results.slice(0, TABLES.length).forEach((item, index) => {
    counts[TABLES[index]] = item.response.result.rows[0][0].value;
  });
  return counts;
}

// ----------------------------------------------------------------------- tests
const created = { leadId: null, apiKeyId: null, orderId: null, subId: null };

try {
  console.log("Turso: resetting tables touched by the smoke test (all currently expected empty)");
  const before = await tableCounts();
  const nonEmpty = Object.entries(before).filter(([, n]) => Number(n) !== 0);
  if (nonEmpty.length) {
    console.log("  note: tables not empty before test:", JSON.stringify(before));
  }
  await cleanup();

  console.log("static site");
  {
    const res = await send("/", undefined);
    const html = await res.text();
    check("GET / -> 200 html", res.status === 200 && /text\/html/.test(res.headers.get("content-type") || ""));
    check("index.html has SDK runtime base", html.includes('"/api/atoms?p="') && html.includes("atoms-sdk.js"));
    check("GET / security headers", res.headers.get("x-content-type-options") === "nosniff");
  }
  for (const [p, type] of [
    ["/index.html", "text/html"],
    ["/index", "text/html"],
    ["/app.js", "text/javascript"],
    ["/styles.css", "text/css"],
    ["/atoms-sdk.js", "text/javascript"],
    ["/favicon.svg", "image/svg+xml"],
  ]) {
    const res = await send(p, undefined);
    check(`GET ${p} -> 200 ${type}`, res.status === 200 && (res.headers.get("content-type") || "").includes(type));
  }
  {
    const res = await send("/app.js", { method: "HEAD" });
    check("HEAD /app.js -> 200 empty body", res.status === 200 && (await res.text()) === "" && Number(res.headers.get("content-length")) > 1000);
  }
  for (const blocked of ["/atoms_config.json", "/server.py", "/requirements.txt", "/.secrets/turso_token.txt", "/..%2f.env", "/%2e%2e/README.md"]) {
    const res = await send(blocked, undefined);
    check(`blocked ${blocked} -> 404`, res.status === 404);
  }
  {
    const res = await send("/", { method: "POST", body: "x" });
    check("POST / -> 405", res.status === 405 && res.headers.get("allow") === "GET, HEAD");
  }
  {
    const res = await call("GET", "/healthz");
    check("GET /healthz", res.status === 200 && res.json && res.json.ok === true && res.json.runtime === "cloudflare-workers" && res.json.database === "turso", res.json);
  }

  console.log("runtime health");
  {
    const res = await call("GET", rt("health"));
    check("GET /api/atoms?p=health", res.status === 200 && res.json && res.json.ok === true && res.json.runtime === "cloudflare-workers" && res.json.database === "turso" && res.json.cloud.auth === true, res.json);
    check("health exposes leads collection", !!res.json && res.json.cloud.collections[0].name === "leads");
  }
  {
    const res = await call("GET", "/api/atoms/health");
    check("GET /api/atoms/health path form", res.status === 200 && res.json && res.json.ok === true);
  }
  {
    const res = await call("PUT", rt("health"));
    check("PUT runtime health -> 404 runtime error", res.status === 404 && res.json.error.code === "not_found", res.json);
  }
  {
    const res = await call("POST", rt("auth/login"), { rawBody: "{not json" });
    check("invalid JSON -> 400 invalid_json", res.status === 400 && res.json.error.code === "invalid_json", res.json);
  }
  {
    const res = await call("POST", rt("auth/login"), { rawBody: "[1,2]" });
    check("array JSON body treated as object -> 401 invalid creds", res.status === 401 && res.json.error.code === "invalid_credentials", res.json);
  }

  console.log("auth");
  let token1 = "";
  let user1 = null;
  {
    const t0 = performance.now();
    const res = await call("POST", rt("auth/register"), { body: { name: "  冒烟测试  ", email: "  Smoke1_" + stamp.toUpperCase() + "@Example.com ", password } });
    const ms = Math.round(performance.now() - t0);
    token1 = res.json && res.json.token;
    user1 = res.json && res.json.user;
    check(`register first user -> 201 owner (${ms} ms incl. DDL + network)`, res.status === 201 && user1 && user1.role === "owner" && token1 && token1.length >= 40, res.json);
    check("email normalized + name trimmed", user1 && user1.email === email1 && user1.name === "冒烟测试", user1);
    check("no password hash leaked", res.text && !res.text.includes("pbkdf2") && !res.text.includes("salt"), res.json);
  }
  {
    const res = await call("POST", rt("auth/register"), { body: { email: email1, password } });
    check("duplicate register -> 409", res.status === 409 && res.json.error.code === "email_exists", res.json);
  }
  {
    const res = await call("POST", rt("auth/register"), { body: { email: "bad-email", password } });
    check("bad email -> 400", res.status === 400 && res.json.error.code === "invalid_email", res.json);
  }
  {
    const res = await call("POST", rt("auth/register"), { body: { email: "x" + email1, password: "123" } });
    check("short password -> 400", res.status === 400 && res.json.error.code === "weak_password", res.json);
  }
  {
    const t0 = performance.now();
    const res = await call("POST", rt("auth/login"), { body: { email: email1, password } });
    const ms = Math.round(performance.now() - t0);
    check(`login -> 200 token (${ms} ms incl. network)`, res.status === 200 && res.json.token && res.json.user.id === user1.id, res.json);
    if (res.json && res.json.token) token1 = res.json.token;
  }
  {
    const res = await call("POST", rt("auth/login"), { body: { email: email1, password: "wrong-password" } });
    check("wrong password -> 401 invalid_credentials", res.status === 401 && res.json.error.code === "invalid_credentials", res.json);
  }
  {
    const res = await call("POST", rt("auth/login"), { body: { email: "nobody_" + stamp + "@example.com", password } });
    check("unknown email -> 401 invalid_credentials", res.status === 401 && res.json.error.code === "invalid_credentials", res.json);
  }
  {
    const res = await call("GET", rt("auth/me"), { token: token1 });
    check("GET auth/me with token", res.status === 200 && res.json.user.id === user1.id && res.json.user.email === email1 && !("password_hash" in res.json.user), res.json);
  }
  {
    const res = await call("GET", rt("auth/me"));
    check("GET auth/me without token -> 401", res.status === 401 && res.json.error.code === "unauthorized", res.json);
  }
  {
    const res = await call("GET", rt("auth/me"), { token: "not-a-real-token" });
    check("GET auth/me bad token -> 401", res.status === 401 && res.json.error.code === "unauthorized", res.json);
  }

  console.log("collections / leads CRUD + permissions");
  {
    const res = await call("GET", rt("collections/leads"));
    check("anonymous list leads -> 401", res.status === 401 && res.json.error.code === "unauthorized", res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), { body: { name: "x", company: "y", stage: "新线索" } });
    check("anonymous create lead -> 401", res.status === 401, res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), {
      token: token1,
      body: {
        name: "  张三  ",
        company: "星河科技",
        email: "zhangsan@example.com",
        phone: "13800000000",
        stage: "新线索",
        value: 12800.5,
        next_action: " 周三回访 ",
        notes: "来自官网表单",
        created_at: "2000-01-01T00:00:00+00:00",
        owner_id: "someone-else",
      },
    });
    created.leadId = res.json && res.json.record && res.json.record.id;
    const rec = res.json && res.json.record;
    check("create lead -> 201 rec_", res.status === 201 && /^rec_[0-9a-f]{12}$/.test(created.leadId || ""), res.json);
    check("lead fields trimmed/coerced", rec && rec.name === "张三" && rec.next_action === "周三回访" && rec.value === 12800.5 && rec.stage === "新线索", rec);
    check("server controls owner_id/created_at", rec && rec.owner_id === user1.id && rec.created_at !== "2000-01-01T00:00:00+00:00" && rec.updated_at === rec.created_at, rec);
    check("response hides owner_id override + internal data blob", rec && !("data" in rec) && rec.email === "zhangsan@example.com", rec);
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: token1, body: { name: "李四", company: "测试公司", stage: "已成交", value: 0 } });
    check("create second lead -> 201", res.status === 201 && res.json.record.id !== created.leadId, res.json);
    created.secondLeadId = res.json && res.json.record && res.json.record.id;
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: token1, body: { name: "王五", company: "无阶段公司" } });
    check("missing required stage -> 400", res.status === 400 && String(res.json.error.message).includes("阶段"), res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: token1, body: { name: "王五", company: "无效阶段公司", stage: "不存在的阶段" } });
    check("invalid stage option -> 400", res.status === 400 && String(res.json.error.message).includes("只能取"), res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: token1, body: { name: "王五", company: "x", stage: "新线索", value: "abc" } });
    check("non-numeric value -> 400", res.status === 400 && String(res.json.error.message).includes("有效数字"), res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: token1, body: { name: "王五", company: "x", stage: "新线索", email: "not-an-email" } });
    check("invalid email -> 400", res.status === 400 && String(res.json.error.message).includes("邮箱"), res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: token1, body: { name: "王五", company: "x", stage: "新线索", surprise: 1 } });
    check("unknown field -> 400", res.status === 400 && String(res.json.error.message).includes("未知字段"), res.json);
  }
  {
    const res = await call("GET", rt("collections/leads"), { token: token1 });
    check("list leads -> total 2, newest first", res.status === 200 && res.json.total === 2 && res.json.records.length === 2 && res.json.records[0].id === created.secondLeadId && res.json.collection === "leads", res.json);
  }
  {
    const res = await call("GET", rt("collections/leads") + "&filter.stage=" + encodeURIComponent("已成交"), { token: token1 });
    check("list filter.stage=已成交 -> 1 (second lead)", res.status === 200 && res.json.total === 1 && res.json.records[0].id === created.secondLeadId, res.json);
  }
  {
    const res = await call("GET", rt("collections/leads") + "&filter.stage=" + encodeURIComponent("新线索") + "&limit=1", { token: token1 });
    check("list filter.stage=新线索 + limit=1 -> 1", res.status === 200 && res.json.total === 1 && res.json.records[0].id === created.leadId, res.json);
  }
  {
    const res = await call("GET", rt("collections/leads"), { token: token1 });
    const rec = res.json && res.json.records.find((r) => r.id === created.leadId);
    check("get single lead via list", !!rec && rec.company === "星河科技" && rec.value === 12800.5, rec);
  }
  {
    const res = await call("GET", rt("collections/leads") + "&filter.name=" + encodeURIComponent("不存在"), { token: token1 });
    check("list filter no match -> total 0", res.status === 200 && res.json.total === 0 && res.json.records.length === 0, res.json);
  }
  {
    const res = await call("PATCH", rt("collections/leads/" + created.leadId), { token: token1, body: { stage: "已联系", value: 15000, notes: "" } });
    const rec = res.json && res.json.record;
    check("PATCH lead -> merged + revalidated", res.status === 200 && rec.stage === "已联系" && rec.value === 15000 && rec.notes === "" && rec.name === "张三" && rec.company === "星河科技" && rec.updated_at >= rec.created_at, rec);
  }
  {
    const res = await call("PATCH", rt("collections/leads/" + created.leadId), { token: token1, body: { value: "abc" } });
    check("PATCH invalid value -> 400", res.status === 400, res.json);
  }
  {
    const res = await call("PATCH", rt("collections/leads/" + created.leadId), { token: token1, body: { stage: "bad" } });
    check("PATCH invalid stage -> 400", res.status === 400, res.json);
  }
  {
    const res = await call("PATCH", rt("collections/leads/rec_doesnotexist"), { token: token1, body: { stage: "已联系" } });
    check("PATCH missing record -> 404", res.status === 404 && res.json.error.code === "not_found", res.json);
  }
  {
    const res = await call("GET", rt("collections/nope"), { token: token1 });
    check("unknown collection -> 404 collection_not_found", res.status === 404 && res.json.error.code === "collection_not_found", res.json);
  }
  {
    const res = await call("PUT", rt("collections/leads/" + created.leadId), { token: token1, body: { next_action: "下周一签约" } });
    check("PUT lead update also works", res.status === 200 && res.json.record.next_action === "下周一签约", res.json);
  }

  console.log("events");
  {
    const res = await call("POST", rt("events"), { body: { name: "lead_created", props: { source: "smoke" } } });
    check("POST events anonymous -> 201 {ok:true}", res.status === 201 && res.json.ok === true, res.json);
  }
  {
    const res = await call("POST", rt("events"), { token: token1, body: { name: "lead_updated", props: { stage: "已联系" } } });
    check("POST events with token -> 201", res.status === 201 && res.json.ok === true, res.json);
  }
  {
    const res = await call("GET", rt("events"));
    const names = (res.json && res.json.events ? res.json.events.map((e) => e.name) : []).sort();
    check("GET events summary -> names + counts", res.status === 200 && Array.isArray(res.json.events) && names.join(",") === "lead_created,lead_updated" && res.json.events.every((e) => Number(e.count) >= 1), res.json);
  }
  {
    const res = await call("POST", rt("events"), { body: { name: "", props: {} } });
    check("events empty name -> 400", res.status === 400, res.json);
  }

  console.log("API keys");
  let apiKeySecret = "";
  {
    const res = await call("POST", rt("auth/api-keys"), { token: token1, body: { label: " 集成测试 Key ", scopes: ["read"] } });
    created.apiKeyId = res.json && res.json.api_key && res.json.api_key.id;
    apiKeySecret = (res.json && res.json.api_key && res.json.api_key.secret) || "";
    check("create API key -> 201 atoms_sk_", res.status === 201 && apiKeySecret.startsWith("atoms_sk_") && res.json.api_key.label === "集成测试 Key" && res.json.api_key.scopes.join() === "read", res.json);
  }
  {
    const res = await call("GET", rt("auth/api-keys"), { token: token1 });
    const key = res.json && res.json.api_keys && res.json.api_keys.find((k) => k.id === created.apiKeyId);
    check("list API keys -> hint only, no secret", res.status === 200 && !!key && key.key_hint.startsWith("••••••••") && !key.key_hint.includes(apiKeySecret) && !JSON.stringify(res.json).includes("key_hash"), res.json);
  }
  {
    const res = await call("GET", rt("collections/leads"), { token: apiKeySecret });
    check("API key (read scope) list leads -> 200", res.status === 200 && res.json.total === 2, res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: apiKeySecret, body: { name: "x", company: "y", stage: "新线索" } });
    check("API key (read scope) create lead -> 403 forbidden", res.status === 403 && res.json.error.code === "forbidden", res.json);
  }
  {
    const res = await call("GET", rt("auth/me"), { token: apiKeySecret });
    check("API key identifies user via auth/me", res.status === 200 && res.json.user.id === user1.id && res.json.user.auth_type === "api_key", res.json);
  }
  {
    const res = await call("DELETE", rt("auth/api-keys/" + created.apiKeyId), { token: apiKeySecret });
    check("API key cannot revoke itself (needs write scope) -> 403", res.status === 403, res.json);
  }
  {
    const res = await call("DELETE", rt("auth/api-keys/" + created.apiKeyId), { token: token1 });
    check("session revokes API key -> 200", res.status === 200 && res.json.ok === true, res.json);
  }
  {
    const res = await call("GET", rt("collections/leads"), { token: apiKeySecret });
    check("revoked API key -> 401", res.status === 401, res.json);
  }
  {
    const res = await call("DELETE", rt("auth/api-keys/key_missing"), { token: token1 });
    check("revoke missing API key -> 404", res.status === 404, res.json);
  }

  console.log("payments (documented local simulation)");
  {
    const res = await call("POST", rt("payments/orders"), { token: token1, body: { items: [{ sku: "pro", label: "Pro 套餐", unit_amount: 1999, quantity: 2 }], currency: "USD", idempotency_key: "idem_" + stamp, metadata: { source: "smoke" } } });
    created.orderId = res.json && res.json.order && res.json.order.id;
    check("create order -> 201 simulated", res.status === 201 && res.json.order.amount === 3998 && res.json.order.currency === "usd" && res.json.order.status === "succeeded" && String(res.json.note).includes("模拟"), res.json);
  }
  {
    const res = await call("POST", rt("payments/orders"), { token: token1, body: { items: [{ sku: "pro", unit_amount: 1999 }], idempotency_key: "idem_" + stamp } });
    check("duplicate idempotency key -> 409", res.status === 409 && res.json.error.code === "duplicate_order", res.json);
  }
  {
    const res = await call("GET", rt("payments/orders"), { token: token1 });
    check("list orders -> has created order", res.status === 200 && res.json.orders.some((o) => o.id === created.orderId), res.json);
  }
  {
    const res = await call("GET", rt("payments/orders/" + created.orderId), { token: token1 });
    check("get order by id -> 200", res.status === 200 && res.json.order.id === created.orderId, res.json);
  }
  {
    const res = await call("GET", rt("payments/orders/ord_missing"), { token: token1 });
    check("get missing order -> 404", res.status === 404, res.json);
  }
  {
    const res = await call("POST", rt("payments/orders"), { token: token1, body: { items: [] } });
    check("empty order items -> 400", res.status === 400, res.json);
  }
  {
    const res = await call("POST", rt("payments/subscriptions"), { token: token1, body: { plan: "pro" } });
    created.subId = res.json && res.json.subscription && res.json.subscription.id;
    check("create subscription -> 201 active simulated", res.status === 201 && res.json.subscription.plan === "pro" && res.json.subscription.status === "active" && String(res.json.note).includes("模拟"), res.json);
  }
  {
    const res = await call("POST", rt("payments/subscriptions/" + created.subId + "/cancel"), { token: token1 });
    check("cancel subscription -> canceled", res.status === 200 && res.json.subscription.status === "canceled", res.json);
  }
  {
    const res = await call("GET", rt("payments/subscriptions"), { token: token1 });
    check("list subscriptions", res.status === 200 && res.json.subscriptions.some((s) => s.id === created.subId && s.status === "canceled"), res.json);
  }
  {
    const res = await call("GET", rt("payments/orders"));
    check("anonymous orders -> 401", res.status === 401, res.json);
  }

  console.log("storage + misc");
  {
    const res = await call("POST", rt("storage"), { token: token1, body: { name: "a.txt", content: "hi" } });
    check("POST storage -> 501 storage_remote_unsupported", res.status === 501 && res.json.error.code === "storage_remote_unsupported", res.json);
  }
  {
    const res = await call("GET", rt("does/not/exist"));
    check("unknown runtime path -> 404", res.status === 404 && res.json.error.code === "not_found", res.json);
  }

  console.log("second user + owner isolation");
  let token2 = "";
  let user2 = null;
  {
    const res = await call("POST", rt("auth/register"), { body: { email: email2, password } });
    token2 = res.json && res.json.token;
    user2 = res.json && res.json.user;
    check("second register -> 201 member", res.status === 201 && user2 && user2.role === "member" && user2.id !== user1.id, res.json);
  }
  {
    const res = await call("GET", rt("collections/leads"), { token: token2 });
    check("member list leads -> 0 (owner-filtered)", res.status === 200 && res.json.total === 0 && res.json.records.length === 0, res.json);
  }
  {
    const res = await call("PATCH", rt("collections/leads/" + created.leadId), { token: token2, body: { stage: "已流失" } });
    check("member cannot update owner's lead -> 403", res.status === 403 && res.json.error.code === "forbidden", res.json);
  }
  {
    const res = await call("DELETE", rt("collections/leads/" + created.leadId), { token: token2 });
    check("member cannot delete owner's lead -> 403", res.status === 403 && res.json.error.code === "forbidden", res.json);
  }
  {
    const res = await call("POST", rt("collections/leads"), { token: token2, body: { name: "李四成员", company: "成员公司", stage: "新线索" } });
    created.memberLeadId = res.json && res.json.record && res.json.record.id;
    check("member creates own lead -> 201 owner_id=member", res.status === 201 && res.json.record.owner_id === user2.id, res.json);
  }
  {
    const res = await call("GET", rt("collections/leads"), { token: token1 });
    check("owner sees all leads (3) incl. member's", res.status === 200 && res.json.total === 3 && res.json.records.some((r) => r.id === created.memberLeadId), res.json);
  }
  {
    const res = await call("GET", rt("collections/leads"), { token: token2 });
    check("member sees only own lead (1)", res.status === 200 && res.json.total === 1 && res.json.records[0].id === created.memberLeadId, res.json);
  }

  console.log("delete + logout");
  {
    const res = await call("DELETE", rt("collections/leads/" + created.secondLeadId), { token: token1 });
    check("DELETE own lead -> 200 {ok:true}", res.status === 200 && res.json.ok === true, res.json);
  }
  {
    const res = await call("DELETE", rt("collections/leads/" + created.secondLeadId), { token: token1 });
    check("DELETE missing lead -> 404", res.status === 404 && res.json.error.code === "not_found", res.json);
  }
  {
    const res = await call("POST", rt("auth/logout"), { token: token1 });
    check("logout -> 200 {ok:true}", res.status === 200 && res.json.ok === true, res.json);
  }
  {
    const res = await call("GET", rt("auth/me"), { token: token1 });
    check("logged-out token -> 401", res.status === 401, res.json);
  }
  {
    const res = await call("POST", rt("auth/logout"));
    check("logout without token -> 200", res.status === 200 && res.json.ok === true, res.json);
  }
  {
    const res = await call("POST", rt("auth/register"), { body: { email: email1, password } });
    check("after logout email still registered -> 409", res.status === 409, res.json);
  }
  {
    const res = await call("POST", rt("auth/login"), { body: { email: email1, password } });
    check("re-login with same password works", res.status === 200 && res.json.user.id === user1.id, res.json);
  }
} catch (error) {
  failed += 1;
  console.error("  EXCEPTION", error && error.stack ? error.stack : error);
} finally {
  console.log("cleanup: removing every row created by the smoke test");
  let counts = null;
  try {
    await cleanup();
    counts = await tableCounts();
  } catch (error) {
    failed += 1;
    console.error("  cleanup failed:", error && error.message ? error.message : error);
  }
  console.log("final table counts:", JSON.stringify(counts));
  if (counts && Object.values(counts).some((n) => Number(n) !== 0)) {
    failed += 1;
    console.error("  FAIL cleanup left rows behind");
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
