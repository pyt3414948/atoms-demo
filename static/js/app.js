/* Atoms Demo SPA entry: bootstrap, hash router, shared settings modal */

import { api } from "./api.js";
import { BRAND_MARK_SVG } from "./icons.js";
import { openSettingsModal } from "./settings.js";
import { renderLanding } from "./landing.js";
import { renderWorkspace } from "./workspace.js";
import { engineLabel, engineMode } from "./ui.js";

const state = {
  settings: null,
  templates: [],
  projects: [],
  loaded: false
};

let cleanupView = null;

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

async function init() {
  const root = document.getElementById("app");
  root.innerHTML = `<div class="page-loader"><div class="loader-mark">${BRAND_MARK_SVG}</div><span>正在打开 Atoms Demo…</span></div>`;
  try {
    const boot = await api.bootstrap();
    state.settings = boot.settings;
    state.templates = boot.templates || [];
    state.projects = boot.projects || [];
    state.loaded = true;
  } catch (error) {
    root.innerHTML = `
      <div class="page-loader">
        <div class="loader-mark">${BRAND_MARK_SVG}</div>
        <strong style="color:var(--ink);font-size:1.05rem">无法连接到 Atoms Demo 本地服务</strong>
        <span style="max-width:420px;text-align:center;line-height:1.75">${String(error && error.message ? error.message : "").replace(/</g, "&lt;")}<br>请确认已在项目目录运行 <code>python server.py</code>，然后刷新此页面。</span>
      </div>`;
    return;
  }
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
  await handleRoute();
}

init();
