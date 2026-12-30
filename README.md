# Atoms Demo — 多智能体 AI 应用构建器（可运行 Demo）

受 [atoms.dev](https://atoms.dev/zh) 启发的**非官方功能演示项目**：不只套一层 LLM 聊天壳，而是按官方 Atoms 的产品逻辑，把「一句话想法 → 8 位 AI 专家协作规划 → 生成真实代码 → 验证与自动修复 → Atoms Cloud 全栈后端 → SEO 与增长方案 → 安全扫描与发布上线」整条链路都做成**本地可运行、可观察、可控**的功能。

项目只依赖 **Python 3.10+ 标准库**，不需要 `npm install`、不需要构建、不需要外部数据库。没有 API Key 也能用内置「演示引擎」离线跑完整个多智能体流水线；接入任意 OpenAI 兼容 LLM 后，规划、编码、QA 审查与自动修复都会真实调用你的模型。个人项目可选接入 **Vercel 部署**与 **Turso 数据库**（在发布面板中填写凭证即可真实调用官方 API；未配置时保持本地模式并给出诚实提示）。

![落地页](docs/screenshots/landing.png)

## 快速开始

环境要求：Python 3.10 及以上（本项目在 Windows + Python 3.11.9 下开发与测试）。

```powershell
cd D:\project\metaGpt\atoms-demo

# Windows 可直接双击 start.bat，或：
py -3 server.py

# 如果 python 已在 PATH 中：
python server.py

# 自定义端口 / 数据目录 / 监听地址：
py -3 server.py --port 8788 --data-dir .\data
py -3 server.py --host 0.0.0.0 --port 8787
```

启动后打开：**http://localhost:8787**

> 默认只监听 `127.0.0.1`（仅本机访问）。本项目没有面向公网的账号与权限体系，不适合直接暴露到公网。

## 与官方 Atoms 的对应关系

| 官方 Atoms 能力 | 本项目中的实现（本地可运行） |
| --- | --- |
| Mike 带队的 AI Agent 团队 | 8 位专家：Mike（团队负责人）、Iris（深度研究员）、Emma（产品经理）、Bob（架构师）、Alex（工程师）、David（数据分析 / QA）、Sarah（SEO 专家）、Adrian（广告增长专家）；每次运行在对话中实时展示 Agent 时间线 |
| 共享上下文与团队工件 | `task_brief` / `research` / `prd` / `architecture` / `qa` / `seo` / `growth` / `last_run` 保存在项目 `meta.json`，在工作台「团队」页完整可视化 |
| 先规划、后批准、再构建 | 「仅规划」模式只产出任务简报、研究假设、PRD 与架构并保存为待确认；点击「批准计划并开始构建」（或在计划后继续发送构建消息）才会写代码，并复用已批准计划 |
| 追问队列与停止生成 | 生成过程中继续发送会自动进入「后续队列」，支持上移 / 下移 / 编辑 / 移除，当前任务完成或停止后自动依次执行；「停止」会取消当前运行，已完成的团队计划会保留为待确认，草稿项目不会残留 |
| 确定性验证 + AI 审查 + 自动修复 | 确定性检查（资源 / 锚点 / 响应式 / JS 结构 / 验收映射）+ LLM QA 审查；阻塞问题会自动触发 Alex 修复轮次（最多 2 轮）并复审 |
| Atoms Cloud 全栈后端 | 本地 SQLite（`cloud.sqlite3`）或 Turso（libSQL over HTTP）实现：邮箱注册 / 登录 / 会话令牌、声明式数据集合、字段校验、记录级归属与管理员权限、事件统计；运行时自动注入 `window.Atoms` SDK |
| Turso 数据库 | 每个项目可连接自己的 Turso 数据库：真实 `SELECT 1` 连通测试、建表、本地数据一键同步、本地 / Turso 模式切换；Vercel 云函数通过环境变量连接同一数据库 |
| Vercel 部署 | 发布面板内调用 Vercel REST API 创建 / 复用项目、写入 Turso 环境变量并上传已发布快照；云项目附带零依赖 Python Serverless 函数 `api/atoms.py`；未配置 Token 时只生成可手动部署的本地包 |
| 发布、更新与安全扫描 | 发布生成独立 `published/` 线上快照与 `/p/<slug>/` 本地线上地址；支持更新线上站点、暂停 / 恢复 / 取消发布；安全扫描发现高风险问题时默认阻止发布，可交给团队修复或确认风险后强制发布 |
| SEO 与增长 | Sarah 注入 Open Graph / Twitter Card / JSON-LD / canonical，并生成 `robots.txt`、`sitemap.xml`；Adrian 生成定位、渠道、3 条广告文案、UTM 链接、转化事件与发布检查清单 |
| 自带模型（BYO LLM） | 接入任意 OpenAI 兼容 `/chat/completions` 接口；真实 LLM 模式下按「规划 → 编码 → QA → 修复」多次调用 |

## 功能一览

### 1. 8 位 AI 专家与团队工件

每次任务按顺序协作，每个专家读取前序产出：

| 专家 | 角色 | 产出 |
| --- | --- | --- |
| **Mike** | 团队负责人 | 任务简报（目标、约束、质量门槛、所需专家）、最终汇总与交付说明 |
| **Iris** | 深度研究员 | 研究假设：目标人群、替代方案与不足、机会点、SEO 关键词（明确标注未实时联网） |
| **Emma** | 产品经理 | PRD：问题、目标、用户、范围 / 不做清单、带验收标准的用户故事、指标与风险 |
| **Bob** | 架构师 | 技术栈、页面与模块、数据模型、API 边界、架构决策与权衡；启用云时设计 Atoms Cloud 认证与集合 Schema |
| **Alex** | 工程师 | 编写 / 修改完整可运行代码（原生 HTML/CSS/JS + 可选 `window.Atoms` 接入），并执行 QA 修复轮次 |
| **David** | 数据分析 / QA | 确定性验证、PRD 验收映射、LLM AI 代码审查（得分 + 问题清单） |
| **Sarah** | SEO 专家 | 注入 SEO 元数据、结构化数据，生成 `robots.txt` 与 `sitemap.xml` |
| **Adrian** | 广告增长专家 | 定位、ICP、渠道组合、广告文案备选、UTM 链接、转化事件、发布检查清单 |

![团队工件](docs/screenshots/team.png)

### 2. 对话式工作台

![工作台](docs/screenshots/workspace.png)

- **三种团队模式**（输入框上方切换）：
  - **构建**：规划 → 实现 → 验证 → SEO → 增长，交付可运行项目。
  - **仅规划**：只做 Mike / Iris / Emma / Bob 的规划阶段并自动保存，等你在对话卡片或「团队」页点击「批准计划并开始构建」。空项目没有可回答的内容，因此「问答」在首次构建或规划前不可用。
  - **问答**：Mike 结合团队工件、代码与云配置回答问题，不修改文件、不产生新版本。
- **实时 Agent 时间线**：生成时在对话中实时显示每位专家的状态（进行中 / 完成）、摘要与正在使用的工具 / 上下文；真实 LLM 模式同时显示流式已接收字符数。
- **后续队列**：生成中继续按 `Enter` 或点击发送会把需求加入队列（可带各自的模式：构建 / 仅规划 / 问答）。队列显示在输入框上方，可上移 / 下移 / 编辑 / 移除；当前任务 `done` 或 `cancelled` 后自动执行下一条，失败时保留队列并可点击「立即执行」。队列按项目持久化在浏览器 `localStorage`。
- **停止生成**：生成中显示「停止」按钮，调用后端取消接口；后端在安全点中断并取消进行中的 LLM 流。若规划已完成但代码尚未写完，团队计划会保留为「计划待确认」（版本仍为 0）；若新项目在规划完成前被停止，则不留下空项目，并把提示词放回输入框。
- **助手消息增强**：展示参与的专家头像芯片、QA 验证芯片（可通过 / 待处理、得分、检查项、修复轮次）、版本卡片（点击打开历史版本）、计划卡片（批准并构建）与文件芯片。
- **实时预览 / 代码 / 团队三栏**：
  - 预览：桌面 / 平板 / 手机设备视图、手动刷新、新标签页打开、复制本机预览链接；预览页会注入 `window.__ATOMS_PROJECT__` 与 SDK（磁盘源码保持干净）。
  - 代码：文件列表 + 语法高亮 + 行号，支持复制、下载单个文件。
  - **团队**：团队状态横幅（计划待确认 / 验证通过 / 待处理）、参与专家、任务简报、研究假设、PRD（用户故事 + 验收标准）、架构（数据模型、API、决策）、Atoms Cloud 集合、QA 报告（确定性检查 + 验收映射 + 问题）、SEO、增长方案与发布计划；计划待确认时直接在这里批准。
- **项目管理**：最近项目（展示草稿 / 计划 / LIVE 状态）、重命名、删除（带确认）、导出 ZIP（纯前端项目解压后可直接双击 `index.html` 运行）、历史版本恢复（每个版本保存代码快照；恢复只替换代码，不回滚团队工件、工作流与本地云数据库）。
- **响应式**：桌面端为「侧边栏 + 对话 + 预览 / 代码 / 团队」；窄屏自动切换为「对话 / 预览 / 代码 / 团队」四个标签页，侧边栏变为抽屉。
- 快捷键：`Enter` 发送（生成中为加入队列），`Shift + Enter` 换行；`Esc` 关闭弹窗 / 抽屉。

### 3. 计划模式与批准流程

![计划待确认](docs/screenshots/planned.png)

- 在 `plan` 模式下，团队完成 `task_brief / research / prd / architecture`（以及云端 Schema，如需要）后返回版本 0 的项目（草稿），不会写任何代码，也不能发布。
- 界面会自动切到「团队」页并显示「批准计划并开始构建」；对话中的计划卡片、输入框上方的快捷条也提供批准入口。
- 批准会以 `mode=build, approve_plan=true` 发起；后端跳过规划阶段、直接复用已保存的计划，并开始编码、验证、SEO、增长。
- 在计划完成后继续发送普通的构建模式消息也会复用计划；取消后保留的计划同样可以稍后批准。

### 4. 后续队列与停止

![后续队列](docs/screenshots/queue.png)

- 队列项保存提示词与运行模式（构建 / 仅规划 / 问答），在生成中即时可编辑、调整顺序与删除。
- 当前任务完成、被停止或部分保留计划后，队列会按顺序自动执行；某条失败时不会吞掉队列，可修复后点击「立即执行」。
- 停止当前任务不会删除项目；若用户离开页面，后端会继续完成并保存本次运行。

### 5. Atoms Cloud 本地后端（官方云能力的本地替代）

- **声明式 Schema**：规划阶段由 Bob 设计 `cloud: { auth, collections: [{ name, label, auth_required, owner_field, public_read, public_write, fields: [{ name, label, type, required, options, ... }] }] }`，保存在项目 `meta.json` 的 `cloud` 字段，并通过 `/runtime/<pid>/api/health` 提供给运行时与 SDK；安全扫描也基于这份 Schema 检查匿名写入、未启用认证等风险。
- **真实 SQLite 后端**：每个项目独立的 `data/projects/<id>/cloud.sqlite3`，包含 `users`、`sessions`、`records`、`events`、`objects`、`api_keys`、`orders`、`subscriptions` 表；密码使用 PBKDF2 哈希 + 随机盐，会话与 API Key 使用 Bearer 令牌（数据库只存 SHA-256 哈希）。
- **接口能力**：
  - `POST /runtime/<pid>/api/auth/register|login|logout`、`GET /auth/me`（第一个注册用户为 `owner`，之后为 `member`）。
  - `GET/POST /runtime/<pid>/api/collections/<name>`、`PATCH/DELETE /collections/<name>/<id>`：字段类型 / 必填 / 枚举 / 邮箱 / 长度等校验，拒绝未知字段；列表支持 `filter.<field>=<value>` 与 `limit`（1–500）查询参数。
  - 权限：`auth_required` 集合必须登录；带 `owner_field` 的集合中 `member` 只能读写自己的记录，`owner` 可查看与管理全部记录；`public_read` / `public_write` 可按集合开放匿名读写。
  - `POST /runtime/<pid>/api/events`、`GET /runtime/<pid>/api/events`：记录与汇总转化事件（`Atoms.track`）。
  - **对象存储**（对应官方对象存储）：`GET/POST /runtime/<pid>/api/storage`（列表 / base64 上传，单文件 ≤ 2 MB、总量 ≤ 30 MB）、`GET/DELETE /storage/<key>`（公开读取 URL / 删除）；文件落在项目目录 `storage/`，按用户隔离、`owner` 可见全部。
  - **API Key 管理**（对应官方 API Key Management）：`GET/POST /runtime/<pid>/api/auth/api-keys`、`DELETE /auth/api-keys/<id>`；密钥仅创建时返回一次，可通过 `Authorization: Bearer <key>` 以创建者身份调用集合 / 存储 / 支付接口，支持 `scopes: ["read","write"]` 读写权限校验，可撤销。
  - **支付占位**（对应官方 Stripe）：`GET/POST /runtime/<pid>/api/payments/orders`、`GET /orders/<id>`、`GET/POST /subscriptions`、`POST /subscriptions/<id>/cancel`；本地模拟扣款与订阅状态，订单支持 `idempotency_key` 幂等，明确返回「未发生真实扣款」。
- **SDK**：`/runtime/sdk.js` 注入预览页与线上快照，暴露 `window.Atoms.auth.{register, login, logout, me}`、`window.Atoms.db.{list, create, update, remove}`、`window.Atoms.apiKeys.{list, create, remove}`、`window.Atoms.storage.{upload, list, remove, url}`、`window.Atoms.payments.{orders, subscriptions}`、`window.Atoms.track`；令牌保存在 `localStorage["atoms_cloud_token_<pid>"]`。
- **全栈模板 `atlas-crm`**：登录 / 注册 + CRM 工作台 + 销售漏斗 + 线索 CRUD 全部通过 `window.Atoms` 真实读写本地云数据库；没有云环境时（直接打开静态源码）有本地演示回退。
- **预览与线上共享同一份本地数据库**，恢复历史版本不会回滚数据。

> 说明：这是对官方 Atoms Cloud 的**本地功能演示替代**，不是真正的云端多租户服务；数据库只保存在本机项目目录内。

### 6. 发布上线、安全扫描与 SEO

![发布面板](docs/screenshots/publish.png)

- 顶栏「发布」按钮打开发布面板：自动建议 `app-<项目ID前8位>` 形式的 slug，输入时实时校验格式与占用情况（`^[a-z0-9][a-z0-9-]{5,29}$`，不允许 `--`），并运行安全扫描。
- **独立线上快照**：发布把当前版本复制到 `data/projects/<id>/published/`，通过 `/p/<slug>/` 提供访问（HTML 同样注入运行时 SDK 与项目配置）；之后的预览修改不会自动上线。顶栏按钮会变为「已上线」或「更新发布」，在面板中点击「更新线上站点」同步最新版本。不同项目之间 slug 唯一，一个项目同一时间只占用一个 slug。
- **生命周期**：已上线可「暂停应用」（关闭访问，返回 HTTP 410，快照保留）→「恢复上线」；「取消发布」后 `/p/<slug>/` 返回 410，项目与快照保留，slug 仍归本项目保留；未知 slug 返回 404。在发布面板点击「更新线上站点」或「更新并重新上线」会把最新版本快照同步并把状态置为 `live`。
- **发布历史与回滚（预览 / 生产环境分离）**：`site/` 是预览环境，`published/` 是生产环境；每次「更新」前会把上一个线上快照归档到 `published_versions/`（最多保留 10 个）。发布面板展示历史版本，可一键「回滚线上」到任意历史快照（`GET /api/projects/<id>/publish/history`、`POST /api/projects/<id>/publish/rollback`），回滚后 `live_version` 与线上内容同步切回，当前预览不受影响。
- **安全扫描**（高风险默认阻止发布，需先修复或勾选「我了解风险，仍然发布」强制发布）：
  - 高风险：硬编码敏感凭据、`eval()` / `new Function()` / `document.write()` 等不安全动态执行、通过 HTTP 加载脚本或提交表单的混合内容。
  - 中风险：`target="_blank"` 缺少 `noopener`、缺少 viewport、云集合允许匿名写入或未启用登录保护。
  - 提示：缺少页面描述、未配置 Content-Security-Policy、常规扫描摘要（可通过的检查结果）。
  - 发布面板在发现高风险问题时提供「交给团队修复」按钮：自动把问题列表整理成构建提示词发给 AI 团队，修复并验证后即可重新发布。

![安全扫描阻止发布](docs/screenshots/security.png)

- **SEO 资产**：每次成功构建/修改后，Sarah 在 `index.html` 注入 Open Graph、Twitter Card、canonical、JSON-LD 结构化数据（位于 `atoms-seo:start`/`end` 标记之间，可重复更新），并生成 `robots.txt` 与 `sitemap.xml`；`README.md` 记录团队工件与验证摘要。

### 7. 模板中心与落地页

![模板中心](docs/screenshots/templates.png)

- 一句话需求输入框 + 快捷示例（咖啡官网 / 任务看板 / 全栈 CRM / 番茄钟），提交后直接进入工作台并开始生成。
- **实时模板中心**：7 套内置模板缩略图是真实运行中的页面（iframe 缩放），支持 全部 / 落地页 / 效率工具 / 小游戏 / 数据 / **全栈** 分类筛选，点击即克隆到工作台。
- **社区灵感**：4 张纯 CSS 绘制的灵感卡片（Aurora 露营、山雾咖啡、Pulse 数据面板、Flips 记忆翻牌），点击直接用对应提示词生成同款项目。
- 能力介绍、支持的模型服务商、LLM 配置引导、更新后的 FAQ（团队、队列、Atoms Cloud、发布与本地替代说明）、响应式导航与移动端布局。

### 8. LLM 配置

![LLM 配置](docs/screenshots/settings.png)

- **两种模式**：
  - **演示引擎（默认）**：不需要 API Key，也不需要联网。内置 7 套真实可交互模板（含全栈 CRM），离线也会跑完整的多智能体流水线（团队工件、验证报告、SEO 文件、增长方案、演示归因的云 Schema），并支持离线修改**品牌名**与**主题色**。
  - **真实 LLM**：接入任意兼容 OpenAI `/chat/completions` 的接口；多阶段调用你的模型完成规划、编码、QA 审查与自动修复。
- **内置服务商预设**：OpenAI、DeepSeek、OpenRouter、硅基流动、Moonshot、智谱 GLM、Ollama（本地模型，无需 Key）、自定义 Base URL。
- **测试连接**：保存前可测试当前表单值，显示延迟、引擎名称与模型回复；密钥错误、地址无法连接、模型不存在等都会给出中文错误提示。
- **参数**：
  - Temperature（0–2）、最大输出 Tokens（512–1,000,000，默认 8192，支持按模型能力自定义；实际发送超过服务商上限时会按 400 提示自动降档重试）。
  - **最大输入 Tokens**（4096–1,000,000，默认 128000）：上下文窗口预算，用于支持长文本输入与长上下文模型。它不直接发给 API，而是决定：① 单次需求 / 修改指令的最大字数（约为该值的 50%，即 8,000–160,000 字）；② 规划、编码、QA、问答阶段读取团队工件、现有代码与历史消息的字符预算（例如默认 128000 时约可读取 19.2 万字符项目代码，4K 模型则自动收紧到 2.4 万字符）。模型真实上下文上限仍以服务商为准，超限时会给出「调大最大输入 Tokens / 精简项目」的可操作提示。
- **安全**：
  - API Key 仅保存在本机 `data/settings.json`，接口只返回掩码（`has_key` / `key_hint`），不会把明文 Key 返回给浏览器。
  - 留空 Key 时，仅当服务商与 Base URL 都没有变化才会沿用已保存的 Key，避免把 Key 误发给新地址。
  - 支持「清除已保存的密钥」；日志与错误信息中不会回显完整密钥。
  - 也可在首次启动前通过环境变量 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL` 预置真实 LLM 配置。

#### 配置示例

| 场景 | 服务商 | Base URL | 模型示例 |
| --- | --- | --- | --- |
| DeepSeek | DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| OpenRouter | OpenRouter | `https://openrouter.ai/api/v1` | `deepseek/deepseek-chat` |
| 本地 Ollama | Ollama | `http://localhost:11434/v1` | `qwen2.5-coder:7b`（需先 `ollama pull`） |
| 自建 / 中转 | 自定义 | 你的 `.../v1` 地址 | 对应模型 ID |

推荐使用指令遵循能力较强的代码模型（如 `deepseek-chat`、`gpt-4o-mini` 等）。

### 9. Vercel 部署与 Turso 数据库（真实集成）

![部署与数据库（本地 Mock 测试环境）](docs/screenshots/deploy.png)

发布面板的「部署与数据库」区域包含两张卡片，凭证只保存在本机，接口响应只返回掩码与连接状态（示意截图使用本地 Mock Vercel / Turso 服务）。

**Vercel 部署**

- **配置连接**：在发布面板点击 Vercel 卡片的「配置连接」，填入 Vercel Access Token（可选 Team slug 或 `team_…` ID）。「测试连接」真实请求 `GET /v2/user`；Token 无效会原样展示 Vercel 的错误，不会假装成功。
- **部署内容**：只上传**已发布快照** `published/`（未发布的本地修改不会上线），并附加 `atoms-sdk.js`、`vercel.json`、`atoms_config.json`、`DEPLOY.md`。启用 Atoms Cloud 的项目还会附带零依赖的 Python Serverless 函数 `api/atoms.py`、`_atoms/*.py` 与 `requirements.txt`。
- **真实部署流程**：`POST /v11/projects` 创建项目（已存在则 `GET /v9/projects/<name>` 复用）→ 若项目配置了 Turso，把连接写入 Vercel 项目环境变量 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`（`POST /v10/projects/<id>/env?upsert=true`，失败时回退 `PATCH`）→ `POST /v13/deployments` 以 inline base64 文件、`target: production`、`forceNew=1` 创建生产部署 → 记录部署历史（最多 10 条）。提交后状态通常为 `QUEUED / BUILDING`，点击「刷新状态」调用 `GET /v13/deployments/<id>` 更新为 `READY` / `ERROR` 等真实状态。
- **无 Token 回退**：未配置 Token（或点击「生成部署包」）时不会调用 Vercel，而是在 `data/projects/<id>/deploy/vercel/` 生成同样的完整部署包，可自行 `vercel deploy --prod` 或导入 Vercel 控制台；界面会明确说明是本地生成，而不是已上线。
- **云端函数**：`api/atoms.py` 使用标准库 `BaseHTTPRequestHandler`，通过 `/api/atoms?p=<runtime path>` 路由（前端 SDK 被注入 `window.__ATOMS_RUNTIME_BASE__ = "/api/atoms?p="` 自动改写请求地址）；读取 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 连接 Turso，支持健康检查、注册登录、会话、集合 CRUD、事件、API Key 与模拟支付。未启用云的项目只生成纯静态部署包。
- **失败不掩盖**：Vercel 鉴权、创建项目、写环境变量或创建部署任一步失败都会返回中文错误；环境变量写入失败会在部署结果的 `warnings` 中明确列出。部署前请先在发布面板完成发布（没有 `index.html` 时明确拒绝生成）。

**Turso 数据库**

- **连接**：在 Turso 卡片的「连接 Turso」中填写 Database URL（`libsql://…` / `turso://…` 自动转为 `https://…`，测试也支持本地 HTTP 地址）与 Database Token。
- **真实校验**：保存前调用 Turso SQL-over-HTTP `POST <url>/v2/pipeline` 执行 `SELECT 1`；「测试连接」还会创建缺失的表并返回每张表的远端行数。Token 与 URL 保存在 `data/projects/<id>/integrations.json`，不会出现在 API 响应与部署包里。更换 Database URL 时必须重新填写 Token（已保存的 Token 只会复用于同一 URL）。
- **一键同步**：把本地 `cloud.sqlite3` 的 8 张表（`users / sessions / records / events / objects / api_keys / orders / subscriptions`）按主键 `INSERT OR REPLACE` 批量写入 Turso，并回读远端行数；不会删除远端多出的记录。
- **数据库模式**：
  - **本地模式（默认）**：本地预览仍使用 SQLite，Turso 仅用于部署到 Vercel 的云函数和手动同步。
  - **Turso 模式**：本地预览与 `/runtime/<pid>/api` 也直接读写 Turso（`TursoConnection` 将运行时用到的 `sqlite3` 调用翻译为 HTTP pipeline）。切换前建议先同步，切换本身不会自动迁移本地数据；切换回本地模式后 Turso 数据仍保留。
- **断开**：清除保存的 Turso 凭证，并重置该项目的同步统计。

**凭证与环境变量**

| 位置 | 内容 |
| --- | --- |
| `data/settings.json` | Vercel Token / Team / API 地址；仅保存在本地，接口只返回 `has_vercel_token`、`vercel_token_hint` 与 `vercel` 连接摘要 |
| `data/projects/<id>/integrations.json` | 该项目的 Turso URL / Token / 模式，仅保存在本地 |
| Vercel 项目环境变量 | 部署时自动写入 `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN`（`type: encrypted`，覆盖 production / preview / development） |
| `vercel.json` | `functions["api/atoms.py"] = { "includeFiles": "_atoms/**", "maxDuration": 30 }` |
| 手动部署 | 在 Vercel 控制台或 CLI 为项目设置上述两个环境变量；`DEPLOY.md` 中有相同说明 |

**部署包结构（启用云时）**

```
index.html / styles.css / app.js / …   # 已发布快照（HTML 注入部署 SDK）
atoms-sdk.js                           # window.Atoms 客户端
vercel.json                            # functions 配置与缓存响应头
atoms_config.json                      # 项目 ID、标题、云 Schema（不含任何 Token）
requirements.txt                       # 声明无第三方依赖
api/atoms.py                           # Python Serverless 入口
_atoms/__init__.py
_atoms/cloud.py
_atoms/errors.py
_atoms/turso_db.py
DEPLOY.md                              # 手动部署与环境变量说明
```

**明确边界**

- 部署的是已发布快照；发布后的修改需要再次「更新线上站点」并重新部署。本地 `/p/<slug>/` 与 Vercel 域名互不影响。
- 云端函数暂不提供对象存储（调用 `/storage` 返回 HTTP 501 `storage_remote_unsupported`），支付仍为模拟；本地 `storage/` 中的文件不会进入部署包。
- 没有自动数据库迁移，表结构固定为上述 8 张表；同步是非破坏性的，不会把远端已删除的记录同步回本地。
- 当前开发环境没有 Node.js，因此部署包不包含 Node 函数或构建步骤，只依赖 Vercel 的 Python Runtime（仅标准库）。
- 真实 Vercel / Turso 调用取决于你的账号、网络与配额；本仓库的自动化测试使用本地 Mock HTTP 服务器分别模拟两套协议，以离线验证完整流程与错误路径。

### 10. Render 备用部署（个人免费，`render.yaml`）

如果 Vercel 账号注册受限，仓库内置了同一份 **Atlas CRM** 的 Render 版本，放在 `render/atlas-crm/`，根目录的 `render.yaml` 是一份 Render Blueprint：

- **运行方式**：`render/atlas-crm/server.py` 只用 Python 标准库，同一个进程托管已发布静态页面和 `/api/atoms?p=…` 云运行时；`TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 从 Render 环境变量读取，数据全部保存在 Turso（不依赖 Render 免费实例的临时磁盘）。
- **部署步骤**：Render Dashboard → **New + → Blueprint** → 连接 `pyt3414948/atoms-demo` 的 `main` 分支 → 按提示填写两个 Turso 环境变量 → 选择 Free 计划（`singapore` 区域）→ Apply。Blueprint 使用 `rootDir: render/atlas-crm`、`startCommand: python server.py`、`healthCheckPath: /healthz`。
- **手动创建**：New + → Web Service → 同一仓库，Root Directory 填 `render/atlas-crm`，Build Command `pip install -r requirements.txt`，Start Command `python server.py`，Health Check Path `/healthz`，计划选 Free，再添加两个环境变量。
- **免费限制**：免费 Web Service 15 分钟无访问会休眠，再次访问约 1 分钟唤醒；每月 750 实例小时；云端仍不提供对象存储（501），支付为模拟。
- **本地验证**：在 `render/atlas-crm/` 下设置上述两个环境变量后执行 `PORT=8899 python server.py`。已验证真实 Turso 上的注册 / 登录 / 线索增删改查 / 事件写入，以及浏览器端 SDK 注入与控制台零错误。

> 部署使用的是生成时的已发布快照；`render/atlas-crm/` 与 `render.yaml` 中不包含任何 Turso 或 Render 凭证。

### 11. 国内访问：腾讯云 CloudBase HTTP 云函数（`cloudbase/atlas-crm/`，Atlas CRM + `/builder` 平台三期）

针对 Render 免费计划需绑卡、Vercel 对 +86 注册受限的问题，仓库增加了 **腾讯云 CloudBase（免费体验版，¥0）** 适配包：**同一个云函数里，`/` 是已上线的 Atlas CRM，`/builder/` 是完整 Atoms Demo 平台的三期在线版**（一期在线 MVP 已由用户上传 zip 在云端生效；二期新增完整发布生命周期、项目级 Atoms Cloud 多项目运行时与本地 4 个项目迁移脚本；三期新增真实 LLM 配置与流式多智能体生成、Vercel 部署、项目级外部 Turso 同步及错误/流中断韧性增强）：

- **运行环境说明**：新建的 CloudBase 环境是 **云函数 V2**，只支持 **Node.js 24**（`Nodejs24.11` / `24.14`），控制台没有 Python 选项。因此本包复用 `cloudflare/atlas-crm/src/worker.js` 这份纯 JS Atlas CRM 运行时，并用零依赖原生 JS 重写平台后端（`builder.mjs` / `builder-store.mjs` / `builder-engine.mjs` / `builder-cloud.mjs` / `builder-llm.mjs` / `builder-integrations.mjs` + 构建期烘焙的 `builder-assets.mjs` / `builder-static.mjs`）；`cloudbase/atlas-crm/server.mjs`（仅 `node:http`）监听 `0.0.0.0:9000`，按路径分发 `/builder` 到平台、其余到 CRM，并流式透传 SSE 响应。`scf_bootstrap` 按云函数 V2 官方示例通过 PATH 中的 `node` 启动 `server.mjs`（`command -v node`，找不到时再回退探测 `/var/lang/node*/bin/node`），不硬编码 V1 的 `/var/lang/node24/bin/node`。业务数据仍全部保存在真实 Turso，`TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 只放在云函数环境变量里。
- **`/builder/` 平台一期 + 二期 + 三期能力**：多用户邮箱注册/登录（PBKDF2-SHA256，HttpOnly Cookie `atoms_session; Path=/builder; SameSite=Lax`，另兼容 Bearer）、设置/项目/版本/发布按用户隔离；7 套模板与空白项目、项目 CRUD、重命名、历史版本恢复（最多 12 版）、导出 ZIP；离线演示引擎与真实 LLM 多智能体流水线（OpenAI 兼容 SSE/JSON 回退、JSON 自动修复、规划/编码/QA 修复/SEO/增长、`build / plan / ask`、`approve_plan`、停止/取消、失败或取消的新项目自动清理；LLM 错误脱敏与中文提示）；仅所有者可访问的实时预览；完整发布（slug 校验、安全扫描、发布历史、回滚、暂停/恢复/取消发布，公开 `/builder/p/<slug>/`，未知 404，暂停/取消发布 410）；Vercel 部署（dry-run/live、内存生成部署包、已发布快照优先、写入 Turso 环境变量、部署历史与状态刷新）与项目级外部 Turso 配置/测试/同步/模式记录。
- **二期项目级 Atoms Cloud 多项目运行时**：预览 `/builder/runtime/preview/<pid>/api/…`（只读平台 Cookie 校验登录且仅所有者）与发布 `/builder/runtime/p/<slug>/api/…`（仅 `live` 公开，paused/unpublished 410 JSON，未知 404 JSON），每个项目独立数据并共享于预览与线上；语义对齐 `app/cloud.py`：health、auth（项目内首个用户为 owner）、API Key（`atoms_sk_`，read/write scopes）、集合 CRUD 与字段校验、`owner_field` 隔离与 owner/admin 权限、`filter.*` / `limit`、对象存储（base64 存 Turso，单文件 ≤ 2 MB、每项目 ≤ 30 MB）、events、模拟支付订单（`idempotency_key` 重复 409）与订阅。`atlas-crm` 模板创建时即写入云 Schema，预览/发布 HTML 自动注入 `window.__ATOMS_PROJECT__`、`window.__ATOMS_RUNTIME_API__` 与 `/builder/runtime/sdk.js`（模板直出不注入）；界面直接注册登录并读写真实 Turso 数据。`migrate-local.mjs` 可把本地 `data/projects/` 的 4 个项目经 `/builder/api/import/project` 导入（默认 dry-run，`--with-publish` 恢复线上快照，`--overwrite` 覆盖，脚本不打包进 zip）。
- **平台数据表与隔离**：Turso 中只新增 `atoms_` 前缀表：平台 8 张 `atoms_users / atoms_sessions / atoms_settings / atoms_projects / atoms_versions / atoms_publishes / atoms_publish_versions / atoms_project_integrations`，运行时 8 张 `atoms_cloud_users / atoms_cloud_sessions / atoms_cloud_records / atoms_cloud_events / atoms_cloud_objects / atoms_cloud_api_keys / atoms_cloud_orders / atoms_cloud_subscriptions`（均带 `project_id`，删除项目时级联清理；首次请求自动建表）；**不触碰 CRM 现有 `users / sessions / records / events / objects / api_keys / orders / subscriptions` 表与真实数据**。
- **三期能力与诚实语义**：真实 LLM API Key、Vercel Token、项目 Turso Token 只保存在服务端（`atoms_settings` / `atoms_project_integrations`），接口只返回掩码与连接摘要（`has_key` / `*_hint`），错误与日志不回显 Token。Vercel 部署只上传已发布快照（未发布时当前版本），云端在内存生成部署包不落盘（`bundle_dir: null`），未连接 Token 时只返回 `dry_run`，不会声称已上线；部署历史最多 10 条。外部 Turso 同步使用 `INSERT OR REPLACE` 将平台托管运行时数据写入外部 8 张表，不删除远端多出的记录；**云端项目预览与发布运行时始终读写平台 Turso 的 `atoms_cloud_*`**，外部 Turso 是同步备份与 Vercel 部署目标，云端 `mode` 仅作配置记录（界面与接口 note 会明确说明）。项目级支付为模拟、对象存储为平台 Turso base64 替代；这些边界不做伪装。
- **构建**：`py -3 cloudbase/atlas-crm/build.py` 生成 `cloudbase/atlas-crm/dist/atlas-crm-cloudbase.zip`（约 385 KB，共 12 个文件，zip 根目录直接是 `scf_bootstrap`、`package.json`、`server.mjs`、`worker.mjs`、`builder.mjs`、`builder-store.mjs`、`builder-cloud.mjs`、`builder-engine.mjs`、`builder-llm.mjs`、`builder-integrations.mjs`、`builder-assets.mjs`、`builder-static.mjs`；`scf_bootstrap` 在 zip 内权限 `0755`、LF 行尾，`build.py` 会扫描并拒绝打包任何本地凭证并校验关键导出标记）。修改 `static/` 前端、模板/引擎数据或后端后需重新构建。`dist/` 为构建产物，已被 `.gitignore` 忽略。
- **部署步骤（Windows 推荐控制台上传，无需本机 Node.js）**：若尚未部署，注册腾讯云并完成实名认证 → 按官方指引（微信公众号「腾讯云开发 CloudBase」发送「领取兑换码」等，以控制台为准）领取一次性免费体验版兑换码并创建环境 → CloudBase 控制台新建 HTTP 云函数，运行环境选 **Node.js 24**，上传 `dist/atlas-crm-cloudbase.zip` → 在函数环境变量中配置 `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN` → 开启公网 HTTP 访问（路径 `/`，免鉴权）。**若已在现有 `atlas-crm` 云函数上部署过 Atlas CRM 或平台一期**：不要新建函数、不要改环境变量、不要重置或清理数据库；重新构建后把新 zip **重新上传覆盖同一个 `atlas-crm` 云函数**即可，并在控制台把函数超时调到 **60 秒**（使用真实 LLM 长调用可按需调大）。更新后访问 `/healthz`（CRM）与 `/builder/api/health`（预期 `service: "atoms-builder"`、`phase: 3`、`engine: "llm+demo"`、`llm: true`、`deploy: true`、`project_cloud: true`、`database: "turso"`），再打开 `/builder/` 验证。Linux / macOS / WSL 也可用 `cloudbase/atlas-crm/deploy.py` 通过 CloudBase CLI 部署（Windows 原生 CLI 会丢失 `scf_bootstrap` 可执行位，脚本会拒绝）。完整步骤见 `cloudbase/atlas-crm/README.md`。
- **本地验证（已通过，非云端部署）**：早期 CRM 版本在本机连接真实 Turso 通过 HTTP 冒烟 102 项与无头 Edge 13 项；平台一期（在线 MVP）已由用户上传 zip 在云端生效；**二期 + 三期**使用**独立的临时模拟 Turso（node:sqlite，未接触线上库）**与本地 Mock OpenAI / Vercel 离线验证：一期回归 **99/99**、二期接口 **153/153**、三期接口 **148/148**（真实 LLM 流式流水线、规划/修复/问答/取消、错误映射与脱敏，Vercel dry-run/live 与部署包内容、外部 Turso 同步行数与幂等、凭证隐藏）、错误可见性接口 **21/21** 与浏览器 **16/16**、引擎模糊测试 **204 组 0 失败**、无头 Edge 浏览器端到端 **32/32**、Python 单元测试 **17 组通过**。**线上 Turso 已有真实 Atlas CRM 用户/会话/线索数据：禁止运行 `test-smoke.mjs`（会清空表），不要清表或重置。** 平台的二期/三期改动已在本机验证，**需重新上传 zip 覆盖云函数后才会在云端生效**；线上 `/builder/api/health` 在重新上传前仍会返回 `phase: 2`。
- **免费体验版与 V2 边界（以控制台实际显示为准）**：¥0 但需实名认证；约 3,000 资源点/月、约 6 个月有效期（到期前在窗口内手动续费，限时续期活动与截止时间以控制台为准）；云函数 V2 按实例运行时长计资源点（`220 资源点/CU`，最低 0.5 核 1 GB 即 0.5 CU，约 1.8 资源点/实例分钟），HTTP 网关调用与外网出流量另计；V2 文档写明单次最长运行 900 秒，免费体验版实际允许的超时与规格以创建函数时的控制台为准；默认 `*.app.tcloudbase.com` 域名在浏览器直接访问时可能先显示访问提示中间页并可能限流，官方定位为开发 / 测试用途，自定义域名需付费；云函数在国内而 Turso 在东京，跨境往返延迟需在真实部署后实测；云函数无持久磁盘，项目对象存储用 Turso base64 替代、支付为模拟。平台二期/三期仍不建议在免费体验版公开多人长期使用（生成任务与取消表仅存在于单实例内存，SSE 长连接受网关超时与实例回收影响；真实 LLM 长调用在 60 秒超时下可能被网关中断，浏览器会显示 `stream_interrupted` 并引导重试，实际表现需在云端实测）。
- **CRM 云端部署历史（2026-12-30）**：首次上传后因旧 `scf_bootstrap` 的 V1 绝对路径报 `INSTANCE_BOOT_FAILED`（`/var/lang/node24/bin/node: No such file or directory`），改为 V2 的 PATH `node` 启动方式并重新构建 zip 后重新上传；云端 `/healthz` 返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}`，用户已通过默认地址完成登录与数据写入并反馈成功。默认域名是否出现访问提示中间页、实际响应延迟、超时与资源点扣减情况仍以你的控制台和实际使用为准。

### 12. Cloudflare Workers 免卡备用部署（`cloudflare/atlas-crm/`）

另一个无需信用卡的备用版本：`cloudflare/atlas-crm/` 把同一套 Atlas CRM 运行时移植为单文件 Worker `dist/worker.js`（内嵌静态页面，纯 JS + WebCrypto 实现认证、集合 CRUD、事件、API Key 与模拟支付），同样连接真实 Turso。本地 Node 冒烟测试 98 项全过（连接真实 Turso，结束后清空数据）；国内访问速度较慢，因此作为备用。部署脚本（Cloudflare REST API 或 Wrangler）与限制说明见 `cloudflare/atlas-crm/README.md`。**尚未部署到 Cloudflare 云端**。

## 真实 LLM 多阶段流水线

一次真实的 LLM 构建 / 修改会按下面的顺序调用模型（全部走同一份已配置的 OpenAI 兼容接口）：

1. **规划（Planner）**：把需求、已有工件与项目上下文发给模型，要求返回规划 JSON（`task_brief / research / prd / architecture / cloud / seo`）。若返回不是合法 JSON 或修复失败，会自动回退到基于模板与规则的本地计划，并在运行提示中记录，不中断本次任务。
   - 计划模式下到此结束，保存为计划待确认；已批准的计划在构建时直接复用，不再调用规划。
2. **工程（Engineer）**：把已确认的计划（或当前已有文件）发给模型，要求返回 `{ "name", "reply", "summary", "files": { 路径: 完整内容 }, "delete"?: [] }`；修改时只需返回变化的完整文件，未返回的文件保持不变。
3. **确定性验证**：后端解析 HTML、检查本地资源引用与锚点、移动端 viewport / 响应式样式、JS 括号结构、空文件与占位符、PRD 验收标准映射，生成逐项通过/提醒/失败结果。
4. **AI QA 审查（QA）**：把 PRD、文件摘要发给模型，要求返回 `{ "verdict", "score", "summary", "issues": [{ severity, file, title, detail, fix, acceptance }] }`；QA 调用失败仅记为提示，不影响确定性验证结果。
5. **自动修复循环**：若存在阻塞问题（高 / 中风险），Alex 会带着 QA 修复指令与当前文件再次调用模型修复，然后重新跑确定性验证与 QA 审查；最多 2 轮，仍未解决的问题会保留在验证报告中。
6. **SEO / 增长 / 产物**：SEO 元数据、`robots.txt`、`sitemap.xml`、增长方案与 `README.md` 由后端确定性生成（不依赖模型）。

兼容与健壮性处理：

- 去掉 Markdown 代码围栏；非法 JSON 自动尝试修复一次（并在修复阶段调整提示）；拒绝空文件、目录穿越与越界路径（单文件 ≤ 450 KB、总量 ≤ 1.6 MB、最多 60 个文件），保证入口 `index.html` 始终存在。
- 默认启用流式输出与 `response_format`（JSON mode）；服务端不支持时自动去掉 `response_format` 重试；`max_tokens` 超出模型上限时自动降档重试（如降到 4096）。
- **长文本与上下文预算**：单次提示词上限与各阶段上下文截断预算全部由「最大输入 Tokens」按比例推算（规划工件约 30%、工程修改约 20%、QA 上下文约 25%，代码按约 1.5 字符 / Token 计），输入越长不再受旧的 8000 字 / 16K 字符固定阈值限制。若服务商返回上下文超限（如 "maximum context length"），会映射为 `llm_context` 错误并提示调大「最大输入 Tokens」或精简项目。
- 网络 / 鉴权 / 限流 / 内容策略等错误会映射为中文提示；密钥不会出现在错误信息中。
- 取消：前端「停止」或取消接口会在流式接收、阶段切换与修复循环等安全点中断，已完成的团队计划不会丢失。

## 演示引擎说明（无需 API Key）

演示引擎不是占位假数据：它用与真实 LLM 相同的团队流水线和验证器，生成**真实可运行、带交互和持久化**的完整代码、团队工件与发布资产。

| 模板 | 触发关键词（示例） | 功能 |
| --- | --- | --- |
| **Nova 品牌落地页** | 官网、落地页、咖啡、餐厅、花店、SaaS、作品集、品牌 | 6 种文案 / 配色内容包（品牌、山雾咖啡、灶间小馆、花间集、Nexa SaaS、林间设计作品集）；FAQ、订阅表单、行动按钮均有反馈 |
| **FlowBoard 任务看板** | 看板、待办、任务、todo、项目管理 | 新建 / 编辑 / 删除任务、拖拽流转、移动端按钮流转、优先级、搜索、统计、本地保存 |
| **Focus 番茄专注钟** | 番茄、专注、pomodoro、计时器 | 专注 / 短休 / 长休、环形进度、暂停继续、今日任务、专注统计与近 7 天图表、白噪音（WebAudio）、提示音 |
| **Ledger 轻记账** | 记账、账本、支出、预算、财务 | 记一笔、收入 / 支出 / 分类筛选、删除、月度预算进度、分类环形图、月份切换、本地持久化 |
| **Flips 记忆翻牌** | 记忆、翻牌、配对、小游戏、游戏 | 三种难度（4×4 / 4×6 / 4×7）、翻牌动画、步数、计时、最佳纪录、胜利彩带 |
| **Pulse 数据面板** | 仪表盘、数据面板、分析、图表、dashboard | 4 个 KPI、Canvas 折线图与悬浮明细、SVG 渠道环形图、订单表、时间范围切换、导出 CSV、目标进度 |
| **Atlas CRM 客户管理（全栈）** | CRM、客户管理、登录、注册、数据库、云数据库、多用户、全栈、内部工具 等 | 登录 / 注册 / 退出、Atlas Cloud 本地后端、销售漏斗与统计、线索新建 / 编辑 / 删除 / 阶段流转、搜索与筛选、按用户隔离数据 |

演示引擎的后续修改支持：

- **更换品牌名**：例如「把品牌名改为『小满的工作台』」「改名为晨光咖啡」——会同步更新页面文案、团队工件、SEO 资产与 README。
- **更换主题色**：例如「主色换成森林绿 / 日落橙 / 莓果粉 / 极光青 / 咖啡棕」。
- 询问技术栈、验收标准、验证结果、云数据库或增长方案时，可在「问答」模式获得基于团队工件的回答。
- 若要求演示引擎无法处理的代码结构修改，它会明确说明并保持文件不变（不会假装成功）；此时在「LLM 配置」中接入真实模型即可。

## 数据与目录

```
atoms-demo/
├─ server.py                 # HTTP 服务、API 路由、SSE、运行时 API、发布与线上服务
├─ start.bat / start.sh      # 一键启动脚本
├─ render.yaml               # Render Blueprint（Atlas CRM 备用部署：free / singapore / render/atlas-crm）
├─ render/atlas-crm/         # Render 可部署版 Atlas CRM（零依赖 server.py + 静态页 + /api/atoms 运行时）
├─ cloudbase/atlas-crm/      # 腾讯云 CloudBase 云函数 V2（Node.js 24）：/ 为 Atlas CRM（server.mjs → worker.mjs），/builder/ 为 Atoms Demo 平台三期（builder.mjs + builder-store.mjs + builder-engine.mjs + builder-cloud.mjs + builder-llm.mjs + builder-integrations.mjs + 构建期烘焙 builder-assets/static.mjs）；含 scf_bootstrap、build.py、deploy.py、migrate-local.mjs（不打包）、README
├─ cloudflare/atlas-crm/     # Cloudflare Workers 免卡备用版（src/worker.js + build.py + deploy.py + test-smoke.mjs）
├─ app/
│  ├─ catalog.py             # 7 套模板元数据、落地页内容包、主题/品牌提取、模板渲染与演示分类
│  ├─ team.py                # 8 位专家定义、演示计划/研究/PRD/架构/增长方案与计划规范化
│  ├─ generator.py           # 多智能体流水线、LLM 规划/编码/QA/修复提示词、JSON 解析修复、演示引擎、取消
│  ├─ verify.py              # 确定性验证、PRD 验收映射、AI QA 合并、安全扫描、SEO 资产注入
│  ├─ cloud.py               # 本地 Atoms Cloud 运行时（SQLite / Turso 认证、集合 CRUD、对象存储、API Key、支付占位、事件、权限、Schema）
│  ├─ turso_db.py            # Turso（libSQL）SQL-over-HTTP pipeline 客户端与 sqlite3 兼容连接
│  ├─ integrations.py        # Vercel REST 客户端、部署包与服务端云函数生成、Turso 同步 / 状态
│  ├─ llm_client.py          # OpenAI 兼容流式客户端、取消检查、JSON mode/max_tokens 回退、错误映射
│  ├─ project_store.py       # 项目文件、团队工件、工作流、云 Schema、版本快照、发布快照、Turso 配置、ZIP 导出
│  ├─ settings_store.py      # 服务商预设、配置校验、LLM Key 与 Vercel Token 掩码
│  └─ errors.py              # AppError / RunCancelled
├─ templates/                # 7 套可运行模板源码（HTML/CSS/JS）
│  ├─ nova/ flowboard/ focus/ ledger/ memory/ pulse/ atlas-crm/
├─ static/                   # 无构建步骤的前端 SPA（原生 ES Modules）
│  ├─ index.html
│  ├─ css/                   # base / settings / landing / workspace / team
│  ├─ js/                    # app, api, landing, workspace, team-view, publish, integrations, settings, ui, highlight, icons, atoms-cloud-sdk
│  └─ assets/favicon.svg
├─ tests/test_backend.py     # 17 组端到端测试（含 Mock LLM、Mock Turso 与 Mock Vercel 服务）
├─ docs/screenshots/         # README 截图
└─ data/                     # 首次运行时自动创建（已 .gitignore）
   ├─ settings.json          # LLM 与 Vercel 配置（包含 API Key / Token，请勿提交/分享）
   └─ projects/<id>/
      ├─ meta.json           # 对话、版本列表、引擎、团队工件、云 Schema、工作流、发布状态、发布历史、部署历史
      ├─ site/               # 当前项目文件（预览与导出使用）
      ├─ versions/vNNNN/     # 历史版本快照（代码）
      ├─ published/          # 当前线上快照（发布时创建，独立于 site/）
      ├─ published_versions/ # 已归档的线上快照（供回滚，最多 10 个）
      ├─ storage/            # 对象存储文件（启用云后，公开读取 URL）
      ├─ integrations.json   # 该项目的 Turso URL / Token / 模式（仅本地，请勿分享）
      ├─ deploy/vercel/      # 生成的 Vercel 部署包（本地生成 / 最近一次部署使用）
      └─ cloud.sqlite3       # 启用 Atoms Cloud 的项目的本地数据库（8 张表，Turso 模式下作为同步源）
```

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/bootstrap` | 启动数据：公开配置、7 个模板、项目列表 |
| GET / PUT | `/api/settings` | 读取（脱敏）/ 保存 LLM 配置，以及 Vercel Token / Team / API 地址（`vercel_token`、`vercel_team`、`vercel_api_base`、`clear_vercel_token`） |
| POST | `/api/settings/test` | 测试草稿配置或已保存配置的连接 |
| POST | `/api/generate` | 新建项目并流式运行团队（SSE；支持 `mode`、`approve_plan`） |
| POST | `/api/projects` | 从模板创建项目 `{ "template": "atlas-crm" }`（全栈模板自动启用云 Schema） |
| GET / DELETE | `/api/projects/<id>` | 读取完整项目 / 删除项目 |
| POST | `/api/projects/<id>/generate` | 在已有项目上继续运行（`mode`: `build` / `plan` / `ask`，`approve_plan`: bool） |
| POST | `/api/runs/<run_id>/cancel`、`/api/projects/<id>/cancel` | 取消正在运行的团队任务（保留已完成计划） |
| POST | `/api/projects/<id>/rename` | 重命名项目 |
| POST | `/api/projects/<id>/restore` | 恢复历史版本的代码快照 `{ "version": 1 }`（团队工件、工作流与本地云数据库保持不变） |
| GET | `/api/projects/<id>/export` | 导出当前项目 ZIP |
| POST | `/api/projects/<id>/publish/check` | 校验 slug、可用性与运行安全扫描 |
| POST | `/api/projects/<id>/publish` | 发布 / 更新线上快照 `{ "slug", "force": false }` |
| POST | `/api/projects/<id>/publish/pause\|resume\|unpublish` | 暂停 / 恢复 / 取消发布 |
| GET | `/api/projects/<id>/publish/history` | 已归档的线上快照历史 |
| POST | `/api/projects/<id>/publish/rollback` | 回滚线上到某个历史快照版本 `{ "version": 1 }` |
| GET | `/api/projects/<id>/deploy` | 部署与数据库状态：Vercel 连接 / 最近部署 / 历史、Turso 连接 / 模式 / 同步统计、本地部署包是否存在（不含任何 Token） |
| POST | `/api/integrations/vercel/test` | 测试 Vercel Token（草稿或已保存；`team` / `api_base` 可选） |
| POST | `/api/projects/<id>/deploy/vercel` | 部署已发布快照 `{ "project_name"?: "..." }`；未配置 Token 或 `dry_run: true` 时只写本地部署包 |
| GET | `/api/projects/<id>/deploy/vercel/status` | 向 Vercel 刷新最近一次部署状态并持久化 |
| PUT / DELETE | `/api/projects/<id>/deploy/turso` | 保存（先执行 `SELECT 1`，`test: false` 可跳过）/ 断开 Turso 连接 `{ "url", "token"?, "mode": "local"\|"turso" }` |
| POST | `/api/projects/<id>/deploy/turso/test` | 测试 Turso 连接（可传草稿 `url` / `token`），建表并返回各表行数 |
| POST | `/api/projects/<id>/deploy/turso/sync` | 将本地 `cloud.sqlite3` 按主键 `INSERT OR REPLACE` 同步到 Turso，返回推送数与远端行数 |
| POST | `/api/projects/<id>/deploy/turso/mode` | 切换数据库模式 `{ "mode": "local" \| "turso" }` |
| GET | `/preview/<id>/index.html` | 实时预览项目（注入运行时 SDK；同时提供其静态资源） |
| GET | `/p/<slug>/` | 访问已发布的线上快照（未知 404，暂停 / 取消发布 410） |
| GET | `/runtime/sdk.js` | 注入用的 Atoms Cloud 客户端 SDK |
| GET | `/runtime/<id>/api/health` | 运行时与云 Schema 信息 |
| POST | `/runtime/<id>/api/auth/register\|login\|logout`、GET `/auth/me` | 本地云认证 |
| GET / POST | `/runtime/<id>/api/collections/<name>`、PATCH / DELETE `…/<id>` | 本地云数据集合 CRUD（字段校验与记录级权限） |
| POST / GET | `/runtime/<id>/api/events` | 记录 / 汇总转化事件 |
| GET / POST | `/runtime/<id>/api/storage`、GET / DELETE `…/storage/<key>` | 对象存储：列表 / base64 上传 / 公开读取 / 删除 |
| GET / POST / DELETE | `/runtime/<id>/api/auth/api-keys[/<id>]` | 服务端 API Key 的创建 / 列表 / 撤销 |
| GET / POST | `/runtime/<id>/api/payments/orders`、`/subscriptions`（含 GET 单条、POST cancel） | 本地支付占位（订单 / 订阅，非真实扣款） |
| GET | `/templates/<slug>/index.html` | 渲染后的模板默认预览 |

### SSE 事件（`/api/generate` 与 `/api/projects/<id>/generate`）

| 事件 | 数据（摘要） |
| --- | --- |
| `run` | `run_id, mode, project_id, engine` |
| `project` | 新项目创建时：`id, title, run_id` |
| `agent` | `step_id, agent, role, status: working\|done, title, summary?, tools?` |
| `status` | `phase, message, agent?, chars?`（真实 LLM 流式进度） |
| `files` | `files, reply, summary, name, mode, stage, plan_ready, version` |
| `done` | `project`（完整项目，含 `artifacts / cloud / workflow / publish / summary`） |
| `cancelled` | `project`（可能为 `null`）、`message, stage, plan_ready, run_id` |
| `error` | `message, code`（失败的新项目会被自动清理） |

## 测试

```powershell
cd D:\project\metaGpt\atoms-demo
py -3.11 -m unittest discover -s tests -v
```

17 组端到端测试完全离线运行（本机启动 Mock OpenAI 多阶段服务、Mock Vercel REST 服务与 Mock Turso `/v2/pipeline` 服务），覆盖：

- 7 套模板与 SDK 静态资源、演示分类、云 Schema 规范化；
- 演示团队构建：8 位专家事件、团队工件、确定性验证 + 验收映射、SEO / robots / sitemap / README、演示修改（品牌 / 主题同步更新工件）、历史恢复、导出；
- 离线计划模式（版本 0、无文件、待确认）、问答模式、批准计划后复用计划构建；
- 本地 Atoms Cloud：注册 / 登录 / 会话、字段校验、owner / member 权限与数据隔离、事件、对象存储（上传 / 公开读取 / 隔离 / 大小与 key 校验）、服务端 API Key（创建 / 哈希存储 / scopes 读写校验 / 撤销）、本地支付占位（订单幂等 / 订阅 / 权限）、`atlas-crm` 运行时；
- 发布历史与回滚：更新时归档旧线上快照、历史查询、回滚后线上内容与 `live_version` 同步切换、不存在版本返回 404；
- 发布：slug 校验与唯一性、安全扫描、独立线上快照、更新、暂停 / 恢复 / 取消发布（404 / 410）、高风险阻断与强制发布；
- 真实 LLM 多阶段流水线（Mock）：规划、编码、QA、修复轮次、计划复用、问答、局部修改、删除文件、团队事件与消息结构；
- 非法 JSON 修复、空文件拒绝且不改动项目、`response_format` 缺失回退、`max_tokens` 上限回退；
- 取消：已有项目停止保留当前版本；新项目在工程阶段停止时保留团队计划（版本 0、待确认、可稍后批准）；未知 run 返回 404；
- 设置脱敏、校验、连接测试、Key 复用边界、失败项目清理；
- 最大输入 Tokens：默认值 / 取值校验与钳制、输入预算随配置同比缩放、超长提示词（>8000 字）完整送达规划阶段、低预算时新项目与已有项目接口均按 8000 字下限拒绝超长输入、项目代码预算校验（`llm_context`）、服务商上下文超限错误映射为可操作提示；
- Vercel / Turso 集成（Mock）：Vercel Token 掩码 / 复用 / 清除与 `GET /v2/user` 连接测试（错误 Token 返回 401）、Turso 连通测试 / 建表 / `INSERT OR REPLACE` 同步行数、Turso 模式下运行时读写远端且本地 SQLite 不变、切回本地后互不影响、更换 URL 必须重新输入 Token、断开后清除状态、无 Token 时生成部署包且不泄漏凭证、真实部署路径（创建 / 复用项目、写入加密环境变量、inline base64 文件、部署历史与状态刷新、坏凭证报错、无发布快照拒绝）、生成的 `api/atoms.py` 可直接导入并在 Turso 上完成注册 / 写入 / 查询、未配置云端环境变量时返回 503、对象存储返回 501；以及复用 keep-alive 连接时未读取请求体不会污染下一次请求。

> 浏览器端到端（桌面 1440px + 移动 390px）另用 Edge Headless + CDP 脚本验证了落地页筛选、演示构建、团队面板、发布 / 更新、计划批准、CRM 运行时、真实 LLM Mock 队列（编辑 / 排序 / 删除 / 自动执行）、早停与计划保留、安全扫描强制 / 修复入口、发布弹窗内的 Vercel / Turso 部署卡片（本地生成部署包、连接 Mock Vercel 生产部署、刷新状态、同步 Turso、模式切换、叠加配置弹窗关闭后发布弹窗保持打开）、移动端无横向溢出与控制台零错误。

## 设计取舍与已知限制

- **本地替代与真实集成并存**：Atoms Cloud 默认用项目内 SQLite 实现认证、集合、权限与事件；配置 Turso 后本地运行时与 Vercel 云函数都可改用真实 Turso 数据库，配置 Vercel Token 后部署会真实调用 Vercel API。`/p/<slug>/` 仍是本机 HTTP 服务上的独立快照，不是公网托管；没有真实外部广告投放、GA 或联网研究，Iris 的研究与 Adrian 的广告文案为结构化方案输出。
- **Vercel / Turso 边界**：Vercel 部署只包含已发布快照，inline 文件上传受 Vercel 请求大小限制（本项目单次部署包为小型静态站点）；云端函数不支持对象存储（501）且支付为模拟；本地 Vercel 部署历史只保留最近 10 条；Turso 同步只做 `INSERT OR REPLACE`，不删除远端记录、不做 schema 迁移、不提供跨库事务；真实服务返回的错误（鉴权、配额、网络、构建失败）会原样或经中文包装后展示，不会伪造成功。
- **单机单用户 Demo**：没有面向公网的多租户隔离与配额；应用内的「用户」是每个项目云数据库内的本地账号。默认只监听 `127.0.0.1`。
- **前端技术限定**：生成的应用限定为原生 HTML + CSS + JavaScript（无构建步骤），因此可以直接落盘、预览和导出；全栈项目通过注入的 `window.Atoms` SDK 访问本地云运行时，导出 ZIP 后纯前端项目可独立运行，带云后端的项目需要由本服务托管。
- **演示引擎边界**：只覆盖内置 7 套模板、内容包、演示归因的云 Schema 与品牌名 / 主题色修改；标签、文案与工件可离线演示，任意代码结构修改依赖真实 LLM 的能力与输出格式遵循度。演示引擎的计划质量受规则限制，不代表真实模型效果。
- **验证器的边界**：确定性检查是静态 / 启发式检查，AI QA 依赖模型判断；真实 LLM 的 QA 失败仅记录提示，不阻塞构建，发布前仍会独立运行安全扫描。
- **取消粒度**：取消在流式接收与阶段切换处生效，不会强行终止正在返回的单个 HTTP 分片；若用户直接关闭页面，服务端会继续完成本次运行并保存。
- **预览同源**：预览 iframe 使用 `sandbox` 限制权限（允许脚本、表单、同源存储与下载等）；所有预览页面同源，因此同一浏览器下相同模板的项目会共享对应 `localStorage` 键（云数据库令牌按项目 ID 区分）。需要完全隔离时可导出 ZIP 后单独运行。
- **外观**：本次升级聚焦执行逻辑与可控性，尽量沿用原有视觉风格，只新增团队面板、发布面板、模式 / 队列 / 停止与 Agent 时间线等必要界面。
- 本项目与 atoms.dev 没有隶属关系，仅用于学习与功能演示；atoms.dev 是 MetaGPT 团队的产品，本目录里的代码独立运行，不依赖 `MetaGPT/` 源码。
