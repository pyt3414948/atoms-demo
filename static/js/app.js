/* Atoms Demo SPA entry: auth gate (cloud), bootstrap, hash router, shared settings modal */

import { api, BASE } from "./api.js";
import { BRAND_MARK_SVG, brandMark, icon } from "./icons.js";
import { logoutAndReload } from "./session.js";
import { openSettingsModal } from "./settings.js";
import { renderLanding } from "./landing.js";
import { renderWorkspace } from "./workspace.js";
import { engineLabel, engineMode } from "./ui.js";

const state = {
  settings: null,
  templates: [],
  projects: [],
  user: null,
  cloud: false,
  loaded: false
};

let cleanupView = null;
let listenersBound = false;

function escapeText(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function parseRoute() {
  const raw = (location.hash || "#/").replace(/^#/, "") || "/";
  if (raw.startsWith("/app")) {
    const rest = raw.slice(4).replace(/^\//, "");
    const [idPart, queryPart] = rest.split("?");
    let id = "new";
    try { id = decodeURIComponent(idPart || "new"); } catch (error) { id = "new"; }
    return { name: "workspace", id: id || "new", query: new URLSearchParams(queryPart || "") };
  }
  return { name: "landing" };
}

function refreshEngineUI() {
  const live = engineMode(state.settings) === "llm";
  const label = engineLabel(state.settings);
  document.querySelectorAll("[data-engine-label]").forEach((el) => { el.textContent = label; });
  document.querySelectorAll("[data-engine-dot]").forEach((el) => {
    el.classList.toggle("is-demo", !live);
    el.classList.toggle("is-live", live);
  });
}

async function refreshProjects() {
  const res = await api.projects();
  state.projects = res.projects || [];
  return state.projects;
}

const ctx = {
  state,
  refreshProjects,
  refreshEngineUI,
  logout() {
    return logoutAndReload();
  },
  openSettings() {
    if (!state.settings) return;
    openSettingsModal({
      settings: state.settings,
      onSaved(saved) {
        state.settings = saved;
        refreshEngineUI();
        window.dispatchEvent(new CustomEvent("atoms:settings", { detail: saved }));
      }
    });
  },
  navigate(hash) {
    if (location.hash === hash) handleRoute();
    else location.hash = hash;
  },
  async rerender() {
    await handleRoute();
  },
  browseTemplates() {
    sessionStorage.setItem("atoms_scroll_to_templates", "1");
    if (location.hash === "#/" || location.hash === "" || location.hash === "#") {
      handleRoute();
    } else {
      location.hash = "#/";
    }
  }
};

/* ------------------------------- Auth gate ------------------------------- */

function renderAuth(root, initialMode = "login") {
  let mode = initialMode;
  let busy = false;
  const render = (message = "", type = "") => {
    root.innerHTML = `
      <div class="auth-page">
        <div class="auth-card">
          <div class="auth-brand">
            ${brandMark()}
            <div>
              <strong>Atoms Demo</strong>
              <small>云端工作台 · 多用户隔离</small>
            </div>
          </div>
          <h1 class="auth-title">${mode === "login" ? "登录你的账号" : "创建账号"}</h1>
          <p class="auth-sub">项目与配置按账号保存在云端（Turso），登录后才能使用工作台。云端二期提供内置演示引擎、项目生成、预览、导出、完整发布生命周期与项目级 Atoms Cloud 运行时；真实 LLM、Vercel 集成与外部 Turso 同步将在三期开放。</p>
          <div class="auth-tabs" role="tablist" aria-label="登录或注册">
            <button type="button" role="tab" class="${mode === "login" ? "is-active" : ""}" data-auth-tab="login" aria-selected="${mode === "login"}">登录</button>
            <button type="button" role="tab" class="${mode === "register" ? "is-active" : ""}" data-auth-tab="register" aria-selected="${mode === "register"}">注册</button>
          </div>
          <form class="auth-form" id="authForm" novalidate>
            ${mode === "register" ? `
            <label class="auth-field">
              <span>昵称（可选）</span>
              <input class="field-input" id="authName" name="name" type="text" maxlength="40" autocomplete="nickname" placeholder="怎么称呼你">
            </label>` : ""}
            <label class="auth-field">
              <span>邮箱</span>
              <input class="field-input" id="authEmail" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
            </label>
            <label class="auth-field">
              <span>密码</span>
              <input class="field-input" id="authPassword" name="password" type="password" autocomplete="${mode === "login" ? "current-password" : "new-password"}" placeholder="${mode === "login" ? "输入密码" : "至少 8 位"}" minlength="${mode === "login" ? 1 : 8}" required>
            </label>
            <p class="auth-message${type === "error" ? " is-error" : ""}" id="authMessage" role="alert"${message ? "" : " hidden"}>${escapeText(message)}</p>
            <button class="btn btn-primary btn-lg auth-submit" id="authSubmit" type="submit"${busy ? " disabled" : ""}>
              ${busy ? '<span class="spinner"></span><span>处理中…</span>' : `<span>${mode === "login" ? "登录" : "注册并进入工作台"}</span>${icon("arrowRight")}`}
            </button>
          </form>
          <p class="auth-foot">${mode === "login" ? "还没有账号？" : "已经有账号了？"}<button class="link-btn" type="button" data-auth-tab="${mode === "login" ? "register" : "login"}">${mode === "login" ? "注册一个新账号" : "直接登录"}</button></p>
          <p class="auth-note">${icon("shield")}<span>密码使用 PBKDF2-SHA256 加盐哈希保存在云端数据库；登录状态通过 HttpOnly Cookie 维持，不会在浏览器中暴露密码或会话令牌。</span></p>
        </div>
      </div>`;

    root.querySelectorAll("[data-auth-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (busy) return;
        mode = btn.getAttribute("data-auth-tab") === "register" ? "register" : "login";
        render();
      });
    });

    const form = root.querySelector("#authForm");
    if (!form) return;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy) return;
      const email = (root.querySelector("#authEmail").value || "").trim();
      const password = root.querySelector("#authPassword").value || "";
      const name = root.querySelector("#authName") ? root.querySelector("#authName").value.trim() : "";
      if (!email || !password) {
        render("请填写邮箱和密码。", "error");
        return;
      }
      if (mode === "register" && password.length < 8) {
        render("密码至少需要 8 位。", "error");
        return;
      }
      busy = true;
      render("", "");
      try {
        if (mode === "login") await api.login(email, password);
        else await api.register(email, password, name);
        await boot();
      } catch (error) {
        busy = false;
        render(error && error.message ? error.message : "操作失败，请稍后重试。", "error");
        const emailEl = root.querySelector("#authEmail");
        if (emailEl) emailEl.focus();
      }
    });
  };
  document.title = "登录 · Atoms Demo";
  render();
}

/* --------------------------------- Router --------------------------------- */

async function handleRoute() {
  if (!state.loaded) return;
  if (cleanupView) {
    try { cleanupView(); } catch (error) { /* ignore cleanup errors */ }
    cleanupView = null;
  }
  const route = parseRoute();
  const root = document.getElementById("app");
  if (route.name === "landing") {
    const scrollToTemplates = sessionStorage.getItem("atoms_scroll_to_templates") === "1";
    sessionStorage.removeItem("atoms_scroll_to_templates");
    try { await refreshProjects(); } catch (error) { /* use cached list */ }
    const cleanup = renderLanding(root, ctx, { scrollToTemplates });
    cleanupView = typeof cleanup === "function" ? cleanup : null;
    refreshEngineUI();
  } else {
    const cleanup = await renderWorkspace(root, route, ctx);
    cleanupView = typeof cleanup === "function" ? cleanup : null;
    refreshEngineUI();
  }
}

function bindGlobalListeners() {
  if (listenersBound) return;
  listenersBound = true;
  window.addEventListener("hashchange", () => handleRoute());
  // The skip link must not change the hash (which is used for SPA routing).
  document.addEventListener("click", (event) => {
    const skip = event.target.closest("#skipLink");
    if (!skip) return;
    event.preventDefault();
    const main = document.getElementById("main-content") || document.querySelector(".ws-main") || document.querySelector("main");
    if (!main) return;
    main.setAttribute("tabindex", "-1");
    try { main.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    main.scrollIntoView({ block: "start", behavior: "auto" });
  });
}

async function boot() {
  const root = document.getElementById("app");
  root.innerHTML = `<div class="page-loader"><div class="loader-mark">${BRAND_MARK_SVG}</div><span>正在打开 Atoms Demo…</span></div>`;
  try {
    const bootData = await api.bootstrap();
    state.settings = bootData.settings;
    state.templates = bootData.templates || [];
    state.projects = bootData.projects || [];
    state.user = bootData.user || null;
    state.cloud = Boolean(bootData.settings && bootData.settings.cloud_phase);
    state.loaded = true;
    document.body.classList.toggle("is-cloud", state.cloud);
    bindGlobalListeners();
  } catch (error) {
    if (error && (error.status === 401 || error.code === "unauthorized")) {
      renderAuth(root, "login");
      return;
    }
    const hint = BASE
      ? "请稍后重试；如果问题持续出现，请检查云函数是否已配置 TURSO_DATABASE_URL / TURSO_AUTH_TOKEN。"
      : "请确认已在项目目录运行 <code>python server.py</code>，然后刷新此页面。";
    root.innerHTML = `
      <div class="page-loader">
        <div class="loader-mark">${BRAND_MARK_SVG}</div>
        <strong style="color:var(--ink);font-size:1.05rem">无法连接到 Atoms Demo 服务</strong>
        <span style="max-width:460px;text-align:center;line-height:1.75">${escapeText(error && error.message ? error.message : "")}<br>${hint}</span>
      </div>`;
    return;
  }
  await handleRoute();
}

/* Backward-compatible alias used by the original entry point. */
async function init() {
  await boot();
}

init();
