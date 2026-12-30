/* Workspace: multi-agent team builder with live preview, team artifacts, follow-up queue and publish */

import { api, streamGeneration, withBase } from "./api.js";
import { BRAND_MARK_SVG, brandMark, icon } from "./icons.js";
import { highlightCode, languageLabel, lineCount } from "./highlight.js";
import { openPublishModal } from "./publish.js";
import { accountChip, logoutAndReload } from "./session.js";
import { countTeamAssets, renderTeamView } from "./team-view.js";
import {
  confirmDialog,
  copyText,
  engineMode,
  escapeHtml,
  formatClock,
  formatDateTime,
  formatRelative,
  openModal,
  promptCharLimit,
  renderMessageText,
  toast
} from "./ui.js";

const GLYPHS = { nova: "N", flowboard: "F", focus: "◔", ledger: "¥", memory: "✦", pulse: "P", "atlas-crm": "A" };
const MODE_LABELS = { demo: "演示引擎", template: "模板", llm: "真实 LLM" };
const RUN_MODE_LABEL = { build: "构建", plan: "仅规划", ask: "问答" };
const RUN_MODES = [
  { id: "build", label: "构建", icon: "zap", hint: "团队规划、实现、验证并交付可运行代码" },
  { id: "plan", label: "仅规划", icon: "layers", hint: "只产出任务简报、研究、PRD 与架构，等你批准后再写代码" },
  { id: "ask", label: "问答", icon: "message", hint: "基于团队工件与代码回答问题，不修改文件" }
];
const AGENT_COLORS = {
  Mike: "#4267ff", Iris: "#0e9a9a", Emma: "#d9534f", Bob: "#7c5cff",
  Alex: "#1e9a6b", David: "#c98608", Sarah: "#d9537a", Adrian: "#8f5b2f"
};
const QUEUE_KEY = "atoms_followup_queue_v1";
const QUEUE_LIMIT = 10;
const LAST_ERROR_KEY = "atoms_last_error_v1";
const ERROR_CODE_LABELS = {
  internal: "服务器内部错误",
  network: "网络连接失败",
  stream_interrupted: "连接中断",
  stream_unsupported: "浏览器不支持流式响应",
  bad_response: "服务响应异常",
  http_error: "请求失败",
  unauthorized: "登录已过期",
  forbidden: "没有权限",
  not_found: "资源不存在",
  busy: "项目正在生成中",
  payload_too_large: "请求内容过大",
  prompt_too_long: "需求描述过长",
  invalid_prompt: "需求描述为空",
  invalid_mode: "不支持的工作模式",
  turso_error: "数据库错误",
  turso_unreachable: "无法连接数据库",
  store_error: "数据读写失败",
  llm_config: "LLM 配置不完整",
  aborted: "生成已取消",
  error: "生成失败"
};

function readLastNewError() {
  try {
    const raw = sessionStorage.getItem(LAST_ERROR_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || !data.content) return null;
    return data;
  } catch (error) {
    return null;
  }
}

function saveLastNewError(data) {
  try {
    if (data) sessionStorage.setItem(LAST_ERROR_KEY, JSON.stringify(data));
    else sessionStorage.removeItem(LAST_ERROR_KEY);
  } catch (error) { /* storage unavailable */ }
}

const WELCOME_PROMPTS = [
  { emoji: "☕", title: "精品咖啡品牌官网", desc: "品牌故事 · 今日菜单 · 预约到店", prompt: "为「山雾咖啡」做一个有质感的精品咖啡品牌官网，包含今日菜单、品牌故事和预约到店。" },
  { emoji: "🗂", title: "拖拽式任务看板", desc: "优先级 · 搜索 · 自动保存", prompt: "做一个拖拽式任务看板，支持新建任务、优先级标记、搜索和自动保存，品牌名叫「FlowBoard 任务看板」。" },
  { emoji: "🧩", title: "全栈 CRM 客户管理", desc: "登录注册 · 云数据库 · 销售漏斗", prompt: "做一个带登录、云数据库和销售漏斗的客户管理系统，品牌名叫「Atlas CRM 客户管理」。" },
  { emoji: "🍅", title: "番茄专注钟", desc: "今日任务 · 白噪音 · 专注统计", prompt: "做一个界面温暖好看的番茄专注钟，带今日任务清单、白噪音和专注统计。" }
];

function hexToRgba(hex, alpha) {
  let value = String(hex || "#4267FF").replace("#", "");
  if (value.length === 3) value = value.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(value)) value = "4267FF";
  const num = parseInt(value, 16);
  return `rgba(${(num >> 16) & 255},${(num >> 8) & 255},${num & 255},${alpha})`;
}

function fileMeta(path) {
  const ext = (path.split(".").pop() || "").toLowerCase();
  const map = {
    html: { label: "HTML", cls: "fb-html" },
    htm: { label: "HTML", cls: "fb-html" },
    css: { label: "CSS", cls: "fb-css" },
    js: { label: "JS", cls: "fb-js" },
    mjs: { label: "JS", cls: "fb-js" },
    json: { label: "{}", cls: "fb-json" },
    webmanifest: { label: "{}", cls: "fb-json" },
    xml: { label: "XML", cls: "fb-json" },
    md: { label: "MD", cls: "fb-md" },
    txt: { label: "TXT", cls: "fb-other" },
    svg: { label: "SVG", cls: "fb-svg" }
  };
  return map[ext] || { label: ext.slice(0, 3).toUpperCase() || "TXT", cls: "fb-other" };
}

function fileBadge(path) {
  const meta = fileMeta(path);
  return `<span class="file-badge ${meta.cls}">${meta.label}</span>`;
}

function fileSize(size) {
  if (size == null) return "";
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

function fileRank(path) {
  return { "index.html": 0, "styles.css": 1, "app.js": 2, "robots.txt": 6, "sitemap.xml": 7, "README.md": 9 }[path] ?? 5;
}

function uid() {
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/* ------------------------------ follow-up queue store ------------------------------ */
function readQueueStore() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    return {};
  }
}

function sanitizeQueue(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item.prompt === "string" && item.prompt.trim())
    .slice(0, QUEUE_LIMIT)
    .map((item) => ({
      id: typeof item.id === "string" && item.id ? item.id : uid(),
      prompt: String(item.prompt).trim().slice(0, 4000),
      mode: ["build", "plan", "ask"].includes(item.mode) ? item.mode : "build"
    }));
}

function loadQueue(key) {
  const store = readQueueStore();
  return sanitizeQueue(store[key]);
}

function persistQueue(key, items) {
  try {
    const store = readQueueStore();
    if (items.length) store[key] = items;
    else delete store[key];
    localStorage.setItem(QUEUE_KEY, JSON.stringify(store));
  } catch (error) { /* storage unavailable: queue stays in memory */ }
}

function migrateQueueKey(from, to) {
  if (!from || !to || from === to) return;
  try {
    const store = readQueueStore();
    if (!store[from]) return;
    const merged = sanitizeQueue((store[to] || []).concat(store[from]));
    delete store[from];
    if (merged.length) store[to] = merged;
    localStorage.setItem(QUEUE_KEY, JSON.stringify(store));
  } catch (error) { /* ignore */ }
}

export async function renderWorkspace(root, route, ctx) {
  const templates = ctx.state.templates || [];
  let settings = ctx.state.settings;
  let project = null;
  let isNew = route.id === "new";
  let messages = [];
  let files = [];
  let versions = [];
  let selectedFile = "index.html";
  let currentPane = "preview";
  let currentDevice = "desktop";
  let activeMobileTab = "chat";
  let generating = false;
  let destroyed = false;
  let abortController = null;
  let lastTitle = "";
  let draft = null;
  let topModal = null;

  /* multi-agent / queue state */
  let runMode = "build";
  let runId = null;
  let runContext = null;
  let cancelRequested = false;
  let agentSteps = [];
  let workingEngine = "";
  let workingMode = "build";
  let workingTitle = "正在连接 AI 团队…";
  let workingLogText = "正在连接 AI 团队…";
  let workingStart = 0;
  let workingInterval = null;
  let pendingProject = null;
  let queueKey = isNew ? "__new__" : "";
  let queue = [];
  let editingQueueId = null;
  let restoredPrompt = "";

  if (isNew) {
    const raw = sessionStorage.getItem("atoms_draft");
    if (raw) {
      try { draft = JSON.parse(raw); } catch (error) { draft = null; }
      sessionStorage.removeItem("atoms_draft");
      if (draft && draft.prompt) saveLastNewError(null);
    }
  }

  try { await ctx.refreshProjects(); } catch (error) { /* keep cached list */ }

  if (!isNew) {
    try {
      const res = await api.project(route.id);
      project = res.project;
      queueKey = project.id;
      messages = (project.messages || []).slice();
      files = (project.files || []).slice();
      versions = (project.versions || []).slice();
      lastTitle = project.title || "";
      selectedFile = files.some((f) => f.path === "index.html") ? "index.html" : files[0]?.path || "index.html";
      const planned = isProjectPlanned();
      if (planned) {
        currentPane = "team";
        activeMobileTab = "team";
      } else {
        activeMobileTab = files.length ? "preview" : "chat";
      }
    } catch (error) {
      toast(error && error.message ? error.message : "项目不存在或已被删除", "error");
      ctx.navigate("#/app/new");
      return () => {};
    }
  } else {
    draft = draft || null;
    if (!draft) {
      const lastError = readLastNewError();
      if (lastError) {
        messages = [
          {
            role: "assistant",
            error: true,
            content: String(lastError.content || ""),
            code: String(lastError.code || ""),
            requestId: String(lastError.requestId || ""),
            status: Number(lastError.status) || 0,
            retryPrompt: String(lastError.retryPrompt || ""),
            retryMeta: { mode: ["build", "plan", "ask"].includes(lastError.retryMode) ? lastError.retryMode : "build", approve_plan: !!lastError.retryApprovePlan },
            ts: lastError.ts || new Date().toISOString()
          }
        ];
        lastTitle = "";
        restoredPrompt = String(lastError.retryPrompt || "");
      }
    }
  }
  queue = loadQueue(queueKey);

  function isProjectPlanned() {
    return !!(project && project.workflow && project.workflow.stage === "planned" && !project.workflow.plan_approved);
  }

  function hasSite() {
    return !!(project && project.version > 0 && files.length > 0);
  }

  function templateMeta(slug) {
    return templates.find((t) => t.slug === slug) || null;
  }

  function projectGlyph(item) {
    const meta = item.template ? templateMeta(item.template) : null;
    const accent = meta?.accent || (item.engine_type === "llm" ? "#4267FF" : "#8a8a95");
    const glyph = meta ? GLYPHS[item.template] || "A" : "AI";
    return `<span class="ws-project-icon" style="color:${accent};background:${hexToRgba(accent, 0.16)}">${escapeHtml(glyph)}</span>`;
  }

  function sidebarProjectsMarkup() {
    const list = ctx.state.projects || [];
    if (!list.length) {
      return '<div class="ws-side-empty">还没有项目。<br>在对话框里写下第一个想法吧。</div>';
    }
    return list
      .map((item) => {
        const active = project && item.id === project.id;
        const pub = item.publish || null;
        const badge = pub && pub.status === "live" ? '<span class="ws-project-live" title="已上线">LIVE</span>' : item.stage === "planned" ? '<span class="ws-project-plan" title="计划待确认">计划</span>' : "";
        return `
          <div class="ws-project${active ? " is-active" : ""}" data-project-id="${escapeHtml(item.id)}">
            <a class="ws-project-link" href="#/app/${encodeURIComponent(item.id)}">
              ${projectGlyph(item)}
              <span class="ws-project-meta">
                <strong>${escapeHtml(item.title || "未命名项目")}${badge}</strong>
                <small>${escapeHtml(formatRelative(item.updated_at) || "刚刚")} · v${Number(item.version) || 0}</small>
              </span>
            </a>
            <button class="ws-project-del" type="button" data-delete-project="${escapeHtml(item.id)}" aria-label="删除项目 ${escapeHtml(item.title || "")}" title="删除项目">${icon("trash")}</button>
          </div>`;
      })
      .join("");
  }

  const hasInitialSite = hasSite();
  const initialTitle = project ? project.title : "";
  const titlePlaceholder = "新项目";
  const modeButtonsMarkup = RUN_MODES.map(
    (m) => `<button class="composer-mode" type="button" role="tab" data-run-mode="${m.id}" aria-selected="false" title="${escapeHtml(m.hint)}">${icon(m.icon)}<span>${escapeHtml(m.label)}</span></button>`
  ).join("");

  root.innerHTML = `
  <div class="workspace" id="workspace" data-mobile-tab="${activeMobileTab}">
    <aside class="ws-sidebar" id="wsSidebar" aria-label="项目与引擎">
      <div class="ws-side-head">
        <a class="ws-logo" href="#/" aria-label="返回 Atoms Demo 首页">
          ${brandMark()}
          <span class="logo-text">Atoms<span class="logo-tag">Demo</span></span>
        </a>
        <button class="icon-btn ws-side-close" type="button" data-action="close-sidebar" aria-label="关闭侧栏">${icon("close")}</button>
      </div>
      <a class="ws-new-btn" href="#/app/new" data-new-project>${icon("plus")}<span>新建项目</span></a>
      <div class="ws-projects">
        <div class="ws-section-label"><span>最近项目</span><span class="ws-count" id="wsProjectCount">${(ctx.state.projects || []).length}</span></div>
        <div class="ws-project-list" id="wsProjectList"></div>
      </div>
      <div class="ws-side-bottom">
        <button class="ws-engine-card" type="button" data-action="open-settings" title="配置 LLM">
          <span class="ws-engine-icon"><span class="status-dot" data-engine-dot></span></span>
          <span class="ws-engine-text">
            <small>当前生成引擎</small>
            <strong data-engine-label>演示引擎</strong>
            <em>点击配置 LLM →</em>
          </span>
        </button>
        ${accountChip(ctx.state, "account-chip-side")}
        <div class="ws-side-links">
          <button type="button" data-action="browse-templates">${icon("layers")} 浏览模板</button>
          <a href="#/">${icon("arrowLeft")} 返回首页</a>
        </div>
      </div>
    </aside>
    <div class="ws-scrim" id="wsScrim" data-action="close-sidebar" hidden></div>

    <main class="ws-main">
      <header class="ws-topbar">
        <div class="ws-top-left">
          <button class="icon-btn ws-menu-btn" id="wsMenuBtn" type="button" aria-label="打开项目列表">${icon("menu")}</button>
          <div class="ws-title-wrap">
            <input class="ws-title-input" id="projectTitle" type="text" maxlength="60" value="${escapeHtml(initialTitle)}" placeholder="${titlePlaceholder}" aria-label="项目名称" autocomplete="off" spellcheck="false">
            <div class="ws-title-sub">
              <span class="ws-status-dot" id="wsStatusDot"></span>
              <span id="wsStatusText">${project ? "准备就绪" : "等待你的想法"}</span>
              <span class="ws-dot-sep">·</span>
              <span id="wsVersionText">${project && project.version ? `v${project.version}` : "草稿"}</span>
            </div>
          </div>
        </div>
        <div class="ws-top-actions">
          <span class="ws-top-engine"><span class="status-dot" data-engine-dot></span><span data-engine-label>演示引擎</span></span>
          <button class="icon-btn ws-top-icon" id="historyBtn" type="button" title="历史版本" aria-label="历史版本" disabled>${icon("history")}</button>
          <button class="btn btn-outline btn-sm ws-share-btn" id="shareBtn" type="button" disabled title="复制预览链接">${icon("link")}<span>复制预览链接</span></button>
          <button class="btn btn-outline btn-sm ws-publish-btn" id="publishBtn" type="button" disabled title="发布到线上">${icon("globe")}<span id="publishBtnLabel">发布</span></button>
          <button class="btn btn-primary btn-sm ws-export-btn" id="exportBtn" type="button" disabled>${icon("download")}<span>导出 ZIP</span></button>
        </div>
      </header>

      <div class="ws-mobile-tabs" role="tablist" aria-label="工作区视图">
        <button type="button" data-mobile-tab="chat" role="tab">${icon("message")} 对话</button>
        <button type="button" data-mobile-tab="preview" role="tab">${icon("eye")} 预览</button>
        <button type="button" data-mobile-tab="code" role="tab">${icon("code")} 代码</button>
        <button type="button" data-mobile-tab="team" role="tab">${icon("users")} 团队</button>
      </div>

      <div class="ws-body">
        <section class="chat-panel" aria-label="对话">
          <div class="chat-scroll" id="chatScroll"></div>
          <div class="chat-bottom">
            <div class="chat-queue" id="chatQueue" hidden></div>
            <div class="chat-quick" id="chatQuick" hidden></div>
            <div class="chat-composer" id="chatComposer">
              <div class="composer-modes" role="tablist" aria-label="运行模式">
                <span class="composer-modes-label">${icon("users")} 团队模式</span>
                <div class="composer-modes-list">${modeButtonsMarkup}</div>
              </div>
              <textarea id="chatInput" rows="1" placeholder="描述你想构建的产品，越具体越好…" aria-label="输入你的需求"></textarea>
              <div class="chat-composer-bar">
                <span class="chat-engine"><span class="status-dot" data-engine-dot></span><span data-engine-label>演示引擎</span></span>
                <div class="composer-actions">
                  <button class="chat-stop" id="chatStop" type="button" hidden>${icon("stop")}<span>停止</span></button>
                  <button class="chat-send" id="chatSend" type="button" aria-label="发送需求" title="发送（Enter）">${icon("arrowUp")}</button>
                </div>
              </div>
            </div>
            <p class="chat-hint"><span><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd> + <kbd>Enter</kbd> 换行 · 生成中发送会进入队列</span><span class="chat-hint-engine" data-engine-label>演示引擎</span></p>
          </div>
        </section>

        <section class="preview-panel" aria-label="应用预览、代码与团队工件">
          <div class="preview-toolbar">
            <div class="preview-tabs" role="tablist" aria-label="切换预览、代码或团队">
              <button class="preview-tab is-active" type="button" data-pane="preview" role="tab" aria-selected="true">${icon("eye")}<span>预览</span></button>
              <button class="preview-tab" type="button" data-pane="code" role="tab" aria-selected="false">${icon("code")}<span>代码</span><span class="tab-count" id="fileCount">0</span></button>
              <button class="preview-tab" type="button" data-pane="team" role="tab" aria-selected="false">${icon("users")}<span>团队</span><span class="tab-count" id="teamCount" hidden>0</span></button>
            </div>
            <div class="preview-tools" id="previewTools">
              <div class="device-switch" role="group" aria-label="预览设备尺寸">
                <button class="is-active" type="button" data-device="desktop" title="桌面视图" aria-label="桌面视图">${icon("desktop")}</button>
                <button type="button" data-device="tablet" title="平板视图" aria-label="平板视图">${icon("tablet")}</button>
                <button type="button" data-device="smartphone" title="手机视图" aria-label="手机视图">${icon("smartphone")}</button>
              </div>
              <span class="toolbar-sep" aria-hidden="true"></span>
              <button class="icon-btn" id="refreshPreviewBtn" type="button" title="刷新预览" aria-label="刷新预览">${icon("refresh")}</button>
              <button class="icon-btn" id="openPreviewBtn" type="button" title="在新标签页打开" aria-label="在新标签页打开预览">${icon("external")}</button>
            </div>
          </div>

          <div class="preview-stage" id="previewStage">
            <div class="preview-progress" id="previewProgress" hidden><span></span></div>

            <div class="preview-canvas" id="previewCanvas" hidden>
              <div class="preview-frame-wrap device-desktop" id="frameWrap">
                <iframe id="previewFrame" title="应用实时预览" src="${hasInitialSite ? escapeHtml(api.previewUrl(project.id, project.version)) : "about:blank"}" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups"></iframe>
              </div>
            </div>

            <div class="preview-empty" id="previewEmpty" hidden>
              <div class="empty-browser" aria-hidden="true">
                <div class="empty-browser-bar"><i></i><i></i><i></i><span></span></div>
                <div class="empty-browser-body">
                  <div class="empty-skeleton-nav"><b></b><span></span><span></span><span></span></div>
                  <div class="empty-skeleton-hero">
                    <div><b></b><span></span><span class="short"></span><em></em></div>
                    <i></i>
                  </div>
                  <div class="empty-skeleton-cards"><span></span><span></span><span></span></div>
                </div>
                <span class="empty-cursor">${icon("sparkles")}</span>
              </div>
              <h2>你的应用会出现在这里</h2>
              <p>在左侧描述你的想法。Mike 会带领团队先完成规划、PRD 与架构，再实现代码、验证并生成 SEO；通过「发布」可以得到独立的线上地址。</p>
              <div class="empty-steps">
                <span><b>1</b> 描述想法</span><i></i><span><b>2</b> 团队规划与构建</span><i></i><span><b>3</b> 预览 · 验证 · 发布</span>
              </div>
            </div>

            <div class="team-view" id="teamView" hidden></div>

            <div class="code-view" id="codeView" hidden>
              <div class="code-side">
                <div class="code-side-head"><span>文件</span><span class="tab-count" id="codeFileCount">0</span></div>
                <div class="code-files" id="codeFiles"></div>
              </div>
              <div class="code-main">
                <div class="code-toolbar">
                  <span class="code-path" id="codeFilePath">index.html</span>
                  <div class="code-actions">
                    <button class="btn btn-ghost btn-xs" id="copyCodeBtn" type="button">${icon("copy")}<span>复制</span></button>
                    <button class="btn btn-ghost btn-xs" id="downloadFileBtn" type="button">${icon("download")}<span>下载文件</span></button>
                  </div>
                </div>
                <div class="code-scroll" id="codeScroll">
                  <div class="code-inner">
                    <pre class="code-linenums" id="codeLineNums" aria-hidden="true"></pre>
                    <pre class="code-pre" tabindex="0"><code id="codeContent"></code></pre>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  </div>`;

  const workspaceEl = root.querySelector("#workspace");
  const el = {
    sidebar: root.querySelector("#wsSidebar"),
    scrim: root.querySelector("#wsScrim"),
    menuBtn: root.querySelector("#wsMenuBtn"),
    projectList: root.querySelector("#wsProjectList"),
    projectCount: root.querySelector("#wsProjectCount"),
    titleInput: root.querySelector("#projectTitle"),
    statusDot: root.querySelector("#wsStatusDot"),
    statusText: root.querySelector("#wsStatusText"),
    versionText: root.querySelector("#wsVersionText"),
    historyBtn: root.querySelector("#historyBtn"),
    shareBtn: root.querySelector("#shareBtn"),
    publishBtn: root.querySelector("#publishBtn"),
    publishBtnLabel: root.querySelector("#publishBtnLabel"),
    exportBtn: root.querySelector("#exportBtn"),
    mobileTabs: Array.from(root.querySelectorAll(".ws-mobile-tabs [data-mobile-tab]")),
    chatScroll: root.querySelector("#chatScroll"),
    chatQueue: root.querySelector("#chatQueue"),
    chatQuick: root.querySelector("#chatQuick"),
    chatInput: root.querySelector("#chatInput"),
    chatSend: root.querySelector("#chatSend"),
    chatStop: root.querySelector("#chatStop"),
    modeButtons: Array.from(root.querySelectorAll(".composer-mode[data-run-mode]")),
    previewTabs: Array.from(root.querySelectorAll(".preview-tab")),
    previewTools: root.querySelector("#previewTools"),
    deviceButtons: Array.from(root.querySelectorAll(".device-switch [data-device]")),
    refreshPreviewBtn: root.querySelector("#refreshPreviewBtn"),
    openPreviewBtn: root.querySelector("#openPreviewBtn"),
    previewProgress: root.querySelector("#previewProgress"),
    previewCanvas: root.querySelector("#previewCanvas"),
    previewEmpty: root.querySelector("#previewEmpty"),
    teamView: root.querySelector("#teamView"),
    teamCount: root.querySelector("#teamCount"),
    codeView: root.querySelector("#codeView"),
    frameWrap: root.querySelector("#frameWrap"),
    previewFrame: root.querySelector("#previewFrame"),
    fileCount: root.querySelector("#fileCount"),
    codeFileCount: root.querySelector("#codeFileCount"),
    codeFiles: root.querySelector("#codeFiles"),
    codePath: root.querySelector("#codeFilePath"),
    codeContent: root.querySelector("#codeContent"),
    codeLineNums: root.querySelector("#codeLineNums"),
    codeScroll: root.querySelector("#codeScroll"),
    copyCodeBtn: root.querySelector("#copyCodeBtn"),
    downloadFileBtn: root.querySelector("#downloadFileBtn")
  };

  /* ------------------------------ timers & cleanup ------------------------------ */
  let timers = [];
  function schedule(fn, ms) {
    const id = window.setTimeout(() => { timers = timers.filter((x) => x !== id); if (!destroyed) fn(); }, ms);
    timers.push(id);
    return id;
  }
  function clearWorkingTicker() {
    if (workingInterval !== null) { window.clearInterval(workingInterval); workingInterval = null; }
  }
  function clearAllTimers() {
    clearWorkingTicker();
    timers.forEach((id) => window.clearTimeout(id));
    timers = [];
  }

  /* ------------------------------ sidebar ------------------------------ */
  function renderSidebar() {
    el.projectList.innerHTML = sidebarProjectsMarkup();
    el.projectCount.textContent = String((ctx.state.projects || []).length);
  }

  function openSidebar() {
    workspaceEl.classList.add("sidebar-open");
    el.scrim.hidden = false;
    document.body.classList.add("ws-drawer-open");
  }
  function closeSidebar() {
    workspaceEl.classList.remove("sidebar-open");
    el.scrim.hidden = true;
    document.body.classList.remove("ws-drawer-open");
  }

  el.projectList.addEventListener("click", async (event) => {
    const del = event.target.closest("[data-delete-project]");
    if (!del) return;
    event.preventDefault();
    event.stopPropagation();
    const id = del.getAttribute("data-delete-project");
    const item = (ctx.state.projects || []).find((p) => p.id === id);
    if (!item) return;
    const ok = await confirmDialog({
      title: "删除这个项目？",
      message: `「${item.title}」的全部代码、团队工件、对话、云数据库与历史版本都会被删除，且无法恢复。`,
      confirmText: "删除项目",
      cancelText: "再想想",
      danger: true
    });
    if (!ok) return;
    try {
      await api.deleteProject(id);
      toast("项目已删除", "success");
      await ctx.refreshProjects().catch(() => {});
      renderSidebar();
      if (project && project.id === id) ctx.navigate("#/app/new");
    } catch (error) {
      toast(error && error.message ? error.message : "删除失败，请稍后重试", "error");
    }
  });

  /* ------------------------------ topbar helpers ------------------------------ */
  function setTopStatus(text, kind = "idle") {
    el.statusText.textContent = text;
    el.statusDot.className = `ws-status-dot${kind === "busy" ? " is-busy" : kind === "ok" ? " is-ok" : kind === "error" ? " is-error" : ""}`;
  }

  function updatePublishButton() {
    const pub = project && project.summary && project.summary.publish ? project.summary.publish : null;
    const live = !!(pub && pub.status === "live");
    const paused = !!(pub && pub.status === "paused");
    const stale = !!(pub && pub.has_unpublished_changes);
    el.publishBtn.disabled = generating || !hasSite();
    el.publishBtn.classList.toggle("is-live", live);
    el.publishBtn.classList.toggle("has-update", !!stale);
    if (!hasSite()) {
      el.publishBtn.title = "先让团队生成可运行的应用，再发布上线";
    } else if (live) {
      el.publishBtn.title = stale ? `已上线 ${pub.url} · 有未发布的更改` : `已上线 ${pub.url}`;
    } else if (paused) {
      el.publishBtn.title = `已暂停 ${pub.url}`;
    } else if (pub && pub.status === "unpublished") {
      el.publishBtn.title = "已取消发布，可重新发布";
    } else {
      el.publishBtn.title = "发布到线上";
    }
    el.publishBtnLabel.textContent = live ? (stale ? "更新发布" : "已上线") : paused ? "重新上线" : "发布";
  }

  function updateTeamBadge() {
    const count = countTeamAssets(project && project.artifacts, project && project.cloud);
    if (el.teamCount) {
      el.teamCount.textContent = String(count);
      el.teamCount.hidden = !count;
    }
  }

  function updateActionButtons() {
    const has = hasSite();
    el.historyBtn.disabled = generating || !(project && versions.length);
    el.shareBtn.disabled = generating || !has;
    el.exportBtn.disabled = generating || !has;
    el.refreshPreviewBtn.disabled = !has;
    el.openPreviewBtn.disabled = !has;
    el.fileCount.textContent = String(files.length);
    el.codeFileCount.textContent = String(files.length);
    workspaceEl.classList.toggle("has-site", has);
    updatePublishButton();
    updateTeamBadge();
  }

  function updateVersionText() {
    el.versionText.textContent = project && project.version ? `v${project.version}` : project ? "草稿" : "草稿";
  }

  function hasFile(path) {
    return files.some((f) => f.path === path);
  }

  /* ------------------------------ preview / panes ------------------------------ */
  function applyVisibility() {
    const has = hasSite();
    el.previewCanvas.hidden = !(has && currentPane === "preview");
    el.previewEmpty.hidden = !(!has && currentPane === "preview");
    el.teamView.hidden = currentPane !== "team";
    el.codeView.hidden = currentPane !== "code";
    el.previewTools.hidden = currentPane !== "preview";
    el.previewTabs.forEach((btn) => {
      const active = btn.getAttribute("data-pane") === currentPane;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function setPreviewSrc(force = false) {
    if (!hasSite()) {
      el.previewFrame.src = "about:blank";
      return;
    }
    const base = api.previewUrl(project.id, project.version);
    el.previewFrame.src = force ? `${base}&t=${Date.now()}` : base;
  }

  function setMobileTab(tab) {
    activeMobileTab = ["preview", "code", "team"].includes(tab) ? tab : "chat";
    workspaceEl.setAttribute("data-mobile-tab", activeMobileTab);
    el.mobileTabs.forEach((btn) => {
      const active = btn.getAttribute("data-mobile-tab") === activeMobileTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function renderTeamViewPane() {
    if (!el.teamView) return;
    renderTeamView(el.teamView, {
      artifacts: project ? project.artifacts : null,
      workflow: project ? project.workflow : null,
      cloud: project ? project.cloud : null
    });
  }

  function showPane(pane, options = {}) {
    currentPane = pane === "code" ? "code" : pane === "team" ? "team" : "preview";
    if (currentPane === "team") renderTeamViewPane();
    applyVisibility();
    if (options.syncMobile !== false && window.innerWidth <= 980) {
      setMobileTab(currentPane === "code" ? "code" : currentPane === "team" ? "team" : "preview");
    }
  }

  /* ------------------------------ code view ------------------------------ */
  function renderFileList() {
    const sorted = files.slice().sort((a, b) => fileRank(a.path) - fileRank(b.path) || a.path.localeCompare(b.path));
    if (!sorted.length) {
      el.codeFiles.innerHTML = '<div class="code-files-empty">暂无文件</div>';
      return;
    }
    el.codeFiles.innerHTML = sorted
      .map(
        (file) => `
        <button class="code-file${file.path === selectedFile ? " is-active" : ""}" type="button" data-file="${escapeHtml(file.path)}" title="${escapeHtml(file.path)}">
          ${fileBadge(file.path)}
          <span class="code-file-name">${escapeHtml(file.path)}</span>
          <span class="code-file-size">${fileSize(file.size)}</span>
        </button>`
      )
      .join("");
  }

  function currentFile() {
    return files.find((f) => f.path === selectedFile) || null;
  }

  function renderCodeView() {
    if (!files.length) {
      el.codePath.textContent = "暂无文件";
      el.codeContent.innerHTML = '<span class="code-placeholder">// 还没有生成代码\n// 先让团队构建项目；如果只想先看计划，可以使用「仅规划」模式。</span>';
      el.codeLineNums.textContent = "1\n2";
      el.copyCodeBtn.disabled = true;
      el.downloadFileBtn.disabled = true;
      renderFileList();
      return;
    }
    if (!hasFile(selectedFile)) {
      selectedFile = hasFile("index.html") ? "index.html" : files[0].path;
    }
    const file = currentFile();
    renderFileList();
    if (!file) return;
    el.codePath.innerHTML = `${escapeHtml(file.path)}<span class="code-lang">${escapeHtml(languageLabel(file.language))}</span>`;
    const binary = !!file.binary;
    el.copyCodeBtn.disabled = binary;
    el.downloadFileBtn.disabled = binary;
    if (binary) {
      el.codeContent.innerHTML = '<span class="code-placeholder">// 这是一个二进制文件，无法在代码视图中直接预览。\n// 可以刷新预览查看效果，或导出 ZIP 后查看。</span>';
      el.codeLineNums.textContent = "1\n2";
    } else {
      el.codeContent.innerHTML = highlightCode(file.content || "", file.language || "text");
      const lines = lineCount(file.content || "");
      let nums = "";
      for (let i = 1; i <= lines; i += 1) nums += i + "\n";
      el.codeLineNums.textContent = nums;
    }
    el.codeScroll.scrollTop = 0;
    el.codeScroll.scrollLeft = 0;
  }

  function openFileInCode(path) {
    if (!hasFile(path)) {
      toast("这个文件已不在当前版本中", "error");
      return;
    }
    selectedFile = path;
    showPane("code");
    renderCodeView();
  }

  /* ------------------------------ chat render ------------------------------ */
  function messageFileChips(msg) {
    const paths = (msg.files || []).filter((p) => hasFile(p));
    if (!paths.length) return "";
    return `<div class="msg-files">${paths
      .map((p) => `<button class="msg-file" type="button" data-open-file="${escapeHtml(p)}" title="在代码视图中打开 ${escapeHtml(p)}">${fileBadge(p)}<span>${escapeHtml(p)}</span></button>`)
      .join("")}</div>`;
  }

  function messageAgentsMarkup(msg) {
    const agents = Array.isArray(msg.agents) ? msg.agents : [];
    if (!agents.length) return "";
    return `<div class="msg-agents" aria-label="参与本次任务的 AI 团队成员">${agents
      .map((a) => {
        const name = String(a.name || "AI");
        const role = a.role || "AI 团队成员";
        const tip = `${name} · ${role}${a.summary ? `：${a.summary}` : ""}`;
        return `<span class="msg-agent" title="${escapeHtml(tip)}"><i style="background:${AGENT_COLORS[name] || "#4267ff"}">${escapeHtml(name.slice(0, 1))}</i><span>${escapeHtml(name)}</span></span>`;
      })
      .join("")}</div>`;
  }

  function messageVerificationMarkup(msg) {
    const v = msg.verification;
    if (!v || typeof v !== "object") return "";
    const passed = !!v.passed;
    const total = Number(v.checks_total) || 0;
    const ok = Number(v.checks_passed) || 0;
    const rounds = Number(v.rounds) || 0;
    return `<button class="msg-verify ${passed ? "is-pass" : "is-warn"}" type="button" data-jump-team title="在「团队」面板查看完整验证报告与验收标准映射">
      ${icon(passed ? "shield" : "alertCircle")}
      <span>QA ${passed ? "通过" : "待处理"} · ${escapeHtml(v.score == null ? "—" : v.score)} 分</span>
      ${total ? `<small>${ok}/${total} 项检查</small>` : ""}
      ${rounds ? `<small>自动修复 ${rounds} 轮</small>` : ""}
      <em>查看报告</em>
    </button>`;
  }

  function messagePlanCardMarkup() {
    return `<div class="msg-plan-card">
      <div class="msg-plan-icon">${icon("layers")}</div>
      <div class="msg-plan-copy">
        <strong>团队计划已就绪，等待你的批准</strong>
        <p>任务简报、研究假设、PRD 与架构已保存。Alex 还没有写代码；批准后才会开始构建。</p>
      </div>
      <div class="msg-plan-actions">
        <button class="btn btn-outline btn-xs" type="button" data-jump-team>${icon("users")}<span>查看计划</span></button>
        <button class="btn btn-dark btn-xs" type="button" data-approve-plan>${icon("play")}<span>批准并构建</span></button>
      </div>
    </div>`;
  }

  function versionCardMarkup(msg) {
    if (!msg.version_created || msg.no_version || msg.plan_ready || msg.stage === "ask" || msg.stage === "planned") return "";
    const version = Number(msg.project_version) || 0;
    if (!version) return "";
    const label = msg.version_label || msg.summary || "更新项目";
    return `<button class="msg-version-card" type="button" data-open-history title="查看历史版本">
      <span class="mvc-badge">v${version}</span>
      <span class="mvc-text"><strong>${escapeHtml(label)}</strong><small>版本快照已保存 · 点击查看历史版本</small></span>
      ${icon("history")}
    </button>`;
  }

  function messageMarkup(msg, index, info) {
    if (msg.role === "user") {
      const tag = msg.mode && msg.mode !== "build" && RUN_MODE_LABEL[msg.mode] ? `<span class="msg-user-mode">${escapeHtml(RUN_MODE_LABEL[msg.mode])}</span>` : "";
      return `<div class="msg msg-user"><div class="msg-bubble">${tag}${escapeHtml(msg.content).replace(/\n/g, "<br>")}</div></div>`;
    }
    if (msg.error) {
      const code = String(msg.code || "");
      const requestId = String(msg.requestId || msg.request_id || "");
      const status = Number(msg.status) || 0;
      const codeLabel = ERROR_CODE_LABELS[code] || "";
      const metaBits = [];
      if (code) metaBits.push(`错误码：${code}${codeLabel && codeLabel !== code ? `（${codeLabel}）` : ""}`);
      if (status) metaBits.push(`HTTP ${status}`);
      if (requestId) metaBits.push(`请求 ID：${requestId}`);
      const metaLine = metaBits.length ? `<div class="msg-error-meta">${metaBits.map(escapeHtml).join(" · ")}</div>` : "";
      return `
        <div class="msg msg-assistant msg-soft-error">
          <span class="msg-avatar">${BRAND_MARK_SVG}</span>
          <div class="msg-body">
            <div class="msg-error-card" role="alert" data-error-code="${escapeHtml(code || "error")}">
              <div class="msg-error-head">${icon("alertCircle")} 这次生成没有完成${msg.ts ? `<span class="msg-error-time">${escapeHtml(formatClock(msg.ts))}</span>` : ""}</div>
              <p>${escapeHtml(msg.content)}</p>
              ${metaLine}
              <div class="msg-error-actions">
                <button class="btn btn-dark btn-xs" type="button" data-retry="${index}">${icon("refresh")} 重试</button>
                <button class="btn btn-outline btn-xs" type="button" data-copy-error="${index}">${icon("copy")} 复制错误详情</button>
                ${msg.code && /llm|config|key/.test(msg.code) ? `<button class="btn btn-outline btn-xs" type="button" data-action="open-settings">${icon("settings")} 检查 LLM 配置</button>` : ""}
              </div>
            </div>
          </div>
        </div>`;
    }
    const mode = msg.mode || "demo";
    const stage = msg.stage || "built";
    const isAsk = stage === "ask";
    const planPending = Boolean(msg.plan_ready) && info.planPending && index === info.lastPlanIndex;
    const warnings = Array.isArray(msg.warnings) && msg.warnings.length
      ? `<div class="msg-warnings">${icon("info")}<span>${escapeHtml(msg.warnings.join("；"))}</span></div>`
      : "";
    return `
      <div class="msg msg-assistant${planPending ? " is-plan" : ""}">
        <span class="msg-avatar">${BRAND_MARK_SVG}</span>
        <div class="msg-body">
          <div class="msg-content">${renderMessageText(msg.content)}</div>
          ${messageAgentsMarkup(msg)}
          ${messageVerificationMarkup(msg)}
          ${planPending ? messagePlanCardMarkup() : ""}
          ${versionCardMarkup(msg)}
          ${messageFileChips(msg)}
          ${warnings}
          <div class="msg-foot">
            <span class="msg-mode mode-${escapeHtml(mode)}">${MODE_LABELS[mode] || "AI"}</span>
            ${msg.plan_ready && !planPending && info.projectStage === "built" ? '<span class="msg-foot-tag is-ok">计划已批准并构建</span>' : ""}
            ${(isAsk || (msg.no_version && !msg.plan_ready && stage !== "planned")) ? '<span class="msg-foot-tag">未改动文件</span>' : ""}
            ${msg.summary ? `<span class="msg-summary" title="${escapeHtml(msg.summary)}">${escapeHtml(msg.summary)}</span>` : ""}
            <span class="msg-time">${formatClock(msg.ts)}</span>
          </div>
        </div>
      </div>`;
  }

  function welcomeMarkup() {
    return `
      <div class="chat-welcome">
        <div class="welcome-mark">${BRAND_MARK_SVG}</div>
        <h2>今天想构建什么？</h2>
        <p>用一句话描述你的想法。Mike 会带领 8 位 AI 专家完成研究、PRD、架构、编码、验证与 SEO，把它变成可运行、可预览、可发布的应用。</p>
        <div class="welcome-grid">
          ${WELCOME_PROMPTS.map(
            (item) => `
            <button class="welcome-card" type="button" data-welcome-prompt="${escapeHtml(item.prompt)}">
              <span class="wc-emoji" aria-hidden="true">${item.emoji}</span>
              <span class="wc-text"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.desc)}</small></span>
              <span class="wc-arrow">${icon("arrowUpRight")}</span>
            </button>`
          ).join("")}
        </div>
        <p class="welcome-foot">当前引擎：<strong data-engine-label>演示引擎</strong><br>三种模式：构建 / 仅规划 / 问答 · 生成中继续发送会自动进入后续队列</p>
      </div>`;
  }

  function workingMarkup() {
    return `
      <div class="msg msg-assistant msg-working" id="workingMsg">
        <span class="msg-avatar">${BRAND_MARK_SVG}</span>
        <div class="msg-body">
          <div class="working-card" role="status" aria-live="polite">
            <div class="working-head">
              <span class="working-title"><span class="working-pulse" aria-hidden="true"></span><span id="workingTitle">${escapeHtml(workingTitle)}</span></span>
              <span class="working-head-right">
                ${workingMode ? `<span class="working-tag is-mode">${escapeHtml(RUN_MODE_LABEL[workingMode] || "构建")}模式</span>` : ""}
                ${workingEngine ? `<span class="working-tag">${workingEngine === "llm" ? "真实 LLM" : "演示引擎"}</span>` : ""}
                <span class="working-elapsed" id="workingElapsed">0.0s</span>
              </span>
            </div>
            <ol class="agent-timeline" id="agentTimeline"></ol>
            <div class="working-log" id="workingLog"></div>
          </div>
        </div>
      </div>`;
  }

  function messageContextInfo() {
    let lastPlanIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i] && messages[i].role === "assistant" && messages[i].plan_ready) { lastPlanIndex = i; break; }
    }
    return {
      lastPlanIndex,
      planPending: isProjectPlanned(),
      projectStage: project && project.workflow ? project.workflow.stage : "idle"
    };
  }

  function renderMessages() {
    if (!messages.length && !generating) {
      el.chatScroll.innerHTML = welcomeMarkup();
      el.chatScroll.scrollTop = 0;
      ctx.refreshEngineUI();
      return;
    }
    const info = messageContextInfo();
    el.chatScroll.innerHTML = messages.map((msg, index) => messageMarkup(msg, index, info)).join("") + (generating ? workingMarkup() : "");
    if (generating) updateWorkingDom();
    scrollChatToBottom();
    ctx.refreshEngineUI();
  }

  function scrollChatToBottom(behavior = "auto") {
    window.requestAnimationFrame(() => {
      if (!destroyed && el.chatScroll) {
        try { el.chatScroll.scrollTo({ top: el.chatScroll.scrollHeight, behavior }); } catch (error) { el.chatScroll.scrollTop = el.chatScroll.scrollHeight; }
      }
    });
  }

  /* ------------------------------ working bubble (agent timeline) ------------------------------ */
  function agentTimelineMarkup() {
    if (!agentSteps.length) {
      return `<li class="agent-step is-waiting">
        <span class="agent-avatar" style="--agent:#4267ff">${icon("users")}</span>
        <div class="agent-step-main">
          <div class="agent-step-head"><strong>AI 团队</strong><span class="agent-state"><span class="mini-spinner"></span>正在连接</span></div>
          <p class="agent-step-title">等待 Mike 拆解任务…</p>
        </div>
      </li>`;
    }
    return agentSteps
      .map((s) => {
        const working = s.status !== "done";
        const name = String(s.agent || "AI");
        const tools = Array.isArray(s.tools) ? s.tools : [];
        return `<li class="agent-step ${working ? "is-working" : "is-done"}" data-step-id="${escapeHtml(s.step_id || "")}">
          <span class="agent-avatar" style="--agent:${AGENT_COLORS[name] || "#4267ff"}">${escapeHtml(name.slice(0, 1))}</span>
          <div class="agent-step-main">
            <div class="agent-step-head">
              <strong>${escapeHtml(name)}</strong>
              <span class="agent-role">${escapeHtml(s.role || "")}</span>
              <span class="agent-state">${working ? '<span class="mini-spinner"></span>进行中' : `${icon("check")} 完成`}</span>
            </div>
            <p class="agent-step-title">${escapeHtml(s.title || "")}</p>
            ${!working && s.summary ? `<p class="agent-step-summary">${escapeHtml(s.summary)}</p>` : ""}
            ${working && tools.length ? `<div class="agent-tools">${tools.slice(0, 6).map((t) => `<span>${escapeHtml(t)}</span>`).join("")}</div>` : ""}
          </div>
        </li>`;
      })
      .join("");
  }

  function updateElapsed() {
    const elapsed = root.querySelector("#workingElapsed");
    if (elapsed) elapsed.textContent = `${((performance.now() - workingStart) / 1000).toFixed(1)}s`;
  }

  function updateWorkingDom() {
    if (!generating) return;
    updateElapsed();
    const titleEl = root.querySelector("#workingTitle");
    if (titleEl) titleEl.textContent = workingTitle;
    const timeline = root.querySelector("#agentTimeline");
    if (timeline) {
      timeline.innerHTML = agentTimelineMarkup();
      // Keep the currently working agent in view inside the compact timeline.
      timeline.scrollTop = timeline.scrollHeight;
    }
    const log = root.querySelector("#workingLog");
    if (log) log.textContent = workingLogText || "";
  }

  function upsertAgent(step) {
    if (!step || !step.step_id) return;
    const index = agentSteps.findIndex((s) => s.step_id === step.step_id);
    if (index === -1) {
      agentSteps.push({
        step_id: step.step_id,
        agent: step.agent || "AI",
        role: step.role || "",
        status: step.status || "working",
        title: step.title || "",
        summary: step.summary || "",
        tools: Array.isArray(step.tools) ? step.tools.slice(0, 8) : []
      });
    } else {
      const prev = agentSteps[index];
      agentSteps[index] = {
        ...prev,
        ...step,
        summary: step.summary || prev.summary || "",
        tools: Array.isArray(step.tools) && step.tools.length ? step.tools.slice(0, 8) : prev.tools || []
      };
    }
    updateWorkingDom();
    scrollChatToBottom();
  }

  function startWorkingTicker() {
    clearWorkingTicker();
    workingStart = performance.now();
    updateWorkingDom();
    workingInterval = window.setInterval(() => {
      if (!generating) return;
      updateElapsed();
    }, 100);
  }

  /* ------------------------------ follow-up queue ------------------------------ */
  function saveQueue() {
    persistQueue(queueKey, queue);
  }

  function renderQueue() {
    if (!el.chatQueue) return;
    if (!queue.length) {
      el.chatQueue.hidden = true;
      el.chatQueue.innerHTML = "";
      return;
    }
    el.chatQueue.hidden = false;
    const canRun = !generating;
    const items = queue
      .map((item, index) => {
        const modeLabel = RUN_MODE_LABEL[item.mode] || "构建";
        if (editingQueueId === item.id) {
          return `<li class="queue-item is-editing" data-queue-id="${escapeHtml(item.id)}">
            <span class="queue-index">${index + 1}</span>
            <input class="queue-edit-input" type="text" maxlength="4000" value="${escapeHtml(item.prompt)}" data-queue-edit-input aria-label="编辑队列需求">
            <span class="queue-mode qm-${escapeHtml(item.mode)}">${modeLabel}</span>
            <div class="queue-actions">
              <button type="button" class="queue-act is-primary" data-queue-action="save" title="保存" aria-label="保存">${icon("check")}</button>
              <button type="button" class="queue-act" data-queue-action="cancel" title="取消" aria-label="取消编辑">${icon("close")}</button>
            </div>
          </li>`;
        }
        return `<li class="queue-item" data-queue-id="${escapeHtml(item.id)}">
          <span class="queue-index">${index + 1}</span>
          <span class="queue-mode qm-${escapeHtml(item.mode)}">${modeLabel}</span>
          <span class="queue-text" title="${escapeHtml(item.prompt)}">${escapeHtml(item.prompt)}</span>
          <div class="queue-actions">
            <button type="button" class="queue-act" data-queue-action="up" title="上移" aria-label="上移" ${index === 0 ? "disabled" : ""}>${icon("chevronUp")}</button>
            <button type="button" class="queue-act" data-queue-action="down" title="下移" aria-label="下移" ${index === queue.length - 1 ? "disabled" : ""}>${icon("chevronDown")}</button>
            <button type="button" class="queue-act" data-queue-action="edit" title="编辑" aria-label="编辑">${icon("edit")}</button>
            <button type="button" class="queue-act is-danger" data-queue-action="delete" title="移除" aria-label="移除">${icon("trash")}</button>
          </div>
        </li>`;
      })
      .join("");
    el.chatQueue.innerHTML = `
      <div class="queue-head">
        <span class="queue-title">${icon("layers")} 后续队列 <b>${queue.length}</b></span>
        <span class="queue-sub">${generating ? "当前任务完成后自动执行" : "等待执行"}</span>
        ${canRun ? `<button class="queue-run" type="button" data-queue-action="run">${icon("play")} 立即执行</button>` : ""}
      </div>
      <ul class="queue-list">${items}</ul>`;
    if (generating) scrollChatToBottom();
  }

  function enqueuePrompt(prompt, mode) {
    if (queue.length >= QUEUE_LIMIT) {
      toast(`后续队列已满（最多 ${QUEUE_LIMIT} 条），请先执行或移除一些`, "error");
      return false;
    }
    queue.push({ id: uid(), prompt, mode: RUN_MODE_LABEL[mode] ? mode : "build" });
    saveQueue();
    renderQueue();
    return true;
  }

  function dequeueNext() {
    if (!queue.length) return null;
    const next = queue.shift();
    if (editingQueueId === next.id) editingQueueId = null;
    saveQueue();
    renderQueue();
    return next;
  }

  function maybeRunQueue(delay = 0) {
    if (destroyed || generating || !queue.length) return;
    if (delay) {
      schedule(() => maybeRunQueue(0), delay);
      return;
    }
    const next = dequeueNext();
    if (!next) return;
    runPrompt(next.prompt, { mode: next.mode, approve_plan: false, fromQueue: true });
  }

  function queueAction(action, item) {
    const index = queue.findIndex((q) => q.id === item.id);
    if (index === -1) return;
    if (action === "delete") {
      queue.splice(index, 1);
      if (editingQueueId === item.id) editingQueueId = null;
      saveQueue();
      renderQueue();
      return;
    }
    if (action === "up" && index > 0) {
      [queue[index - 1], queue[index]] = [queue[index], queue[index - 1]];
      saveQueue();
      renderQueue();
      return;
    }
    if (action === "down" && index < queue.length - 1) {
      [queue[index + 1], queue[index]] = [queue[index], queue[index + 1]];
      saveQueue();
      renderQueue();
      return;
    }
    if (action === "edit") {
      editingQueueId = item.id;
      renderQueue();
      const input = el.chatQueue.querySelector("[data-queue-edit-input]");
      if (input) {
        input.focus();
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (error) { /* ignore */ }
      }
      return;
    }
    if (action === "cancel") {
      editingQueueId = null;
      renderQueue();
      return;
    }
    if (action === "save") {
      const li = el.chatQueue.querySelector(`.queue-item[data-queue-id="${item.id}"]`);
      const input = li ? li.querySelector("[data-queue-edit-input]") : null;
      const value = input ? input.value.trim() : "";
      if (!value) {
        toast("队列需求不能为空", "error");
        if (input) input.focus();
        return;
      }
      queue[index].prompt = value.slice(0, 4000);
      editingQueueId = null;
      saveQueue();
      renderQueue();
      return;
    }
    if (action === "run") {
      editingQueueId = null;
      renderQueue();
      maybeRunQueue(0);
    }
  }

  el.chatQueue.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-queue-action]");
    if (btn) {
      const li = btn.closest(".queue-item");
      const item = li ? queue.find((q) => q.id === li.getAttribute("data-queue-id")) : null;
      if (item) queueAction(btn.getAttribute("data-queue-action"), item);
      return;
    }
    const editInput = event.target.closest("[data-queue-edit-input]");
    if (editInput) return;
  });
  el.chatQueue.addEventListener("keydown", (event) => {
    const input = event.target.closest("[data-queue-edit-input]");
    if (!input) return;
    const li = input.closest(".queue-item");
    const item = li ? queue.find((q) => q.id === li.getAttribute("data-queue-id")) : null;
    if (!item) return;
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      queueAction("save", item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      queueAction("cancel", item);
    }
  });

  /* ------------------------------ quick chips, modes & composer ------------------------------ */
  function renderQuickChips() {
    if (!el.chatQuick) return;
    if (generating) {
      // Give the agent timeline and follow-up queue the vertical space while running.
      el.chatQuick.hidden = true;
      el.chatQuick.innerHTML = "";
      return;
    }
    if (isProjectPlanned()) {
      el.chatQuick.hidden = false;
      el.chatQuick.innerHTML =
        `<span class="chat-quick-label">计划待确认</span>` +
        `<button class="chat-chip is-primary" type="button" data-approve-plan${generating ? " disabled" : ""}>${icon("play")} 批准计划并开始构建</button>` +
        ["把主色换成森林绿", "把品牌名改为「小满」"].map((c) => `<button class="chat-chip" type="button" data-quick="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("");
      return;
    }
    if (!hasSite()) {
      el.chatQuick.hidden = true;
      el.chatQuick.innerHTML = "";
      return;
    }
    const live = engineMode(settings) === "llm";
    const chips = live
      ? ["优化移动端布局与触控体验", "让界面更有设计感，增加克制动效", "检查并修复所有交互细节"]
      : ["把主色换成森林绿", "把主色换成日落橙", "把品牌名改为「小满」"];
    el.chatQuick.hidden = false;
    el.chatQuick.innerHTML =
      `<span class="chat-quick-label">${live ? "继续修改" : "演示引擎快捷修改"}</span>` +
      chips.map((c) => `<button class="chat-chip" type="button" data-quick="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("");
  }

  function autoResizeInput() {
    el.chatInput.style.height = "auto";
    el.chatInput.style.height = `${Math.min(160, Math.max(24, el.chatInput.scrollHeight))}px`;
  }

  function updateModeChips() {
    el.modeButtons.forEach((btn) => {
      const id = btn.getAttribute("data-run-mode");
      const meta = RUN_MODES.find((m) => m.id === id);
      const disabled = id === "ask" && !project;
      btn.disabled = disabled;
      btn.classList.toggle("is-active", id === runMode);
      btn.setAttribute("aria-selected", id === runMode ? "true" : "false");
      btn.title = disabled ? "先构建或规划一个项目，再使用问答模式" : meta ? meta.hint : "";
    });
  }

  function updateComposerPlaceholder() {
    const planned = isProjectPlanned();
    if (runMode === "ask") {
      el.chatInput.placeholder = "基于团队工件和代码提问，例如：这个项目的验收标准有哪些？";
    } else if (runMode === "plan") {
      el.chatInput.placeholder = project
        ? "描述你想规划或调整的内容，团队只更新计划，不写代码…"
        : "描述你想做的产品，团队会先产出任务简报、PRD 和架构…";
    } else {
      el.chatInput.placeholder = !project
        ? "描述你想构建的产品，越具体越好…"
        : planned
          ? "补充要求，或直接发送消息按计划开始构建…"
          : "继续描述你想修改的地方，例如：把主色换成森林绿…";
    }
  }

  function setComposerBusy(busy) {
    generating = busy;
    el.chatInput.disabled = false;
    el.chatSend.disabled = false;
    el.chatSend.innerHTML = busy ? icon("layers") : icon("arrowUp");
    el.chatSend.classList.toggle("is-queueing", busy);
    el.chatSend.setAttribute("aria-label", busy ? "加入后续队列" : "发送需求");
    el.chatSend.title = busy ? "加入后续队列（Enter）" : "发送（Enter）";
    el.chatStop.hidden = !busy;
    el.chatStop.disabled = false;
    el.chatStop.innerHTML = `${icon("stop")}<span>停止</span>`;
    el.titleInput.disabled = busy;
    el.previewProgress.hidden = !busy;
    updateActionButtons();
    updateModeChips();
    renderQueue();
  }

  /* ------------------------------ generation lifecycle ------------------------------ */
  function clearRunState() {
    clearWorkingTicker();
    runId = null;
    runContext = null;
    cancelRequested = false;
    agentSteps = [];
    pendingProject = null;
    abortController = null;
  }

  function adoptProject(updated, options = {}) {
    const previousSelected = selectedFile;
    const previousKey = queueKey;
    project = updated;
    isNew = false;
    messages = (project.messages || []).slice();
    files = (project.files || []).slice();
    versions = (project.versions || []).slice();
    queueKey = project.id;
    if (previousKey !== queueKey) migrateQueueKey(previousKey, queueKey);
    selectedFile = files.some((f) => f.path === previousSelected)
      ? previousSelected
      : files.some((f) => f.path === "index.html")
        ? "index.html"
        : files[0]?.path || "index.html";
    lastTitle = project.title || "";
    if (options.switchUrl) {
      try { history.replaceState(null, "", `#/app/${encodeURIComponent(project.id)}`); } catch (error) { /* ignore */ }
    }
    el.titleInput.value = lastTitle;
    document.title = `${project.title} · Atoms Demo 工作台`;
  }

  function finishGeneration(updatedProject, options = {}) {
    const cancelled = !!options.cancelled;
    const context = runContext || {};
    const wasNew = context.wasNew !== undefined ? context.wasNew : (isNew || !context.projectId);
    const previousVersion = context.previousVersion !== undefined ? context.previousVersion : 0;
    const requestMode = context.mode || "build";
    clearRunState();
    const versionChanged = previousVersion !== updatedProject.version;
    adoptProject(updatedProject, { switchUrl: wasNew });
    setComposerBusy(false);
    updateVersionText();
    updateComposerPlaceholder();
    if (versionChanged) setPreviewSrc(false);
    if (requestMode === "plan" && runMode === "plan") {
      runMode = "build";
      updateModeChips();
      updateComposerPlaceholder();
    }
    const stage = project.workflow ? project.workflow.stage : "idle";
    const lastMsg = messages[messages.length - 1] || {};
    const planPending = isProjectPlanned() && Boolean(lastMsg.plan_ready || stage === "planned");
    const isAsk = lastMsg.stage === "ask";

    renderMessages();
    renderQuickChips();
    renderCodeView();
    renderTeamViewPane();
    applyVisibility();
    updateActionButtons();
    updateModeChips();
    renderQueue();

    // Choose the most useful pane after the run.
    if (planPending) {
      if (window.innerWidth <= 980) {
        showPane("team", { syncMobile: false });
        setMobileTab("team");
      } else {
        showPane("team");
      }
    } else if (isAsk) {
      if (window.innerWidth <= 980) setMobileTab("chat");
    } else if (!cancelled && window.innerWidth <= 980 && activeMobileTab === "chat" && hasSite()) {
      showPane("preview", { syncMobile: false });
      setMobileTab("preview");
    }

    if (cancelled) {
      if (planPending) {
        setTopStatus("已停止 · 已保留团队计划", "ok");
        toast(queue.length ? "已停止代码生成，团队计划已保留；即将开始队列中的下一条" : "已停止代码生成，团队计划已保留");
      } else {
        setTopStatus("已停止生成", "idle");
        toast(queue.length ? "已停止当前任务，即将开始队列中的下一条" : "已停止生成");
      }
    } else if (queue.length) {
      setTopStatus(wasNew ? "已生成，即将执行队列" : "刚刚更新，即将执行队列", "ok");
      toast("本步已完成，即将开始队列中的下一条", "success");
    } else if (planPending) {
      setTopStatus("计划待你确认", "ok");
      toast("团队计划已就绪，请查看并批准");
    } else if (isAsk) {
      setTopStatus("已回答，未修改代码", "ok");
      toast("已回答，未修改代码");
    } else {
      setTopStatus(wasNew ? "已生成，可以继续修改" : versionChanged ? "刚刚更新" : "已处理你的消息", "ok");
      toast(wasNew ? "项目生成完成，已保存" : versionChanged ? "更新完成，预览已刷新" : "已处理你的消息", "success");
    }

    ctx.refreshProjects().then(() => {
      if (destroyed) return;
      renderSidebar();
      ctx.refreshEngineUI();
    }).catch(() => {});

    if (queue.length) maybeRunQueue(420);
    else if ((wasNew || planPending) && window.innerWidth > 980) {
      schedule(() => { if (!destroyed && !generating) el.chatInput.focus(); }, 80);
    }
  }

  function handleCancelled(data, meta) {
    if (data && data.project) {
      finishGeneration(data.project, { cancelled: true, meta });
      return;
    }
    // No project was kept (new project cancelled before any plan existed).
    const context = runContext || {};
    clearRunState();
    if (context.userMsgTs) {
      messages = messages.filter((m) => !(m.local && m.ts === context.userMsgTs));
    }
    setComposerBusy(false);
    if (!project) {
      isNew = true;
      el.titleInput.value = "";
    }
    if (!queue.length && meta && meta.prompt && !el.chatInput.value.trim()) {
      el.chatInput.value = meta.prompt;
      autoResizeInput();
    }
    renderMessages();
    renderQuickChips();
    renderTeamViewPane();
    applyVisibility();
    updateActionButtons();
    updateModeChips();
    updateComposerPlaceholder();
    renderQueue();
    setTopStatus("已停止生成", "idle");
    toast(queue.length ? "已停止当前任务，即将开始队列中的下一条" : "已停止生成");
    if (queue.length) maybeRunQueue(420);
  }

  const pendingErrorPersists = new WeakMap();

  function persistErrorMessage(payload) {
    if (!project || !project.id) return Promise.resolve(null);
    return api.appendMessage(project.id, payload)
      .then((res) => (res && res.message ? res.message : null))
      .catch(() => null);
  }

  async function copyErrorMessage(index) {
    const msg = messages[index];
    if (!msg || !msg.error) return;
    const requestId = msg.requestId || msg.request_id || "";
    const lines = [
      "Atoms Demo 生成错误详情",
      `时间：${msg.ts || ""}`,
      `错误信息：${msg.content || ""}`,
      `错误码：${msg.code || "unknown"}`,
    ];
    if (requestId) lines.push(`请求 ID：${requestId}`);
    if (msg.status) lines.push(`HTTP 状态：${msg.status}`);
    lines.push(`项目：${project ? `${project.title || ""}（${project.id}）` : "新项目（未保存）"}`);
    lines.push(`页面：${location.href}`);
    lines.push(`浏览器：${navigator.userAgent}`);
    const ok = await copyText(lines.join("\n"));
    toast(ok ? "错误详情已复制，可以发给开发者排查" : "复制失败，请手动选择错误信息复制", ok ? "success" : "error");
  }

  function failGeneration(message, code, meta = {}, info = {}) {
    const context = runContext || {};
    const wasNew = context.wasNew !== undefined ? context.wasNew : (isNew && !project);
    clearRunState();
    setComposerBusy(false);
    el.titleInput.value = project ? project.title : "";
    const errorCode = code || info.code || "";
    const requestId = info.requestId || info.request_id || "";
    const errorMsg = {
      role: "assistant",
      error: true,
      content: message || "生成失败，请稍后重试。",
      code: errorCode,
      requestId,
      status: Number(info.status) || 0,
      retryPrompt: meta.prompt || context.prompt || "",
      retryMeta: { mode: meta.mode || context.mode || "build", approve_plan: !!meta.approve_plan },
      ts: new Date().toISOString()
    };
    if (info.messageId || info.message_id) errorMsg.id = info.messageId || info.message_id;
    messages.push(errorMsg);
    if (errorCode !== "aborted") {
      const persistPayload = {
        content: errorMsg.content,
        code: errorMsg.code,
        requestId: errorMsg.requestId,
        status: errorMsg.status,
        retryPrompt: errorMsg.retryPrompt,
        retryMode: errorMsg.retryMeta.mode,
        retryApprovePlan: errorMsg.retryMeta.approve_plan
      };
      if (wasNew && !project) {
        saveLastNewError({ ...persistPayload, ts: errorMsg.ts });
      } else if (project && project.id && !info.persisted) {
        const task = persistErrorMessage(persistPayload).then((saved) => {
          if (saved && saved.id) errorMsg.id = saved.id;
          return saved;
        });
        pendingErrorPersists.set(errorMsg, task);
        task.finally(() => pendingErrorPersists.delete(errorMsg));
      }
    }
    renderMessages();
    renderQuickChips();
    renderTeamViewPane();
    applyVisibility();
    updateActionButtons();
    updateModeChips();
    updateComposerPlaceholder();
    renderQueue();
    if (window.innerWidth <= 980) setMobileTab("chat");
    if (wasNew && (meta.prompt || context.prompt)) {
      el.chatInput.value = meta.prompt || context.prompt;
      autoResizeInput();
    }
    scrollChatToBottom();
    setTopStatus(errorCode === "aborted" ? "已取消" : "生成失败", errorCode === "aborted" ? "idle" : "error");
    if (errorCode !== "aborted") {
      toast(errorCode === "llm_config" ? "LLM 还没有配置完整，请检查配置" : "生成失败，详情已显示在对话中", "error");
    }
  }

  function handleStreamEvent(event, data, meta) {
    if (destroyed) return;
    if (!generating) return;
    if (event === "run") {
      if (!data) return;
      runId = data.run_id || null;
      workingEngine = data.engine || workingEngine;
      if (cancelRequested && runId) requestServerCancel(runId);
      return;
    }
    if (event === "project") {
      if (data && data.id) {
        pendingProject = { id: data.id, title: data.title || "" };
        if (data.title && isNew && !lastTitle) el.titleInput.value = data.title;
      }
      return;
    }
    if (event === "agent") {
      if (data && data.step_id) upsertAgent(data);
      return;
    }
    if (event === "status") {
      if (data && data.message) workingLogText = data.message;
      updateWorkingDom();
      return;
    }
    if (event === "files") {
      workingLogText = data && data.plan_ready
        ? "团队计划已保存，正在整理交付物…"
        : data && data.stage === "ask"
          ? "回答已生成，正在保存对话…"
          : "文件已写入，正在刷新预览…";
      updateWorkingDom();
      return;
    }
    if (event === "done") {
      if (data && data.project) finishGeneration(data.project, { cancelled: false, meta });
      return;
    }
    if (event === "cancelled") {
      handleCancelled(data || {}, meta);
      return;
    }
    if (event === "error") {
      failGeneration(data && data.message, data && data.code, meta, data || {});
      return;
    }
    if (event === "aborted") {
      // The stream was aborted because the user navigated away; cleanup happens there.
      if (destroyed) return;
      failGeneration("生成已被中断。", "aborted", meta);
    }
  }

  async function runPrompt(prompt, options = {}) {
    if (generating || destroyed) return;
    const mode = RUN_MODE_LABEL[options.mode] ? options.mode : "build";
    const approvePlan = !!options.approve_plan;
    const fromQueue = !!options.fromQueue;
    if (!prompt) return;
    if (mode === "ask" && !project) {
      toast("先构建或规划一个项目，再使用问答模式");
      return;
    }
    const targetWasNew = isNew && !project;
    if (targetWasNew) {
      messages = [];
      lastTitle = "";
      saveLastNewError(null);
    }
    const userMsg = { role: "user", content: prompt, ts: new Date().toISOString(), local: true, mode };
    messages.push(userMsg);
    runContext = {
      wasNew: targetWasNew,
      previousVersion: project ? project.version : 0,
      projectId: project ? project.id : null,
      mode,
      approve_plan: approvePlan,
      prompt,
      userMsgTs: userMsg.ts
    };
    runId = null;
    cancelRequested = false;
    pendingProject = null;
    agentSteps = [];
    workingMode = mode;
    workingEngine = engineMode(settings);
    workingTitle = mode === "ask" ? "Mike 正在结合项目上下文回答" : mode === "plan" ? "AI 团队正在规划产品" : targetWasNew ? "AI 团队正在构建新项目" : "AI 团队正在迭代项目";
    workingLogText = mode === "plan" ? "Mike 正在拆解需求，随后 Iris、Emma 与 Bob 会产出共享计划…" : "正在连接 AI 团队，Mike 即将拆解任务…";
    if (!fromQueue) {
      el.chatInput.value = "";
      autoResizeInput();
    }
    setComposerBusy(true);
    setTopStatus(mode === "ask" ? "Mike 正在回答…" : generating ? "AI 团队工作中…" : "正在生成…", "busy");
    renderMessages();
    renderQuickChips();
    applyVisibility();
    if (window.innerWidth <= 980) setMobileTab("chat");
    scrollChatToBottom();
    startWorkingTicker();

    abortController = new AbortController();
    const targetPath = targetWasNew ? "/api/generate" : `/api/projects/${encodeURIComponent(project.id)}/generate`;
    const payload = { prompt, mode };
    if (approvePlan) payload.approve_plan = true;
    const meta = { prompt, mode, approve_plan: approvePlan };
    // If a brand-new generation is cut off after the server announced a project
    // id but before any turn was written, remove the empty placeholder project
    // (e.g. after a cloud-function timeout killed the stream). Never deletes a
    // project that already has a version, files or messages.
    const cleanupOrphanNewProject = () => {
      if (!targetWasNew || !pendingProject || !pendingProject.id) return;
      const orphanId = pendingProject.id;
      api.project(orphanId).then((res) => {
        const p = res && res.project;
        if (p && !Number(p.version || 0) && !(p.files || []).length && !(p.messages || []).length) {
          return api.deleteProject(orphanId);
        }
        return null;
      }).catch(() => {});
    };
    try {
      const streamInfo = await streamGeneration(targetPath, payload, {
        signal: abortController.signal,
        onEvent: (event, data) => handleStreamEvent(event, data, meta)
      });
      if (generating && !destroyed) {
        // The SSE stream ended without a terminal event.
        cleanupOrphanNewProject();
        failGeneration(
          "与生成服务的连接提前结束（可能是网络中断、服务超时或网关中断），请重试。",
          "stream_interrupted",
          meta,
          { requestId: streamInfo && streamInfo.requestId ? streamInfo.requestId : "" }
        );
      }
    } catch (error) {
      console.error("[builder] generation failed:", error && error.stack ? error.stack : error);
      if (!destroyed) {
        cleanupOrphanNewProject();
        failGeneration(
          "生成失败：" + (error && error.message ? String(error.message).slice(0, 300) : String(error || "未知错误")),
          "internal",
          meta,
          {}
        );
      }
    }
  }

  function submitPrompt(rawPrompt, options = {}) {
    if (destroyed) return;
    const prompt = String(rawPrompt || "").trim();
    if (!prompt) {
      el.chatInput.focus();
      toast("先描述一下你想构建的内容");
      return;
    }
    const promptLimit = promptCharLimit(settings);
    if (prompt.length > promptLimit) {
      toast(`需求描述太长了，请精简到 ${promptLimit.toLocaleString()} 字以内（可在 LLM 配置中调大「最大输入 Tokens」）`, "error");
      return;
    }
    const mode = RUN_MODE_LABEL[options.mode] ? options.mode : runMode;
    if (mode === "ask" && !project) {
      toast("先构建或规划一个项目，再使用问答模式");
      return;
    }
    if (generating) {
      if (options.fromQueue) {
        queue.unshift({ id: uid(), prompt, mode });
        saveQueue();
        renderQueue();
        toast("当前任务仍在进行中，已保留在队列中", "error");
        return;
      }
      if (enqueuePrompt(prompt, mode)) {
        el.chatInput.value = "";
        autoResizeInput();
        toast(`已加入后续队列（第 ${queue.length} 条），当前任务完成后自动执行`);
      }
      return;
    }
    return runPrompt(prompt, { ...options, mode, fromQueue: false });
  }

  async function handleRetry(errorIndex) {
    const err = messages[errorIndex];
    if (!err || !err.error) return;
    const prompt = err.retryPrompt || err.retry_prompt || "";
    if (!prompt) {
      toast("这条错误记录缺少原始需求，请在下方重新输入需求", "error");
      return;
    }
    const meta = err.retryMeta || { mode: err.retry_mode || "build", approve_plan: !!err.retry_approve_plan };
    // If the client-side persistence POST is still in flight, wait for the
    // server-assigned message id so the retry also removes that stored error.
    const pendingPersist = pendingErrorPersists.get(err);
    if (pendingPersist) {
      try { await pendingPersist; } catch (error) { /* ignore */ }
    }
    if (destroyed || generating) return;
    const freshIndex = messages.indexOf(err);
    if (freshIndex < 0) return;
    if (err.id && project && project.id) {
      api.deleteMessage(project.id, err.id).catch(() => {});
    }
    if (!project) saveLastNewError(null);
    const next = messages.slice();
    next.splice(freshIndex, 1);
    for (let i = Math.min(freshIndex - 1, next.length - 1); i >= 0; i -= 1) {
      if (next[i].role === "user" && next[i].local) {
        next.splice(i, 1);
        break;
      }
    }
    messages = next;
    renderMessages();
    submitPrompt(prompt, { mode: meta.mode || "build", approve_plan: !!meta.approve_plan });
  }

  /* ------------------------------ plan approval ------------------------------ */
  function approvePlan() {
    if (!project) {
      toast("当前没有可批准的计划");
      return;
    }
    if (generating) {
      toast("当前任务还在进行中，请等待完成后再批准计划");
      return;
    }
    if (!isProjectPlanned()) {
      toast("当前没有待确认的团队计划");
      return;
    }
    runMode = "build";
    updateModeChips();
    updateComposerPlaceholder();
    submitPrompt("批准计划并开始构建", { mode: "build", approve_plan: true });
  }

  /* ------------------------------ stop / cancel ------------------------------ */
  function requestServerCancel(idOrRun) {
    return api.cancelRun(idOrRun).then((res) => res).catch((error) => {
      if (!destroyed) toast(error && error.message ? error.message : "停止失败，请稍后重试", "error");
      return null;
    });
  }

  async function stopCurrentRun() {
    if (!generating) return;
    cancelRequested = true;
    el.chatStop.disabled = true;
    el.chatStop.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>停止中…</span>';
    setTopStatus("正在停止…", "busy");
    try {
      if (runId) {
        await api.cancelRun(runId);
      } else if (project) {
        await api.cancelProject(project.id);
      } else if (pendingProject && pendingProject.id) {
        await api.cancelProject(pendingProject.id);
      }
      // The SSE stream will deliver the "cancelled" event; if no run id was known
      // yet, handleStreamEvent("run") triggers the cancel as soon as it arrives.
    } catch (error) {
      cancelRequested = false;
      if (!destroyed && generating) {
        el.chatStop.disabled = false;
        el.chatStop.innerHTML = `${icon("stop")}<span>停止</span>`;
        toast(error && error.message ? error.message : "停止失败，请稍后重试", "error");
      }
    }
  }

  /* ------------------------------ publish ------------------------------ */
  function openPublishFlow() {
    if (!project || !hasSite()) {
      toast("先让团队生成可运行的应用，再发布上线");
      return;
    }
    if (generating) {
      toast("当前任务正在进行中，请等待完成后再发布");
      return;
    }
    openPublishModal({
      project,
      getSettings() {
        return ctx.state.settings || {};
      },
      onSettingsSaved(saved) {
        if (!saved) return;
        ctx.state.settings = saved;
        ctx.refreshEngineUI();
        window.dispatchEvent(new CustomEvent("atoms:settings", { detail: saved }));
      },
      onUpdated(updated) {
        if (destroyed || !updated) return;
        project = updated;
        messages = (project.messages || []).slice();
        files = (project.files || []).slice();
        versions = (project.versions || []).slice();
        lastTitle = project.title || lastTitle;
        renderMessages();
        renderTeamViewPane();
        updateActionButtons();
        updateVersionText();
        ctx.refreshProjects().then(() => { if (!destroyed) renderSidebar(); }).catch(() => {});
      },
      onRequestFix(highIssues) {
        const lines = (highIssues || []).slice(0, 6).map((issue) => {
          const file = issue.file ? `${issue.file}：` : "";
          const fix = issue.fix ? `（建议：${issue.fix}）` : "";
          return `- ${file}${issue.title || "高风险问题"}${fix}`;
        });
        const prompt = `请修复发布前安全扫描发现的高风险问题，并确保不影响现有功能：\n${lines.join("\n") || "- 修复安全扫描发现的高风险问题"}`;
        runMode = "build";
        updateModeChips();
        updateComposerPlaceholder();
        submitPrompt(prompt, { mode: "build" });
      }
    });
  }

  /* ------------------------------ title rename ------------------------------ */
  let titleSaving = false;
  async function commitTitle() {
    if (titleSaving || generating) return;
    const raw = el.titleInput.value.trim();
    if (!project) {
      el.titleInput.value = "";
      return;
    }
    if (!raw || raw === lastTitle) {
      el.titleInput.value = lastTitle;
      return;
    }
    titleSaving = true;
    const previous = lastTitle;
    el.titleInput.disabled = true;
    try {
      const res = await api.renameProject(project.id, raw);
      project.title = res.project.title;
      lastTitle = project.title;
      el.titleInput.value = lastTitle;
      document.title = `${project.title} · Atoms Demo 工作台`;
      ctx.refreshProjects().then(() => renderSidebar()).catch(() => {});
      toast("项目已重命名", "success");
    } catch (error) {
      el.titleInput.value = previous;
      toast(error && error.message ? error.message : "重命名失败", "error");
    } finally {
      titleSaving = false;
      el.titleInput.disabled = generating;
    }
  }

  /* ------------------------------ history modal ------------------------------ */
  function openHistoryModal() {
    if (!project || !versions.length) return;
    const sorted = versions.slice().sort((a, b) => b.version - a.version);
    topModal = openModal({
      panelClass: "history-panel",
      labelledBy: "historyTitle",
      html: `
        <div class="history-head">
          <div>
            <h2 id="historyTitle">历史版本</h2>
            <p>每次生成或修改都会自动保存代码快照，最多保留最近 12 个版本。恢复版本只影响代码，不会回滚团队工件、工作流与本地云数据库。</p>
          </div>
          <button class="icon-btn" type="button" data-history-close aria-label="关闭历史版本">${icon("close")}</button>
        </div>
        <ul class="history-list">
          ${sorted
            .map(
              (v) => `
            <li class="history-item${v.version === project.version ? " is-current" : ""}">
              <span class="history-node" aria-hidden="true"></span>
              <div class="history-info">
                <div class="history-title"><strong>v${Number(v.version)}</strong>${v.version === project.version ? '<span class="history-current">当前版本</span>' : ""}</div>
                <span class="history-label">${escapeHtml(v.label || "更新项目")}</span>
                <small>${formatDateTime(v.created_at)}</small>
              </div>
              ${v.version === project.version ? "" : `<button class="btn btn-outline btn-xs" type="button" data-restore="${Number(v.version)}">${icon("history")}<span>恢复此版本</span></button>`}
            </li>`
            )
            .join("")}
        </ul>`,
      onMount(panel, close) {
        panel.querySelector("[data-history-close]").addEventListener("click", () => close("close"));
        panel.querySelector(".history-list").addEventListener("click", async (event) => {
          const btn = event.target.closest("[data-restore]");
          if (!btn || !project) return;
          const version = Number(btn.getAttribute("data-restore"));
          const ok = await confirmDialog({
            title: `恢复到 v${version}？`,
            message: `项目代码会切换回 v${version} 的快照内容，对话记录、团队工件与本地云数据库会保留。当前版本会自动保存为快照，不会丢失。`,
            confirmText: "恢复此版本",
            cancelText: "取消"
          });
          if (!ok) return;
          btn.disabled = true;
          const original = btn.innerHTML;
          btn.innerHTML = '<span class="spinner"></span><span>恢复中…</span>';
          try {
            await api.restoreProject(project.id, version);
            toast(`已恢复到 v${version} 的内容`, "success");
            await ctx.refreshProjects().catch(() => {});
            ctx.rerender();
          } catch (error) {
            toast(error && error.message ? error.message : "恢复失败，请稍后重试", "error");
            btn.disabled = false;
            btn.innerHTML = original;
          }
        });
      }
    });
  }

  /* ------------------------------ events: direct ------------------------------ */
  el.menuBtn.addEventListener("click", openSidebar);
  el.scrim.addEventListener("click", closeSidebar);

  el.titleInput.addEventListener("blur", commitTitle);
  el.titleInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      el.titleInput.blur();
    } else if (event.key === "Escape") {
      el.titleInput.value = lastTitle;
      el.titleInput.blur();
    }
  });

  el.historyBtn.addEventListener("click", openHistoryModal);
  el.publishBtn.addEventListener("click", openPublishFlow);

  el.shareBtn.addEventListener("click", async () => {
    if (!project || !hasSite()) return;
    const url = `${location.origin}${withBase(`/preview/${encodeURIComponent(project.id)}/index.html`)}`;
    const ok = await copyText(url);
    if (ok) toast("预览链接已复制，登录同一账号的浏览器可直接打开", "success");
    else toast("复制失败，请手动复制预览地址", "error");
  });

  el.exportBtn.addEventListener("click", () => {
    if (!project || !hasSite() || generating) return;
    const link = document.createElement("a");
    link.href = api.exportUrl(project.id);
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast("正在导出 ZIP 压缩包…", "success");
  });

  el.refreshPreviewBtn.addEventListener("click", () => {
    if (!hasSite()) return;
    setPreviewSrc(true);
    el.refreshPreviewBtn.classList.remove("is-spinning");
    void el.refreshPreviewBtn.offsetWidth;
    el.refreshPreviewBtn.classList.add("is-spinning");
    schedule(() => { if (!destroyed) el.refreshPreviewBtn.classList.remove("is-spinning"); }, 600);
  });

  el.openPreviewBtn.addEventListener("click", () => {
    if (!project || !hasSite()) return;
    window.open(withBase(`/preview/${encodeURIComponent(project.id)}/index.html`), "_blank", "noopener,noreferrer");
  });

  el.deviceButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      currentDevice = btn.getAttribute("data-device") || "desktop";
      el.deviceButtons.forEach((other) => other.classList.toggle("is-active", other === btn));
      el.frameWrap.className = `preview-frame-wrap device-${currentDevice}`;
    });
  });

  el.previewTabs.forEach((btn) => {
    btn.addEventListener("click", () => showPane(btn.getAttribute("data-pane")));
  });

  el.mobileTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-mobile-tab");
      if (tab === "chat") {
        setMobileTab("chat");
      } else if (tab === "code") {
        showPane("code", { syncMobile: false });
        setMobileTab("code");
      } else if (tab === "team") {
        showPane("team", { syncMobile: false });
        setMobileTab("team");
      } else {
        showPane("preview", { syncMobile: false });
        setMobileTab("preview");
      }
    });
  });

  el.modeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      const id = btn.getAttribute("data-run-mode");
      if (!RUN_MODE_LABEL[id]) return;
      runMode = id;
      updateModeChips();
      updateComposerPlaceholder();
      el.chatInput.focus();
    });
  });

  el.chatSend.addEventListener("click", () => submitPrompt(el.chatInput.value));
  el.chatStop.addEventListener("click", stopCurrentRun);
  el.chatInput.addEventListener("input", autoResizeInput);
  el.chatInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      submitPrompt(el.chatInput.value);
    }
  });

  el.codeFiles.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-file]");
    if (!btn) return;
    selectedFile = btn.getAttribute("data-file") || selectedFile;
    renderCodeView();
  });

  el.copyCodeBtn.addEventListener("click", async () => {
    const file = currentFile();
    if (!file || file.binary) return;
    const ok = await copyText(file.content || "");
    toast(ok ? `已复制 ${file.path} 的完整代码` : "复制失败，请手动选择代码复制", ok ? "success" : "error");
  });

  el.downloadFileBtn.addEventListener("click", () => {
    const file = currentFile();
    if (!file || file.binary) return;
    const blob = new Blob([file.content || ""], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.path.split("/").pop() || file.path;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast(`已开始下载 ${link.download}`, "success");
  });

  /* ------------------------------ events: delegated ------------------------------ */
  workspaceEl.addEventListener("click", (event) => {
    const target = event.target;
    const actionEl = target.closest("[data-action]");
    const action = actionEl ? actionEl.getAttribute("data-action") : "";
    if (action === "close-sidebar") {
      closeSidebar();
      return;
    }
    if (action === "browse-templates") {
      ctx.browseTemplates();
      return;
    }
    if (action === "open-settings") {
      ctx.openSettings();
      return;
    }
    if (action === "logout") {
      logoutAndReload();
      return;
    }
    const approveEl = target.closest("[data-approve-plan]");
    if (approveEl) {
      if (approveEl.disabled) return;
      approvePlan();
      return;
    }
    const teamEl = target.closest("[data-jump-team]");
    if (teamEl) {
      showPane("team");
      return;
    }
    const historyEl = target.closest("[data-open-history]");
    if (historyEl) {
      openHistoryModal();
      return;
    }
    const fileEl = target.closest("[data-open-file]");
    if (fileEl) {
      openFileInCode(fileEl.getAttribute("data-open-file"));
      return;
    }
    const retryEl = target.closest("[data-retry]");
    if (retryEl) {
      handleRetry(Number(retryEl.getAttribute("data-retry")));
      return;
    }
    const copyErrorEl = target.closest("[data-copy-error]");
    if (copyErrorEl) {
      copyErrorMessage(Number(copyErrorEl.getAttribute("data-copy-error")));
      return;
    }
    const quickEl = target.closest("[data-quick]");
    if (quickEl) {
      el.chatInput.value = quickEl.getAttribute("data-quick") || "";
      autoResizeInput();
      el.chatInput.focus();
      return;
    }
    const welcomeEl = target.closest("[data-welcome-prompt]");
    if (welcomeEl) {
      submitPrompt(welcomeEl.getAttribute("data-welcome-prompt"));
      return;
    }
    if (target.closest("[data-new-project]")) {
      closeSidebar();
      if (location.hash === "#/app/new") {
        event.preventDefault();
        if (!generating) ctx.rerender();
      }
      return;
    }
    const sideLink = target.closest(".ws-sidebar a[href]");
    if (sideLink) closeSidebar();
  });

  function onWindowKeydown(event) {
    if (event.key === "Escape" && workspaceEl.classList.contains("sidebar-open")) closeSidebar();
  }
  function onSettingsChanged(event) {
    settings = event.detail;
    renderQuickChips();
  }
  document.addEventListener("keydown", onWindowKeydown);
  window.addEventListener("atoms:settings", onSettingsChanged);

  /* ------------------------------ initial paint ------------------------------ */
  renderSidebar();
  renderMessages();
  renderQuickChips();
  renderQueue();
  renderCodeView();
  renderTeamViewPane();
  applyVisibility();
  updateActionButtons();
  updateModeChips();
  updateComposerPlaceholder();
  updateVersionText();
  setMobileTab(activeMobileTab);
  if (isProjectPlanned()) setTopStatus("团队计划待你确认", "ok");
  document.title = project ? `${project.title} · Atoms Demo 工作台` : "新项目 · Atoms Demo 工作台";

  if (draft && draft.prompt) {
    const draftPrompt = String(draft.prompt);
    if (draft.auto === false) {
      el.chatInput.value = draftPrompt;
      autoResizeInput();
      schedule(() => el.chatInput.focus(), 120);
    } else {
      schedule(() => submitPrompt(draftPrompt), 90);
    }
  } else if (!project) {
    if (restoredPrompt) {
      el.chatInput.value = restoredPrompt;
      autoResizeInput();
    }
    schedule(() => { if (!destroyed) el.chatInput.focus(); }, 180);
  }

  /* ------------------------------ cleanup ------------------------------ */
  return function cleanupWorkspace() {
    destroyed = true;
    if (isNew) saveLastNewError(null);
    clearAllTimers();
    if (abortController) {
      try { abortController.abort(); } catch (error) { /* ignore */ }
      abortController = null;
    }
    document.removeEventListener("keydown", onWindowKeydown);
    window.removeEventListener("atoms:settings", onSettingsChanged);
    document.body.classList.remove("ws-drawer-open");
    if (topModal) {
      try { topModal.close("unmount"); } catch (error) { /* ignore */ }
      topModal = null;
    }
  };
}
