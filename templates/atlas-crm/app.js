/* Atlas CRM — full-stack CRM template powered by window.Atoms (Atoms Cloud local runtime) */
(function () {
  "use strict";

  const Atoms = window.Atoms || null;
  const CLOUD = !!(Atoms && Atoms.auth && Atoms.db);
  const PROJECT_ID = (window.__ATOMS_PROJECT__ && window.__ATOMS_PROJECT__.id) || "template-preview";
  const LOCAL_KEY = "atlas-crm.local." + PROJECT_ID;
  const SEED_PREFIX = "atlas-crm.seeded.";

  const STAGES = ["新线索", "已联系", "方案报价", "已成交", "已流失"];
  const STAGE_CLASS = { "新线索": "stage-new", "已联系": "stage-contacted", "方案报价": "stage-proposal", "已成交": "stage-won", "已流失": "stage-lost" };
  const AVATAR_COLORS = ["#3b5bdb", "#1e8a70", "#c26a2e", "#7c5cff", "#c24f78", "#0e8f9a", "#a16a12"];
  const SAMPLE_LEADS = [
    { name: "林小满", company: "山雾咖啡", email: "xiaoman@shanu.coffee", phone: "138 0000 1024", stage: "方案报价", value: 36000, next_action: "周五前发送门店官网与会员系统报价，并电话确认预算", notes: "计划今年开第二家门店，希望把官网预约与会员储值一起做起来。" },
    { name: "陈先生", company: "灶间小馆", email: "chen@zaojian.kitchen", phone: "139 0000 2048", stage: "已成交", value: 58000, next_action: "下周一安排上线培训，并收集第一批到店顾客反馈", notes: "老客户转介绍，非常认可线上订座与菜牌同步的方案。" },
    { name: "周然", company: "白昼设计", email: "zhou@daylight.studio", phone: "136 0000 3072", stage: "已联系", value: 12000, next_action: "整理作品集官网案例，周三再次跟进确认需求范围", notes: "独立设计工作室，想升级作品集并加入客户咨询表单。" },
    { name: "苏苏", company: "花间集", email: "susu@huajianji.cn", phone: "137 0000 4096", stage: "新线索", value: 18000, next_action: "先发一份花艺订阅小程序的案例介绍", notes: "来自小红书咨询，关注每周花束订阅的复购与配送提醒。" }
  ];

  const els = {};
  let mode = CLOUD ? "cloud" : "preview";
  let user = null;
  let leads = [];
  let view = "overview";
  let filterStage = "全部";
  let search = "";
  let authMode = "login";
  let editingId = null;
  let busy = false;
  let toastTimer = null;

  function $(id) { return document.getElementById(id); }
  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .split('"').join("&quot;").split("'").join("&#39;");
  }
  function fmtMoney(value) {
    const num = Number(value) || 0;
    return "¥" + num.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  }
  function stageClass(stage) { return STAGE_CLASS[stage] || "stage-new"; }
  function avatarColor(name) {
    let hash = 0;
    const text = String(name || "?");
    for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
  }
  function toast(message) {
    const node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { node.classList.remove("is-visible"); }, 2600);
  }

  /* ------------------------------ auth screen ------------------------------ */
  function showAuthError(message) {
    const node = $("authError");
    node.textContent = message || "";
    node.hidden = !message;
  }

  function setAuthMode(next) {
    authMode = next === "register" ? "register" : "login";
    document.querySelectorAll("[data-auth-tab]").forEach(function (btn) {
      const active = btn.getAttribute("data-auth-tab") === authMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("nameField").hidden = authMode !== "register";
    $("authEyebrow").textContent = authMode === "register" ? "创建团队账号" : "欢迎回来";
    $("authTitle").textContent = authMode === "register" ? "注册你的工作台" : "登录你的工作台";
    $("authSub").textContent = authMode === "register"
      ? "第一位注册的用户会成为团队管理员（owner），可查看全部客户记录。"
      : "使用邮箱和密码登录，继续跟进今天的客户。";
    $("authSubmit").textContent = authMode === "register" ? "注册并进入工作台" : "登录工作台";
    $("authPassword").setAttribute("autocomplete", authMode === "register" ? "new-password" : "current-password");
    $("authNote").textContent = authMode === "register"
      ? "密码至少 6 位。密码会经过 PBKDF2 哈希后保存，平台不会存储明文密码。"
      : "还没有账号？切换到「注册新账号」，几秒钟即可创建并进入工作台。";
    showAuthError("");
  }

  function showAuthScreen() {
    $("crmApp").hidden = true;
    $("authScreen").hidden = false;
    $("previewBanner").hidden = true;
    $("authTabs").hidden = false;
    $("authForm").hidden = false;
    $("authEyebrow").textContent = "欢迎回来";
    $("authTitle").textContent = "登录你的工作台";
    $("authSub").textContent = "使用邮箱和密码登录，继续跟进今天的客户。";
    setAuthMode("login");
    $("authEmail").value = "";
    $("authPassword").value = "";
    $("authName").value = "";
  }

  function showPreviewAuth() {
    $("crmApp").hidden = true;
    $("authScreen").hidden = false;
    $("previewBanner").hidden = false;
    $("authTabs").hidden = true;
    $("authForm").hidden = true;
    $("authEyebrow").textContent = "模板预览";
    $("authTitle").textContent = "登录与云数据库等你来体验";
    $("authSub").textContent = "登录、注册与客户数据由本地 Atoms Cloud 运行时提供。";
  }

  async function submitAuth(event) {
    event.preventDefault();
    if (busy || !CLOUD) return;
    const email = $("authEmail").value.trim();
    const password = $("authPassword").value;
    const name = $("authName").value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { showAuthError("请输入有效的邮箱地址。"); $("authEmail").focus(); return; }
    if (password.length < 6) { showAuthError("密码至少需要 6 位。"); $("authPassword").focus(); return; }
    busy = true;
    const submit = $("authSubmit");
    const original = submit.textContent;
    submit.disabled = true;
    submit.textContent = authMode === "register" ? "正在创建账号…" : "正在登录…";
    showAuthError("");
    try {
      const result = authMode === "register"
        ? await Atoms.auth.register({ name: name || email.split("@")[0], email: email, password: password })
        : await Atoms.auth.login({ email: email, password: password });
      user = result.user;
      mode = "cloud";
      enterApp();
    } catch (error) {
      showAuthError(error && error.message ? error.message : "操作失败，请稍后重试。");
    } finally {
      busy = false;
      submit.disabled = false;
      submit.textContent = original;
    }
  }

  function enterLocalDemo() {
    mode = "local";
    user = { id: "local", name: "演示用户", email: "demo@local", role: "local" };
    enterApp();
  }

  /* ------------------------------ app shell ------------------------------ */
  function enterApp() {
    $("authScreen").hidden = true;
    $("crmApp").hidden = false;
    const name = (user && user.name) || "朋友";
    $("userName").textContent = name;
    $("userAvatar").textContent = name.slice(0, 1).toUpperCase();
    $("userRole").textContent = user.role === "owner" ? "团队管理员 · owner" : user.role === "local" ? "本地演示 · localStorage" : "团队成员 · member";
    const local = mode === "local";
    $("cloudTitle").textContent = local ? "本地演示模式" : "SQLite 云数据库已连接";
    $("cloudDesc").textContent = local ? "当前数据仅保存在此浏览器的 localStorage，未连接云数据库。" : "客户记录保存在服务端，并按登录账号隔离。";
    $("cloudState").className = "cloud-state" + (local ? " is-local" : "");
    $("cloudState").innerHTML = local ? "<i></i>本地演示" : "<i></i>运行中";
    const badge = document.querySelector(".side-cloud .cloud-badge");
    if (badge) badge.textContent = local ? "Preview · Local" : "Atoms Cloud";
    $("searchInput").value = "";
    search = "";
    filterStage = "全部";
    setView("overview", true);
    loadLeads(true);
  }

  function greetingText() {
    const hour = new Date().getHours();
    const name = (user && user.name) ? user.name.slice(0, 8) : "朋友";
    if (hour < 5) return "夜深了，" + name + "。";
    if (hour < 12) return "早上好，" + name + "。";
    if (hour < 18) return "下午好，" + name + "。";
    return "晚上好，" + name + "。";
  }

  function setView(next, initial) {
    view = next === "pipeline" ? "pipeline" : "overview";
    document.querySelectorAll(".nav-item").forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-view") === view);
    });
    $("statGrid").hidden = view !== "overview";
    $("stageTabs").hidden = view !== "overview";
    if (view === "pipeline") {
      $("viewEyebrow").textContent = "销售管道";
      $("viewTitle").textContent = "看清每个阶段的推进节奏。";
      $("viewSub").textContent = "按销售阶段查看客户，点击「推进」快速更新下一步。";
      $("listTitle").textContent = "销售管道";
    } else {
      $("viewEyebrow").textContent = "客户概览";
      $("viewTitle").textContent = greetingText();
      $("viewSub").textContent = "这里是你的客户线索全景，下一步行动一目了然。";
      $("listTitle").textContent = filterStage === "全部" ? "全部客户" : filterStage + "客户";
    }
    if (!initial) renderAll();
  }

  /* ------------------------------ data access ------------------------------ */
  function readLocal() {
    try {
      const raw = window.localStorage.getItem(LOCAL_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (error) { /* ignore */ }
    const seeded = SAMPLE_LEADS.map(function (lead, index) {
      const now = new Date().toISOString();
      return Object.assign({ id: "local_" + Date.now().toString(36) + "_" + index, created_at: now, updated_at: now }, lead);
    });
    writeLocal(seeded);
    return seeded;
  }
  function writeLocal(list) {
    try { window.localStorage.setItem(LOCAL_KEY, JSON.stringify(list)); } catch (error) { /* ignore */ }
  }
  function seededKey() { return SEED_PREFIX + PROJECT_ID + "." + (user ? user.id : "anon"); }
  function wasSeeded() { try { return window.localStorage.getItem(seededKey()) === "1"; } catch (error) { return false; } }
  function markSeeded() { try { window.localStorage.setItem(seededKey(), "1"); } catch (error) { /* ignore */ } }

  async function listLeads() {
    if (mode === "local") return readLocal();
    const res = await Atoms.db.list("leads");
    return Array.isArray(res.records) ? res.records : [];
  }
  async function createLead(data) {
    if (mode === "local") {
      const now = new Date().toISOString();
      const record = Object.assign({ id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), created_at: now, updated_at: now }, data);
      const list = readLocal();
      list.unshift(record);
      writeLocal(list);
      return record;
    }
    const res = await Atoms.db.create("leads", data);
    return res.record;
  }
  async function updateLead(id, patch) {
    if (mode === "local") {
      const list = readLocal().map(function (lead) { return lead.id === id ? Object.assign({}, lead, patch, { updated_at: new Date().toISOString() }) : lead; });
      writeLocal(list);
      return;
    }
    await Atoms.db.update("leads", id, patch);
  }
  async function removeLead(id) {
    if (mode === "local") {
      writeLocal(readLocal().filter(function (lead) { return lead.id !== id; }));
      return;
    }
    await Atoms.db.remove("leads", id);
  }

  async function seedCloudLeads() {
    for (let i = 0; i < SAMPLE_LEADS.length; i += 1) {
      await Atoms.db.create("leads", SAMPLE_LEADS[i]);
    }
    markSeeded();
  }

  async function loadLeads(showSkeleton) {
    if (showSkeleton) renderSkeleton();
    try {
      let records = await listLeads();
      if (mode === "cloud" && records.length === 0 && !wasSeeded()) {
        await seedCloudLeads();
        records = await listLeads();
        toast("已为你载入 4 条示例客户，可随时编辑或删除");
      }
      leads = records;
      renderAll();
    } catch (error) {
      if (error && error.status === 401) {
        toast("登录状态已失效，请重新登录");
        handleLogout(true);
        return;
      }
      renderLoadError(error && error.message ? error.message : "数据加载失败");
    }
  }

  /* ------------------------------ rendering ------------------------------ */
  function renderSkeleton() {
    $("leadGrid").className = "lead-grid";
    $("leadGrid").innerHTML = '<div class="lead-skeleton"></div><div class="lead-skeleton"></div><div class="lead-skeleton"></div>';
  }
  function renderLoadError(message) {
    $("leadGrid").className = "lead-grid";
    $("leadGrid").innerHTML = '<div class="lead-empty"><div class="empty-emoji">!</div><strong>暂时无法读取客户数据</strong><p>' + escapeHtml(message) + '</p><button class="btn btn-primary" type="button" data-retry-load>重新加载</button></div>';
  }

  function renderStats() {
    const total = leads.length;
    const active = leads.filter(function (l) { return l.stage !== "已成交" && l.stage !== "已流失"; });
    const won = leads.filter(function (l) { return l.stage === "已成交"; });
    const activeValue = active.reduce(function (sum, l) { return sum + (Number(l.value) || 0); }, 0);
    const wonValue = won.reduce(function (sum, l) { return sum + (Number(l.value) || 0); }, 0);
    const winRate = total ? Math.round((won.length / total) * 100) : 0;
    $("statGrid").innerHTML =
      '<article class="stat-card is-accent"><span class="stat-label">客户总数</span><strong class="stat-value">' + total + '</strong><span class="stat-note">' + active.length + " 位正在跟进</span></article>" +
      '<article class="stat-card"><span class="stat-label">跟进中金额</span><strong class="stat-value">' + fmtMoney(activeValue) + '</strong><span class="stat-note">' + active.length + " 位活跃客户</span></article>" +
      '<article class="stat-card"><span class="stat-label">已成交金额</span><strong class="stat-value">' + fmtMoney(wonValue) + '</strong><span class="stat-note">' + won.length + " 位成交客户</span></article>" +
      '<article class="stat-card"><span class="stat-label">成交率</span><strong class="stat-value">' + winRate + '%</strong><span class="stat-note">已成交 / 全部客户</span></article>';
  }

  function renderStageTabs() {
    const tabs = ["全部"].concat(STAGES);
    $("stageTabs").innerHTML = tabs.map(function (stage) {
      const count = stage === "全部" ? leads.length : leads.filter(function (l) { return l.stage === stage; }).length;
      return '<button class="stage-tab' + (filterStage === stage ? " is-active" : "") + '" type="button" role="tab" aria-selected="' + (filterStage === stage ? "true" : "false") + '" data-stage-tab="' + escapeHtml(stage) + '">' + escapeHtml(stage) + "<small>" + count + "</small></button>";
    }).join("");
  }

  function filteredLeads() {
    const query = search.trim().toLowerCase();
    return leads.filter(function (lead) {
      if (view === "overview" && filterStage !== "全部" && lead.stage !== filterStage) return false;
      if (!query) return true;
      return [lead.name, lead.company, lead.email, lead.phone, lead.next_action, lead.notes, lead.stage].join(" ").toLowerCase().indexOf(query) !== -1;
    });
  }

  function nextStage(stage) {
    const index = STAGES.indexOf(stage);
    if (index < 0 || index >= 3) return null;
    return STAGES[index + 1];
  }

  function leadCard(lead) {
    const initial = String(lead.name || "?").slice(0, 1);
    const color = avatarColor(lead.name || lead.company || "?");
    const next = nextStage(lead.stage);
    const contact = [lead.email, lead.phone].filter(Boolean).join(" · ");
    const value = Number(lead.value) || 0;
    return (
      '<article class="lead-card" data-lead-id="' + escapeHtml(lead.id) + '">' +
        '<div class="lead-top">' +
          '<div class="lead-person"><span class="lead-avatar" style="background:' + color + '">' + escapeHtml(initial) + "</span>" +
            "<span><strong>" + escapeHtml(lead.name) + "</strong><small>" + escapeHtml(lead.company) + "</small></span></div>" +
          '<span class="stage-pill ' + stageClass(lead.stage) + '">' + escapeHtml(lead.stage) + "</span>" +
        "</div>" +
        '<p class="lead-value">' + fmtMoney(value) + "<small>预计金额</small></p>" +
        '<div class="lead-next' + (lead.next_action ? "" : " is-empty") + '">' + escapeHtml(lead.next_action || "还没有设置下一步行动") + "</div>" +
        '<p class="lead-notes">' + escapeHtml(lead.notes || "暂无备注") + "</p>" +
        '<div class="lead-foot">' +
          '<span class="lead-contact">' + escapeHtml(contact || "未填写联系方式") + "</span>" +
          '<div class="lead-actions">' +
            (next ? '<button class="btn btn-soft" type="button" data-advance="' + escapeHtml(next) + '">推进至' + escapeHtml(next) + "</button>" : "") +
            '<button class="icon-btn" type="button" data-edit title="编辑客户" aria-label="编辑客户"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3z"/><path d="M14 7l3 3"/></svg></button>' +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function emptyState(title, message, withAdd) {
    return '<div class="lead-empty"><div class="empty-emoji">＋</div><strong>' + escapeHtml(title) + "</strong><p>" + escapeHtml(message) + "</p>" +
      (withAdd ? '<button class="btn btn-primary" type="button" data-empty-add>新增第一位客户</button>' : "") + "</div>";
  }

  function renderLeads() {
    const list = filteredLeads();
    const grid = $("leadGrid");
    if (view === "pipeline") {
      $("listCount").textContent = "共 " + list.length + " 位客户 · 预计跟进金额 " + fmtMoney(list.filter(function (l) { return l.stage !== "已成交" && l.stage !== "已流失"; }).reduce(function (sum, l) { return sum + (Number(l.value) || 0); }, 0));
      grid.className = "lead-grid is-pipeline";
      grid.innerHTML = STAGES.map(function (stage) {
        const stageLeads = list.filter(function (l) { return l.stage === stage; });
        return (
          '<div class="pipe-col" data-pipe-stage="' + escapeHtml(stage) + '">' +
            '<div class="pipe-col-head"><span class="stage-pill ' + stageClass(stage) + '">' + escapeHtml(stage) + "</span><b>" + stageLeads.length + " 位</b></div>" +
            (stageLeads.length ? stageLeads.map(leadCard).join("") : '<div class="pipe-empty">这个阶段还没有客户</div>') +
            '<button class="btn btn-ghost btn-sm" type="button" data-add-stage="' + escapeHtml(stage) + '">＋ 添加到「' + escapeHtml(stage) + "」</button>" +
          "</div>"
        );
      }).join("");
      return;
    }
    grid.className = "lead-grid";
    $("listTitle").textContent = filterStage === "全部" ? "全部客户" : filterStage + "客户";
    $("listCount").textContent = "共 " + list.length + " 位客户" + (search.trim() ? "（搜索： " + search.trim() + "）" : "");
    if (!list.length) {
      grid.innerHTML = leads.length
        ? emptyState("没有找到匹配的客户", "换一个关键词，或切换到其他销售阶段看看。", false)
        : emptyState("还没有客户线索", "添加第一位客户，开始记录跟进节奏与成交进展。", true);
      return;
    }
    grid.innerHTML = list.map(leadCard).join("");
  }

  function renderAll() {
    renderStats();
    renderStageTabs();
    renderLeads();
  }

  /* ------------------------------ lead modal ------------------------------ */
  function showLeadError(message) {
    const node = $("leadError");
    node.textContent = message || "";
    node.hidden = !message;
  }
  function populateStageSelect(selected) {
    $("leadStage").innerHTML = STAGES.map(function (stage) {
      return '<option value="' + escapeHtml(stage) + '"' + (stage === selected ? " selected" : "") + ">" + escapeHtml(stage) + "</option>";
    }).join("");
  }

  function openLeadModal(lead, presetStage) {
    editingId = lead ? lead.id : null;
    $("leadModalTitle").textContent = lead ? "编辑客户" : "新增客户";
    $("leadId").value = lead ? lead.id : "";
    $("leadName").value = lead ? lead.name || "" : "";
    $("leadCompany").value = lead ? lead.company || "" : "";
    $("leadEmail").value = lead ? lead.email || "" : "";
    $("leadPhone").value = lead ? lead.phone || "" : "";
    $("leadValue").value = lead && lead.value != null ? lead.value : "";
    $("leadNext").value = lead ? lead.next_action || "" : "";
    $("leadNotes").value = lead ? lead.notes || "" : "";
    populateStageSelect(lead ? lead.stage : presetStage || "新线索");
    $("deleteLeadBtn").hidden = !lead;
    $("saveLeadBtn").textContent = lead ? "保存修改" : "保存客户";
    $("leadName").classList.remove("invalid");
    $("leadCompany").classList.remove("invalid");
    showLeadError("");
    $("leadModal").hidden = false;
    document.body.style.overflow = "hidden";
    window.setTimeout(function () { $("leadName").focus(); }, 30);
  }

  function closeLeadModal() {
    $("leadModal").hidden = true;
    editingId = null;
    document.body.style.overflow = "";
  }

  async function submitLead(event) {
    event.preventDefault();
    if (busy) return;
    const name = $("leadName").value.trim();
    const company = $("leadCompany").value.trim();
    const email = $("leadEmail").value.trim();
    const stage = $("leadStage").value;
    if (!name) { $("leadName").classList.add("invalid"); showLeadError("请填写联系人姓名。"); $("leadName").focus(); return; }
    if (!company) { $("leadCompany").classList.add("invalid"); showLeadError("请填写公司名称。"); $("leadCompany").focus(); return; }
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { showLeadError("邮箱格式不正确，请检查后再保存。"); $("leadEmail").focus(); return; }
    if (STAGES.indexOf(stage) === -1) { showLeadError("请选择有效的销售阶段。"); return; }
    const value = Math.max(0, Number($("leadValue").value) || 0);
    const data = {
      name: name, company: company, email: email, phone: $("leadPhone").value.trim(), stage: stage,
      value: Math.round(value * 100) / 100, next_action: $("leadNext").value.trim(), notes: $("leadNotes").value.trim()
    };
    busy = true;
    const saveBtn = $("saveLeadBtn");
    const original = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = "保存中…";
    try {
      if (editingId) {
        await updateLead(editingId, data);
        toast("客户信息已更新");
      } else {
        await createLead(data);
        toast("已新增客户「" + name + "」");
      }
      closeLeadModal();
      await loadLeads(false);
    } catch (error) {
      showLeadError(error && error.message ? error.message : "保存失败，请稍后重试。");
    } finally {
      busy = false;
      saveBtn.disabled = false;
      saveBtn.textContent = original;
    }
  }

  async function deleteLead(id) {
    const lead = leads.find(function (l) { return l.id === id; });
    if (!lead) return;
    if (!window.confirm("确定要删除客户「" + lead.name + " · " + lead.company + "」吗？删除后无法恢复。")) return;
    try {
      await removeLead(id);
      closeLeadModal();
      await loadLeads(false);
      toast("客户已删除");
    } catch (error) {
      if ($("leadModal").hidden) toast(error && error.message ? error.message : "删除失败，请稍后重试");
      else showLeadError(error && error.message ? error.message : "删除失败，请稍后重试");
    }
  }

  /* ------------------------------ events ------------------------------ */
  function findLead(id) { return leads.find(function (l) { return l.id === id; }); }

  async function advanceLead(id, next) {
    if (!next || busy) return;
    busy = true;
    try {
      await updateLead(id, { stage: next });
      await loadLeads(false);
      toast(next === "已成交" ? "恭喜！客户已标记为已成交" : "已推进到「" + next + "」");
    } catch (error) {
      toast(error && error.message ? error.message : "更新失败，请稍后重试");
    } finally {
      busy = false;
    }
  }

  function onLeadGridClick(event) {
    const retry = event.target.closest("[data-retry-load]");
    if (retry) { loadLeads(true); return; }
    const emptyAdd = event.target.closest("[data-empty-add]");
    if (emptyAdd) { openLeadModal(null, "新线索"); return; }
    const addStage = event.target.closest("[data-add-stage]");
    if (addStage) { openLeadModal(null, addStage.getAttribute("data-add-stage")); return; }
    const card = event.target.closest(".lead-card");
    if (!card) return;
    const id = card.getAttribute("data-lead-id");
    const lead = findLead(id);
    if (!lead) return;
    const advance = event.target.closest("[data-advance]");
    if (advance) { advanceLead(id, advance.getAttribute("data-advance")); return; }
    if (event.target.closest("[data-edit]")) openLeadModal(lead);
  }

  async function handleLogout(silent) {
    if (!silent && !window.confirm("确定要退出登录吗？退出后需要重新输入邮箱和密码。")) return;
    try { if (CLOUD && mode === "cloud") await Atoms.auth.logout(); } catch (error) { /* ignore */ }
    user = null;
    leads = [];
    $("authPassword").value = "";
    if (CLOUD) showAuthScreen(); else showPreviewAuth();
  }

  function bind() {
    $("authForm").addEventListener("submit", submitAuth);
    $("localDemoBtn").addEventListener("click", enterLocalDemo);
    document.querySelectorAll("[data-auth-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () { setAuthMode(btn.getAttribute("data-auth-tab")); });
    });
    $("togglePwd").addEventListener("click", function () {
      const input = $("authPassword");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      $("togglePwd").textContent = show ? "隐藏" : "显示";
      $("togglePwd").setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
    });
    $("authEmail").addEventListener("input", function () { showAuthError(""); });
    $("authPassword").addEventListener("input", function () { showAuthError(""); });

    document.querySelectorAll(".nav-item").forEach(function (btn) {
      btn.addEventListener("click", function () { setView(btn.getAttribute("data-view")); });
    });
    $("logoutBtn").addEventListener("click", function () { handleLogout(false); });
    $("addLeadBtn").addEventListener("click", function () { openLeadModal(null, "新线索"); });
    $("searchInput").addEventListener("input", function () { search = $("searchInput").value; renderLeads(); });
    $("stageTabs").addEventListener("click", function (event) {
      const btn = event.target.closest("[data-stage-tab]");
      if (!btn) return;
      filterStage = btn.getAttribute("data-stage-tab");
      renderStageTabs();
      renderLeads();
    });
    $("leadGrid").addEventListener("click", onLeadGridClick);
    $("leadForm").addEventListener("submit", submitLead);
    $("modalClose").addEventListener("click", closeLeadModal);
    $("cancelLeadBtn").addEventListener("click", closeLeadModal);
    $("deleteLeadBtn").addEventListener("click", function () { if (editingId) deleteLead(editingId); });
    $("leadModal").addEventListener("mousedown", function (event) { if (event.target === $("leadModal")) closeLeadModal(); });
    document.addEventListener("keydown", function (event) { if (event.key === "Escape" && !$("leadModal").hidden) closeLeadModal(); });
    $("leadName").addEventListener("input", function () { $("leadName").classList.remove("invalid"); showLeadError(""); });
    $("leadCompany").addEventListener("input", function () { $("leadCompany").classList.remove("invalid"); showLeadError(""); });
    $("sideBrand").addEventListener("click", function (event) { event.preventDefault(); setView("overview"); });
  }

  async function init() {
    bind();
    if (!CLOUD) { showPreviewAuth(); return; }
    try {
      const res = await Atoms.auth.me();
      if (res && res.user) { user = res.user; mode = "cloud"; enterApp(); return; }
    } catch (error) { /* not logged in yet */ }
    showAuthScreen();
  }

  init();
})();
