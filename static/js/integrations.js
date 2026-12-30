/* Integration modals: Vercel (deploy) + Turso (database). */

import { api } from "./api.js";
import { icon } from "./icons.js";
import { escapeHtml, openModal, toast } from "./ui.js";

function statusNode(el, message, type = "", spinner = false) {
  if (!el) return;
  el.className = `settings-status${type === "success" ? " is-success" : type === "error" ? " is-error" : ""}`;
  el.innerHTML =
    (spinner ? '<span class="spinner"></span>' : icon(type === "error" ? "alertCircle" : type === "success" ? "circleCheck" : "info")) +
    `<span>${escapeHtml(message)}</span>`;
}

/* ------------------------------- Vercel ------------------------------- */
export function openVercelModal({ settings, onSaved }) {
  const saved = settings || {};
  const vercel = saved.vercel || {};
  const html = `
    <div class="settings-head">
      <div class="settings-title-wrap">
        <div class="settings-icon">${icon("triangle")}</div>
        <div>
          <h2 id="vercelTitle">连接 Vercel</h2>
          <p>部署使用 Vercel 官方 REST API，把已发布快照作为生产部署上传；Token 只保存在服务端（本地版为 <code>data/settings.json</code>，云端版按账号保存在 Turso），不会返回给浏览器。云端版在内存中生成部署包（不落盘），可在发布面板用「生成部署包」只校验打包而不调用 Vercel API。</p>
        </div>
      </div>
      <button class="icon-btn settings-close" type="button" data-close aria-label="关闭">${icon("close")}</button>
    </div>
    <div class="llm-fields">
      <div>
        <div class="form-label-row">
          <label for="vercelTokenInput">Vercel Access Token</label>
          <button class="link-btn" id="clearVercelToken" type="button" hidden>清除已保存的 Token</button>
        </div>
        <div class="input-wrap">
          <input class="field-input" id="vercelTokenInput" type="password" spellcheck="false" autocomplete="new-password" placeholder="在 vercel.com/account/tokens 创建">
          <button class="input-action" id="toggleVercelToken" type="button" aria-label="显示或隐藏 Token">${icon("eye")}</button>
        </div>
        <p class="field-help"><span id="vercelTokenHint"></span></p>
      </div>
      <div>
        <div class="form-label-row">
          <label for="vercelTeamInput">Team（可选）</label>
          <small>个人账号留空；团队填 slug 或 team_… ID</small>
        </div>
        <input class="field-input" id="vercelTeamInput" type="text" spellcheck="false" autocomplete="off" placeholder="my-team">
      </div>
      <details class="deploy-advanced">
        <summary>高级：API 地址（本地测试用）</summary>
        <input class="field-input" id="vercelApiBaseInput" type="url" spellcheck="false" autocomplete="off" placeholder="https://api.vercel.com">
      </details>
      <div class="settings-note">
        ${icon("info")}
        <span>部署前需要先在「发布到线上」里生成线上快照（云端版未发布时使用当前版本）。部署时会自动创建/复用同名 Vercel 项目，并把当前项目的 Turso 配置写入 <code>TURSO_DATABASE_URL</code> / <code>TURSO_AUTH_TOKEN</code> 环境变量；Token 不会写入部署包。</span>
      </div>
    </div>
    <div class="settings-foot">
      <div class="settings-status" id="vercelStatus" role="status" aria-live="polite"></div>
      <div class="settings-actions">
        <button class="btn btn-outline" id="vercelTestBtn" type="button">${icon("zap")}<span>测试连接</span></button>
        <button class="btn btn-primary" id="vercelSaveBtn" type="button">${icon("check")}<span>保存连接</span></button>
      </div>
    </div>
  `;

  openModal({
    html,
    panelClass: "settings-panel integrations-panel",
    labelledBy: "vercelTitle",
    closeOnBackdrop: true,
    allowStack: true,
    initialFocus: "#vercelTokenInput",
    onMount(panel, close) {
      const token = panel.querySelector("#vercelTokenInput");
      const teamInput = panel.querySelector("#vercelTeamInput");
      const apiBase = panel.querySelector("#vercelApiBaseInput");
      const hint = panel.querySelector("#vercelTokenHint");
      const status = panel.querySelector("#vercelStatus");
      const testBtn = panel.querySelector("#vercelTestBtn");
      const saveBtn = panel.querySelector("#vercelSaveBtn");
      const clearBtn = panel.querySelector("#clearVercelToken");
      const toggleBtn = panel.querySelector("#toggleVercelToken");
      teamInput.value = vercel.team || "";
      apiBase.value = vercel.api_base || "https://api.vercel.com";
      let clearToken = false;
      let busy = false;

      function refreshHint() {
        const has = saved.has_vercel_token && !clearToken;
        hint.textContent = clearToken
          ? "保存后将清除已保存的 Token"
          : has
            ? `已保存 Token（${vercel.token_hint || "••••••••"}），留空表示保持不变`
            : "尚未连接 Vercel，保存后可部署已发布快照";
        clearBtn.hidden = !saved.has_vercel_token;
        clearBtn.textContent = clearToken ? "撤销清除" : "清除已保存的 Token";
      }
      refreshHint();
      clearBtn.addEventListener("click", () => {
        clearToken = !clearToken;
        token.value = "";
        refreshHint();
      });
      toggleBtn.addEventListener("click", () => {
        const show = token.type === "password";
        token.type = show ? "text" : "password";
        toggleBtn.innerHTML = icon(show ? "eyeOff" : "eye");
      });

      function setBusy(next, kind) {
        busy = next;
        testBtn.disabled = next;
        saveBtn.disabled = next;
        if (kind === "test") testBtn.innerHTML = next ? '<span class="spinner"></span><span>测试中…</span>' : `${icon("zap")}<span>测试连接</span>`;
        if (kind === "save") saveBtn.innerHTML = next ? '<span class="spinner"></span><span>保存中…</span>' : `${icon("check")}<span>保存连接</span>`;
      }

      testBtn.addEventListener("click", async () => {
        if (busy) return;
        const draft = { team: teamInput.value.trim(), api_base: apiBase.value.trim() || "https://api.vercel.com" };
        if (token.value.trim()) draft.token = token.value.trim();
        setBusy(true, "test");
        statusNode(status, "正在向 Vercel 验证 Token…", "", true);
        try {
          const res = await api.testVercel(draft);
          const user = res.user || {};
          statusNode(status, `连接成功 · ${user.username || user.email || "Vercel 用户"}（${res.latency_ms} ms）`, "success");
        } catch (error) {
          statusNode(status, error.message || "Vercel 连接失败", "error");
        } finally {
          setBusy(false, "test");
        }
      });

      saveBtn.addEventListener("click", async () => {
        if (busy) return;
        setBusy(true, "save");
        statusNode(status, "正在保存 Vercel 配置…", "", true);
        try {
          const payload = {
            vercel_team: teamInput.value.trim(),
            vercel_api_base: apiBase.value.trim() || "https://api.vercel.com"
          };
          if (token.value.trim()) payload.vercel_token = token.value.trim();
          if (clearToken) payload.clear_vercel_token = true;
          const res = await api.saveSettings(payload);
          if (onSaved) onSaved(res.settings);
          close("saved");
          toast("Vercel 连接配置已保存", "success");
        } catch (error) {
          statusNode(status, error.message || "保存失败", "error");
          setBusy(false, "save");
        }
      });
    }
  });
}

/* ------------------------------- Turso ------------------------------- */
export function openTursoModal({ project, status, onSaved }) {
  const info = status || {};
  const html = `
    <div class="settings-head">
      <div class="settings-title-wrap">
        <div class="settings-icon">${icon("database")}</div>
        <div>
          <h2 id="tursoTitle">连接 Turso 数据库</h2>
          <p>每个项目使用一个独立的 Turso（libSQL）数据库；连接后会真实调用 Turso HTTP API 校验并同步数据。云端版中外部 Turso 是同步备份与 Vercel 部署目标，云端预览与发布站点由平台托管数据库（atoms_cloud_* 表）提供读写。</p>
        </div>
      </div>
      <button class="icon-btn settings-close" type="button" data-close aria-label="关闭">${icon("close")}</button>
    </div>
    <div class="llm-fields">
      <div>
        <div class="form-label-row">
          <label for="tursoUrlInput">Database URL</label>
          <small>libsql://… 或 https://…</small>
        </div>
        <input class="field-input" id="tursoUrlInput" type="text" spellcheck="false" autocomplete="off" placeholder="libsql://my-app-org.turso.io" value="${escapeHtml(info.url || "")}">
      </div>
      <div>
        <div class="form-label-row">
          <label for="tursoTokenInput">Database Token</label>
          <small>turso db tokens create &lt;db&gt;</small>
        </div>
        <div class="input-wrap">
          <input class="field-input" id="tursoTokenInput" type="password" spellcheck="false" autocomplete="new-password" placeholder="${info.has_token ? "已保存；仅同一 URL 可留空" : "eyJhbGciOi…"}">
          <button class="input-action" id="toggleTursoToken" type="button" aria-label="显示或隐藏 Token">${icon("eye")}</button>
        </div>
        <p class="field-help"><span id="tursoTokenHint">${info.has_token ? "已保存 Token（不会返回给浏览器）；更换 Database URL 后需要重新填写" : "Token 只保存在服务端（按项目存储，不会返回给浏览器）"}</span></p>
      </div>
      <label class="deploy-check">
        <input id="tursoModeInput" type="checkbox" ${info.mode === "turso" ? "checked" : ""}>
        <span><strong>将项目标记为 Turso 模式</strong><small>本地版会让预览与发布运行时直接读写 Turso；云端版仅记录模式（外部 Turso 是同步与 Vercel 部署目标，云端预览仍读写平台托管数据库）。</small></span>
      </label>
      <div class="settings-note">
        ${icon("info")}
        <span>保存前会真实调用 <code>SELECT 1</code> 测试连接；同步是 <code>INSERT OR REPLACE</code>，不会删除远端多出的记录。建议先点击「同步数据」把项目数据写入外部 Turso。</span>
      </div>
    </div>
    <div class="settings-foot">
      <div class="settings-status" id="tursoStatus" role="status" aria-live="polite"></div>
      <div class="settings-actions">
        <button class="btn btn-outline" id="tursoSaveTestBtn" type="button">${icon("zap")}<span>测试连接</span></button>
        <button class="btn btn-primary" id="tursoSaveBtn" type="button">${icon("check")}<span>保存连接</span></button>
      </div>
    </div>
  `;

  openModal({
    html,
    panelClass: "settings-panel integrations-panel",
    labelledBy: "tursoTitle",
    closeOnBackdrop: true,
    allowStack: true,
    initialFocus: "#tursoUrlInput",
    onMount(panel, close) {
      const urlInput = panel.querySelector("#tursoUrlInput");
      const tokenInput = panel.querySelector("#tursoTokenInput");
      const modeInput = panel.querySelector("#tursoModeInput");
      const statusEl = panel.querySelector("#tursoStatus");
      const testBtn = panel.querySelector("#tursoSaveTestBtn");
      const saveBtn = panel.querySelector("#tursoSaveBtn");
      const toggleBtn = panel.querySelector("#toggleTursoToken");
      let busy = false;

      toggleBtn.addEventListener("click", () => {
        const show = tokenInput.type === "password";
        tokenInput.type = show ? "text" : "password";
        toggleBtn.innerHTML = icon(show ? "eyeOff" : "eye");
      });

      function setBusy(next, kind) {
        busy = next;
        testBtn.disabled = next;
        saveBtn.disabled = next;
        if (kind === "test") testBtn.innerHTML = next ? '<span class="spinner"></span><span>测试中…</span>' : `${icon("zap")}<span>测试连接</span>`;
        if (kind === "save") saveBtn.innerHTML = next ? '<span class="spinner"></span><span>保存中…</span>' : `${icon("check")}<span>保存连接</span>`;
      }

      function draft() {
        const payload = { url: urlInput.value.trim() };
        if (tokenInput.value.trim()) payload.token = tokenInput.value.trim();
        return payload;
      }

      testBtn.addEventListener("click", async () => {
        if (busy) return;
        const payload = draft();
        if (!payload.url) {
          statusEl.className = "settings-status is-error";
          statusEl.textContent = "请先填写 Database URL";
          urlInput.focus();
          return;
        }
        setBusy(true, "test");
        statusNode(statusEl, "正在连接 Turso…", "", true);
        try {
          const res = await api.testTurso(project.id, payload);
          const rows = Object.values(res.tables || {}).reduce((sum, n) => sum + Number(n || 0), 0);
          statusNode(statusEl, `连接成功（${res.latency_ms} ms）· 云端表已就绪，共 ${rows} 条记录`, "success");
        } catch (error) {
          statusNode(statusEl, error.message || "Turso 连接失败", "error");
        } finally {
          setBusy(false, "test");
        }
      });

      saveBtn.addEventListener("click", async () => {
        if (busy) return;
        const payload = draft();
        if (!payload.url) {
          statusEl.className = "settings-status is-error";
          statusEl.textContent = "请先填写 Database URL";
          urlInput.focus();
          return;
        }
        payload.mode = modeInput.checked ? "turso" : "local";
        payload.test = true;
        setBusy(true, "save");
        statusNode(statusEl, "正在测试并保存 Turso 连接…", "", true);
        try {
          const res = await api.saveTurso(project.id, payload);
          if (onSaved) onSaved(res);
          close("saved");
          toast("Turso 数据库已连接", "success");
        } catch (error) {
          statusNode(statusEl, error.message || "保存失败", "error");
          setBusy(false, "save");
        }
      });
    }
  });
}
