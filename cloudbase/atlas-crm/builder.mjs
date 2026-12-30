// Atoms Demo platform on CloudBase — phase 3, mounted at /builder.
//
// Serves the SPA, multi-user auth (Turso), per-user settings/projects,
// real LLM generation + offline demo generation (SSE), previews, template
// previews, full publish lifecycle (security scan/history/rollback/pause/
// resume/unpublish), ZIP export, the project-level Atoms Cloud multi-project
// runtime, and the phase 3 integrations: real LLM config + streaming calls,
// Vercel deploy (live/dry-run) and per-project external Turso sync.

import { DATA } from "./builder-assets.mjs";
import { STATIC_FILES } from "./builder-static.mjs";
import * as store from "./builder-store.mjs";
import { handleCloudRuntime } from "./builder-cloud.mjs";
import {
  EngineError,
  deriveInitialTitle,
  nowIso,
  promptCharLimit,
  publicTemplates,
  templateDefaultFiles,
} from "./builder-engine.mjs";
import { runTeamPipeline, testConnection } from "./builder-llm.mjs";
import {
  SQLITE_SCHEMA,
  TURSO_TABLES,
  TursoClient,
  VERCEL_API_DEFAULT,
  VercelClient,
  buildVercelBundle,
  recordVercelDeploy,
  slugifyProjectName,
  syncToTurso,
  tursoStatus,
  vercelStatus,
} from "./builder-integrations.mjs";

export const BASE = "/builder";
const APP_NAME = DATA.appName || "Atoms Demo";
const APP_VERSION = DATA.appVersion || "1.0.0";
const COOKIE_NAME = "atoms_session";
const SESSION_MAX_AGE = 30 * 24 * 3600;
const encoder = new TextEncoder();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// ---------------------------------------------------------------------------
// Active generation runs (per function instance)
// ---------------------------------------------------------------------------
const activeRuns = new Map(); // runId -> { projectId, userId, cancelled }
const busyProjects = new Set();

function newRunId() {
  return "run_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

function newRequestId() {
  return "req_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

function requestIdOf(request) {
  if (request && request._requestId) return request._requestId;
  const id = newRequestId();
  if (request) request._requestId = id;
  return id;
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------
function byteLength(body) {
  if (body === null || body === undefined) return 0;
  if (typeof body === "string") return encoder.encode(body).length;
  if (body instanceof Uint8Array) return body.byteLength;
  return body.length || 0;
}

function respond(request, status, body, headers = {}) {
  const method = (request.method || "GET").toUpperCase();
  const outHeaders = { ...headers };
  const isNoBody = method === "HEAD" || status === 204 || status === 304;
  if (!isNoBody && body !== null && body !== undefined) {
    if (!("Content-Length" in outHeaders) && !("content-length" in outHeaders)) {
      outHeaders["Content-Length"] = String(byteLength(body));
    }
  }
  if (isNoBody) return new Response(null, { status, headers: outHeaders });
  return new Response(body, { status, headers: outHeaders });
}

function json(request, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  return respond(request, status, body, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
}

function redirect(location, status = 302) {
  return new Response(null, { status, headers: { Location: location, "Cache-Control": "no-store" } });
}

function errorResponse(request, error) {
  const requestId = requestIdOf(request);
  if (error instanceof EngineError) {
    return json(
      request,
      error.status || 400,
      { error: { message: error.message, code: error.code || "error", request_id: requestId } },
      { "X-Request-Id": requestId },
    );
  }
  console.error(`[builder] request failed (request_id=${requestId}):`, error && error.stack ? error.stack : error);
  return json(
    request,
    500,
    { error: { message: "服务器内部错误，请稍后重试", code: "internal", request_id: requestId } },
    { "X-Request-Id": requestId },
  );
}

function htmlPage(status, title, message) {
  const body =
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title}</title></head><body style="font-family:system-ui;background:#f5f4f0;color:#111;display:grid;place-items:center;min-height:100vh;margin:0">` +
    `<div style="text-align:center;padding:24px"><h1>${title}</h1><p style="color:#666">${message}</p></div></body></html>`;
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function mimeFor(path) {
  const dot = String(path).lastIndexOf(".");
  const ext = dot >= 0 ? String(path).slice(dot).toLowerCase() : "";
  return MIME_TYPES[ext] || "application/octet-stream";
}

function decodePart(raw) {
  try {
    return decodeURIComponent(raw);
  } catch (_error) {
    throw new EngineError("请求路径格式不正确", "bad_request", 400);
  }
}

function normalizeRel(raw) {
  let rel;
  try {
    rel = decodeURIComponent(String(raw || ""));
  } catch (_error) {
    return null;
  }
  rel = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!rel) rel = "index.html";
  if (rel.endsWith("/")) rel += "index.html";
  const parts = rel.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes("\0"))) return null;
  return parts.join("/");
}

async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch (_error) {
    throw new EngineError("请求格式不正确", "invalid_json", 400);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new EngineError("请求格式不正确", "invalid_json", 400);
  return data;
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------
function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch (_error) {
      out[key] = value;
    }
  }
  return out;
}

function requestToken(request) {
  const authz = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authz);
  if (match) return match[1].trim();
  const cookies = parseCookies(request.headers.get("cookie"));
  return cookies[COOKIE_NAME] || "";
}

function sessionCookie(request, token, maxAge) {
  const proto = (request.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const secure = proto === "https" ? "; Secure" : "";
  const value = token ? `=${token}` : "=";
  return `${COOKIE_NAME}${value}; Path=${BASE}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function currentUser(request, env) {
  const token = requestToken(request);
  if (!token) return null;
  return store.authenticateToken(env, token);
}

async function requireUser(request, env) {
  const user = await currentUser(request, env);
  if (!user) throw new EngineError("请先登录后再继续", "unauthorized", 401);
  return user;
}

// Preview runtime gateway: the platform login travels in the HttpOnly cookie
// (the SDK's project session/API key travels in Authorization to the runtime).
async function requirePreviewOwner(request, env) {
  const cookies = parseCookies(request.headers.get("cookie"));
  const token = cookies[COOKIE_NAME] || "";
  const user = token ? await store.authenticateToken(env, token) : null;
  if (!user) throw new EngineError("请先登录后再继续", "unauthorized", 401);
  return user;
}

// ---------------------------------------------------------------------------
// Static / template / preview / published files
// ---------------------------------------------------------------------------
function serveStatic(request, rawRel) {
  const rel = normalizeRel(rawRel);
  if (!rel) return json(request, 404, { error: { message: "页面不存在", code: "not_found" } });
  const asset = STATIC_FILES[rel];
  if (!asset) return json(request, 404, { error: { message: "页面不存在", code: "not_found" } });
  const body = asset.text !== undefined ? asset.text : Buffer.from(asset.b64 || "", "base64");
  return respond(request, 200, body, {
    "Content-Type": asset.type || mimeFor(rel),
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
}

function inlineJson(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function injectRuntime(html, project, apiBase) {
  if (typeof html !== "string") return html;
  if (html.includes("window.__ATOMS_RUNTIME_API__")) return html;
  const ctx = inlineJson({ id: project.id || "", name: project.name || "" });
  const base = inlineJson(apiBase || "");
  const sdkSrc = `${BASE}/runtime/sdk.js`;
  const snippet =
    `<script>window.__ATOMS_PROJECT__ = ${ctx};window.__ATOMS_RUNTIME_API__ = ${base};</script>` +
    `<script src="${sdkSrc}"></script>`;
  if (/<\/head\s*>/i.test(html)) return html.replace(/<\/head\s*>/i, (match) => snippet + match);
  return snippet + html;
}

function isHtmlPath(rel) {
  return /\.html?$/i.test(rel);
}

function serveTemplate(request, url, sub) {
  if (sub === "/templates" || sub === "/templates/") return redirect(`${BASE}/#/templates`);
  const rest = sub.slice("/templates/".length).replace(/^\/+/, "");
  if (!rest) return redirect(`${BASE}/#/templates`);
  const slash = rest.indexOf("/");
  const slug = decodePart(slash < 0 ? rest : rest.slice(0, slash));
  const exists = DATA.templates.some((item) => item.slug === slug);
  if (!exists) return json(request, 404, { error: { message: "模板不存在", code: "not_found" } });
  if (slash < 0) return redirect(`${BASE}/templates/${encodeURIComponent(slug)}/`);
  const rawRel = rest.slice(slash + 1);
  const rel = normalizeRel(rawRel);
  if (!rel) return json(request, 404, { error: { message: "模板文件不存在", code: "not_found" } });
  let files;
  try {
    files = templateDefaultFiles(slug);
  } catch (_error) {
    return json(request, 404, { error: { message: "模板文件缺失", code: "missing_template" } });
  }
  const content = files[rel];
  if (typeof content !== "string") return json(request, 404, { error: { message: "模板文件不存在", code: "not_found" } });
  return respond(request, 200, content, {
    "Content-Type": mimeFor(rel),
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
}

async function servePublished(request, url, env, sub) {
  const rest = sub.slice("/p".length).replace(/^\/+/, "");
  if (!rest) return htmlPage(404, "404 · 站点不存在", "未指定站点地址。");
  const slash = rest.indexOf("/");
  if (slash < 0) {
    const slugRaw = decodePart(rest);
    return redirect(`${BASE}/p/${encodeURIComponent(slugRaw)}/${url.search}`);
  }
  const slug = decodePart(rest.slice(0, slash)).trim().toLowerCase();
  const relRaw = rest.slice(slash + 1);
  const info = await store.publishedStatus(env, slug);
  if (!info) return htmlPage(404, "404 · 站点不存在", "这个地址还没有发布任何应用。");
  if (info.status !== "live") {
    const label = info.status === "paused" ? "已暂停" : "已下线";
    return htmlPage(410, `应用${label}`, `该项目当前不可访问（状态：${info.status}）。`);
  }
  const pub = await store.publishedFiles(env, slug);
  const rel = normalizeRel(relRaw || "index.html");
  let content = rel && pub ? pub.files[rel] : undefined;
  if (typeof content !== "string") return htmlPage(404, "404 · 文件不存在", "线上站点文件不存在。");
  if (isHtmlPath(rel)) {
    const meta = await store.getProjectMetaById(env, info.project_id);
    content = injectRuntime(
      content,
      { id: info.project_id, name: (meta && meta.title) || slug },
      `${BASE}/runtime/p/${encodeURIComponent(slug)}/api`,
    );
  }
  return respond(request, 200, content, {
    "Content-Type": mimeFor(rel),
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
}

async function servePreview(request, url, env, sub) {
  const rest = sub.slice("/preview".length).replace(/^\/+/, "");
  if (!rest) return json(request, 404, { error: { message: "预览不存在", code: "not_found" } });
  const slash = rest.indexOf("/");
  if (slash < 0) return redirect(`${BASE}/preview/${rest}/${url.search}`);
  const user = await requireUser(request, env);
  const pid = decodePart(rest.slice(0, slash));
  const relRaw = rest.slice(slash + 1);
  const { meta, files } = await store.getProjectRecord(env, user.id, pid);
  const rel = normalizeRel(relRaw || "index.html");
  let content = rel ? files[rel] : undefined;
  if (typeof content !== "string") return json(request, 404, { error: { message: "预览文件不存在", code: "not_found" } });
  if (isHtmlPath(rel)) {
    content = injectRuntime(
      content,
      { id: pid, name: meta.title || "" },
      `${BASE}/runtime/preview/${encodeURIComponent(pid)}/api`,
    );
  }
  return respond(request, 200, content, {
    "Content-Type": mimeFor(rel),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
}

// ---------------------------------------------------------------------------
// Project-level Atoms Cloud runtime gateway
// ---------------------------------------------------------------------------
function serveRuntimeSdk(request) {
  const asset = STATIC_FILES["js/atoms-cloud-sdk.js"];
  if (!asset) throw new EngineError("运行时 SDK 缺失", "missing_runtime", 500);
  const body = asset.text !== undefined ? asset.text : Buffer.from(asset.b64 || "", "base64");
  return respond(request, 200, body, {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
}

function splitRuntimeApi(spec) {
  const marker = "/api";
  const idx = spec.indexOf(marker);
  if (idx <= 0) return null;
  const after = spec.slice(idx + marker.length);
  if (after !== "" && !after.startsWith("/")) return null;
  const rawKey = spec.slice(0, idx);
  if (!rawKey || rawKey.includes("/")) return null;
  let key;
  try {
    key = decodeURIComponent(rawKey);
  } catch (_error) {
    return null;
  }
  if (!key || key.includes("/")) return null;
  const rest = [];
  const rawRest = after.replace(/^\/+/, "");
  if (rawRest) {
    for (const part of rawRest.split("/")) {
      if (part === "") continue;
      rest.push(decodePart(part));
    }
  }
  return { key, rest };
}

async function handleRuntime(request, env, sub, method) {
  if (sub === "/runtime/sdk.js") {
    if (method !== "GET" && method !== "HEAD") throw new EngineError("方法不允许", "method_not_allowed", 405);
    return serveRuntimeSdk(request);
  }
  if (sub.startsWith("/runtime/preview/")) {
    const parsed = splitRuntimeApi(sub.slice("/runtime/preview/".length));
    if (!parsed) throw new EngineError("运行时接口不存在", "not_found", 404);
    const user = await requirePreviewOwner(request, env);
    const { meta } = await store.getProjectRecord(env, user.id, parsed.key);
    const pid = parsed.key;
    return handleCloudRuntime(request, env, {
      projectId: pid,
      schema: meta.cloud && meta.cloud.enabled ? meta.cloud : null,
      rest: parsed.rest,
      method,
      baseUrl: `${BASE}/runtime/preview/${encodeURIComponent(pid)}/api`,
    });
  }
  if (sub.startsWith("/runtime/p/")) {
    const parsed = splitRuntimeApi(sub.slice("/runtime/p/".length));
    if (!parsed) throw new EngineError("运行时接口不存在", "not_found", 404);
    const slug = parsed.key.trim().toLowerCase();
    const info = await store.publishedStatus(env, slug);
    if (!info) throw new EngineError("站点不存在", "not_found", 404);
    if (info.status !== "live") {
      const label = info.status === "paused" ? "已暂停" : "已下线";
      throw new EngineError(
        `应用${label}，运行时接口当前不可访问（状态：${info.status}）`,
        "unpublished",
        410,
      );
    }
    const meta = await store.getProjectMetaById(env, info.project_id);
    if (!meta) throw new EngineError("项目不存在", "not_found", 404);
    return handleCloudRuntime(request, env, {
      projectId: info.project_id,
      schema: meta.cloud && meta.cloud.enabled ? meta.cloud : null,
      rest: parsed.rest,
      method,
      baseUrl: `${BASE}/runtime/p/${encodeURIComponent(slug)}/api`,
    });
  }
  throw new EngineError("运行时接口不存在", "not_found", 404);
}

// ---------------------------------------------------------------------------
// Generation (SSE over streaming fetch)
// ---------------------------------------------------------------------------
async function handleGenerate(request, env, user, projectId) {
  const requestId = requestIdOf(request);
  const body = await readJson(request);
  const prompt = String(body.prompt || "").trim();
  const mode = String(body.mode || "build");
  if (!["build", "plan", "ask"].includes(mode)) throw new EngineError("不支持的工作模式", "invalid_mode", 400);
  if (!prompt) throw new EngineError(projectId ? "请输入你想修改的内容" : "请先描述你想构建的内容", "invalid_prompt", 400);
  const settingsRaw = await store.loadRawSettings(env, user.id);
  const isLlm = settingsRaw.mode === "llm";
  const limit = promptCharLimit(isLlm ? settingsRaw : null);
  if (prompt.length > limit) {
    const prefix = projectId ? "修改需求太长了" : "需求描述太长了";
    throw new EngineError(
      `${prefix}，请精简到 ${limit.toLocaleString("en-US")} 字以内（当前「最大输入 Tokens」配置可在 LLM 配置中调大）`,
      "prompt_too_long",
      400,
    );
  }
  const approvePlan = Boolean(body.approve_plan);

  let fresh;
  let newProject = false;
  if (projectId) {
    fresh = await store.getProjectRecord(env, user.id, projectId);
  } else {
    newProject = true;
    const meta = await store.createProject(env, user.id, deriveInitialTitle(prompt), { type: "none" });
    fresh = { meta, files: {} };
  }
  const pid = fresh.meta.id;
  const runId = newRunId();
  let acquired = false;
  if (!busyProjects.has(pid)) {
    busyProjects.add(pid);
    acquired = true;
  }
  const run = { projectId: pid, userId: user.id, cancelled: false };
  activeRuns.set(runId, run);

  let controllerRef = null;
  let closed = false;
  let heartbeat = null;
  const emit = (event, data) => {
    if (closed || !controllerRef) return false;
    try {
      controllerRef.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      return true;
    } catch (_error) {
      closed = true;
      run.cancelled = true;
      return false;
    }
  };

  const runTask = async () => {
    let cleanup = false;
    try {
      if (!acquired) throw new EngineError("这个项目正在生成中，请等待当前任务完成", "busy", 409);
      emit("run", { run_id: runId, mode, project_id: pid, engine: isLlm ? "llm" : "demo" });
      if (newProject) emit("project", { id: pid, title: fresh.meta.title, run_id: runId });
      if (isLlm) {
        const preset = (DATA.providers && DATA.providers[settingsRaw.provider]) || {};
        if (preset.requires_key && !settingsRaw.api_key) {
          throw new EngineError("尚未配置 API Key，请点击「LLM 配置」填写后再生成", "llm_config", 400);
        }
        if (!settingsRaw.base_url) {
          throw new EngineError("LLM 配置缺少 Base URL，请打开「LLM 配置」补充", "llm_config", 400);
        }
        if (!settingsRaw.model) {
          throw new EngineError("LLM 配置缺少模型名称，请打开「LLM 配置」补充", "llm_config", 400);
        }
      }

      const result = await runTeamPipeline({
        settings: isLlm ? settingsRaw : null,
        prompt,
        mode,
        approvePlan,
        existingFiles: newProject ? {} : fresh.files,
        existingArtifacts: fresh.meta.artifacts || {},
        existingWorkflow: fresh.meta.workflow || {},
        existingEngine: fresh.meta.engine || null,
        cloud: fresh.meta.cloud ?? null,
        currentTitle: fresh.meta.title || "",
        emit: (event, data) => emit(event, data),
        runId,
        isCancelled: () => run.cancelled || closed,
        delayMs: 130,
        history: fresh.meta.messages || [],
      });

      const cancelled = Boolean(result.cancelled);
      const files = result.files && Object.keys(result.files).length ? result.files : null;
      const del = Array.isArray(result.delete) && result.delete.length ? result.delete : null;
      const arts = result.artifacts && typeof result.artifacts === "object" ? result.artifacts : {};
      const hasFiles = Boolean(files || del);

      if (cancelled && newProject && !hasFiles && !Object.keys(arts).length) {
        cleanup = true;
        emit("cancelled", {
          project: null,
          message: result.reply || "已停止生成。",
          stage: "idle",
          plan_ready: false,
          run_id: runId,
        });
        return;
      }

      let title = result.name || (!newProject ? fresh.meta.title : null);
      if (newProject && !title) title = (arts.task_brief && arts.task_brief.title) || fresh.meta.title;
      let engine = result.engine === undefined ? null : result.engine;
      if (engine == null && newProject) engine = isLlm ? { type: "llm", slug: null } : fresh.meta.engine;
      const prevEngineType = fresh.meta.engine && typeof fresh.meta.engine === "object" ? fresh.meta.engine.type : null;
      if (hasFiles && isLlm && engine == null && (newProject || prevEngineType == null || prevEngineType === "none")) {
        engine = { type: "llm", slug: null };
      }
      if (engine && typeof engine === "object" && engine.type === "none" && hasFiles && isLlm) {
        engine = { type: "llm", slug: null };
      }

      const commit = await store.writeTurn(env, user.id, pid, {
        userContent: prompt,
        assistantContent: result.reply || "已完成。",
        summary: result.summary || "更新项目",
        mode: result.mode || (isLlm ? "llm" : "demo"),
        files,
        delete: del,
        title,
        engine: engine == null ? undefined : engine,
        versionLabel: hasFiles ? result.summary || "更新项目" : null,
        extraMessage: result.extra_message || {},
        artifacts: arts,
        cloudUpdate: result.cloud,
        workflow: result.workflow,
        base: BASE,
      });
      const messages = Array.isArray(commit.messages) ? commit.messages : [];
      const assistant = messages[messages.length - 1] || {};

      if (cancelled) {
        emit("cancelled", {
          project: commit,
          message: result.reply || "已停止生成。",
          stage: result.stage || "idle",
          plan_ready: Boolean(result.plan_ready),
          run_id: runId,
        });
        return;
      }

      const changed = Array.isArray(assistant.files) ? assistant.files : [];
      const sizeByPath = {};
      for (const item of commit.files || []) sizeByPath[item.path] = item.size;
      emit("files", {
        files: changed.map((path) => ({ path, size: sizeByPath[path] || 0 })),
        reply: assistant.content || "",
        summary: assistant.summary || "",
        name: commit.title,
        mode: result.mode || (isLlm ? "llm" : "demo"),
        engine_label: isLlm ? store.engineLabel(settingsRaw) : "演示引擎",
        stage: result.stage || (hasFiles ? "built" : "idle"),
        plan_ready: Boolean(result.plan_ready),
        version: Number(commit.version || 0),
      });
      emit("done", { project: commit });
    } catch (error) {
      const isEngine = error instanceof EngineError;
      const code = isEngine ? (error.code || "error") : "internal";
      let message;
      if (isEngine) {
        message = error.message;
      } else {
        console.error(`[builder] generation failed (request_id=${requestId}, project_id=${pid}):`, error && error.stack ? error.stack : error);
        const detail = String(error && error.message ? error.message : error || "未知错误").slice(0, 180);
        message = `生成失败：${detail}（请求 ID：${requestId}）`;
      }
      if (newProject) cleanup = true;
      let persisted = null;
      if (!newProject) {
        try {
          const saved = await store.appendErrorMessage(env, user.id, pid, {
            content: message,
            code,
            requestId,
            status: isEngine ? (error.status || 400) : 500,
            retryPrompt: prompt,
            retryMode: mode,
            retryApprovePlan: approvePlan,
          });
          persisted = saved && saved.message ? saved.message : null;
        } catch (persistError) {
          console.error(
            `[builder] failed to persist generation error (request_id=${requestId}, project_id=${pid}):`,
            persistError && persistError.stack ? persistError.stack : persistError,
          );
        }
      }
      emit("error", {
        message,
        code,
        request_id: requestId,
        message_id: persisted ? persisted.id : "",
        persisted: Boolean(persisted),
      });
    } finally {
      activeRuns.delete(runId);
      if (cleanup && newProject) {
        try {
          await store.deleteProject(env, user.id, pid);
        } catch (_error) {
          /* best effort cleanup */
        }
      }
      if (acquired) busyProjects.delete(pid);
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      closed = true;
      try {
        if (controllerRef) controllerRef.close();
      } catch (_error) {
        /* already closed */
      }
    }
  };

  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller;
      // SSE comment heartbeat: keeps proxies/gateways from treating a slow
      // Turso write or cold start as an idle connection. Ignored by the client.
      heartbeat = setInterval(() => {
        if (closed || !controllerRef) return;
        try {
          controllerRef.enqueue(encoder.encode(": keepalive\n\n"));
        } catch (_error) {
          closed = true;
          run.cancelled = true;
        }
      }, 8000);
      if (heartbeat && typeof heartbeat.unref === "function") heartbeat.unref();
      runTask();
    },
    cancel() {
      closed = true;
      run.cancelled = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function cancelRun(runId, userId) {
  const run = activeRuns.get(runId);
  if (!run || run.userId !== userId) throw new EngineError("该任务已经结束或不存在", "run_not_found", 404);
  run.cancelled = true;
  return { ok: true, run_id: runId };
}

function cancelProjectRuns(projectId, userId) {
  let cancelled = false;
  for (const run of activeRuns.values()) {
    if (run.projectId === projectId && run.userId === userId) {
      run.cancelled = true;
      cancelled = true;
    }
  }
  return cancelled;
}

// ---------------------------------------------------------------------------
// API route dispatch (after auth)
// ---------------------------------------------------------------------------
async function handleDeployApi(request, env, user, pid, tail, method) {
  const { meta, files } = await store.getProjectRecord(env, user.id, pid);
  const segment = tail[0] || "";

  if (segment === "" && (method === "GET" || method === "HEAD")) {
    const settings = await store.loadPublicSettings(env, user.id);
    const vercel = await vercelStatus(env, user.id, pid);
    vercel.connected = Boolean(settings.has_vercel_token);
    vercel.team = settings.vercel_team || "";
    vercel.token_hint = settings.vercel_token_hint || "";
    vercel.api_base = settings.vercel_api_base || VERCEL_API_DEFAULT;
    const turso = await tursoStatus(env, user.id, pid);
    const published = await store.publishedFilesForProject(env, pid);
    const sourceFiles =
      published && published.files && typeof published.files["index.html"] === "string" ? published.files : files;
    return json(request, 200, {
      vercel,
      turso,
      bundle: typeof sourceFiles["index.html"] === "string",
      bundle_dir: null,
      note: "Vercel 部署使用已发布快照；Turso 是项目的真实远程数据库，未配置时仍使用平台托管数据库（外部 Turso 用于同步与 Vercel 部署）。",
    });
  }

  if (segment === "vercel" && tail.length === 1 && method === "POST") {
    const body = await readJson(request);
    const settingsRaw = await store.loadRawSettings(env, user.id);
    const token = String(settingsRaw.vercel_token || "").trim();
    const bundle = await buildVercelBundle(env, user.id, pid);
    if (body.dry_run || !token) {
      const note = token
        ? "已生成可部署包（包含 vercel.json 与云端函数），未调用 Vercel API（云端不落盘）。"
        : "未配置 Vercel Token，已生成可部署包（包含 vercel.json 与云端函数），未调用 Vercel API（云端不落盘）。";
      return json(request, 200, {
        mode: "dry_run",
        files: Object.keys(bundle).length,
        bundle_dir: null,
        note,
      });
    }
    const client = new VercelClient(
      token,
      settingsRaw.vercel_team || "",
      settingsRaw.vercel_api_base || VERCEL_API_DEFAULT,
    );
    const rawName = String(body.project_name || "").trim();
    const fallback = "atoms-" + pid.slice(2, 12);
    const projectName = slugifyProjectName(rawName || meta.title || fallback, fallback);
    const project = await client.ensureProject(projectName);
    const warnings = [];
    const turso = await store.getProjectTursoConfig(env, pid);
    if (turso.url && turso.token) {
      for (const [key, value] of [
        ["TURSO_DATABASE_URL", turso.url],
        ["TURSO_AUTH_TOKEN", turso.token],
      ]) {
        try {
          await client.setEnv(project.id || projectName, key, value);
        } catch (error) {
          if (!(error instanceof EngineError)) throw error;
          warnings.push(`${key}: ${error.message}`);
        }
      }
    }
    const deployment = await client.createDeployment(projectName, bundle);
    const state = await recordVercelDeploy(env, user.id, pid, deployment, projectName);
    return json(request, 200, {
      mode: "live",
      files: Object.keys(bundle).length,
      bundle_dir: null,
      project,
      deployment,
      url: deployment.url || "",
      state,
      warnings,
      note: "已提交到 Vercel；构建可能仍处于 QUEUED / BUILDING，可稍后刷新状态。",
    });
  }

  if (segment === "vercel" && tail.length === 2 && tail[1] === "status" && (method === "GET" || method === "HEAD")) {
    const state = await vercelStatus(env, user.id, pid);
    if (!state.deployment_id) {
      return json(request, 200, { vercel: state, note: "还没有 Vercel 部署记录" });
    }
    const settingsRaw = await store.loadRawSettings(env, user.id);
    const client = new VercelClient(
      settingsRaw.vercel_token || "",
      settingsRaw.vercel_team || "",
      settingsRaw.vercel_api_base || VERCEL_API_DEFAULT,
    );
    const latest = await client.deploymentStatus(state.deployment_id);
    const section =
      meta.deploy && meta.deploy.vercel && typeof meta.deploy.vercel === "object" && !Array.isArray(meta.deploy.vercel)
        ? { ...meta.deploy.vercel }
        : {};
    if (latest.ready_state) section.ready_state = latest.ready_state;
    if (latest.url) section.url = latest.url;
    if (latest.inspector_url) section.inspector_url = latest.inspector_url;
    await store.recordDeploy(env, user.id, pid, "vercel", section);
    return json(request, 200, {
      vercel: await vercelStatus(env, user.id, pid),
      note: "已从 Vercel 刷新构建状态",
    });
  }

  if (segment === "turso" && tail.length === 1 && method === "PUT") {
    const body = await readJson(request);
    const rawUrl = String(body.url || "").trim();
    const rawToken = String(body.token || "").trim();
    const mode = String(body.mode || "local");
    const saved = await store.getProjectTursoConfig(env, pid);
    if (!rawUrl) throw new EngineError("请填写 Turso 数据库 URL 与 Token", "turso_config_incomplete", 400);
    const newUrl = store.normalizeProjectTursoUrl(rawUrl);
    const oldUrl = saved.url ? store.normalizeProjectTursoUrl(saved.url) : "";
    // A saved token is only reused for the same database host; switching to
    // another URL requires re-entering the token (never send it to a new host).
    let token = rawToken;
    if (!token && saved.token && oldUrl && newUrl === oldUrl) token = saved.token;
    if (!token) throw new EngineError("请填写 Turso 数据库 URL 与 Token", "turso_config_incomplete", 400);
    let latency = 0;
    if (body.test !== false) {
      const started = Date.now();
      await new TursoClient(newUrl, token).ping();
      latency = Date.now() - started;
    }
    await store.saveProjectTursoConfig(env, pid, user.id, newUrl, token, mode);
    if (oldUrl && oldUrl !== newUrl) {
      // Sync stats belong to the previous database.
      await store.recordDeploy(env, user.id, pid, "turso", {});
    }
    return json(request, 200, {
      turso: await tursoStatus(env, user.id, pid),
      latency_ms: latency,
      note: "Turso 连接已保存。切到 Turso 模式前建议先点击「同步数据」。",
    });
  }

  if (segment === "turso" && tail.length === 1 && method === "DELETE") {
    await store.clearProjectTursoConfig(env, pid);
    await store.recordDeploy(env, user.id, pid, "turso", {});
    return json(request, 200, { ok: true, turso: await tursoStatus(env, user.id, pid) });
  }

  if (segment === "turso" && tail.length === 2 && method === "POST") {
    const action = tail[1];
    if (action === "test") {
      const body = await readJson(request);
      const saved = await store.getProjectTursoConfig(env, pid);
      const url = String(body.url || saved.url || "").trim();
      let token = String(body.token || "").trim();
      if (url && !token && saved.token && saved.url) {
        if (store.normalizeProjectTursoUrl(url) === store.normalizeProjectTursoUrl(saved.url)) token = saved.token;
      }
      if (!url || !token) {
        throw new EngineError("请先配置 Turso 数据库 URL 与 Token", "turso_not_configured", 400);
      }
      const started = Date.now();
      const client = new TursoClient(url, token);
      await client.ping();
      await client.ensureSchema(SQLITE_SCHEMA);
      const tables = await client.tableCounts(TURSO_TABLES);
      return json(request, 200, {
        ok: true,
        latency_ms: Date.now() - started,
        url: client.url,
        tables,
        note: "Turso 连接正常，云端表结构已就绪。",
      });
    }
    if (action === "sync") {
      const result = await syncToTurso(env, user.id, pid);
      return json(request, 200, { ok: true, sync: result, turso: await tursoStatus(env, user.id, pid) });
    }
    if (action === "mode") {
      const body = await readJson(request);
      const mode = String(body.mode || "").trim();
      await store.setProjectTursoMode(env, pid, mode);
      const note =
        mode === "turso"
          ? "已记录为 Turso 模式：外部 Turso 是同步与 Vercel 部署目标；云端预览由平台托管数据库提供。"
          : "已切回本地模式（云端预览仍使用平台托管数据库；已同步到外部 Turso 的数据仍保留）。";
      return json(request, 200, { turso: await tursoStatus(env, user.id, pid), note });
    }
  }

  throw new EngineError("接口不存在", "not_found", 404);
}

async function handleApi(request, env, user, sub, method) {
  if (sub === "/api/bootstrap" && (method === "GET" || method === "HEAD")) {
    const [settings, projects] = await Promise.all([
      store.loadPublicSettings(env, user.id),
      store.listProjects(env, user.id, BASE),
    ]);
    return json(request, 200, {
      app: { name: APP_NAME, version: APP_VERSION },
      user,
      settings,
      templates: publicTemplates(BASE),
      projects,
    });
  }
  if (sub === "/api/settings" && (method === "GET" || method === "HEAD")) {
    return json(request, 200, { settings: await store.loadPublicSettings(env, user.id) });
  }
  if (sub === "/api/settings" && method === "PUT") {
    const body = await readJson(request);
    const settings = await store.saveSettings(env, user.id, body);
    return json(request, 200, { settings });
  }
  if (sub === "/api/settings/test" && method === "POST") {
    const body = await readJson(request);
    const draft = body.draft && typeof body.draft === "object" && !Array.isArray(body.draft) ? body.draft : body;
    const settings = await store.resolveRuntimeSettings(env, user.id, draft);
    const result = await testConnection(settings);
    return json(request, 200, { ...result, engine_label: store.engineLabel(settings) });
  }
  if (sub === "/api/templates" && (method === "GET" || method === "HEAD")) {
    return json(request, 200, { templates: publicTemplates(BASE) });
  }
  if (sub === "/api/projects" && (method === "GET" || method === "HEAD")) {
    return json(request, 200, { projects: await store.listProjects(env, user.id, BASE) });
  }
  if (sub === "/api/projects" && method === "POST") {
    const body = await readJson(request);
    const slug = body.template;
    if (slug) {
      const project = await store.createFromTemplate(env, user.id, String(slug), BASE);
      return json(request, 201, { project });
    }
    const title = String(body.title || "未命名项目").trim() || "未命名项目";
    const meta = await store.createProject(env, user.id, title, null);
    const project = await store.getProject(env, user.id, meta.id, BASE);
    return json(request, 201, { project });
  }
  if (sub === "/api/generate" && method === "POST") {
    return handleGenerate(request, env, user, null);
  }
  if (sub === "/api/integrations/vercel/test" && method === "POST") {
    const body = await readJson(request);
    const saved = await store.loadRawSettings(env, user.id);
    const token = String(body.token || saved.vercel_token || "").trim();
    const team = String(body.team !== undefined && body.team !== null ? body.team : saved.vercel_team || "").trim();
    const apiBase =
      String(body.api_base || saved.vercel_api_base || VERCEL_API_DEFAULT).trim() || VERCEL_API_DEFAULT;
    const client = new VercelClient(token, team, apiBase);
    const started = Date.now();
    const userInfo = await client.whoami();
    return json(request, 200, {
      ok: true,
      latency_ms: Date.now() - started,
      user: userInfo,
      api_base: apiBase,
      note: "Vercel Token 有效；部署时会复用或创建同名项目。",
    });
  }
  if (sub === "/api/import/project" && method === "POST") {
    const body = await readJson(request);
    const result = await store.importProject(env, user.id, body, BASE);
    return json(request, 201, result);
  }

  // /api/runs/:runId/cancel
  {
    const match = /^\/api\/runs\/([^/]+)\/cancel$/.exec(sub);
    if (match && method === "POST") {
      return json(request, 200, cancelRun(decodePart(match[1]), user.id));
    }
  }

  if (sub.startsWith("/api/projects/")) {
    const rest = sub.slice("/api/projects/".length);
    const rawParts = rest.split("/").filter((part) => part !== "");
    const parts = rawParts.map(decodePart);
    const pid = parts[0];
    const action = parts[1] || "";
    const tail = parts.slice(2);

    if (parts.length === 1 && (method === "GET" || method === "HEAD")) {
      return json(request, 200, { project: await store.getProject(env, user.id, pid, BASE) });
    }
    if (parts.length === 1 && method === "DELETE") {
      if (busyProjects.has(pid)) throw new EngineError("该项目正在生成中，请稍后再删除", "busy", 409);
      const result = await store.deleteProject(env, user.id, pid);
      return json(request, 200, result);
    }
    if (action === "export" && tail.length === 0 && (method === "GET" || method === "HEAD")) {
      const { data, filename } = await store.exportProjectZip(env, user.id, pid);
      return respond(request, 200, data, {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      });
    }
    if (action === "generate" && tail.length === 0 && method === "POST") {
      return handleGenerate(request, env, user, pid);
    }
    if (action === "cancel" && tail.length === 0 && method === "POST") {
      await store.getProjectRecord(env, user.id, pid);
      const cancelled = cancelProjectRuns(pid, user.id);
      return json(request, 200, { ok: true, pid, cancelled });
    }
    if (action === "messages" && tail.length === 0 && method === "POST") {
      const body = await readJson(request);
      const saved = await store.appendErrorMessage(env, user.id, pid, body);
      return json(request, 201, saved);
    }
    if (action === "messages" && tail.length === 1 && method === "DELETE") {
      const result = await store.deleteErrorMessage(env, user.id, pid, tail[0]);
      return json(request, 200, result);
    }
    if (action === "rename" && tail.length === 0 && method === "POST") {
      const body = await readJson(request);
      const project = await store.renameProject(env, user.id, pid, body.title || "", BASE);
      return json(request, 200, { project });
    }
    if (action === "restore" && tail.length === 0 && method === "POST") {
      const body = await readJson(request);
      const project = await store.restoreProject(env, user.id, pid, body.version, BASE);
      return json(request, 200, { project });
    }
    if (action === "publish") {
      if (tail.length === 0 && method === "GET") {
        return json(request, 200, { history: await store.publishHistory(env, user.id, pid) });
      }
      if (tail.length === 0 && method === "POST") {
        const body = await readJson(request);
        const result = await store.publishProject(env, user.id, pid, body, BASE);
        return json(request, 200, result);
      }
      if (tail.length === 1 && tail[0] === "check" && method === "POST") {
        const body = await readJson(request);
        const result = await store.publishCheck(env, user.id, pid, body.slug || "", BASE);
        return json(request, 200, result);
      }
      if (tail.length === 1 && tail[0] === "history" && (method === "GET" || method === "HEAD")) {
        return json(request, 200, { history: await store.publishHistory(env, user.id, pid) });
      }
      if (tail.length === 1 && tail[0] === "rollback" && method === "POST") {
        const body = await readJson(request);
        const project = await store.rollbackPublish(env, user.id, pid, body.version, BASE);
        return json(request, 200, { project });
      }
      if (tail.length === 1 && ["pause", "resume", "unpublish"].includes(tail[0]) && method === "POST") {
        const status = { pause: "paused", resume: "live", unpublish: "unpublished" }[tail[0]];
        const project = await store.setPublishStatus(env, user.id, pid, status, BASE);
        return json(request, 200, { project });
      }
    }
    if (action === "deploy") {
      return handleDeployApi(request, env, user, pid, tail, method);
    }
  }

  throw new EngineError("接口不存在", "not_found", 404);
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------
async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = (request.method || "GET").toUpperCase();

  if (path === BASE) return redirect(`${BASE}/${url.search}`, 308);
  if (!path.startsWith(BASE + "/")) return json(request, 404, { error: { message: "接口不存在", code: "not_found" } });
  const sub = path.slice(BASE.length); // starts with "/"

  // Project-level Atoms Cloud runtime (SDK + preview/published API)
  if (sub === "/runtime/sdk.js" || sub.startsWith("/runtime/")) {
    return handleRuntime(request, env, sub, method);
  }

  // Public assets
  if (sub === "/" || sub === "/index.html") return serveStatic(request, "index.html");
  if (sub === "/favicon.ico") return respond(request, 204, null, { "Cache-Control": "public, max-age=3600" });
  if (sub.startsWith("/static/")) {
    if (!["GET", "HEAD"].includes(method)) return json(request, 405, { error: { message: "方法不允许", code: "method_not_allowed" } });
    return serveStatic(request, sub.slice("/static/".length));
  }
  if (sub === "/api/health" && (method === "GET" || method === "HEAD")) {
    return json(request, 200, {
      ok: true,
      service: "atoms-builder",
      app: APP_NAME,
      version: APP_VERSION,
      phase: 3,
      runtime: "cloudbase",
      engine: "llm+demo",
      llm: true,
      deploy: true,
      auth: "multi-user",
      project_cloud: true,
      database: String(env.TURSO_DATABASE_URL || "").trim() ? "turso" : "unconfigured",
      time: nowIso(),
    });
  }

  // Public template previews & published snapshots
  if ((sub === "/templates" || sub.startsWith("/templates/")) && ["GET", "HEAD"].includes(method)) {
    return serveTemplate(request, url, sub);
  }
  if ((sub === "/p" || sub.startsWith("/p/")) && ["GET", "HEAD"].includes(method)) {
    return servePublished(request, url, env, sub);
  }

  // Preview (owner only)
  if ((sub === "/preview" || sub.startsWith("/preview/")) && ["GET", "HEAD"].includes(method)) {
    return servePreview(request, url, env, sub);
  }

  // Auth endpoints
  if (sub === "/api/auth/register" && method === "POST") {
    const body = await readJson(request);
    const { token, user } = await store.registerUser(env, body);
    return json(request, 200, { ok: true, user }, { "Set-Cookie": sessionCookie(request, token, SESSION_MAX_AGE) });
  }
  if (sub === "/api/auth/login" && method === "POST") {
    const body = await readJson(request);
    const { token, user } = await store.loginUser(env, body);
    return json(request, 200, { ok: true, user }, { "Set-Cookie": sessionCookie(request, token, SESSION_MAX_AGE) });
  }
  if (sub === "/api/auth/logout" && method === "POST") {
    const token = requestToken(request);
    try {
      await store.logoutToken(env, token);
    } catch (error) {
      console.error("[builder] logout failed:", error && error.message ? error.message : error);
    }
    return json(request, 200, { ok: true }, { "Set-Cookie": sessionCookie(request, "", 0) });
  }
  if (sub === "/api/auth/me" && (method === "GET" || method === "HEAD")) {
    const user = await requireUser(request, env);
    return json(request, 200, { user });
  }

  // Everything under /api/ requires login
  if (sub.startsWith("/api/")) {
    const user = await requireUser(request, env);
    return handleApi(request, env, user, sub, method);
  }

  throw new EngineError("页面不存在", "not_found", 404);
}

async function handleBuilderRequest(request, env) {
  try {
    if (request && !request._requestId) {
      const incoming = String(request.headers.get("x-request-id") || "").trim().slice(0, 80);
      request._requestId = incoming || newRequestId();
    }
    return await route(request, env || {});
  } catch (error) {
    return errorResponse(request, error);
  }
}

export default { fetch: handleBuilderRequest };
