/* Landing page: hero composer, live template gallery, inspiration, FAQ */

import { api, withBase } from "./api.js";
import { BRAND_MARK_SVG, brandMark, icon } from "./icons.js";
import { accountChip, logoutAndReload } from "./session.js";
import { debounce, escapeHtml, promptCharLimit, toast } from "./ui.js";

const FAQ_ITEMS = [
  {
    q: "Atoms Demo 是什么？和 atoms.dev 有什么关系？",
    a: "Atoms Demo 是一个受 atoms.dev 启发的功能演示项目，用来完整展示「用一句话描述 → AI 团队规划 → 生成真实代码 → 实时预览 → 继续修改 / 后续队列 → 发布上线」的产品链路。它是非官方项目，与 atoms.dev 没有隶属关系。"
  },
  {
    q: "AI 团队是怎么工作的？",
    a: "每次任务由 8 位专家协作完成：Mike 拆解任务、Iris 做研究假设、Emma 写 PRD 与验收标准、Bob 设计架构与 Atoms Cloud 数据模型、Alex 编写代码、David 做确定性验证与 QA 审查（发现问题会自动触发修复轮次）、Sarah 注入 SEO 元数据并生成 robots.txt / sitemap.xml、Adrian 制定增长与发布方案。所有产出都保存在共享的团队工件里，可在「团队」页查看。发送前可以选择「构建」「仅规划」或「问答」模式；仅规划模式会先等你批准 PRD 与架构再写代码。"
  },
  {
    q: "不配置 API Key 也能生成代码吗？",
    a: "可以。默认的「演示引擎」内置 7 套可运行的完整模板（含带登录与云数据库的全栈 CRM），不需要网络和密钥就能跑完整的多智能体流水线：团队工件、验证报告、SEO 文件、发布上线都能体验，还能离线修改品牌名和主题色。想按任意想法自由生成或改写结构，再接入真实 LLM 即可。"
  },
  {
    q: "如何配置自己的 LLM？",
    a: "点击右上角的引擎状态或「配置 LLM」，选择服务商（DeepSeek、OpenAI、OpenRouter、硅基流动、Moonshot、智谱、Ollama 或自定义），填写 Base URL、API Key 和模型名称。可以先「测试连接」，成功后保存即可生效。接口需要兼容 OpenAI 的 /chat/completions；真实 LLM 模式下，规划、编码、QA 审查与自动修复都会调用你的模型；在「LLM 配置」中还可以分别调整「最大输出 Tokens」与「最大输入 Tokens」（默认 128000，长文本需求会自动扩大需求字数上限与团队上下文读取预算）。"
  },
  {
    q: "生成的项目和 API Key 保存在哪里？",
    a: "本地版（python server.py）保存在这台电脑上：项目在 atoms-demo/data/projects/，配置在 atoms-demo/data/settings.json。云端版（本页挂在 /builder）的项目、版本与配置保存在 CloudBase 云函数连接的 Turso 数据库（atoms_ 前缀表），按注册账号隔离，需要登录后访问。两种部署下 API Key 都只保存在后端，不会回传给浏览器。"
  },
  {
    q: "Atoms Cloud 和「发布」是什么？是真实的外部服务吗？",
    a: "它们是对官方 Atoms Cloud 与发布流程的替代演示，不涉及真实第三方账号。云端版（/builder）的「发布」会把当前版本保存为独立的线上快照，生成 /builder/p/<slug>/ 公开地址，并运行安全扫描（高风险问题默认阻止发布），支持暂停、恢复、下线、历史版本回滚；之后的修改只留在预览中，需要点击「更新线上站点」才会同步。每个项目可启用独立的项目级 Atoms Cloud 运行时：预览与发布站点都会自动注入 window.Atoms SDK，真实支持注册 / 登录、数据集合 CRUD、对象存储、API Key、事件与模拟支付，数据保存在 Turso 的 atoms_cloud_* 表中并按项目与账号隔离（预览与线上共享同一项目数据，恢复代码版本不会回滚数据）；Atlas CRM 模板已内置这套云后端，其他模板仍以浏览器 localStorage 运行。对象存储是 Turso base64 的有限替代（单文件 ≤ 2 MB、每项目 ≤ 30 MB），支付为模拟，不对应真实 Stripe。云端版已接入真实 LLM（流式多智能体流水线）、Vercel 部署与项目级外部 Turso 同步：LLM / Vercel / Turso Token 只保存在服务端，接口仅返回提示；外部 Turso 是同步备份与 Vercel 部署目标，云端预览与发布运行时仍由平台 Turso 托管（atoms_cloud_* 表）。"
  },
  {
    q: "生成的项目是什么技术栈？能直接运行吗？",
    a: "前端使用原生 HTML、CSS 和 JavaScript，不需要安装依赖或执行构建命令。纯前端项目导出的 ZIP 解压后直接双击 index.html 就能运行；接入 Atoms Cloud 的全栈项目需要由本项目服务托管（预览或发布地址），才能访问登录与数据接口。"
  }
];

function heroHtml(state) {
  const isCloud = Boolean(state && state.settings && state.settings.cloud_phase);
  return `
  <header class="site-nav" id="siteNav">
    <div class="nav-shell">
      <a class="logo" href="#/" data-scroll="top" aria-label="Atoms Demo 首页">
        ${brandMark()}
        <span class="logo-text">Atoms<span class="logo-tag">Demo</span></span>
      </a>
      <nav class="nav-links" id="landingNav" aria-label="主导航">
        <a href="#/" data-scroll="features">能力</a>
        <a href="#/" data-scroll="templates">模板</a>
        <a href="#/" data-scroll="inspiration">灵感</a>
        <a href="#/" data-scroll="models">模型</a>
        <a href="#/" data-scroll="faq">问答</a>
      </nav>
      <div class="nav-actions">
        <button class="nav-engine" type="button" data-action="open-settings" title="查看或修改 LLM 配置">
          <span class="status-dot" data-engine-dot></span>
          <span class="nav-engine-label" data-engine-label>演示引擎</span>
        </button>
        ${accountChip(state)}
        <a class="btn btn-dark btn-sm nav-cta" href="#/app/new">
          <span>打开工作台</span>${icon("arrowUpRight")}
        </a>
        <button class="nav-burger" id="navBurger" type="button" aria-label="打开导航菜单" aria-expanded="false" aria-controls="landingNav">
          ${icon("menu")}
        </button>
      </div>
    </div>
  </header>

  <div class="landing-error" id="landingError" role="alert" hidden></div>

  <main id="main-content">
    <section class="hero" id="top">
      <div class="hero-bg" aria-hidden="true">
        <span class="hero-glow glow-a"></span>
        <span class="hero-glow glow-b"></span>
        <span class="hero-grid-bg"></span>
      </div>
      <div class="container hero-inner">
        <div class="hero-badge reveal">
          <span class="status-dot is-demo" data-engine-dot></span>
          <span>AI 应用构建器</span>
          <span class="hero-badge-sep"></span>
          <span>从一句想法到可运行的产品</span>
        </div>
        <h1 class="hero-title reveal" style="--d:60ms">把想法，变成<span class="hero-title-accent"><em>可运行</em>的产品。</span></h1>
        <p class="hero-sub reveal" style="--d:120ms">描述你的想法，8 位 AI 专家会完成研究、规划、编码、验证与 SEO。<br class="br-desktop">实时预览、后续队列、带云后端与安全扫描的发布——无需任何前端配置。</p>

        <div class="hero-composer reveal" id="heroComposer" style="--d:180ms">
          <div class="hero-composer-top">
            <span class="composer-spark" aria-hidden="true">${icon("sparkles")}</span>
            <textarea id="heroPrompt" rows="2" placeholder="描述你想做的产品，例如：为「山雾咖啡」做一个有质感的品牌官网…" aria-label="描述你想构建的产品"></textarea>
          </div>
          <div class="hero-composer-bar">
            <div class="quick-prompts" aria-label="示例需求">
              <button type="button" class="quick-prompt" data-fill="为「山雾咖啡」做一个有质感的精品咖啡品牌官网，包含今日菜单、品牌故事和预约入口。"><span>☕</span> 咖啡官网</button>
              <button type="button" class="quick-prompt" data-fill="做一个拖拽式任务看板，支持新建任务、优先级标记、搜索和自动保存，品牌名叫「FlowBoard 任务看板」。"><span>🗂</span> 任务看板</button>
              <button type="button" class="quick-prompt" data-fill="做一个带登录、云数据库和销售漏斗的客户管理系统，品牌名叫「Atlas CRM 客户管理」。"><span>🧩</span> 全栈 CRM</button>
              <button type="button" class="quick-prompt" data-fill="做一个界面温暖好看的番茄专注钟，带今日任务清单、白噪音和专注统计。"><span>🍅</span> 番茄钟</button>
            </div>
            <div class="hero-send-wrap">
              <span class="engine-mini"><span class="status-dot" data-engine-dot></span><span data-engine-label>演示引擎</span></span>
              <button class="btn btn-primary btn-send" id="heroSend" type="button"><span>开始生成</span>${icon("arrowRight")}</button>
            </div>
          </div>
        </div>
        <div class="hero-notes reveal" style="--d:220ms">
          <span>${icon("check")} 无需配置即可体验</span>
          <span>${icon("check")} 8 位 AI 专家分工协作</span>
          <span>${icon("check")} 支持接入你自己的 LLM</span>
          <span>${icon("check")} 可预览、可发布、可导出</span>
        </div>
      </div>

      <div class="container hero-stage-wrap reveal" style="--d:260ms">
        <div class="hero-stage">
          <div class="stage-window">
            <div class="stage-chrome">
              <span class="chrome-dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="chrome-url">${icon("lock")} atoms-demo.local / preview / nova-brand</span>
              <span class="chrome-side" aria-hidden="true"><i></i><i></i></span>
            </div>
            <div class="stage-frame" id="stageFrame">
              <iframe id="stageIframe" src="${withBase("/templates/nova/index.html")}" title="Nova 品牌落地页实时预览" tabindex="-1" aria-hidden="true"></iframe>
            </div>
          </div>

          <div class="stage-float float-prompt" aria-hidden="true">
            <div class="float-prompt-head"><span class="float-avatar">你</span><span>一句话描述</span><span class="float-when">刚刚</span></div>
            <p>为「山雾咖啡」做一个有质感的品牌官网，温暖、克制，有菜单和预约入口。</p>
          </div>

          <div class="stage-float float-code" aria-hidden="true">
            <div class="float-code-head"><span class="code-dot"></span><span>app.js</span><span class="float-lang">JavaScript</span></div>
            <pre><code><span class="c-comment">// 由 Atoms Demo 生成</span>
<span class="c-key">const</span> brand = <span class="c-str">"山雾咖啡"</span>;
<span class="c-key">function</span> <span class="c-fn">showToast</span>(msg) {
  toast.textContent = msg;
  toast.classList.<span class="c-fn">add</span>(<span class="c-str">"is-visible"</span>);
}</code></pre>
          </div>

          <div class="stage-float float-done" aria-hidden="true">
            <span class="float-done-icon">${icon("check")}</span>
            <span><strong>6 个文件已生成</strong><small>index.html · styles.css · app.js · robots.txt · sitemap.xml · README.md</small></span>
          </div>
        </div>
      </div>

      <div class="container provider-strip reveal">
        <span class="provider-strip-label">可接入你自己的模型</span>
        <div class="provider-strip-list">
          <span>OpenAI</span><i></i><span>DeepSeek</span><i></i><span>OpenRouter</span><i></i><span>Ollama</span><i></i><span>硅基流动</span><i></i><span>Moonshot</span><i></i><span>智谱 GLM</span>
        </div>
      </div>
    </section>

    <section class="section features" id="features">
      <div class="container">
        <div class="section-head reveal">
          <p class="eyebrow">为什么是 Atoms Demo</p>
          <h2>不只是生成代码，<br>而是把产品交到你手上。</h2>
          <p class="section-sub">从第一句话到可分享的线上应用，8 位 AI 专家分工协作，每一步都真实发生、随时可见。</p>
        </div>
        <div class="bento">
          <article class="bento-card bento-build reveal">
            <div class="bento-copy">
              <span class="bento-tag">${icon("message")} 对话式构建</span>
              <h3>说出想法，就能开工。</h3>
              <p>不需要写需求文档。用自然语言描述页面、功能和风格，AI 会像一位靠谱的工程师，把需求拆解成可运行的代码。</p>
            </div>
            <div class="build-visual" aria-hidden="true">
              <div class="mini-chat">
                <div class="mini-bubble user">做一个任务看板，支持拖拽和自动保存。</div>
                <div class="mini-bubble ai">
                  <span class="mini-ai-logo">${BRAND_MARK_SVG}</span>
                  <div class="mini-ai-body">
                    <span class="mini-line w80"></span>
                    <span class="mini-line w55"></span>
                    <div class="mini-checks">
                      <span>${icon("check")} 规划结构</span>
                      <span>${icon("check")} 编写代码</span>
                      <span>${icon("check")} 刷新预览</span>
                    </div>
                  </div>
                </div>
                <div class="mini-bubble user short">把主色换成森林绿。</div>
                <div class="mini-bubble ai tiny">${icon("sparkles")} 已更新主题色，预览已刷新。</div>
              </div>
              <div class="mini-preview">
                <div class="mini-preview-bar"><i></i><i></i><i></i><span>preview · flowboard</span></div>
                <div class="mini-preview-head"><b></b><span></span><span class="mini-pv-btn"></span></div>
                <div class="mini-board">
                  <div class="mini-col"><b class="c-yellow"></b><span class="mini-task t1"></span><span class="mini-task t2"></span></div>
                  <div class="mini-col"><b class="c-blue"></b><span class="mini-task t3"></span><span class="mini-task t4"></span></div>
                  <div class="mini-col"><b class="c-green"></b><span class="mini-task t5"></span></div>
                </div>
              </div>
            </div>
          </article>

          <article class="bento-card bento-models reveal" style="--d:90ms">
            <div class="bento-copy">
              <span class="bento-tag">${icon("cpu")} 自带模型</span>
              <h3>带上你自己的模型。</h3>
              <p>演示引擎开箱即用；想自由发挥，就接入 DeepSeek、OpenAI、Ollama 或任意 OpenAI 兼容接口。</p>
            </div>
            <div class="model-chips-visual" aria-hidden="true">
              <span class="m-chip">OpenAI</span><span class="m-chip">DeepSeek</span><span class="m-chip">OpenRouter</span><span class="m-chip">Ollama</span><span class="m-chip">+ 自定义</span>
            </div>
            <button class="btn btn-white bento-link" type="button" data-action="open-settings">配置 LLM ${icon("arrowRight")}</button>
            <span class="bento-orb" aria-hidden="true"></span>
          </article>

          <article class="bento-card bento-small reveal">
            <div class="bento-icon">${icon("eye")}</div>
            <h3>实时预览，所见即所得</h3>
            <p>每次生成或修改后自动刷新，支持桌面、平板、手机三种视图检查效果。</p>
            <div class="device-row" aria-hidden="true">
              <span class="dv dv-desktop"><i></i><b></b></span>
              <span class="dv dv-tablet"><i></i></span>
              <span class="dv dv-phone"><i></i></span>
            </div>
          </article>

          <article class="bento-card bento-small reveal" style="--d:90ms">
            <div class="bento-icon">${icon("code")}</div>
            <h3>完整代码，随时带走</h3>
            <p>原生 HTML、CSS 与 JavaScript，无黑盒、无锁定。在线查看、复制单个文件，或一键打包为 ZIP。</p>
            <div class="file-row" aria-hidden="true">
              <span class="f-chip f-html">&lt;/&gt; index.html</span>
              <span class="f-chip f-css"># styles.css</span>
              <span class="f-chip f-js">JS app.js</span>
            </div>
          </article>

          <article class="bento-card bento-small reveal" style="--d:180ms">
            <div class="bento-icon">${icon("history")}</div>
            <h3>每次改动，都有迹可循</h3>
            <p>每轮生成与修改都会保存为历史版本。改坏了？一键恢复任意一个满意的版本。</p>
            <div class="timeline-visual" aria-hidden="true">
              <span class="tl-dot"></span><span class="tl-line"></span><span class="tl-dot"></span><span class="tl-line"></span><span class="tl-dot active"></span><span class="tl-label">v3 · 当前版本</span>
            </div>
          </article>
        </div>
      </div>
    </section>

    <section class="section templates" id="templates">
      <div class="container">
        <div class="templates-head reveal">
          <div class="section-head">
            <p class="eyebrow">模板中心</p>
            <h2>不是从空白开始。</h2>
            <p class="section-sub">挑一个喜欢的起点，立刻拥有一个能用的完整应用（含带登录与云数据库的全栈 CRM）；也可以继续告诉 AI 你想怎么改。</p>
          </div>
          <div class="template-filters" role="tablist" aria-label="模板分类">
            <button class="filter-btn is-active" type="button" data-filter="全部" role="tab" aria-selected="true">全部</button>
            <button class="filter-btn" type="button" data-filter="落地页" role="tab" aria-selected="false">落地页</button>
            <button class="filter-btn" type="button" data-filter="效率工具" role="tab" aria-selected="false">效率工具</button>
            <button class="filter-btn" type="button" data-filter="小游戏" role="tab" aria-selected="false">小游戏</button>
            <button class="filter-btn" type="button" data-filter="数据" role="tab" aria-selected="false">数据</button>
            <button class="filter-btn" type="button" data-filter="全栈" role="tab" aria-selected="false">全栈</button>
          </div>
        </div>
        <div class="template-grid" id="templateGrid"></div>
        <div class="templates-foot reveal">
          <span>想完全从零开始？直接在上方描述你的想法，或进入工作台。</span>
          <a class="text-link" href="#/app/new">打开空白工作台 ${icon("arrowRight")}</a>
        </div>
      </div>
    </section>

    <section class="section inspiration" id="inspiration">
      <div class="container">
        <div class="section-head section-head-split reveal">
          <div>
            <p class="eyebrow">社区灵感</p>
            <h2>没有思路？从一句话开始。</h2>
          </div>
          <p class="section-sub">点击任意卡片，直接用这段提示词生成一个真实可交互的项目。</p>
        </div>
        <div class="insp-grid">
          <button class="insp-card insp-aurora reveal" type="button" data-insp="为 Aurora 露营品牌做一个有质感的品牌官网，包含当季营地、品牌故事和预约入口，主色用森林绿，品牌名用「Aurora 露营」。">
            <div class="insp-art" aria-hidden="true">
              <span class="insp-badge">品牌官网</span>
              <span class="insp-kicker">ESCAPE THE ORDINARY</span>
              <span class="insp-big">AURORA</span>
              <span class="insp-sub">山野之间 · 星空之下</span>
              <div class="aurora-mountains"><i></i><i></i><i></i></div>
              <div class="aurora-stars"><b></b><b></b><b></b><b></b><b></b><b></b></div>
            </div>
            <div class="insp-info">
              <div><strong>Aurora 露营品牌官网</strong><small>一句话提示词 · 森林绿主题</small></div>
              <span class="insp-go">生成同款 ${icon("arrowUpRight")}</span>
            </div>
          </button>

          <button class="insp-card insp-coffee reveal" style="--d:70ms" type="button" data-insp="为「山雾咖啡」做一个精品咖啡品牌官网，温暖克制有质感，包含今日菜单、品牌故事和预约到店。">
            <div class="insp-art" aria-hidden="true">
              <span class="insp-badge">餐饮品牌</span>
              <span class="insp-kicker">SLOW COFFEE · EST. 2026</span>
              <span class="insp-coffee-cn">山雾<br>咖啡</span>
              <span class="insp-coffee-en">A cup of slow mornings.</span>
              <div class="coffee-cup"><i class="steam s1"></i><i class="steam s2"></i><span class="cup-body"></span><span class="cup-handle"></span><span class="cup-saucer"></span></div>
            </div>
            <div class="insp-info">
              <div><strong>山雾咖啡品牌官网</strong><small>一句话提示词 · 精品咖啡棕</small></div>
              <span class="insp-go">生成同款 ${icon("arrowUpRight")}</span>
            </div>
          </button>

          <button class="insp-card insp-pulse reveal" style="--d:140ms" type="button" data-insp="做一个深色系的数据分析仪表盘，包含总营收、活跃用户、转化率、营收趋势图、流量渠道占比和最近订单，品牌名用「Pulse 数据」。">
            <div class="insp-art" aria-hidden="true">
              <span class="insp-badge">数据面板</span>
              <div class="ip-top"><span class="ip-brand"><i></i>Pulse</span><span class="ip-pill">近 30 天</span></div>
              <div class="ip-kpis"><span><small>总营收</small><b>¥428k</b><em>▲ 12.4%</em></span><span><small>活跃用户</small><b>24.8k</b><em>▲ 8.1%</em></span><span><small>转化率</small><b>4.12%</b><em>▲ 0.32%</em></span></div>
              <svg class="ip-chart" viewBox="0 0 360 100" preserveAspectRatio="none">
                <defs><linearGradient id="inspChartFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7cffb2" stop-opacity=".35"/><stop offset="1" stop-color="#7cffb2" stop-opacity="0"/></linearGradient></defs>
                <path d="M0 74 C30 66 42 78 70 62 S112 70 140 52 S182 60 210 42 S252 46 280 30 S324 34 360 14 L360 100 L0 100Z" fill="url(#inspChartFill)"/>
                <path d="M0 74 C30 66 42 78 70 62 S112 70 140 52 S182 60 210 42 S252 46 280 30 S324 34 360 14" fill="none" stroke="#7cffb2" stroke-width="2.4" stroke-linecap="round"/>
                <path d="M0 84 C36 82 50 76 82 80 S130 72 160 72 S200 62 232 66 S284 52 314 56 S340 46 360 46" fill="none" stroke="#8fa8ff" stroke-width="2" stroke-linecap="round" stroke-dasharray="4 4" opacity=".85"/>
              </svg>
            </div>
            <div class="insp-info">
              <div><strong>Pulse 增长数据面板</strong><small>一句话提示词 · 深色仪表盘</small></div>
              <span class="insp-go">生成同款 ${icon("arrowUpRight")}</span>
            </div>
          </button>

          <button class="insp-card insp-flips reveal" style="--d:210ms" type="button" data-insp="做一个记忆翻牌配对小游戏，带计时、步数、三种难度和最佳纪录，游戏名用「Flips 记忆」。">
            <div class="insp-art" aria-hidden="true">
              <span class="insp-badge">小游戏</span>
              <span class="insp-flips-title">FLIPS!</span>
              <div class="flips-grid">
                <span class="fc back">?</span><span class="fc front">🍕</span><span class="fc front">🍕</span><span class="fc back">?</span>
                <span class="fc front">🚀</span><span class="fc back">?</span><span class="fc back">?</span><span class="fc front">🚀</span>
              </div>
              <span class="flips-score">步数 <b>14</b> · 用时 <b>01:12</b></span>
            </div>
            <div class="insp-info">
              <div><strong>Flips 记忆翻牌</strong><small>一句话提示词 · 活力紫小游戏</small></div>
              <span class="insp-go">生成同款 ${icon("arrowUpRight")}</span>
            </div>
          </button>
        </div>
      </div>
    </section>

    <section class="section models-section" id="models">
      <div class="container">
        <div class="models-band reveal">
          <div class="models-copy">
            <p class="eyebrow eyebrow-light">LLM 配置</p>
            <h2>带上你自己的模型，<br>让想象力不设限。</h2>
            <p class="models-desc">演示引擎足够让你立刻上手；当你想要任意结构、任意风格、任意功能时，接入自己的大模型即可。无需改代码，在界面里填好就能用。</p>
            <ul class="models-points">
              <li><span class="mp-icon">${icon("check")}</span><div><strong>兼容 OpenAI 接口</strong><small>DeepSeek、OpenAI、OpenRouter、硅基流动、Ollama、自定义网关均可接入。</small></div></li>
              <li><span class="mp-icon">${icon("shield")}</span><div><strong>密钥只留在后端</strong><small>API Key 保存在服务端配置里，不写入浏览器、不上传到第三方。</small></div></li>
              <li><span class="mp-icon">${icon("zap")}</span><div><strong>一键测试连接</strong><small>保存前先测试，延迟和返回结果一目了然。</small></div></li>
            </ul>
            <button class="btn btn-white btn-lg" type="button" data-action="open-settings">配置 LLM ${icon("arrowRight")}</button>
          </div>
          <div class="models-visual" aria-hidden="true">
            <div class="config-mock">
              <div class="cm-head"><span class="cm-dots"><i></i><i></i><i></i></span><span>LLM 配置</span><span class="cm-live"><i></i>已连接</span></div>
              <div class="cm-label">模型服务商</div>
              <div class="cm-providers"><span class="is-active"><b>DS</b>DeepSeek</span><span><b>OA</b>OpenAI</span><span><b>OR</b>OpenRouter</span><span><b>OL</b>Ollama</span></div>
              <div class="cm-field"><small>Base URL</small><div>https://api.deepseek.com/v1</div></div>
              <div class="cm-field"><small>API Key</small><div>••••••••••••••••••••  <span>${icon("eye")}</span></div></div>
              <div class="cm-row">
                <div class="cm-field"><small>模型</small><div>deepseek-chat</div></div>
                <div class="cm-field cm-field-sm"><small>Temperature</small><div>0.60</div></div>
              </div>
              <div class="cm-success">${icon("circleCheck")} 连接成功 · 412 ms</div>
            </div>
            <span class="cm-float cm-float-a">${icon("key")} 已保存到后端</span>
            <span class="cm-float cm-float-b"><span class="cm-float-logo">${BRAND_MARK_SVG}</span>任意兼容模型</span>
          </div>
        </div>
      </div>
    </section>

    <section class="section faq-section" id="faq">
      <div class="container faq-grid">
        <div class="faq-intro reveal">
          <p class="eyebrow">常见问题</p>
          <h2>你可能还想知道。</h2>
          <p class="section-sub">关于 Atoms Demo 的能力、配置与数据安全，这里有一些直截了当的回答。</p>
          <button class="btn btn-dark" type="button" data-action="open-settings">${icon("settings")} 配置我的 LLM</button>
        </div>
        <div class="faq-list reveal">
          ${FAQ_ITEMS.map(
            (item, index) => `
            <details${index === 0 ? " open" : ""}>
              <summary>${escapeHtml(item.q)}<span class="faq-plus" aria-hidden="true"></span></summary>
              <p>${escapeHtml(item.a)}</p>
            </details>`
          ).join("")}
        </div>
      </div>
    </section>

    <section class="section cta-section">
      <div class="container">
        <div class="cta-band reveal">
          <div class="cta-orbit" aria-hidden="true"><i></i><i></i><i></i></div>
          <p class="eyebrow eyebrow-light">现在就开始</p>
          <h2>把那个想法，<br>做出来。</h2>
          <p class="cta-desc">不需要等待灵感完美，也不需要先学前端。打开工作台，写下第一句话就够了。</p>
          <div class="cta-actions">
            <a class="btn btn-white btn-lg" href="#/app/new">开始创作 ${icon("arrowRight")}</a>
            <a class="btn btn-outline-light btn-lg" href="#/" data-scroll="templates">先逛逛模板</a>
          </div>
          <span class="cta-note">${isCloud ? "云端版 · 按账号隔离数据 · 真实 LLM / 演示引擎 · 项目级 Atoms Cloud 运行时 · Vercel 部署与外部 Turso 同步" : "免费体验 · 无需注册 · 无需 API Key 即可生成"}</span>
        </div>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-top">
        <div class="footer-brand">
          <a class="logo" href="#/" data-scroll="top" aria-label="Atoms Demo 首页">
            ${brandMark()}
            <span class="logo-text">Atoms<span class="logo-tag">Demo</span></span>
          </a>
          <p>把想法变成可运行的产品。<br>一个对话式 AI 应用构建器功能演示。</p>
        </div>
        <div class="footer-col">
          <h4>产品</h4>
          <a href="#/" data-scroll="features">核心能力</a>
          <a href="#/" data-scroll="templates">模板中心</a>
          <a href="#/app/new">打开工作台</a>
          <button type="button" data-action="open-settings">LLM 配置</button>
        </div>
        <div class="footer-col">
          <h4>资源</h4>
          <a href="https://atoms.dev/zh" target="_blank" rel="noopener noreferrer">Atoms 官网 ${icon("external")}</a>
          <a href="https://github.com/FoundationAgents/MetaGPT" target="_blank" rel="noopener noreferrer">MetaGPT GitHub ${icon("external")}</a>
          <a href="#/" data-scroll="faq">常见问题</a>
        </div>
        <div class="footer-col footer-note">
          <h4>说明</h4>
          <p>Atoms Demo 是受 Atoms 启发的非官方功能演示，与 atoms.dev 无隶属关系。${isCloud ? "云端版的项目与配置保存在服务端 Turso 数据库，按注册账号隔离。" : "所有项目与配置都保存在你的本机。"}</p>
        </div>
      </div>
      <div class="footer-bottom">
        <span>© 2026 Atoms Demo · 用想法构建。</span>
        <span>${isCloud ? "CloudBase 云函数 · Node.js 24 · Turso 持久化 · 无第三方 npm 依赖" : "Python 标准库驱动 · 无外部依赖 · 数据保存在本机"}</span>
      </div>
    </div>
  </footer>`;
}

function templateCard(template, index) {
  const accent = escapeHtml(template.accent || "#4267FF");
  return `
  <article class="template-card reveal" data-category="${escapeHtml(template.category)}" data-slug="${escapeHtml(template.slug)}" style="--accent:${accent};--d:${Math.min(index, 5) * 60}ms">
    <div class="template-thumb">
      <iframe class="thumb-frame" src="${escapeHtml(withBase(template.preview_url))}" title="${escapeHtml(template.name)} 实时预览" loading="lazy" tabindex="-1" aria-hidden="true"></iframe>
      <span class="thumb-shade" aria-hidden="true"></span>
      <span class="template-cat">${escapeHtml(template.category)}</span>
      <span class="template-accent" aria-hidden="true"></span>
      <button class="btn btn-white btn-sm template-use" type="button" data-use-template="${escapeHtml(template.slug)}">使用此模板 ${icon("arrowUpRight")}</button>
    </div>
    <div class="template-body">
      <div class="template-title-row">
        <h3>${escapeHtml(template.name)}</h3>
        <span class="template-arrow" aria-hidden="true">${icon("arrowUpRight")}</span>
      </div>
      <p>${escapeHtml(template.tagline)}</p>
      <div class="template-tags">${(template.tags || []).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>
    </div>
  </article>`;
}

export function renderLanding(root, ctx, options = {}) {
  const templates = ctx.state.templates || [];
  document.title = "Atoms Demo — 把想法变成可运行的产品";
  root.innerHTML = heroHtml(ctx.state);

  const grid = root.querySelector("#templateGrid");
  if (grid) grid.innerHTML = templates.map(templateCard).join("");
  ctx.refreshEngineUI();

  /* ------------------------------ state ------------------------------ */
  let loadingTemplate = false;
  let currentFilter = "全部";
  const timers = new Set();
  const delayed = (fn, ms) => {
    const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
    return id;
  };

  /* --------------------------- reveal on scroll --------------------------- */
  const revealItems = Array.from(root.querySelectorAll(".reveal"));
  let revealObserver = null;
  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if ("IntersectionObserver" in window && !reduceMotion) {
    revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.06, rootMargin: "0px 0px -36px 0px" }
    );
    revealItems.forEach((el) => revealObserver.observe(el));
  } else {
    revealItems.forEach((el) => el.classList.add("is-visible"));
  }

  /* ------------------------------- nav ------------------------------- */
  const siteNav = root.querySelector("#siteNav");
  const burger = root.querySelector("#navBurger");
  const navLinks = root.querySelector("#landingNav");

  function closeNav() {
    if (!siteNav) return;
    siteNav.classList.remove("is-open");
    if (burger) {
      burger.setAttribute("aria-expanded", "false");
      burger.setAttribute("aria-label", "打开导航菜单");
      burger.innerHTML = icon("menu");
    }
  }

  if (burger) {
    burger.addEventListener("click", () => {
      const open = siteNav.classList.toggle("is-open");
      burger.setAttribute("aria-expanded", open ? "true" : "false");
      burger.setAttribute("aria-label", open ? "关闭导航菜单" : "打开导航菜单");
      burger.innerHTML = icon(open ? "close" : "menu");
    });
  }

  function onDocClick(event) {
    if (siteNav && siteNav.classList.contains("is-open") && !siteNav.contains(event.target)) closeNav();
  }
  function onDocKeydown(event) {
    if (event.key === "Escape") {
      closeNav();
      if (settingsWasOpen()) return;
    }
  }
  function settingsWasOpen() {
    return !!document.querySelector("#modal-root .modal-overlay");
  }
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onDocKeydown);

  function onScroll() {
    if (siteNav) siteNav.classList.toggle("is-scrolled", window.scrollY > 14);
  }
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  function scrollToTarget(id) {
    if (!id) return;
    closeNav();
    if (id === "top" || id === "main-content") {
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
      return;
    }
    const target = document.getElementById(id);
    if (!target) return;
    const offset = window.innerWidth < 900 ? 82 : 92;
    const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - offset);
    window.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
  }

  root.addEventListener("click", (event) => {
    const scrollEl = event.target.closest("[data-scroll]");
    if (scrollEl) {
      event.preventDefault();
      scrollToTarget(scrollEl.getAttribute("data-scroll"));
      return;
    }
    const settingsEl = event.target.closest('[data-action="open-settings"]');
    if (settingsEl) {
      event.preventDefault();
      closeNav();
      ctx.openSettings();
      return;
    }
    const logoutEl = event.target.closest('[data-action="logout"]');
    if (logoutEl) {
      event.preventDefault();
      closeNav();
      logoutAndReload();
    }
  });

  /* --------------------------- hero composer --------------------------- */
  const heroPrompt = root.querySelector("#heroPrompt");
  const heroSend = root.querySelector("#heroSend");
  const heroComposer = root.querySelector("#heroComposer");
  if (heroPrompt) heroPrompt.maxLength = promptCharLimit(ctx.state.settings);

  function launchPrompt(prompt) {
    const clean = String(prompt || "").trim();
    if (!clean) return;
    sessionStorage.setItem("atoms_draft", JSON.stringify({ prompt: clean, auto: true }));
    ctx.navigate("#/app/new");
  }

  function submitHero() {
    const prompt = heroPrompt ? heroPrompt.value.trim() : "";
    if (!prompt) {
      if (heroComposer) {
        heroComposer.classList.remove("is-shaking");
        void heroComposer.offsetWidth;
        heroComposer.classList.add("is-shaking");
        delayed(() => heroComposer.classList.remove("is-shaking"), 500);
      }
      if (heroPrompt) heroPrompt.focus();
      toast("先描述一下你想构建的产品吧");
      return;
    }
    const limit = promptCharLimit(ctx.state.settings);
    if (prompt.length > limit) {
      toast(`需求描述太长了，请精简到 ${limit.toLocaleString()} 字以内（可在 LLM 配置中调大「最大输入 Tokens」）`, "error");
      if (heroPrompt) heroPrompt.focus();
      return;
    }
    if (heroSend) heroSend.disabled = true;
    launchPrompt(prompt);
  }

  if (heroSend) heroSend.addEventListener("click", submitHero);
  if (heroPrompt) {
    heroPrompt.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        submitHero();
      }
    });
  }
  root.querySelectorAll(".quick-prompt").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (!heroPrompt) return;
      heroPrompt.value = chip.getAttribute("data-fill") || "";
      heroPrompt.focus();
      heroPrompt.setSelectionRange(heroPrompt.value.length, heroPrompt.value.length);
    });
  });

  /* --------------------------- stage & thumbnails --------------------------- */
  const stageFrame = root.querySelector("#stageFrame");
  const stageIframe = root.querySelector("#stageIframe");
  function fitStage() {
    if (!stageFrame || !stageIframe) return;
    const width = stageFrame.clientWidth;
    if (!width) return;
    stageIframe.style.transform = `scale(${width / 1440})`;
  }
  function fitThumbs() {
    root.querySelectorAll(".template-thumb").forEach((thumb) => {
      const card = thumb.closest(".template-card");
      if (card && card.hidden) return;
      const frame = thumb.querySelector(".thumb-frame");
      const width = thumb.clientWidth;
      if (frame && width) frame.style.transform = `scale(${width / 1440})`;
    });
  }
  fitStage();
  requestAnimationFrame(() => { fitStage(); fitThumbs(); });

  let resizeObserver = null;
  if ("ResizeObserver" in window) {
    resizeObserver = new ResizeObserver(() => { fitStage(); fitThumbs(); });
    if (stageFrame) resizeObserver.observe(stageFrame);
    root.querySelectorAll(".template-thumb").forEach((thumb) => resizeObserver.observe(thumb));
    if (grid) resizeObserver.observe(grid);
  }
  const onResize = debounce(() => { fitStage(); fitThumbs(); }, 100);
  window.addEventListener("resize", onResize);

  /* ------------------------------ templates ------------------------------ */
  function applyFilter(filter) {
    currentFilter = filter;
    root.querySelectorAll(".filter-btn").forEach((btn) => {
      const active = btn.getAttribute("data-filter") === filter;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    let visible = 0;
    root.querySelectorAll(".template-card").forEach((card) => {
      const show = filter === "全部" || card.getAttribute("data-category") === filter;
      card.hidden = !show;
      if (show) {
        visible += 1;
        card.classList.add("is-visible");
      }
    });
    if (grid) {
      grid.classList.remove("count-1", "count-2", "count-3");
      if (visible === 1) grid.classList.add("count-1");
      else if (visible === 2) grid.classList.add("count-2");
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => fitThumbs());
    });
  }

  root.querySelectorAll(".filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const filter = btn.getAttribute("data-filter");
      if (filter && filter !== currentFilter) applyFilter(filter);
    });
  });

  const landingError = root.querySelector("#landingError");
  function hideLandingError() {
    if (!landingError) return;
    landingError.hidden = true;
    landingError.innerHTML = "";
  }
  function showLandingError(error, fallback) {
    if (!landingError) return;
    const message = error && error.message ? String(error.message) : fallback || "操作失败，请稍后重试";
    const code = error && error.code ? String(error.code) : "";
    const requestId = error && error.requestId ? String(error.requestId) : "";
    const status = error && error.status ? Number(error.status) : 0;
    const bits = [];
    if (code) bits.push(`错误码：${code}`);
    if (status) bits.push(`HTTP ${status}`);
    if (requestId) bits.push(`请求 ID：${requestId}`);
    landingError.innerHTML = `
      <span class="landing-error-icon">${icon("alertCircle")}</span>
      <div class="landing-error-body">
        <strong>操作没有完成</strong>
        <p>${escapeHtml(message)}</p>
        ${bits.length ? `<small>${escapeHtml(bits.join(" · "))}</small>` : ""}
      </div>
      <button type="button" class="landing-error-close" data-dismiss-landing-error aria-label="关闭错误提示">${icon("close")}</button>`;
    landingError.hidden = false;
  }
  if (landingError) {
    landingError.addEventListener("click", (event) => {
      if (event.target.closest("[data-dismiss-landing-error]")) hideLandingError();
    });
  }

  async function useTemplate(slug, card) {
    if (loadingTemplate || !slug) return;
    loadingTemplate = true;
    hideLandingError();
    const button = card ? card.querySelector("[data-use-template]") : null;
    const original = button ? button.innerHTML : "";
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="spinner"></span><span>正在载入模板…</span>';
    }
    if (card) card.classList.add("is-loading");
    try {
      const res = await api.createProject(slug);
      ctx.navigate(`#/app/${res.project.id}`);
    } catch (error) {
      loadingTemplate = false;
      if (card) card.classList.remove("is-loading");
      if (button) {
        button.disabled = false;
        button.innerHTML = original;
      }
      showLandingError(error, "模板载入失败，请稍后重试");
      toast(error && error.message ? error.message : "模板载入失败，请稍后重试", "error");
    }
  }

  if (grid) {
    grid.addEventListener("click", (event) => {
      const card = event.target.closest(".template-card");
      if (!card) return;
      if (event.target.closest("a")) return;
      useTemplate(card.getAttribute("data-slug"), card);
    });
  }

  /* ----------------------------- inspiration ----------------------------- */
  root.querySelectorAll(".insp-card").forEach((card) => {
    card.addEventListener("click", () => {
      const prompt = card.getAttribute("data-insp");
      if (prompt) launchPrompt(prompt);
    });
  });

  /* -------------------------------- FAQ -------------------------------- */
  const faqDetails = Array.from(root.querySelectorAll(".faq-list details"));
  faqDetails.forEach((item) => {
    item.addEventListener("toggle", () => {
      if (item.open) faqDetails.forEach((other) => { if (other !== item) other.open = false; });
    });
  });

  /* ----------------------------- scroll target ----------------------------- */
  if (options.scrollToTemplates) {
    delayed(() => {
      const target = document.getElementById("templates");
      if (target) {
        window.scrollTo({ top: Math.max(0, target.getBoundingClientRect().top + window.scrollY - 86), behavior: "auto" });
        root.querySelectorAll("#templates .reveal").forEach((el) => el.classList.add("is-visible"));
        fitThumbs();
      }
    }, 80);
  } else {
    window.scrollTo(0, 0);
  }

  /* ------------------------------- cleanup ------------------------------- */
  return function cleanupLanding() {
    timers.forEach((id) => window.clearTimeout(id));
    timers.clear();
    if (revealObserver) revealObserver.disconnect();
    if (resizeObserver) resizeObserver.disconnect();
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
    document.removeEventListener("click", onDocClick);
    document.removeEventListener("keydown", onDocKeydown);
  };
}
