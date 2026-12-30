/* API client for the Atoms Demo backend */

// 云端部署时整站挂在 /builder 下，本地 Python 服务挂在根路径。
// 后端可通过 window.__ATOMS_BASE__ 注入；否则按当前页面路径自动判断。
export const BASE = (() => {
  if (typeof window !== "undefined" && typeof window.__ATOMS_BASE__ === "string") {
    return window.__ATOMS_BASE__.replace(/\/+$/, "");
  }
  const pathname = typeof location !== "undefined" ? location.pathname || "/" : "/";
  if (pathname === "/builder" || pathname.startsWith("/builder/")) return "/builder";
  return "";
})();

export function withBase(path) {
  const value = String(path || "");
  if (!BASE || !value.startsWith("/") || value.startsWith("//")) return value;
  if (value === BASE || value.startsWith(BASE + "/")) return value;
  return BASE + value;
}

export class ApiError extends Error {
  constructor(message, code = "error", status = 0, requestId = "") {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }
}

async function request(path, options = {}) {
  const { method = "GET", body, signal } = options;
  const init = { method, signal, credentials: "same-origin", headers: { Accept: "application/json" } };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(withBase(path), init);
  } catch (error) {
    if (error && error.name === "AbortError") throw error;
    throw new ApiError("无法连接到 Atoms Demo 服务，请确认服务正在运行。", "network", 0);
  }
  let data = null;
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch (error) { data = null; }
  }
  if (!response.ok) {
    const err = data && data.error ? data.error : {};
    const requestId = (err && (err.request_id || err.requestId)) || response.headers.get("x-request-id") || "";
    throw new ApiError(err.message || `请求失败（HTTP ${response.status}）`, err.code || "http_error", response.status, requestId);
  }
  return data || {};
}

export const api = {
  me: () => request("/api/auth/me"),
  login: (email, password) => request("/api/auth/login", { method: "POST", body: { email, password } }),
  register: (email, password, name) => request("/api/auth/register", { method: "POST", body: { email, password, name } }),
  logout: () => request("/api/auth/logout", { method: "POST", body: {} }),
  bootstrap: () => request("/api/bootstrap"),
  settings: () => request("/api/settings"),
  saveSettings: (payload) => request("/api/settings", { method: "PUT", body: payload }),
  testSettings: (draft) => request("/api/settings/test", { method: "POST", body: { draft } }),
  templates: () => request("/api/templates"),
  projects: () => request("/api/projects"),
  project: (id) => request(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (template) => request("/api/projects", { method: "POST", body: { template } }),
  deleteProject: (id) => request(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
  renameProject: (id, title) => request(`/api/projects/${encodeURIComponent(id)}/rename`, { method: "POST", body: { title } }),
  restoreProject: (id, version) => request(`/api/projects/${encodeURIComponent(id)}/restore`, { method: "POST", body: { version } }),
  cancelRun: (runId) => request(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" }),
  cancelProject: (id) => request(`/api/projects/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  appendMessage: (id, payload) => request(`/api/projects/${encodeURIComponent(id)}/messages`, { method: "POST", body: payload }),
  deleteMessage: (id, messageId) => request(`/api/projects/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`, { method: "DELETE" }),
  publishCheck: (id, slug) => request(`/api/projects/${encodeURIComponent(id)}/publish/check`, { method: "POST", body: { slug } }),
  publishProject: (id, slug, force = false) => request(`/api/projects/${encodeURIComponent(id)}/publish`, { method: "POST", body: { slug, force } }),
  publishHistory: (id) => request(`/api/projects/${encodeURIComponent(id)}/publish/history`),
  rollbackPublish: (id, version) => request(`/api/projects/${encodeURIComponent(id)}/publish/rollback`, { method: "POST", body: { version } }),
  pausePublish: (id) => request(`/api/projects/${encodeURIComponent(id)}/publish/pause`, { method: "POST" }),
  resumePublish: (id) => request(`/api/projects/${encodeURIComponent(id)}/publish/resume`, { method: "POST" }),
  unpublishProject: (id) => request(`/api/projects/${encodeURIComponent(id)}/publish/unpublish`, { method: "POST" }),
  exportUrl: (id) => withBase(`/api/projects/${encodeURIComponent(id)}/export`),
  previewUrl: (id, version) => withBase(`/preview/${encodeURIComponent(id)}/index.html?v=${encodeURIComponent(version)}`),
  liveUrl: (slug) => withBase(`/p/${encodeURIComponent(slug)}/`),
  deployStatus: (id) => request(`/api/projects/${encodeURIComponent(id)}/deploy`),
  deployVercel: (id, payload = {}) => request(`/api/projects/${encodeURIComponent(id)}/deploy/vercel`, { method: "POST", body: payload }),
  refreshVercel: (id) => request(`/api/projects/${encodeURIComponent(id)}/deploy/vercel/status`),
  testVercel: (draft = {}) => request("/api/integrations/vercel/test", { method: "POST", body: draft }),
  saveTurso: (id, payload) => request(`/api/projects/${encodeURIComponent(id)}/deploy/turso`, { method: "PUT", body: payload }),
  testTurso: (id, draft = {}) => request(`/api/projects/${encodeURIComponent(id)}/deploy/turso/test`, { method: "POST", body: draft }),
  syncTurso: (id) => request(`/api/projects/${encodeURIComponent(id)}/deploy/turso/sync`, { method: "POST", body: {} }),
  setTursoMode: (id, mode) => request(`/api/projects/${encodeURIComponent(id)}/deploy/turso/mode`, { method: "POST", body: { mode } }),
  clearTurso: (id) => request(`/api/projects/${encodeURIComponent(id)}/deploy/turso`, { method: "DELETE" })
};

/**
 * POST a prompt to a streaming (SSE over fetch) generation endpoint.
 * Events are dispatched to `onEvent(eventName, data)`. Network errors and
 * non-2xx responses are normalised into an "error" event.
 */
export async function streamGeneration(path, payload, { onEvent, signal }) {
  let response;
  try {
    response = await fetch(withBase(path), {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(payload),
      signal
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      onEvent("aborted", {});
      return { requestId: "" };
    }
    onEvent("error", { message: "无法连接到生成服务，请检查网络或确认服务正在运行。", code: "network", status: 0 });
    return { requestId: "" };
  }

  const headerRequestId = response.headers.get("x-request-id") || "";
  const contentType = (response.headers.get("content-type") || "").toLowerCase();

  if (!response.ok) {
    let message = `生成请求失败（HTTP ${response.status}）`;
    let code = "http_error";
    let requestId = headerRequestId;
    const raw = await response.text().catch(() => "");
    if (raw) {
      try {
        const data = JSON.parse(raw);
        if (data && data.error) {
          message = data.error.message || message;
          code = data.error.code || code;
          requestId = data.error.request_id || data.error.requestId || requestId;
        }
      } catch (error) {
        // Non-JSON error page (gateway/HTML). Keep the HTTP status visible.
        if (/<html|<!doctype/i.test(raw)) message = `生成请求失败（HTTP ${response.status}），服务返回了错误页面，请稍后重试。`;
      }
    }
    onEvent("error", { message, code, status: response.status, requestId });
    return { requestId };
  }

  if (contentType && !contentType.includes("text/event-stream")) {
    // A 200 response that is not an SSE stream: usually a gateway/login page.
    const raw = await response.text().catch(() => "");
    let message = `生成服务返回了非流式响应（HTTP ${response.status}，${contentType.split(";")[0] || "未知类型"}），请稍后重试。`;
    let code = "bad_response";
    let requestId = headerRequestId;
    try {
      const data = JSON.parse(raw);
      if (data && data.error) {
        message = data.error.message || message;
        code = data.error.code || code;
        requestId = data.error.request_id || data.error.requestId || requestId;
      }
    } catch (error) { /* keep default */ }
    onEvent("error", { message, code, status: response.status, requestId });
    return { requestId };
  }

  if (!response.body) {
    onEvent("error", { message: "当前浏览器不支持流式响应，请更换现代浏览器。", code: "stream_unsupported", status: response.status, requestId: headerRequestId });
    return { requestId: headerRequestId };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  function dispatchBlock(block) {
    const lines = block.split("\n");
    let eventName = "message";
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) return;
    let data = {};
    try { data = JSON.parse(dataLines.join("\n")); } catch (error) { data = { raw: dataLines.join("\n") }; }
    if ((eventName === "error" || eventName === "done" || eventName === "cancelled") && data && typeof data === "object" && !data.request_id && headerRequestId) {
      data = { ...data, request_id: headerRequestId };
    }
    onEvent(eventName, data);
  }

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary).trim();
        buffer = buffer.slice(boundary + 2);
        if (block) dispatchBlock(block);
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    const tail = buffer.trim();
    if (tail) dispatchBlock(tail);
  } catch (error) {
    if (error && error.name === "AbortError") {
      onEvent("aborted", {});
      return { requestId: headerRequestId };
    }
    const detail = error && error.message ? `（${String(error.message).slice(0, 80)}）` : "";
    onEvent("error", { message: `与生成服务的连接中断了${detail}，请检查网络后重试。`, code: "stream_interrupted", status: response.status, requestId: headerRequestId });
    return { requestId: headerRequestId };
  }
  return { requestId: headerRequestId };
}
