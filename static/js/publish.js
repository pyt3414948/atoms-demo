/* Publish panel: live snapshot URL, security scan, update / pause / resume / unpublish. */

import { api, withBase } from "./api.js";
import { icon } from "./icons.js";
import { openTursoModal, openVercelModal } from "./integrations.js";
import { copyText, escapeHtml, openModal, toast } from "./ui.js";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{5,29}$/;

function severityLabel(sev) {
  return { high: "高风险", medium: "中风险", low: "提示" }[sev] || "提示";
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

export function openPublishModal({ project, onUpdated, onRequestFix, getSettings, onSettingsSaved }) {
  let current = project;
  let checkData = null;
  let checking = true;
  let busy = false;
  let message = { text: "", type: "" };
  let slugTimer = null;
  let slugEdited = false;
  let closeFn = null;
  let historyItems = [];
  let deployState = null;
  let deployLoaded = false;
  let deployBusy = "";
  let deployNotice = { vercel: null, turso: null };
  let projectNameDraft = "";

  const origin = location.origin;

  const html = `
    <div class="publish-head">
      <div class="publish-title-wrap">
        <div class="publish-icon">${icon("globe")}</div>
        <div>
          <h2 id="publishTitle">发布到线上</h2>
          <p>发布会把当前版本保存为独立的线上快照；之后的修改保留在预览中，直到你点击「更新线上站点」。</p>
        </div>
      </div>
      <button class="icon-btn settings-close" type="button" data-publish-close aria-label="关闭发布面板">${icon("close")}</button>
    </div>
    <div class="publish-body">
      <div class="publish-current" id="publishCurrent"></div>
      <div class="pub-history" id="pubHistory" hidden></div>
      <div class="publish-deploy" id="publishDeploy"></div>
      <div class="publish-field">
        <div class="form-label-row">
          <label for="publishSlug">站点地址</label>
          <small>6–30 位小写字母、数字或连字符</small>
        </div>
        <div class="publish-url-row">
          <span class="publish-url-prefix">${escapeHtml(origin + withBase("/p/"))}</span>
          <input id="publishSlug" class="publish-slug" type="text" maxlength="30" spellcheck="false" autocomplete="off" placeholder="my-app-2026" aria-label="站点地址">
          <span class="publish-url-suffix">/</span>
        </div>
        <p class="publish-slug-hint" id="publishSlugHint"></p>
      </div>
      <div class="publish-scan" id="publishScan"></div>
      <div class="publish-message" id="publishMessage" hidden></div>
    </div>
    <div class="publish-foot">
      <div class="publish-foot-left" id="publishFootLeft"></div>
      <div class="publish-foot-right">
        <button class="btn btn-ghost" type="button" id="publishCloseBtn">关闭</button>
        <button class="btn btn-primary" type="button" id="publishSubmit">${icon("cloud")}<span>发布上线</span></button>
      </div>
    </div>
    <div class="pub-confirm" id="pubConfirm" hidden></div>
  `;

  const modal = openModal({
    html,
    panelClass: "publish-panel",
    labelledBy: "publishTitle",
    closeOnBackdrop: true,
    initialFocus: "#publishSlug",
    onMount(panel, close) {
      closeFn = close;
      const els = {
        current: panel.querySelector("#publishCurrent"),
        history: panel.querySelector("#pubHistory"),
        deploy: panel.querySelector("#publishDeploy"),
        slug: panel.querySelector("#publishSlug"),
        slugHint: panel.querySelector("#publishSlugHint"),
        scan: panel.querySelector("#publishScan"),
        msg: panel.querySelector("#publishMessage"),
        footLeft: panel.querySelector("#publishFootLeft"),
        submit: panel.querySelector("#publishSubmit"),
        closeTop: panel.querySelector("[data-publish-close]"),
        closeBtn: panel.querySelector("#publishCloseBtn")
      };

      function currentPublish() {
        return (current.summary && current.summary.publish) || null;
      }

      function computeMode() {
        const pub = currentPublish();
        const version = Number(current.version) || 0;
        if (!pub || pub.status === "unpublished") return { mode: "publish", label: "发布上线" };
        if (pub.status === "paused" && pub.live_version === version) return { mode: "resume", label: "恢复上线" };
        if (pub.status === "live" && pub.live_version === version) return { mode: "uptodate", label: "已是最新版本" };
        return { mode: "update", label: pub.status === "live" ? "更新线上站点" : "更新并重新上线" };
      }

      function renderCurrent() {
        const pub = currentPublish();
        const version = Number(current.version) || 0;
        if (!pub) {
          els.current.innerHTML = `
            <div class="pub-state is-draft">
              <span class="pub-dot"></span>
              <div><strong>尚未发布</strong><p>当前版本 v${version} 只在预览中可见。发布后会生成独立的线上快照。</p></div>
            </div>`;
          return;
        }
        const label = pub.status === "live" ? "已上线" : pub.status === "paused" ? "已暂停" : "已下线";
        const cls = pub.status === "live" ? "is-live" : pub.status === "paused" ? "is-paused" : "is-offline";
        const url = `${origin}${pub.url}`;
        const liveInfo = pub.status === "live"
          ? (pub.up_to_date ? "线上已是最新版本" : `线上为 v${pub.live_version}，当前预览是 v${version}，有未发布的更改`)
          : (pub.status === "paused" ? "访客暂时无法访问，发布快照仍然保留" : "线上访问已关闭，可以重新发布");
        els.current.innerHTML = `
          <div class="pub-state ${cls}">
            <span class="pub-dot"></span>
            <div class="pub-state-main">
              <strong>${label} <span class="pub-version">v${pub.live_version || version}</span></strong>
              <p>${escapeHtml(liveInfo)}</p>
              <a class="pub-url" href="${escapeHtml(withBase(pub.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>
            </div>
            <div class="pub-state-actions">
              ${pub.status === "live" ? `<button class="btn btn-ghost btn-xs" type="button" data-pub-action="open">${icon("external")}<span>打开</span></button>` : ""}
              <button class="btn btn-ghost btn-xs" type="button" data-pub-action="copy">${icon("copy")}<span>复制链接</span></button>
            </div>
          </div>`;
      }

      function renderSlugHint() {
        const slug = els.slug.value.trim().toLowerCase();
        if (checking) {
          els.slugHint.className = "publish-slug-hint";
          els.slugHint.textContent = "正在检查地址可用性并运行安全扫描…";
          return;
        }
        if (!checkData) {
          els.slugHint.className = "publish-slug-hint";
          els.slugHint.textContent = "";
          return;
        }
        const valid = SLUG_RE.test(slug) && checkData.slug_valid !== undefined ? (slug === checkData.slug ? checkData.slug_valid : SLUG_RE.test(slug)) : SLUG_RE.test(slug);
        if (!slug) {
          els.slugHint.className = "publish-slug-hint is-error";
          els.slugHint.textContent = "请输入站点地址";
        } else if (!valid) {
          els.slugHint.className = "publish-slug-hint is-error";
          els.slugHint.textContent = checkData.slug === slug && checkData.slug_message ? checkData.slug_message : "站点地址需为 6–30 位小写字母、数字或连字符，且不能以连字符开头";
        } else if (checkData.slug === slug && checkData.slug_available === false) {
          els.slugHint.className = "publish-slug-hint is-error";
          els.slugHint.textContent = checkData.slug_message || "这个站点地址已被占用";
        } else {
          els.slugHint.className = "publish-slug-hint is-ok";
          els.slugHint.textContent = "✓ 地址可用";
        }
      }

      function renderScan() {
        if (checking || !checkData) {
          els.scan.innerHTML = '<div class="pub-scan is-checking"><span class="spinner"></span><div><strong>Security scan in progress</strong><p>正在检查硬编码凭据、不安全代码、混合内容、响应式与云权限配置…</p></div></div>';
          return;
        }
        const scan = checkData.security || { passed: true, issues: [] };
        const issues = scan.issues || [];
        const high = issues.filter((i) => i.severity === "high");
        const forceChecked = !!(panel.querySelector("#publishForce") && panel.querySelector("#publishForce").checked);
        const issuesHtml = issues.length
          ? `<details class="pub-issues" ${high.length ? "open" : ""}><summary>查看 ${issues.length} 条扫描结果（${issues.filter((i) => i.severity === "high").length} 高风险 / ${issues.filter((i) => i.severity === "medium").length} 中风险 / ${issues.filter((i) => i.severity === "low").length} 提示）</summary><ul>${issues.slice(0, 10).map((i) => `
            <li class="pub-issue is-${escapeHtml(i.severity)}">
              <span class="pub-sev">${severityLabel(i.severity)}</span>
              <div><strong>${escapeHtml(i.title)}${i.file ? ` <code>${escapeHtml(i.file)}</code>` : ""}</strong><p>${escapeHtml(i.detail || "")}</p>${i.fix ? `<small>修复建议：${escapeHtml(i.fix)}</small>` : ""}</div>
            </li>`).join("")}</ul></details>`
          : "";
        const forceHtml = high.length
          ? `<div class="pub-force"><label><input type="checkbox" id="publishForce" ${forceChecked ? "checked" : ""}><span>我了解风险，仍然发布当前版本</span></label>${onRequestFix ? `<button class="btn btn-outline btn-xs" type="button" id="publishFixBtn">${icon("wand")}<span>交给团队修复</span></button>` : ""}</div>`
          : "";
        els.scan.innerHTML = `
          <div class="pub-scan ${scan.passed ? "is-pass" : "is-fail"}">
            <span class="pub-scan-icon">${icon(scan.passed ? "shield" : "alertCircle")}</span>
            <div class="pub-scan-main">
              <strong>${escapeHtml(scan.summary || (scan.passed ? "Security checked" : "发现需要处理的安全问题"))}</strong>
              <p>已检查 ${Number(scan.checked_files) || 0} 个文件${scan.passed ? "，未发现会阻止发布的高风险问题。" : "，请先修复高风险问题，或明确确认风险后仍然发布。"}</p>
            </div>
          </div>
          ${issuesHtml}
          ${forceHtml}`;
        const forceEl = panel.querySelector("#publishForce");
        if (forceEl) forceEl.addEventListener("change", render);
        const fixBtn = panel.querySelector("#publishFixBtn");
        if (fixBtn && onRequestFix) {
          fixBtn.addEventListener("click", () => {
            if (busy || checking) return;
            close("fix");
            onRequestFix(high);
          });
        }
      }

      function renderMessage() {
        if (!message.text) {
          els.msg.hidden = true;
          els.msg.textContent = "";
          return;
        }
        els.msg.hidden = false;
        els.msg.className = `publish-message is-${message.type || "info"}`;
        els.msg.innerHTML = `${icon(message.type === "error" ? "alertCircle" : message.type === "success" ? "circleCheck" : "info")}<span>${escapeHtml(message.text)}</span>`;
      }

      function renderFoot() {
        const pub = currentPublish();
        const actions = [];
        if (pub && pub.status === "live") actions.push('<button class="btn btn-ghost btn-xs" type="button" data-pub-action="pause">暂停应用</button>');
        if (pub && (pub.status === "live" || pub.status === "paused")) actions.push('<button class="btn btn-ghost btn-xs is-danger" type="button" data-pub-action="unpublish">取消发布</button>');
        els.footLeft.innerHTML = actions.join("");
      }

      function renderSubmit() {
        const { mode, label } = computeMode();
        const slug = els.slug.value.trim().toLowerCase();
        const validSlug = SLUG_RE.test(slug) && !checking && checkData && ((checkData.slug === slug && checkData.slug_valid && checkData.slug_available) || (checkData.slug !== slug && SLUG_RE.test(slug)));
        const forceChecked = !!(panel.querySelector("#publishForce") && panel.querySelector("#publishForce").checked);
        const highBlocked = !checking && checkData && checkData.security && !checkData.security.passed && !forceChecked;
        let disabled = busy || checking;
        let text = label;
        if (busy) text = mode === "resume" ? "正在恢复…" : mode === "update" ? "正在更新…" : "正在发布…";
        if (mode === "uptodate") {
          disabled = true;
          text = "已是最新版本";
        } else if (mode !== "resume") {
          if (!validSlug) disabled = true;
          if (highBlocked) disabled = true;
        } else {
          // resume only requires existing publish; still show busy state
          disabled = busy;
        }
        els.submit.disabled = Boolean(disabled);
        els.submit.innerHTML = `${busy || checking ? '<span class="spinner" aria-hidden="true"></span>' : icon(mode === "resume" ? "play" : "cloud")}<span>${escapeHtml(text)}</span>`;
      }

      function render() {
        renderCurrent();
        renderSlugHint();
        renderScan();
        renderMessage();
        renderFoot();
        renderSubmit();
      }

      async function runCheck(slug, updateInput) {
        checking = true;
        message = { text: "", type: "" };
        render();
        try {
          const res = await api.publishCheck(current.id, slug || "");
          checkData = res;
          if (updateInput && !slugEdited) els.slug.value = res.slug || "";
          checking = false;
          render();
          return res;
        } catch (error) {
          checking = false;
          message = { text: error && error.message ? error.message : "无法检查站点地址", type: "error" };
          render();
          return null;
        }
      }

      function applyProject(updated) {
        if (!updated) return;
        current = updated;
        if (onUpdated) onUpdated(updated);
        loadHistory();
      }

      // Inline confirmation inside this panel (a second global modal would close this one).
      function confirmAction(opts) {
        return new Promise((resolve) => {
          const holder = panel.querySelector("#pubConfirm");
          holder.innerHTML =
            '<div class="pub-confirm-overlay">' +
              '<div class="pub-confirm-card">' +
                '<div class="pub-confirm-icon' + (opts.danger ? "" : " is-info") + '">' + icon(opts.danger ? "trash" : "info") + '</div>' +
                '<h3>' + escapeHtml(opts.title) + '</h3>' +
                '<p>' + escapeHtml(opts.message) + '</p>' +
                '<div class="pub-confirm-actions">' +
                  '<button class="btn btn-ghost" type="button" data-confirm-no>' + escapeHtml(opts.cancelText || "取消") + '</button>' +
                  '<button class="btn ' + (opts.danger ? "btn-danger" : "btn-primary") + '" type="button" data-confirm-yes>' + escapeHtml(opts.confirmText || "确定") + '</button>' +
                '</div>' +
              '</div>' +
            '</div>';
          holder.hidden = false;
          function done(value) {
            holder.hidden = true;
            holder.innerHTML = "";
            resolve(value);
          }
          holder.querySelector("[data-confirm-yes]").addEventListener("click", () => done(true));
          holder.querySelector("[data-confirm-no]").addEventListener("click", () => done(false));
          holder.querySelector(".pub-confirm-overlay").addEventListener("mousedown", (event) => {
            if (event.target === holder.querySelector(".pub-confirm-overlay")) done(false);
          });
        });
      }

      function renderHistory() {
        if (!historyItems.length) {
          els.history.hidden = true;
          els.history.innerHTML = "";
          return;
        }
        els.history.hidden = false;
        const liveVersion = currentPublish() ? Number(currentPublish().live_version) : NaN;
        els.history.innerHTML =
          '<div class="pub-history-head">' + icon("history") + '<span>发布历史 <b>' + historyItems.length + '</b></span><small>可回滚到之前发布的线上版本</small></div>' +
          '<ul class="pub-history-list">' +
          historyItems.slice().reverse().map((h) => {
            const isLive = Number(h.project_version) === liveVersion;
            return '<li class="pub-history-item' + (isLive ? " is-current" : "") + '">' +
              '<span class="pub-hv">v' + escapeHtml(h.project_version) + '</span>' +
              '<div class="pub-hi"><strong>' + escapeHtml(h.label || ("v" + h.project_version)) + '</strong><small>' + escapeHtml(formatDate(h.published_at)) + '</small></div>' +
              (isLive
                ? '<span class="pub-h-tag">当前线上</span>'
                : '<button class="btn btn-ghost btn-xs" type="button" data-pub-rollback="' + escapeHtml(h.project_version) + '">' + icon("history") + '<span>回滚</span></button>') +
              '</li>';
          }).join("") +
          '</ul>';
      }

      function loadHistory() {
        return api.publishHistory(current.id).then((res) => {
          historyItems = Array.isArray(res && res.history) ? res.history : [];
          renderHistory();
        }).catch(() => {});
      }

      async function rollbackLive(version) {
        const ok = await confirmAction({
          title: "回滚线上到 v" + version + "？",
          message: "线上站点将恢复到该版本发布时的快照；当前线上快照会自动归档，仍可再次回滚。",
          confirmText: "回滚线上",
          cancelText: "取消",
          danger: true
        });
        if (!ok) return;
        busy = true;
        message = { text: "", type: "" };
        render();
        try {
          const res = await api.rollbackPublish(current.id, version);
          applyProject(res.project);
          toast("线上已回滚到 v" + version, "success");
          await runCheck(currentPublish().slug, true);
        } catch (error) {
          message = { text: error && error.message ? error.message : "回滚失败", type: "error" };
        }
        busy = false;
        render();
      }

      /* ------------------------- Vercel / Turso deploy section ------------------------- */
      function noticeHtml(section) {
        const note = deployNotice[section];
        if (!note) return "";
        const kind = note.type === "error" ? "error" : note.type === "success" ? "success" : "info";
        const ico = kind === "error" ? "alertCircle" : kind === "success" ? "circleCheck" : "info";
        return `<div class="deploy-notice is-${kind}">${icon(ico)}<span>${escapeHtml(note.text)}</span></div>`;
      }

      function tableChips(tables) {
        const entries = Object.entries(tables || {}).filter(([, n]) => Number(n) > 0);
        if (!entries.length) return "";
        return '<div class="deploy-tables">' + entries.map(([name, n]) => `<span><code>${escapeHtml(name)}</code><b>${escapeHtml(n)}</b></span>`).join("") + "</div>";
      }

      function vercelStateLabel(state) {
        return { READY: "已就绪", BUILDING: "构建中", QUEUED: "排队中", INITIALIZING: "初始化中", ERROR: "部署失败", CANCELED: "已取消" }[state] || state || "已提交";
      }

      function deployButton(action, label, icoName, cls, busyKey) {
        const spinning = deployBusy === busyKey;
        const disabled = deployBusy ? " disabled" : "";
        const inner = spinning ? '<span class="spinner"></span><span>处理中…</span>' : `${icon(icoName)}<span>${escapeHtml(label)}</span>`;
        return `<button class="btn ${cls} btn-xs" type="button" data-deploy-action="${action}"${disabled}>${inner}</button>`;
      }

      function renderDeploy() {
        const holder = els.deploy;
        if (!holder) return;
        const nameInput = holder.querySelector("#deployProjectName");
        if (nameInput) projectNameDraft = nameInput.value;
        if (!deployLoaded) {
          holder.innerHTML = '<div class="deploy-card is-loading"><span class="spinner"></span><span>正在读取部署与数据库状态…</span></div>';
          return;
        }
        const state = deployState || {};
        const v = state.vercel || {};
        const t = state.turso || {};
        const cloudDeploy = /平台托管/.test(String(state.note || ""));
        const connected = !!v.connected;
        const tursoConfigured = !!t.configured;
        const tursoMode = t.mode === "turso";
        const vState = v.ready_state || "";
        const vStateClass = vState === "READY" ? "is-ready" : (vState === "ERROR" || vState === "CANCELED") ? "is-error" : "is-pending";
        const history = Array.isArray(v.history) ? v.history : [];
        const historyHtml = history.length
          ? `<details class="deploy-history"><summary>${icon("history")}<span>部署记录 <b>${history.length}</b></span></summary><ul>${history.slice(-4).reverse().map((item) => {
              const itemUrl = item.url || "";
              const itemState = item.ready_state || "";
              return `<li><span class="deploy-badge ${itemState === "READY" ? "is-ready" : (itemState === "ERROR" || itemState === "CANCELED") ? "is-error" : "is-pending"}">${escapeHtml(vercelStateLabel(itemState))}</span>${itemUrl ? `<a class="deploy-link" href="${escapeHtml(itemUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(itemUrl.replace(/^https?:\/\//, ""))}</a>` : `<code>${escapeHtml(item.id || "")}</code>`}<small>${escapeHtml(formatDate(item.deployed_at))}</small></li>`;
            }).join("")}</ul></details>`
          : "";
        const lastDeploy = v.deployment_id
          ? `<div class="deploy-last">
              <span class="deploy-badge ${vStateClass}">${escapeHtml(vercelStateLabel(vState))}</span>
              ${v.url ? `<a class="deploy-link" href="${escapeHtml(v.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.url.replace(/^https?:\/\//, ""))}</a>` : ""}
              ${v.deployed_at ? `<small>${escapeHtml(formatDate(v.deployed_at))}</small>` : ""}
            </div>`
          : "";
        const connectedText = connected
          ? `已连接 Vercel${v.team ? ` · 团队 ${escapeHtml(v.team)}` : " · 个人账号"}${v.token_hint ? `（Token ${escapeHtml(v.token_hint)}）` : ""}`
          : "尚未连接 Vercel；可以先下载/生成部署包，或连接 Token 后一键部署。";

        holder.innerHTML = `
          <div class="deploy-section-head">
            <span>${icon("server")}<b>部署与数据库</b></span>
            <small>Vercel 与 Turso 均为真实集成，连接后才会调用官方 API</small>
          </div>
          <div class="deploy-card">
            <div class="deploy-card-head">
              <span class="deploy-card-icon is-vercel">${icon("triangle")}</span>
              <div class="deploy-card-title">
                <strong>Vercel 部署</strong>
                <small>${connectedText}</small>
              </div>
              <span class="deploy-tag ${connected ? "is-live" : ""}">${connected ? "已连接" : "未连接"}</span>
            </div>
            ${connected ? `<div class="deploy-name-row"><input class="field-input deploy-name-input" id="deployProjectName" type="text" spellcheck="false" autocomplete="off" placeholder="${escapeHtml(v.project || "Vercel 项目名（可选）")}" value="${escapeHtml(projectNameDraft)}"><small>同名项目会复用；留空使用项目标题生成</small></div>` : ""}
            ${lastDeploy}
            ${historyHtml}
            <p class="deploy-card-note">${cloudDeploy ? `部署的是「已发布快照」（未发布时使用当前版本）：静态文件 + <code>vercel.json</code> + 云函数 <code>api/atoms.py</code>（使用 Turso）。云端在内存生成部署包（不落盘），未连接 Token 时不会调用 Vercel API。` : `部署的是「已发布快照」：静态文件 + <code>vercel.json</code> + 云函数 <code>api/atoms.py</code>（使用 Turso）。未连接 Token 时只生成本地部署包，不会声称已上线。`}</p>
            ${noticeHtml("vercel")}
            <div class="deploy-actions">
              ${connected ? deployButton("vercel-deploy", "部署到 Vercel", "triangle", "btn-primary", "vercel-deploy") : deployButton("vercel-bundle", "生成部署包", "download", "btn-outline", "vercel-bundle")}
              ${connected && v.deployment_id ? deployButton("vercel-refresh", "刷新状态", "refresh", "btn-outline", "vercel-refresh") : ""}
              ${deployButton("vercel-config", connected ? "配置连接" : "连接 Vercel", "settings", "btn-ghost", "vercel-config")}
              ${connected ? deployButton("vercel-bundle", "生成部署包", "download", "btn-ghost", "vercel-bundle") : ""}
            </div>
          </div>
          <div class="deploy-card">
            <div class="deploy-card-head">
              <span class="deploy-card-icon is-turso">${icon("database")}</span>
              <div class="deploy-card-title">
                <strong>Turso 数据库</strong>
                <small>${tursoConfigured ? `<code>${escapeHtml(String(t.url || "").replace(/^https?:\/\//, ""))}</code>` : (cloudDeploy ? "尚未配置 Turso；云端预览使用平台托管数据库（atoms_cloud_*）" : "尚未配置 Turso；本地预览继续使用 data/projects/<id>/cloud.sqlite3")}</small>
              </div>
              <span class="deploy-tag ${tursoConfigured ? (tursoMode ? "is-live" : "is-local") : ""}">${tursoConfigured ? (tursoMode ? "远程模式" : "本地模式") : "未配置"}</span>
            </div>
            ${tursoConfigured ? `<div class="deploy-meta">
              <span>${icon("clock")}${t.last_sync ? `上次同步 ${escapeHtml(formatDate(t.last_sync))}` : "还没有同步记录"}</span>
              <span>${icon("database")}<span>${cloudDeploy ? (tursoMode ? "已记录为 Turso 模式：外部 Turso 用于同步与 Vercel 部署，云端预览仍读写平台托管数据库" : "外部 Turso 用于同步与 Vercel 部署；云端预览读写平台托管数据库") : (tursoMode ? "预览与发布运行时直接读写 Turso" : "本地预览用 SQLite；Vercel 部署用 Turso")}</span></span>
            </div>` : ""}
            ${tableChips(t.tables)}
            <p class="deploy-card-note">${cloudDeploy ? `同步使用 <code>INSERT OR REPLACE</code> 按主键覆盖写入，不会删除远端多出的记录。外部 Turso 是同步备份与 Vercel 部署目标；云端预览与发布站点由平台托管数据库（atoms_cloud_* 表）提供读写。` : `同步使用 <code>INSERT OR REPLACE</code> 按主键覆盖写入，不会删除远端多出的记录。切换到「远程模式」后本机预览的认证/集合/事件/支付数据会直接读写 Turso。`}</p>
            ${noticeHtml("turso")}
            <div class="deploy-actions">
              ${deployButton("turso-config", tursoConfigured ? "配置数据库" : "连接 Turso", "settings", tursoConfigured ? "btn-ghost" : "btn-outline", "turso-config")}
              ${tursoConfigured ? deployButton("turso-sync", cloudDeploy ? "同步平台数据到 Turso" : "同步本地数据到 Turso", "arrowUp", "btn-outline", "turso-sync") : ""}
              ${tursoConfigured ? deployButton("turso-mode", cloudDeploy ? (tursoMode ? "切回本地模式" : "标记为 Turso 模式") : (tursoMode ? "切回本地 SQLite" : "切换到 Turso 模式"), "refresh", tursoMode ? "btn-ghost" : "btn-primary", "turso-mode") : ""}
            </div>
          </div>
        `;
      }

      async function loadDeploy() {
        try {
          deployState = await api.deployStatus(current.id);
        } catch (error) {
          deployState = deployState || { vercel: {}, turso: {} };
          deployNotice.vercel = { text: error && error.message ? error.message : "无法读取部署状态", type: "error" };
        }
        deployLoaded = true;
        renderDeploy();
      }

      async function onDeployAction(action) {
        if (deployBusy) return;
        if (action === "vercel-config") {
          openVercelModal({
            settings: getSettings ? getSettings() : {},
            onSaved(saved) {
              if (onSettingsSaved) onSettingsSaved(saved);
              deployNotice.vercel = { text: "Vercel 连接配置已保存，现在可以部署已发布快照。", type: "success" };
              loadDeploy();
            }
          });
          return;
        }
        if (action === "turso-config") {
          openTursoModal({
            project: current,
            status: deployState ? deployState.turso : null,
            onSaved() {
              const cloudNow = deployState && /平台托管/.test(String(deployState.note || ""));
              deployNotice.turso = { text: cloudNow ? "Turso 数据库已连接，建议先点击「同步平台数据到 Turso」。" : "Turso 数据库已连接，建议先点击「同步本地数据到 Turso」。", type: "success" };
              loadDeploy();
            }
          });
          return;
        }
        if (!deployState) return;
        const cloudDeploy = /平台托管/.test(String(deployState.note || ""));
        const section = action.startsWith("vercel") ? "vercel" : "turso";
        if (action === "vercel-deploy") {
          const ok = await confirmAction({
            title: "部署到 Vercel 生产环境？",
            message: "会把当前已发布快照上传到 Vercel 并创建生产部署（未发布的更改不会包含）。如果已配置 Turso，会同时把数据库连接写入项目环境变量。",
            confirmText: "开始部署",
            cancelText: "取消"
          });
          if (!ok) return;
        }
        if (action === "turso-mode" && deployState.turso && deployState.turso.mode !== "turso") {
          const ok = await confirmAction({
            title: "切换到 Turso 模式？",
            message: cloudDeploy
              ? "云端版只会把项目记录为 Turso 模式：外部 Turso 是同步与 Vercel 部署目标，云端预览仍读写平台托管数据库。如果还没同步，建议先取消并点击「同步平台数据到 Turso」。"
              : "切换后本项目的预览与本地运行时将直接读写 Turso，本地 SQLite 数据不会自动迁移；如果还没同步，建议先取消并点击「同步本地数据到 Turso」。",
            confirmText: "仍要切换",
            cancelText: "取消"
          });
          if (!ok) return;
        }
        deployBusy = action;
        deployNotice[section] = null;
        renderDeploy();
        try {
          if (action === "vercel-deploy") {
            const nameEl = panel.querySelector("#deployProjectName");
            const res = await api.deployVercel(current.id, { project_name: nameEl ? nameEl.value.trim() : "" });
            if (res.mode === "dry_run") {
              deployNotice.vercel = { text: res.note || `已生成部署包（${res.files || 0} 个文件）`, type: "success" };
            } else {
              const warn = Array.isArray(res.warnings) && res.warnings.length ? `；注意：${res.warnings.join("；")}` : "";
              deployNotice.vercel = { text: `已提交 Vercel 部署${res.url ? `：${res.url}` : ""}${warn}。当前状态：${vercelStateLabel(res.deployment && res.deployment.ready_state)}。`, type: "success" };
            }
            toast(res.mode === "dry_run" ? "部署包已生成" : "已提交 Vercel 部署", "success");
          } else if (action === "vercel-bundle") {
            const res = await api.deployVercel(current.id, { dry_run: true });
            deployNotice.vercel = {
              text: res.bundle_dir
                ? `已生成部署包：${res.bundle_dir}${res.files ? `（${res.files} 个文件）` : ""}。可手动执行 vercel deploy --prod。`
                : `${res.note || "已生成部署包（云端不落盘）"}${res.files ? `（${res.files} 个文件）` : ""}`,
              type: "success"
            };
            toast("部署包已生成", "success");
          } else if (action === "vercel-refresh") {
            const res = await api.refreshVercel(current.id);
            const state = (res.vercel && res.vercel.ready_state) || "";
            deployNotice.vercel = { text: `已从 Vercel 刷新状态：${vercelStateLabel(state)}。`, type: "success" };
          } else if (action === "turso-sync") {
            const res = await api.syncTurso(current.id);
            const sync = res.sync || {};
            const pushed = Object.values(sync.pushed || {}).reduce((sum, n) => sum + Number(n || 0), 0);
            deployNotice.turso = { text: `已同步 ${pushed} 条${cloudDeploy ? "平台托管" : "本地"}记录到 Turso${sync.url ? `（${sync.url}）` : ""}。${sync.note || ""}`, type: "success" };
            toast(cloudDeploy ? "平台数据已同步到 Turso" : "本地数据已同步到 Turso", "success");
          } else if (action === "turso-mode") {
            const target = deployState.turso && deployState.turso.mode === "turso" ? "local" : "turso";
            const res = await api.setTursoMode(current.id, target);
            deployNotice.turso = { text: res.note || `数据库模式已切换为 ${target}。`, type: "success" };
            toast(target === "turso" ? (cloudDeploy ? "已记录为 Turso 模式" : "已切换到 Turso 模式") : (cloudDeploy ? "已切回本地模式" : "已切回本地 SQLite"), "success");
          }
        } catch (error) {
          deployNotice[section] = { text: error && error.message ? error.message : "操作失败", type: "error" };
        }
        await loadDeploy();
        deployBusy = "";
        renderDeploy();
      }

      function forceChecked() {
        const el = panel.querySelector("#publishForce");
        return !!(el && el.checked);
      }

      async function submit() {
        if (busy || checking) return;
        const { mode } = computeMode();
        if (mode === "uptodate") return;
        const slug = els.slug.value.trim().toLowerCase();
        if (mode !== "resume" && !SLUG_RE.test(slug)) {
          message = { text: "请先填写合法的站点地址（6–30 位小写字母、数字或连字符）。", type: "error" };
          render();
          return;
        }
        if (mode !== "resume" && checkData && (checkData.slug !== slug || !checkData.slug_available)) {
          const latest = await runCheck(slug, false);
          if (!latest || !latest.slug_valid || !latest.slug_available) return;
        }
        busy = true;
        message = { text: "", type: "" };
        render();
        try {
          if (mode === "resume") {
            const res = await api.resumePublish(current.id);
            applyProject(res.project);
            toast("应用已恢复上线", "success");
          } else {
            const res = await api.publishProject(current.id, slug, forceChecked());
            applyProject(res.project);
            toast(mode === "update" ? "线上站点已更新到最新版本" : "发布成功，应用已上线", "success");
          }
          busy = false;
          checkData = null;
          await runCheck(currentPublish() ? currentPublish().slug : slug, true);
        } catch (error) {
          busy = false;
          message = { text: error && error.message ? error.message : "发布失败，请稍后重试", type: "error" };
          if (error && error.code === "security_issues") await runCheck(slug, false);
          else render();
        }
      }

      async function onAction(action) {
        const pub = currentPublish();
        if (!pub) return;
        if (action === "copy") {
          const ok = await copyText(`${origin}${pub.url}`);
          toast(ok ? "线上链接已复制" : "复制失败，请手动复制地址", ok ? "success" : "error");
          return;
        }
        if (action === "open") {
          window.open(withBase(pub.url), "_blank", "noopener,noreferrer");
          return;
        }
        if (action === "pause") {
          const ok = await confirmAction({ title: "暂停线上应用？", message: "访客将无法访问当前线上地址，但项目与发布快照会保留，之后可以随时恢复上线。", confirmText: "暂停应用" });
          if (!ok) return;
          busy = true; render();
          try {
            const res = await api.pausePublish(current.id);
            applyProject(res.project);
            toast("线上应用已暂停", "success");
          } catch (error) { message = { text: error.message || "暂停失败", type: "error" }; }
          busy = false; render();
          return;
        }
        if (action === "unpublish") {
          const ok = await confirmAction({ title: "取消发布这个应用？", message: "线上地址将立即无法访问。项目代码、团队工件和历史版本都会保留，之后可以重新发布。", confirmText: "取消发布", danger: true });
          if (!ok) return;
          busy = true; render();
          try {
            const res = await api.unpublishProject(current.id);
            applyProject(res.project);
            toast("已取消发布，线上地址不再可访问", "success");
          } catch (error) { message = { text: error.message || "取消发布失败", type: "error" }; }
          busy = false; render();
        }
      }

      panel.addEventListener("click", (event) => {
        const deployBtn = event.target.closest("[data-deploy-action]");
        if (deployBtn) { onDeployAction(deployBtn.getAttribute("data-deploy-action")); return; }
        const actionBtn = event.target.closest("[data-pub-action]");
        if (actionBtn) { onAction(actionBtn.getAttribute("data-pub-action")); return; }
        const rollbackBtn = event.target.closest("[data-pub-rollback]");
        if (rollbackBtn) { rollbackLive(rollbackBtn.getAttribute("data-pub-rollback")); return; }
        const link = event.target.closest(".pub-url");
        if (link) {
          event.preventDefault();
          onAction("open");
        }
      });
      panel.addEventListener("input", (event) => {
        if (event.target && event.target.id === "deployProjectName") projectNameDraft = event.target.value;
      });
      els.closeTop.addEventListener("click", () => close("close"));
      els.closeBtn.addEventListener("click", () => close("close"));
      els.submit.addEventListener("click", submit);
      els.slug.addEventListener("input", () => {
        slugEdited = true;
        message = { text: "", type: "" };
        const value = els.slug.value.trim().toLowerCase();
        if (els.slug.value !== value) els.slug.value = value;
        window.clearTimeout(slugTimer);
        if (!value) {
          renderSlugHint();
          renderSubmit();
          return;
        }
        checking = true;
        slugTimer = window.setTimeout(async () => {
          const res = await api.publishCheck(current.id, value).catch(() => null);
          if (!res) {
            checking = false;
            render();
            return;
          }
          checkData = res;
          checking = false;
          render();
        }, 320);
        renderSlugHint();
        renderSubmit();
      });

      // Initial load: check existing slug (or ask server for a suggestion).
      const existingSlug = currentPublish() ? currentPublish().slug : "";
      els.slug.value = existingSlug;
      runCheck(existingSlug, !existingSlug);
      loadHistory();
      renderDeploy();
      loadDeploy();
    },
    onClose() {
      window.clearTimeout(slugTimer);
    }
  });

  return modal;
}
