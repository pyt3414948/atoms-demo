/* Team artifacts view: task brief, research, PRD, architecture, cloud, QA, SEO, growth */

import { icon } from "./icons.js";
import { escapeHtml } from "./ui.js";

const AGENT_COLORS = {
  Mike: "#4267ff", Iris: "#0e9a9a", Emma: "#d9534f", Bob: "#7c5cff",
  Alex: "#1e9a6b", David: "#c98608", Sarah: "#d9537a", Adrian: "#8f5b2f"
};

function list(items, ordered = false, cls = "") {
  if (!Array.isArray(items) || !items.length) return '<span class="tv-muted">—</span>';
  const tag = ordered ? "ol" : "ul";
  return `<${tag} class="tv-list ${cls}">${items.map((item) => `<li>${escapeHtml(typeof item === "string" ? item : JSON.stringify(item))}</li>`).join("")}</${tag}>`;
}

function chips(items, cls = "") {
  if (!Array.isArray(items) || !items.length) return "";
  return `<div class="tv-chips ${cls}">${items.map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</div>`;
}

function card(id, agent, role, title, subtitle, body, extraClass = "") {
  return `
    <section class="tv-card ${extraClass}" data-team-card="${id}" style="--agent-color:${AGENT_COLORS[agent] || "#4267ff"}">
      <header class="tv-card-head">
        <span class="tv-avatar">${escapeHtml(agent.slice(0, 1))}</span>
        <div class="tv-card-title">
          <p><strong>${escapeHtml(agent)}</strong><span>${escapeHtml(role)}</span></p>
          <h3>${escapeHtml(title)}</h3>
        </div>
      </header>
      ${subtitle ? `<p class="tv-card-sub">${escapeHtml(subtitle)}</p>` : ""}
      ${body}
    </section>`;
}

function statusIcon(status) {
  if (status === "pass" || status === "completed") return icon("circleCheck");
  if (status === "fail") return icon("alertCircle");
  return icon("info");
}

function kv(label, value) {
  return `<div class="tv-kv"><span>${escapeHtml(label)}</span><div>${value}</div></div>`;
}

export function teamStageLabel(stage) {
  if (stage === "planned") return "计划待确认";
  if (stage === "built") return "已构建并验证";
  return "尚未开始";
}

export function countTeamAssets(artifacts, cloud) {
  if (!artifacts) return 0;
  const keys = ["task_brief", "research", "prd", "architecture", "qa", "seo", "growth"];
  let count = keys.filter((k) => artifacts[k]).length;
  if (cloud && cloud.enabled) count += 1;
  return count;
}

export function renderTeamView(container, { artifacts, workflow, cloud }) {
  const arts = artifacts || {};
  const wf = workflow || {};
  const hasAny = !!(arts.task_brief || arts.prd || arts.architecture || wf.stage === "planned");
  if (!hasAny) {
    container.innerHTML = `
      <div class="team-empty">
        <div class="team-empty-icon">${icon("users")}</div>
        <h2>AI 团队还没有开始工作</h2>
        <p>在左侧发送需求后，Mike 会先拆解任务，Iris 做研究假设，Emma 写 PRD，Bob 设计架构，然后由 Alex 实现、David 验证、Sarah 处理 SEO、Adrian 制定增长方案。</p>
        <div class="team-empty-grid">
          <div><strong>构建</strong><span>规划 → 实现 → QA → SEO → 增长</span></div>
          <div><strong>仅规划</strong><span>先产出 PRD / 架构，等待你批准再写代码</span></div>
          <div><strong>问答</strong><span>基于团队工件回答项目问题，不改代码</span></div>
        </div>
      </div>`;
    return;
  }

  const stage = wf.stage || "idle";
  const lastRun = arts.last_run || {};
  const qa = arts.qa || null;
  const agents = Array.isArray(lastRun.agents) ? lastRun.agents : [];
  const engineLabel = lastRun.engine === "llm" ? "真实 LLM 多智能体流水线" : "演示引擎 · 本地多智能体流水线";
  const head = `
    <div class="team-head">
      <div>
        <p class="tv-eyebrow">AI TEAM WORKSPACE</p>
        <h2>团队计划与交付工件</h2>
        <p class="team-head-sub">共享上下文：每个专家读取上一环节的产出，而不是各自独立回答。</p>
      </div>
      <div class="team-head-meta">
        <span class="tv-stage ${stage === "planned" ? "is-planned" : stage === "built" ? "is-built" : ""}">${escapeHtml(teamStageLabel(stage))}</span>
        ${lastRun.engine ? `<span class="tv-meta-chip">${escapeHtml(engineLabel)}</span>` : ""}
        ${lastRun.duration_ms ? `<span class="tv-meta-chip">${(Number(lastRun.duration_ms) / 1000).toFixed(1)}s</span>` : ""}
      </div>
    </div>`;

  let banner = "";
  if (stage === "planned") {
    banner = `
      <div class="team-banner is-planned">
        <div>
          <strong>计划已就绪，等待你的批准</strong>
          <p>Alex 还没有编写代码。请查看下方 PRD 与架构，确认后点击批准；如果有修改意见，也可以直接在左侧输入框追加。</p>
        </div>
        <button class="btn btn-dark" type="button" data-approve-plan>${icon("play")} 批准计划并开始构建</button>
      </div>`;
  } else if (stage === "built" && qa) {
    banner = `
      <div class="team-banner ${qa.passed ? "is-pass" : "is-warn"}">
        <div>
          <strong>${qa.passed ? "团队交付完成 · 验证通过" : "代码已生成，但 QA 仍有待处理项"}</strong>
          <p>${escapeHtml(qa.summary || "")}</p>
        </div>
        <div class="team-banner-stats">
          <span><b>${escapeHtml(qa.score)}</b><small>QA 得分</small></span>
          <span><b>${Number(qa.rounds) || 0}</b><small>自动修复轮次</small></span>
          <span><b>${(qa.checks || []).filter((c) => c.status === "pass").length}/${(qa.checks || []).length}</b><small>确定性检查</small></span>
        </div>
      </div>`;
  }

  const parts = [head, banner];

  if (agents.length) {
    parts.push(`<div class="team-agent-strip">${agents.map((a) => `<span class="tv-agent-chip"><i style="background:${AGENT_COLORS[a.name] || "#4267ff"}">${escapeHtml(String(a.name || "A").slice(0, 1))}</i><b>${escapeHtml(a.name)}</b><small>${escapeHtml(a.role)}</small></span>`).join("")}</div>`);
  }

  const cards = [];

  if (arts.task_brief) {
    const tb = arts.task_brief;
    cards.push(card("brief", "Mike", "团队负责人", "任务简报", tb.summary, `
      <div class="tv-kv-grid">
        ${kv("项目类型", escapeHtml(tb.app_type || "—"))}
        ${kv("目标用户", escapeHtml(tb.audience || "—"))}
        ${kv("是否需要云后端", tb.needs_backend ? "是 · Atoms Cloud" : "否 · 前端本地持久化")}
        ${kv("登录 / 数据", `${tb.needs_auth ? "需要登录" : "无需登录"} · ${tb.needs_data ? "服务端数据" : "本地状态"}`)}
      </div>
      <div class="tv-block"><h4>目标</h4>${list(tb.goals)}</div>
      <div class="tv-block"><h4>约束</h4>${list(tb.constraints)}</div>
      <div class="tv-block"><h4>质量门槛</h4>${list(tb.quality_rules)}</div>
      ${tb.required_specialists ? `<div class="tv-block"><h4>参与专家</h4>${chips(tb.required_specialists)}</div>` : ""}
    `));
  }

  if (arts.research) {
    const r = arts.research;
    cards.push(card("research", "Iris", "深度研究员", "研究与机会假设", r.summary, `
      <div class="tv-kv-grid">
        ${kv("核心人群", escapeHtml(r.audience || "—"))}
        ${kv("机会点", escapeHtml(r.opportunity || "—"))}
      </div>
      ${r.market ? `<div class="tv-block"><h4>市场判断</h4><p>${escapeHtml(r.market)}</p></div>` : ""}
      <div class="tv-block"><h4>替代方案与不足</h4>${list(r.competitors)}</div>
      <div class="tv-block"><h4>SEO 关键词</h4>${chips(r.keywords)}</div>
      <div class="tv-note">${icon("info")}<span>${escapeHtml((r.assumptions || []).join("；") || "研究内容为假设，未实时联网检索。")}</span></div>
    `));
  }

  if (arts.prd) {
    const p = arts.prd;
    const storiesHtml = (p.stories || []).map((s) => `
      <article class="tv-story">
        <header><span class="tv-story-id">${escapeHtml(s.id || "US")}</span><strong>${escapeHtml(s.title || "")}</strong></header>
        <p class="tv-story-role">作为 <b>${escapeHtml(s.as_a || "用户")}</b>，我想要 <b>${escapeHtml(s.want || "")}</b>，以便 <b>${escapeHtml(s.so_that || "")}</b>。</p>
        <ul class="tv-acceptance">${(s.acceptance || []).map((c) => `<li>${icon("check")}<span>${escapeHtml(c)}</span></li>`).join("")}</ul>
      </article>`).join("");
    cards.push(card("prd", "Emma", "产品经理", "PRD · 产品需求与验收标准", p.problem, `
      <div class="tv-kv-grid">
        ${kv("目标", list(p.goals, false, "is-compact"))}
        ${kv("用户", list(p.users, false, "is-compact"))}
      </div>
      <div class="tv-two-col">
        <div class="tv-block"><h4>本轮范围</h4>${list(p.in_scope)}</div>
        <div class="tv-block"><h4>本轮不做</h4>${list(p.out_of_scope)}</div>
      </div>
      <div class="tv-block"><h4>用户故事与验收标准</h4><div class="tv-stories">${storiesHtml}</div></div>
      <div class="tv-two-col">
        <div class="tv-block"><h4>成功指标</h4>${chips(p.metrics)}</div>
        <div class="tv-block"><h4>风险</h4>${list(p.risks)}</div>
      </div>
    `, "tv-card-wide"));
  }

  if (arts.architecture) {
    const a = arts.architecture;
    const modelsHtml = (a.data_models || []).length ? `<div class="tv-models">${(a.data_models || []).map((m) => `
      <div class="tv-model"><strong>${escapeHtml(m.name || "model")}</strong><span>${escapeHtml(m.fields || "")}</span><small>${escapeHtml(m.storage || "")}${m.owner_field ? ` · 归属字段 ${escapeHtml(m.owner_field)}` : ""}</small></div>`).join("")}</div>` : '<span class="tv-muted">无数据模型</span>';
    const decisionsHtml = (a.decisions || []).length ? `<div class="tv-decisions">${(a.decisions || []).map((d) => `
      <div class="tv-decision"><strong>${escapeHtml(d.decision || "")}</strong><p><b>理由：</b>${escapeHtml(d.reason || "—")}</p><p><b>代价 / 备选：</b>${escapeHtml(d.tradeoff || "—")}</p></div>`).join("")}</div>` : "";
    cards.push(card("architecture", "Bob", "架构师", "系统架构与决策记录", a.summary, `
      <div class="tv-block"><h4>技术栈</h4>${chips(a.stack)}</div>
      <div class="tv-two-col">
        <div class="tv-block"><h4>页面 / 视图</h4>${list(a.pages)}</div>
        <div class="tv-block"><h4>模块与职责</h4>${list(a.modules)}</div>
      </div>
      <div class="tv-block"><h4>数据模型</h4>${modelsHtml}</div>
      <div class="tv-block"><h4>API / 运行边界</h4>${list(a.api_endpoints)}</div>
      <div class="tv-block"><h4>架构决策与权衡</h4>${decisionsHtml}</div>
      <div class="tv-block"><h4>非功能性要求</h4>${list(a.non_functional)}</div>
    `, "tv-card-wide"));
  }

  if (cloud && cloud.enabled) {
    const colsHtml = (cloud.collections || []).map((c) => `
      <div class="tv-cloud-col">
        <header><strong>${escapeHtml(c.label || c.name)}</strong><code>${escapeHtml(c.name)}</code><span>${c.owner_field ? "按用户隔离 · owner_field=" + escapeHtml(c.owner_field) : (c.auth_required ? "需要登录" : "公开读取")}</span></header>
        <div class="tv-fields">${(c.fields || []).map((f) => `<span><b>${escapeHtml(f.name)}</b><em>${escapeHtml(f.type)}</em>${f.required ? '<i class="is-required">必填</i>' : ""}${f.options ? `<small>${escapeHtml(f.options.join(" / "))}</small>` : ""}</span>`).join("")}</div>
      </div>`).join("");
    cards.push(card("cloud", "Bob", "架构师 · Atoms Cloud", "Atoms Cloud 项目运行时", "由运行时自动注入 window.Atoms SDK：预览与已发布站点都能真实调用登录、数据集合、对象存储、API Key、支付占位与事件接口。", `
      <div class="tv-kv-grid">
        ${kv("身份验证", cloud.auth ? "已开启 · 邮箱注册 / 登录 / 会话令牌 / PBKDF2 哈希 / 服务端 API Key" : "未开启")}
        ${kv("数据库", "本地版为项目 cloud.sqlite3；云端版为 Turso 的 atoms_cloud_* 表 · 按项目隔离 · 记录级权限校验")}
        ${kv("对象存储", "本地版为项目 storage/；云端版为 Turso base64（单文件 ≤ 2 MB、每项目 ≤ 30 MB）· 公开读取 URL")}
        ${kv("部署环境", "预览与线上共享同一项目数据；发布快照可回滚历史版本，不影响数据")}
      </div>
      ${colsHtml}
      <div class="tv-note">${icon("info")}<span>可用能力：认证（register / login / me / logout）、数据集合（Atoms.db）、对象存储（Atoms.storage 上传 / 列表 / 删除 / 公开 URL）、服务端 API Key（Atoms.apiKeys）、支付占位（Atoms.payments 订单 / 订阅；本地版与云端版均为模拟，不对应真实 Stripe）、事件（Atoms.track）。</span></div>
    `));
  } else if (stage === "built") {
    cards.push(card("cloud", "Bob", "架构师 · 数据持久化", "纯前端 · 无云后端", "该项目不需要登录或服务端数据库，状态保存在浏览器 localStorage。", `
      <div class="tv-note">${icon("info")}<span>如果后续需要账号、服务端数据库或多用户数据隔离，可以在左侧「构建」模式发送：为项目增加用户登录和云数据库。</span></div>
    `, "tv-card-compact"));
  }

  if (qa) {
    const checksHtml = (qa.checks || []).map((c) => `<li class="tv-check is-${escapeHtml(c.status)}">${icon(c.status === "pass" ? "circleCheck" : c.status === "fail" ? "alertCircle" : "info")}<div><strong>${escapeHtml(c.label)}</strong><span>${escapeHtml(c.detail)}</span></div></li>`).join("");
    const issues = qa.issues || [];
    const issuesHtml = issues.length ? `<div class="tv-block"><h4>问题与建议（${issues.length}）</h4><div class="tv-issues">${issues.map((i) => `<div class="tv-issue is-${escapeHtml(i.severity || "low")}"><strong>[${escapeHtml(i.severity || "low")}] ${escapeHtml(i.title || "问题")}</strong><p>${escapeHtml(i.detail || "")}</p>${i.fix ? `<small>建议：${escapeHtml(i.fix)}</small>` : ""}</div>`).join("")}</div></div>` : "";
    const acceptanceHtml = (qa.acceptance || []).length ? `<div class="tv-block"><h4>验收标准映射</h4><div class="tv-acceptance-table">${(qa.acceptance || []).map((a) => `<div class="tv-acceptance-row is-${escapeHtml(a.status)}">${icon(a.status === "pass" ? "circleCheck" : a.status === "fail" ? "alertCircle" : "info")}<div><strong>${escapeHtml(a.story)} · ${escapeHtml(a.title)}</strong><span>${escapeHtml(a.criterion)}</span><small>${escapeHtml(a.evidence || "")}</small></div></div>`).join("")}</div></div>` : "";
    const aiReview = qa.ai_review ? `<div class="tv-note">${icon("sparkles")}<span>AI 审查（${escapeHtml(qa.ai_review.verdict)}，${escapeHtml(qa.ai_review.score)} 分）：${escapeHtml(qa.ai_review.summary || "")}</span></div>` : "";
    cards.push(card("qa", "David", "数据分析 / QA", "验证报告：确定性检查 + AI 审查", qa.passed ? "全部阻塞性问题已清零" : "仍有需要关注的问题", `
      <div class="tv-qa-top">
        <div class="tv-score"><strong>${escapeHtml(qa.score)}</strong><span>/ 100</span></div>
        <div class="tv-qa-stats">
          <span><b>${(qa.checks || []).filter((c) => c.status === "pass").length}</b> 项通过</span>
          <span><b>${(qa.checks || []).filter((c) => c.status === "warn").length}</b> 项提醒</span>
          <span><b>${(qa.checks || []).filter((c) => c.status === "fail").length}</b> 项失败</span>
          <span><b>${Number(qa.rounds) || 0}</b> 轮自动修复</span>
        </div>
      </div>
      ${aiReview}
      <div class="tv-block"><h4>确定性检查</h4><ul class="tv-checks">${checksHtml}</ul></div>
      ${acceptanceHtml}
      ${issuesHtml}
    `, "tv-card-wide"));
  }

  if (arts.seo) {
    const s = arts.seo;
    const checks = (s.checks || []).map((c) => `<li>${icon("check")}<div><strong>${escapeHtml(c.label)}</strong><span>${escapeHtml(c.detail || "")}</span></div></li>`).join("");
    cards.push(card("seo", "Sarah", "SEO 专家", "SEO 与分享元数据", s.summary, `
      ${s.title ? kv("页面标题", escapeHtml(s.title)) : ""}
      ${s.description ? kv("Meta Description", escapeHtml(s.description)) : ""}
      <div class="tv-block"><h4>目标关键词</h4>${chips(s.keywords)}</div>
      <div class="tv-kv-grid">
        ${kv("新增文件", escapeHtml((s.files_added || []).join("、") || "无"))}
        ${kv("修改文件", escapeHtml((s.files_modified || []).join("、") || "无"))}
      </div>
      <ul class="tv-checks is-compact">${checks}</ul>
    `));
  }

  if (arts.growth) {
    const g = arts.growth;
    const ads = (g.ad_variants || []).map((ad) => `<div class="tv-ad"><span>${escapeHtml(ad.channel)}</span><strong>${escapeHtml(ad.headline)}</strong><p>${escapeHtml(ad.body)}</p><em>${escapeHtml(ad.cta)} →</em></div>`).join("");
    cards.push(card("growth", "Adrian", "广告增长专家", "增长方案与发布清单", g.summary, `
      ${g.positioning ? kv("定位", escapeHtml(g.positioning)) : ""}
      ${g.icp ? kv("核心人群", escapeHtml(g.icp)) : ""}
      <div class="tv-block"><h4>渠道组合</h4>${list(g.channels)}</div>
      <div class="tv-block"><h4>广告文案备选</h4><div class="tv-ads">${ads}</div></div>
      <div class="tv-block"><h4>UTM 链接</h4><div class="tv-code-list">${(g.utm_links || []).map((u) => `<code>${escapeHtml(u)}</code>`).join("")}</div></div>
      <div class="tv-block"><h4>转化事件</h4>${chips(g.events)}</div>
      <div class="tv-block"><h4>发布检查清单</h4>${list(g.launch_checklist, true, "is-numbered")}</div>
    `));
  }

  if (lastRun.warnings && lastRun.warnings.length) {
    parts.push(`<div class="tv-warnings">${icon("info")}<div><strong>本次运行提示</strong>${list(lastRun.warnings)}</div></div>`);
  }
  parts.push(`<div class="team-grid">${cards.join("")}</div>`);
  container.innerHTML = parts.join("");
}
