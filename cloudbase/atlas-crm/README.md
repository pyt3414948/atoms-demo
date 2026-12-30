# Atlas CRM + Atoms Demo 平台 · 腾讯云 CloudBase HTTP 云函数版（Node.js 24 / 云函数 V2）

同一个 CloudBase 云函数同时提供两部分：**`/` 是 Atlas CRM 客户管理**，**`/builder/` 是完整 Atoms Demo 平台的三期在线版**（多用户注册登录、项目/设置按用户隔离、演示引擎与真实 LLM 流式多智能体生成、预览、完整发布生命周期、项目级 Atoms Cloud 多项目运行时、Vercel 部署与项目级外部 Turso 同步）。整个后端只有一个 Node.js 标准库 HTTP 服务 `server.mjs`：用 `node:http` 监听 `0.0.0.0:9000`，按路径把请求分发给共享的纯 JS Atlas CRM 运行时 `worker.mjs`（`/` 及 `/api/atoms` 等）或平台后端 `builder.mjs`（`/builder` 前缀），同时流式透传 SSE 生成事件。所有业务数据保存在你的真实 **Turso** 数据库。

> **为什么是 Node.js 24**：新建的 CloudBase 环境使用 **云函数 V2**，官方只支持 **Node.js 24**（`Nodejs24.11` / `Nodejs24.14`），不再支持 Python 等运行时；所以本包不再使用 Python，而是复用 `cloudflare/atlas-crm/src/worker.js` 这份纯 JS 运行时（WebCrypto SHA-256/PBKDF2、Fetch API 访问 Turso），并用原生 JS 重写了平台后端（零 npm 依赖、无构建步骤）。
>
> **当前状态（2026-12-30）**：
> - `/` Atlas CRM 已部署到用户的 **CloudBase 云函数 V2 免费体验版环境**并实测通过：`/healthz` 返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}`，用户已通过云端默认地址完成登录与数据写入。**线上 Turso 中已有真实用户、会话与线索数据。**
> - `/builder/` 平台一期（在线 MVP）已由用户上传 zip 覆盖云函数并在云端生效；**二期**（完整发布生命周期、项目级 Atoms Cloud 多项目运行时、本地 4 个项目迁移）与**三期**（真实 LLM 配置与流式多智能体流水线、Vercel 部署、项目级外部 Turso 同步、错误可见性与流中断韧性增强）已在本仓库完成实现，并在本机使用**独立的临时模拟 Turso（node:sqlite，未接触线上库）**及本地 Mock OpenAI / Vercel HTTP 服务通过完整离线测试（一期回归 99/99、二期 153/153、三期 148/148、错误可见性 21/21 与 16/16、落地页/工作台浏览器端到端 32/32、引擎模糊测试 204 组 0 失败、Python 单元测试 17 组）。**需要把重新构建的 zip 重新上传覆盖现有 `atlas-crm` 云函数后，云端二期/三期才会生效**；本仓库不会预先声称二期/三期已在云端验证。
> - 之前生成的 Python 版 zip、硬编码 V1 绝对路径的旧 zip 均已作废；当前 `dist/atlas-crm-cloudbase.zip`（约 385 KB）为包含 `/` CRM 与 `/builder/` 平台三期的 V2 版本。若你尚未上传新 zip，线上 `/builder/api/health` 仍会返回 `phase: 2`，上传后应变为 `phase: 3`。

## 目录

```
cloudbase/atlas-crm/
├─ server.mjs                 # Node.js 入口：node:http 监听 0.0.0.0:9000；/builder 交给 builder.mjs，其余交给 worker.mjs；流式透传 SSE
├─ scf_bootstrap              # 启动脚本（#!/bin/bash、LF；按云函数 V2 方式用 PATH 中的 node 启动 server.mjs，带 /var/lang 回退探测）
├─ worker.mjs                 # （构建产物）Atlas CRM 运行时 + 内嵌静态页面，由 cloudflare/atlas-crm/src/worker.js 生成
├─ builder.mjs                # Atoms Demo 平台后端：/builder 路由、多用户认证 Cookie、设置/测试、SSE 生成、预览、发布、部署 API、静态资源
├─ builder-store.mjs          # 平台存储层：Turso /v2/pipeline、PBKDF2 认证、atoms_* 表（含 atoms_project_integrations）、设置/项目/版本/发布/导入存储
├─ builder-cloud.mjs          # 项目级 Atoms Cloud 运行时：auth / collections / storage / api-keys / events / 模拟支付
├─ builder-engine.mjs         # 离线演示引擎/模板渲染/安全扫描/ZIP 导出/云 Schema（与 Python 版行为对齐）
├─ builder-llm.mjs            # 真实 LLM 客户端与多智能体流水线：SSE/JSON 回退、错误映射、规划/编码/QA 修复/SEO/增长
├─ builder-integrations.mjs   # Vercel 部署（dry-run/live）、部署包生成、外部 Turso 配置/同步/状态
├─ migrate-local.mjs          # 运维脚本（不打包进 zip）：把本地 data/projects 的 4 个项目经平台 API 导入（默认 dry-run）
├─ builder-assets.mjs         # （构建产物）由 Python app.catalog/team/verify/generator/settings_store/integrations 烘焙的模板与配置数据（含 PYTHON_SOURCES）
├─ builder-static.mjs         # （构建产物）由 static/ 前端文件烘焙的内嵌静态资源（text/base64）
├─ package.json               # ESM 标记（无任何 npm 依赖）
├─ build.py                   # 生成 dist/atlas-crm/ 与 dist/atlas-crm-cloudbase.zip（dist/ 已被 .gitignore 忽略）
├─ deploy.py                  # 可选 CLI 部署脚本（仅 Linux / macOS / WSL 使用）
├─ test-smoke.mjs             # 历史 CRM 冒烟脚本（会清空数据；线上库已有真实数据，禁止运行）
├─ cloudbaserc.example.json   # CloudBase CLI 配置示例（Nodejs24.11，占位符，无凭证）
└─ README.md
```

共享运行时源码：`cloudflare/atlas-crm/src/worker.js`（`build.py` 会把静态页面与 `atoms_config.json` 内嵌进去，并把 `runtime` 标记为 `cloudbase`）；平台后端源码为 `cloudbase/atlas-crm/builder-*.mjs`，前端源码为仓库根目录 `static/`。`build.py` 会在构建期调用 Python 侧的 `app.catalog` / `app.team` / `app.verify` / `app.generator` / `app.settings_store` 生成烘焙资产，并把最新 `static/` 烘焙进 `builder-static.mjs`，所以**修改前端后必须重新运行 `build.py` 再上传**。

构建产物（`dist/` 已被 `.gitignore` 忽略，可随时由 `build.py` 重建）：

```
dist/atlas-crm/                    # 云函数代码目录（上传 zip 时根目录直接是这些文件）
  scf_bootstrap                    # 权限 0755，LF 行尾（856 B）
  package.json
  server.mjs                       # 约 7 KB
  worker.mjs                       # 约 181 KB（内嵌 CRM 静态页面 + 运行时）
  builder-assets.mjs               # 约 451 KB
  builder-cloud.mjs                # 约 40 KB
  builder-engine.mjs               # 约 97 KB
  builder-integrations.mjs         # 约 31 KB
  builder-llm.mjs                  # 约 97 KB
  builder-static.mjs               # 约 469 KB
  builder-store.mjs                # 约 74 KB
  builder.mjs                      # 约 49 KB
dist/atlas-crm-cloudbase.zip       # 可直接上传控制台的压缩包（约 385 KB）
```

## 架构与安全

| 部分 | 实现 |
| --- | --- |
| 静态页面 | `worker.mjs` 内嵌五个已发布静态文件（HTML/JS/CSS/SVG），只按精确路径返回；其他路径一律 404，不会暴露 `server.mjs`、`worker.mjs`、`package.json`、`scf_bootstrap` 或任何配置 |
| 云运行时 | `/api/atoms?p=<runtime path>`，与 Vercel / Render / Cloudflare 版的认证、集合 CRUD、事件、API Key、模拟支付一致 |
| 数据库 | 真实 Turso（`libsql://` 自动转为 `https://`，走 SQL-over-HTTP `/v2/pipeline`），首次调用自动建 CRM 8 张表与平台 `atoms_*` 表（8 张平台表：`atoms_users / atoms_sessions / atoms_settings / atoms_projects / atoms_versions / atoms_publishes / atoms_publish_versions / atoms_project_integrations`，加 8 张 `atoms_cloud_*` 运行时表，共 16 张） |
| 凭证 | 只从云函数环境变量 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 读取，不写进代码、配置、zip 或仓库；`build.py` 在打包前会扫描是否误嵌入凭证 |
| 入口 | `scf_bootstrap` 按云函数 V2 官方示例通过 PATH 中的 `node` 启动 `server.mjs`（`command -v node`；找不到时再回退探测 `/var/lang/node*/bin/node`），不硬编码 V1 的 `/var/lang/node24/bin/node`；设置 `HOST=0.0.0.0`、`PORT=9000`；`server.mjs` 只使用 Node 内置模块 `node:http`，**没有任何 npm 依赖**，无需安装依赖 |
| 健康检查 | `GET /healthz`（CRM）不访问 Turso，返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}`；`GET /builder/api/health`（平台）返回 `service: "atoms-builder"`、`phase: 3`、`engine: "llm+demo"`、`llm: true`、`deploy: true`、`auth: "multi-user"`、`project_cloud: true`，未配置 Turso 时 `database: "unconfigured"` |
| 平台入口 | `/builder`（308 重定向到 `/builder/`）挂载完整 Atoms Demo 平台；`/` 保持 Atlas CRM 不变；静态资源从 `builder-static.mjs` 提供，不暴露服务端源码 |
| 平台认证 | 多用户邮箱注册/登录（PBKDF2-SHA256 120k 迭代），HttpOnly Cookie `atoms_session; Path=/builder; SameSite=Lax`（`x-forwarded-proto: https` 时追加 `Secure`），同时兼容 `Authorization: Bearer`；密码与令牌均只存哈希，Cookie 只作用于 `/builder`，不影响 `/` CRM |
| 平台存储 | 与 CRM 共用同一个真实 Turso 库，但**只读写 `atoms_` 前缀的新表**：平台表 `atoms_users`、`atoms_sessions`、`atoms_settings`、`atoms_projects`、`atoms_versions`、`atoms_publishes`、`atoms_publish_versions`、`atoms_project_integrations`（项目级外部 Turso 配置，删除项目/覆盖导入时清理），以及项目级云运行时表 `atoms_cloud_users`、`atoms_cloud_sessions`、`atoms_cloud_records`、`atoms_cloud_events`、`atoms_cloud_objects`、`atoms_cloud_api_keys`、`atoms_cloud_orders`、`atoms_cloud_subscriptions`（均带 `project_id` 按项目隔离）；首次平台/运行时请求自动建表，绝不改动 CRM 现有 8 张无前缀表 |
| 平台运行 | 离线演示引擎（7 套模板 + 修改品牌名/主题色）与真实 LLM 多智能体流水线（OpenAI 兼容接口、SSE 流式增量、JSON 回退/自动修复、QA 修复轮次、取消）、SSE 生成与取消、项目 CRUD/历史版本恢复/导出 ZIP、仅所有者可访问的预览、发布检查/安全扫描/历史回滚/暂停/恢复/取消发布、公开 `/builder/p/<slug>/`（未知 404，暂停/下线 410）、Vercel 部署与项目级外部 Turso 同步；预览与发布 HTML 自动注入 `window.__ATOMS_PROJECT__`、`window.__ATOMS_RUNTIME_API__` 与 `/builder/runtime/sdk.js` |
| 凭证安全 | LLM API Key、Vercel Token、项目 Turso Token 只保存在服务端（平台 Turso 的 `atoms_settings` / `atoms_project_integrations` 表），接口只返回 `has_key` / `key_hint` / `*_hint` 等掩码，不返回明文；`build.py` 打包前扫描并拒绝嵌入凭证；错误、日志与部署包不会回显完整 Token |
| 项目级云运行时 | 预览 `/builder/runtime/preview/<pid>/api/...`（平台登录且仅所有者，校验平台 Cookie）与发布 `/builder/runtime/p/<slug>/api/...`（仅 live 公开，paused/unpublished 410，未知 404）；语义对齐 `app/cloud.py`：注册/登录/会话、集合 CRUD 与字段校验、owner/admin 权限、API Key 与 read/write scopes、对象存储、事件、模拟支付 |

云端 CRM 仍不提供 `/storage` 对象存储（返回 HTTP 501 `storage_remote_unsupported`），支付为模拟；业务数据（用户、会话、线索等）全部在真实 Turso。平台已接入真实 LLM 配置与流式多智能体生成、Vercel 部署与项目级外部 Turso 同步（Token 只在服务端），并保留项目级 Atoms Cloud 运行时（对象以 base64 存 `atoms_cloud_objects`，单文件 ≤ 2 MB、每项目总量 ≤ 30 MB；支付为模拟）。云端项目预览与发布站点的运行时数据仍由平台 Turso 的 `atoms_cloud_*` 托管；外部 Turso 是同步备份与 Vercel 部署目标，不会声称云端预览直接读写外部 Turso（详见下方 `/builder` 章节）。

## 免费体验版与云函数 V2 限制（请以控制台实际显示为准）

- **领取方式**：关注微信公众号「腾讯云开发 CloudBase」，按官方指引发送「领取兑换码」获取一次性兑换码，在云开发购买页 / 控制台用兑换码创建 1 个免费体验环境。一个账号限领一次，兑换码领取后有时效（官方说明为 30 天内使用），活动与截止时间以控制台页面为准。
- **额度**：免费体验版每月约 **3,000 资源点**；具体扣减以控制台「套餐用量」页为准。云函数 V2 按**实例运行时长**计费：文档给出的基准是 `220 资源点 / CU`（1 CU = 1 核 2 GB 实例运行 1 小时），最低规格 0.5 核 1 GB 即 0.5 CU（约 1.8 资源点 / 实例分钟）；通过 HTTP 网关调用还会产生网关调用次数与外网出流量（800 资源点/GB，含返回给浏览器的页面与接口响应）等费用。
- **期限**：体验环境有固定有效期（约 6 个月），仅在到期前一段时间内可手动续费；续期方式（分享续期 / 低价升级等限时活动）及截止日期以控制台为准，不支持自动续费。
- **超时与规格**：云函数 V2 文档写明单次最长运行 900 秒，规格从 0.5 核 1 GB 起，按档位选择；**免费体验版实际允许的超时、规格与并发以创建函数时控制台显示为准**（之前 V1 体验版有 3 秒 / 256 MB 的说法，V2 不一定相同）。
- **默认域名**：CloudBase 提供的默认 `*.app.tcloudbase.com` 域名在浏览器直接访问时可能先出现「访问提示」中间页，点击继续后进入，并可能有限流；官方定位是开发 / 测试用途。如需自定义域名通常要升级到付费版（本包未使用自定义域名）。
- **跨境延迟**：云函数位于国内，Turso 数据库在东京，每次 API 请求多一次跨境往返；实际响应时间与是否触发超时必须在真实部署后实测。若延迟过高，长期方案是把数据库迁到国内（会改变“数据在真实 Turso”的前提，需要你另行确认，本包未做迁移）。

## 部署方式 A：控制台上传 zip（推荐，Windows 无需 Node.js）

### 1. 准备腾讯云账号与体验版环境

1. 注册腾讯云账号并完成**实名认证**（个人实名即可；没有实名无法创建环境）。
2. 按上面的方式领取兑换码，在 CloudBase 控制台创建 **免费体验版** 环境，记下**环境 ID**。
3. 本地确认 `.secrets\turso_url.txt` 与 `.secrets\turso_token.txt` 已存在（之前配置 Turso 时已保存；这两个文件不会进仓库或 zip）。

### 2. 在本机构建上传包

```powershell
cd D:\project\metaGpt\atoms-demo
py -3.11 cloudbase\atlas-crm\build.py
```

产物为 `cloudbase\atlas-crm\dist\atlas-crm-cloudbase.zip`（约 385 KB，根目录直接是 `scf_bootstrap`、`package.json`、`server.mjs`、`worker.mjs`、`builder.mjs`、`builder-store.mjs`、`builder-cloud.mjs`、`builder-engine.mjs`、`builder-llm.mjs`、`builder-integrations.mjs`、`builder-assets.mjs`、`builder-static.mjs` 共 12 个文件，没有嵌套父目录；`scf_bootstrap` 在 zip 内权限 0755、LF 行尾，使用 V2 运行时 PATH 中的 `node` 启动；`migrate-local.mjs` 是仓库运维脚本，不打包进 zip）。修改 `static/` 前端、`templates/`、`render/atlas-crm/` 页面、`cloudflare/atlas-crm/src/worker.js`、`builder-*.mjs` 或 Python 侧模板/引擎数据后，都需要重新运行 `build.py` 再上传。构建只需本机 Python 3.11，**不需要本机安装 Node.js**；`build.py` 会校验 zip 内关键文件与导出标记，并拒绝打包 `.secrets` 中的凭证。

### 3. 在控制台创建 / 上传云函数

1. 进入 CloudBase 控制台 → 云函数 → 新建云函数，类型选 **HTTP 云函数**（如果只看到普通云函数，也可先建普通云函数，再在「HTTP 访问服务」里把路径 `/` 关联到它），名称如 `atlas-crm`。
2. 运行环境选控制台提供的 **Node.js 24**（如 `Nodejs24.11` / `24.14`；V2 只有 Node.js 24 可选，这是正常的）。
3. 规格 / 超时：**超时时间请设为 60 秒（至少 30 秒；使用真实 LLM 时可按需调大，例如 120 秒）**，不要使用默认的 3–5 秒。演示生成本身约 2–4 秒，但云函数冷启动 + 跨境访问 Turso 偶发变慢时可能超过短超时；真实 LLM 多阶段流水线可能持续较久，当前 60 秒超时下长调用仍可能被网关中断。函数被超时终止会直接切断 SSE 流，浏览器表现为 `stream_interrupted`「与生成服务的连接提前结束」，且日志里可能没有 `[builder]` 错误行；遇到时可重试、精简需求或调大超时。规格选最低档 0.5 核 1 GB 即可。`cloudbaserc.example.json` 中示例超时已改为 60。
4. 代码上传方式选 **上传 ZIP 包 / 通过代码包创建**，选择 `dist\atlas-crm-cloudbase.zip`。不要上传 `dist\atlas-crm\` 的上一级目录，否则 zip 根目录不对、`scf_bootstrap` 无法启动。
5. 在函数配置 → **环境变量** 中添加：
   - `TURSO_DATABASE_URL`：填 `.secrets\turso_url.txt` 的完整内容（`libsql://…` 或 `https://…` 均可）；
   - `TURSO_AUTH_TOKEN`：填 `.secrets\turso_token.txt` 的完整内容。
   - 不要把凭证贴进聊天、截图或提交到 Git。
6. 创建 / 开启 **HTTP 访问**（公网访问，路径 `/`，鉴权选「免鉴权 / 公开访问」；若使用「HTTP 访问服务」，新增一条路径 `/` 指向 `atlas-crm` 函数）。
7. 打开控制台给出的默认访问地址：`/` 应看到 Atlas CRM 登录页，`/builder/` 应看到 Atoms Demo 平台的登录/注册页。可先访问 `GET https://<你的地址>/healthz`（预期 `runtime: "cloudbase"`、`database: "turso"`）与 `GET https://<你的地址>/builder/api/health`（预期 `service: "atoms-builder"`、`phase: 3`、`engine: "llm+demo"`、`llm: true`、`deploy: true`、`project_cloud: true`、`database: "turso"`）。
8. 用浏览器注册 CRM 账号（首个注册用户为 owner / 管理员）并添加线索，确认写入真实 Turso；再到 `/builder/` 注册平台账号（首个平台用户为 owner）生成一个演示项目并刷新，确认平台数据独立写入 `atoms_*` 表。可用 `atlas-crm` 模板验证项目级云运行时：预览中注册登录并新增线索，发布后访问 `/builder/p/<slug>/` 用同一账号登录应看到同一条数据。

> **给已部署环境的更新方式**：无需新建云函数，也不要重置环境变量或清理数据库。重新运行 `build.py` 后，在现有 `atlas-crm` 云函数上重新上传 `dist\atlas-crm-cloudbase.zip` 覆盖旧代码即可；原有 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 与 HTTP 访问路径 `/` 保持不变。更新后先访问 `/healthz` 确认 CRM 正常，再访问 `/builder/api/health` 与 `/builder/` 验证平台。**不要因为更新而清空 Turso：线上已有真实 Atlas CRM 数据，禁止运行 `test-smoke.mjs`、禁止清表或重置。**
>
> 如果控制台只允许上传「函数代码文件夹」而不是 ZIP，可以把 `dist\atlas-crm\` 内的全部文件作为代码目录上传；关键是 `scf_bootstrap` 必须位于函数根目录且具备可执行权限（控制台 ZIP 上传会保留 zip 内的 0755 权限，最稳妥）。之前 Python 版生成的旧 zip 不要再用。

## 部署方式 B：CloudBase CLI（仅 Linux / macOS / WSL）

> **Windows 原生环境不要用 CLI 部署**：CloudBase CLI 在 Windows 上重新打包函数目录时不会保留 `scf_bootstrap` 的 Unix 可执行位，函数会因 `Permission denied` 无法启动。Windows 请用方式 A 的控制台 ZIP 上传；`deploy.py` 在 Windows 上也会直接拒绝执行并提示。

1. 安装 Node.js 20+ 与 `npm install -g @cloudbase/cli`（本机 Windows 上的临时便携 Node 仅用于测试，不属于仓库依赖）。
2. 在仓库的 `.secrets\`（已忽略）中准备：
   - `cloudbase_env_id.txt`：CloudBase 环境 ID；
   - `cloudbase_secret_id.txt` / `cloudbase_secret_key.txt`：腾讯云 API 密钥 SecretId / SecretKey（建议用有 CloudBase 权限的子账号密钥，不要用主账号密钥长期存放）；
   - `turso_url.txt` / `turso_token.txt`：已有。
3. 在仓库根目录执行：

```bash
py -3.11 cloudbase/atlas-crm/deploy.py
```

脚本会先重新构建 `dist/`，生成被忽略的 `dist/cloudbaserc.local.json`（`runtime: Nodejs24.11`，并把 Turso 两个凭证写入 `envVariables`），然后执行 `tcb login --apiKeyId … --apiKey …` 与 `tcb fn deploy atlas-crm --force --deployMode cos --config-file dist/cloudbaserc.local.json --cwd cloudbase/atlas-crm`。命令回显中会隐藏凭证，但 **API 密钥仍会出现在进程参数里**，请在可信机器上使用。

> 你的环境是云函数 V2：CLI 配置里若带 `memorySize` 等 V1 字段可能被拒绝，示例配置已改用 V2 的 `runtime: "Nodejs24.11"` 并去掉 `memorySize`。部署后仍需在控制台确认 HTTP 访问、公网路径 `/`、环境变量已生效；若 CLI 报权限 / 规格 / 网关相关错误，以控制台实际提示为准（脚本不会假装成功）。

也可以不通过脚本，手动参考 `cloudbaserc.example.json` 复制出本地配置（含 `envId` 与 `envVariables`，不要提交）后执行：

```bash
tcb fn deploy atlas-crm --force --deployMode cos --config-file <本地配置路径> --cwd cloudbase/atlas-crm
```

## Atoms Demo 平台（`/builder/`，一期 + 二期 + 三期）

平台与 Atlas CRM 共用同一个云函数、同一个 Turso 库与同一份 zip，但入口与数据完全隔离：**`/` 仍归 Atlas CRM，`/builder/` 归 Atoms Demo 平台**。

### 已实现（一期 + 二期 + 三期）

- **多用户注册 / 登录**：首次访问 `/builder/` 显示登录/注册页；邮箱 + 密码（≥ 8 位）注册，PBKDF2-SHA256 加盐哈希（120,000 次迭代），会话令牌只存 SHA-256 哈希；第一个注册用户为 `owner`，之后为 `member`。登录态保存在 `atoms_session` Cookie（`Path=/builder; HttpOnly; SameSite=Lax`，HTTPS 下加 `Secure`），接口同时兼容 `Authorization: Bearer <token>`；支持 `/api/auth/register|login|logout|me`。
- **按用户隔离**：设置、项目、版本、发布记录均按 `user_id` 隔离；访问他人项目、预览、导出、发布接口一律返回 404。公开资源仅包括静态页、模板预览（`/builder/templates/<slug>/…`）与已发布站点（`/builder/p/<slug>/…`）。
- **项目与模板**：7 套内置模板（含全栈 `atlas-crm`），可创建空白项目；项目列表、详情、重命名、删除（级联删除该项目全部 `atoms_cloud_*` 数据）、历史版本恢复（最多 12 个版本）、导出 ZIP（纯 JS 生成，无第三方库）。从模板创建或演示引擎生成 `atlas-crm` 时会自动写入云 Schema（`leads` 集合、`owner_field=owner_id`、需登录）。
- **生成引擎与多智能体流水线**：`POST /builder/api/generate` 与 `POST /builder/api/projects/:id/generate` 以 SSE 流式返回 `run / project / agent / files / done / cancelled / error` 事件，支持 `build / plan / ask` 模式与 `approve_plan`，支持取消（`POST /api/runs/:runId/cancel`、`POST /api/projects/:id/cancel`，或断开连接触发流取消），新项目在生成前/中取消或失败会自动清理，不残留空项目。引擎由设置中的 `mode` 决定：`demo` 使用离线演示引擎（7 套模板 + 修改品牌名/主题色）；`llm` 使用任意 OpenAI 兼容接口真实调用模型（规划 → 初始编码 → QA 审查 + 最多 2 轮修复 → SEO / 增长方案 → 整理文件），流式显示增量并带 8 秒 SSE 心跳；支持网络/网关中断重试与 `stream_interrupted` 错误卡片。LLM 错误（缺少 API Key、上下文超限、输出截断、空响应、鉴权失败、超时/不可达等）映射为中文可操作提示，密钥不会出现在错误或日志中。
- **预览与 HTML 注入**：`/builder/preview/:pid/…` 需登录且仅项目所有者可访问；`.html/.htm` 响应会注入 `window.__ATOMS_PROJECT__ = {id,name}`、`window.__ATOMS_RUNTIME_API__ = "/builder/runtime/preview/<pid>/api"` 与 `<script src="/builder/runtime/sdk.js"></script>`（插在 `</head>` 前，已注入不重复；`/builder/templates/*` 直出不注入）。`atlas-crm` 模板在预览中直接使用真实 Atoms Cloud 运行时注册 / 登录并读写 `leads`；其他无云 Schema 的模板仍以 `window.Atoms` 缺失时的浏览器 localStorage 模式运行。
- **完整发布与安全扫描**：`publish/check`（slug 校验、占用检查、安全扫描，含云集合 `public_write` 等风险提示）、`publish`（保存独立线上快照，slug 全局唯一）、`pause / resume / unpublish`、`publish/history`、`publish/rollback`。公开地址为 `/builder/p/<slug>/`，未知 404，暂停/取消发布 410；发布 HTML 注入 `window.__ATOMS_RUNTIME_API__ = "/builder/runtime/p/<slug>/api"` 与 SDK。发布 URL 与前端前缀一致带 `/builder`。
- **项目级 Atoms Cloud 多项目运行时**（`builder-cloud.mjs`）：每个项目独立数据（`atoms_cloud_*` 均按 `project_id` 隔离），预览与线上共享同一项目数据（恢复代码版本不回滚数据）。接口与 `app/cloud.py` 语义一致：`health`、`auth/register|login|logout|me`（项目内首个用户为 owner，PBKDF2-SHA256 120k 明文 hex 存储）、`auth/api-keys`（`atoms_sk_` 密钥只返回一次，`read/write` scopes 校验，`key_hint`）、`collections/<name>` 字段类型/必填/枚举/邮箱/长度/未知字段校验、`owner_field` 与 owner/admin 隔离、`filter.<field>` 与 `limit`（默认/上限 500）、`storage`（base64 存 Turso，单文件 ≤ 2 MB、每项目 ≤ 30 MB、公开读取 URL、key 正则校验）、`events`（props ≤ 4000）、`payments/orders`（金额计算、`idempotency_key` 重复返回 409 `duplicate_order`）与 `payments/subscriptions`（可取消）——支付明确返回中文「模拟」note，不对应真实 Stripe。未启用云的项目匹配到的云接口返回 400 `cloud_disabled`（例外：`health` 返回 `enabled:false`、`events` GET 摘要可用、`auth/me` 返回 401）。
- **运行时网关**：`GET /builder/runtime/sdk.js` 公开提供 SDK（支持显式 `window.__ATOMS_RUNTIME_API__`，保留原 `window.__ATOMS_RUNTIME_BASE__` 与 `/runtime/<pid>/api` 默认）；`/builder/runtime/preview/<pid>/api/...` 只读平台 Cookie `atoms_session` 校验平台登录与项目所有者（忽略运行时 `Authorization`，避免项目 Bearer 遮蔽平台 Cookie）；`/builder/runtime/p/<slug>/api/...` 仅发布状态 `live` 时公开可用（未知 slug 404 JSON，paused/unpublished 410 JSON `unpublished`）。
- **设置与测试连接**：`GET/PUT /builder/api/settings` 按用户持久化引擎模式（`demo` / `llm`）、服务商预设、Base URL、模型名称、Temperature、最大输出与最大输入 Tokens，以及 Vercel Token / Team / API 地址；LLM API Key 与 Vercel Token 只返回掩码（`has_key` / `key_hint` / `vercel_token_hint`）与连接摘要，支持清除已保存密钥（`clear_key` / `clear_vercel_token`）。留空 Key 时仅当服务商与 Base URL 均未变化才复用已保存 Key。`POST /builder/api/settings/test` 真实请求模型接口（支持草稿覆盖模型/服务商；缺 Key 或换服务商且未填 Key 时返回 400 `llm_config`，不会发出空 Key 请求），返回延迟、模型与回复样例。`cloud_phase` 为 `{phase: 3, engine: "llm+demo", llm_enabled: true, deploy_enabled: true, project_cloud_enabled: true, project_cloud_runtime: "turso", note}`。
- **Vercel 部署**（`builder-integrations.mjs`）：`POST /builder/api/integrations/vercel/test` 真实请求 `GET /v2/user` 验证 Token 与 Team，错误 Token 映射为中文 `Vercel 鉴权失败` 且不回显 Token。`GET /builder/api/projects/:id/deploy` 返回 Vercel 连接摘要（Token 仅掩码）、Turso 状态与部署历史。`POST …/deploy/vercel` 支持 `dry_run: true`（只生成部署包，不调用 Vercel API）与真实部署（`mode: "live"`）：优先使用**已发布快照**（未发布时使用当前版本），注入运行时 SDK 与 `atoms_config.json`、`vercel.json`、`DEPLOY.md`、`atoms-sdk.js`，启用云的项目还会附带 Python 云函数 `api/atoms.py`、`_atoms/*.py`、`requirements.txt`；云端部署包只在内存生成（`bundle_dir: null`，不落盘）。真实部署会创建/复用 Vercel 项目、在项目配置了外部 Turso 时写入加密环境变量 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`（失败收集在 `warnings` 中）、提交 production 部署并记录历史（最多 10 条）；若未配置 Token 则返回 `mode: "dry_run"`，不会声称已上线。`GET …/deploy/vercel/status` 刷新并持久化部署状态。
- **项目级外部 Turso 同步**（`builder-integrations.mjs`）：`PUT /builder/api/projects/:id/deploy/turso` 保存该项目的 Turso URL / Token / 模式（写入 `atoms_project_integrations`），保存前先执行 `SELECT 1` 校验连通，Token 不会出现在任何 API 响应或项目详情中；更换 URL 时必须重新填写 Token，不会把旧 Token 发往新地址。`POST …/deploy/turso/test` 真实连接、建表并返回远端 8 张表行数；`POST …/deploy/turso/sync` 把**平台托管运行时数据**（`atoms_cloud_*` 按 `project_id` 过滤）映射后按主键 `INSERT OR REPLACE` 批量 40 条写入外部 Turso 的 8 张表并回读行数（不会删除远端多出的记录）；`POST …/deploy/turso/mode` 仅记录项目模式（`local` / `turso`）；`DELETE …/deploy/turso` 清除配置与同步统计。**云端诚实语义**：项目预览与发布站点的运行时读写始终由平台 Turso 的 `atoms_cloud_*` 提供；外部 Turso 是同步备份与 Vercel 部署目标，云端 `mode` 只是配置记录，界面与 note 会明确说明，不会声称云端预览直接读写外部 Turso。
- **项目导入接口**：`POST /builder/api/import/project`（需平台登录）供本地迁移脚本使用，保留原项目 ID（空闲时）/版本快照/云 Schema/团队工件/消息，`--with-publish` 时恢复 live 快照与 slug（冲突自动改名并警告），`overwrite: true` 可覆盖同账号同 ID 项目（同时清理项目级外部 Turso 配置）；不导入 `deploy/`、`integrations.json`、`cloud.sqlite3` 等本地产物。
- **健康检查**：`GET /builder/api/health` 返回 `{ok, service:"atoms-builder", app, version, phase:3, runtime:"cloudbase", engine:"llm+demo", llm:true, deploy:true, auth:"multi-user", project_cloud:true, database:"turso"|"unconfigured", time}`。

### 本地 4 个项目迁移（`migrate-local.mjs`）

`cloudbase/atlas-crm/migrate-local.mjs` 是零依赖 Node 运维脚本（**不打包进 zip**），读取仓库 `data/projects/*/meta.json`、`site/`、`versions/`，忽略 `deploy/`、`integrations.json`、`cloud.sqlite3`、`__pycache__`，默认只做 dry-run（不连接目标、不写入）：

```bash
# 1) dry-run：查看 4 个项目的版本/云/发布状态与请求体大小（不联网）
node cloudbase/atlas-crm/migrate-local.mjs

# 2) 写入线上平台（需要目标平台的已有账号；密码建议用环境变量传入，避免留在 shell 历史）
ATOMS_EMAIL="you@example.com" ATOMS_PASSWORD="..." \
  node cloudbase/atlas-crm/migrate-local.mjs \
  --target "https://<你的 CloudBase 默认域名>" --with-publish --apply
```

- 脚本只调用 `/builder/api/auth/login`、`/api/auth/me`、`/api/import/project`，**不访问 CRM 表、不读取 `.secrets/`**；目标必须是 `https://`（仅本机模拟允许 `http://localhost` / `http://127.0.0.1`）。
- 不加 `--with-publish` 时不恢复本地发布状态（导入后为未发布）；加 `--with-publish` 时 `p_9211f66694` 的 live 快照与 slug `atlas-crm-pyt3414948` 会一并恢复（slug 被占用则自动加后缀并在输出中警告）。
- 4 个本地项目都很小（每个请求体 < 200 KB），不会触及云函数 2 MB 请求体上限；导入后运行时数据从空开始（本地 `cloud.sqlite3` 不迁移）。
- 重复导入默认遇到同 ID 冲突会分配新 ID 并提示；`--overwrite` 覆盖同账号下的同 ID 项目；`--only <id,...>` 可只迁移指定项目。`--target` 写到 `/builder` 前缀会自动处理。

### 三期能力边界与诚实语义

- **真实 LLM 调用**：支持 OpenAI 兼容 `/chat/completions` 的 SSE 流式输出与纯 JSON 回退；`response_format` 不被支持时自动去掉重试，`max_tokens` 超限时按 400 提示降档重试；非 JSON 输出自动尝试修复；多智能体流水线使用真实团队工件（`prd / architecture / qa / seo / growth`）并保存项目版本。上下文超限（`llm_context`）、输出截断（`llm_truncated`）、内容过滤（`llm_filtered`）、空响应（`llm_empty`）、超时（`llm_timeout`）、不可达（`llm_unreachable`）、鉴权/服务错误（`llm_error`）均映射为中文提示，错误信息中的密钥会被脱敏。单次模型请求（含流式读取）默认超时为 **600 秒**（可在代码中通过 `streamChat` 的 `timeout` 选项覆盖）；整个多阶段流水线连续占用同一个云函数调用，若函数超时配置过短（如默认 60 秒）或被网关/平台在 900 秒上限处切断，会遇到 `stream_interrupted`，可重试、精简需求、先只规划再批准分两步执行，或在控制台调大函数超时（详见「错误可见性与诊断」）。
- **Vercel 部署边界**：部署包只包含已发布快照（未发布时使用当前版本），入口为 `POST /builder/api/projects/:id/deploy/vercel`；云端不落盘（`bundle_dir: null`），上传采用 inline base64 文件，受 Vercel 请求大小限制（定位为小型静态站点）。部署历史最多保留 10 条；未配置 Token 时只生成部署包（`dry_run`），不会声称部署成功；真实 Vercel 返回的鉴权、配额、构建错误会如实返回或记入 `warnings`。
- **外部 Turso 同步边界**：项目级 URL/Token/模式保存在平台库 `atoms_project_integrations` 表，Token 只在服务端；同步只做 `INSERT OR REPLACE`，不删除远端记录、不做 schema 迁移、不提供跨库事务。外部 Turso 的 `objects / api_keys / orders` 等表存在唯一约束，多个项目同步到同一个外部库时可能触发约束错误（返回 `integrity` 400），需要为项目使用独立外部库或自行清理冲突数据。`syncToTurso` 会先创建/补齐平台运行时 8 张表结构再写入。
- **云端与本地语义差异**：本地 Python 版的 `turso` 模式会让本地预览运行时直接读写 Turso；云端版的预览与发布运行时始终读写平台托管数据库（`atoms_cloud_*`），外部 Turso 作为同步备份与 Vercel 部署目标，云端 `mode` 仅记录配置意愿，界面与接口 note 都明确说明这一点。删除项目或清空 Turso 配置不会删除外部 Turso 中已同步的数据。
- **对象存储与支付边界**：平台项目运行时对象以 base64 存 Turso（单文件 ≤ 2 MB、每项目 ≤ 30 MB，请求体上限对 `POST …/api/storage` 放宽到 3 MB 以容纳 base64 编码；其他接口仍为 2 MB）；支付为本地模拟（订单直接 `succeeded`、订阅 30 天、不对应真实扣款）。
- **运行限制**：进行中的生成任务与取消表（`activeRuns` / `busyProjects`）保存在云函数实例内存中，仅在单实例内有效；CloudBase 免费体验版可能出现冷启动、多实例或长连接网关超时，且每月约 3,000 资源点，不建议公开多人长期使用。`scf_bootstrap` 与 `server.mjs` 已按流式 SSE 透传（`flushHeaders`、`setNoDelay`、服务端每 8 秒发送 `: keepalive` 心跳、`res close` 时销毁流触发取消），但实际长连接表现仍需在真实云端实测。

### 数据库表（均在同一个 Turso 库中，自动创建）

平台新增表全部使用 `atoms_` 前缀，首次平台/运行时请求时由 `ensureSchema` 以多语句 pipeline 自动创建；**不会修改、清空或重建 CRM 现有的 `users / sessions / records / events / objects / api_keys / orders / subscriptions` 表**：

- `atoms_users`（邮箱、PBKDF2 密码哈希、昵称、角色 owner/member）
- `atoms_sessions`（会话令牌 SHA-256 哈希、过期时间）
- `atoms_settings`（按用户的设置 JSON）
- `atoms_projects`（项目元数据、标题、引擎、工作流、团队工件、版本号、发布状态、云 Schema）
- `atoms_versions`（项目代码版本快照，最多保留 12 个）
- `atoms_publishes`（项目当前发布记录：slug、状态、线上快照）
- `atoms_publish_versions`（已发布的线上快照历史，最多保留 10 个，用于回滚）
- `atoms_project_integrations`（项目级外部 Turso 配置：`project_id` 主键、`user_id`、`turso_url`、`turso_token`、`turso_mode`、`updated_at`；删除项目 / 覆盖导入时清理，接口不返回 Token）
- `atoms_cloud_users` / `atoms_cloud_sessions` / `atoms_cloud_records` / `atoms_cloud_events` / `atoms_cloud_objects` / `atoms_cloud_api_keys` / `atoms_cloud_orders` / `atoms_cloud_subscriptions`（项目级 Atoms Cloud 运行时数据，全部带 `project_id`，删除项目时级联清理；对象内容以 base64 存 `data_b64`）

### 平台接口一览（前缀 `/builder`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/builder` | 308 重定向到 `/builder/` |
| GET | `/builder/`、`/builder/static/…` | 平台 SPA 与烘焙静态资源 |
| GET | `/builder/api/health` | 平台健康检查（无需登录，不访问 Turso） |
| POST | `/builder/api/auth/register\|login\|logout`、GET `/api/auth/me` | 注册 / 登录 / 登出 / 当前用户 |
| GET | `/builder/api/bootstrap` | 启动数据：应用信息、当前用户、设置、7 个模板、项目列表 |
| GET / PUT | `/builder/api/settings` | 读取 / 保存当前用户设置（`demo` / `llm` 引擎、模型参数、Vercel Token/Team/API 地址；密钥只返回掩码） |
| POST | `/builder/api/settings/test` | 测试连接真实 LLM（支持草稿覆盖模型/服务商；缺 Key 返回 400 `llm_config`） |
| GET | `/builder/api/templates` | 模板列表（含 `/builder/templates/<slug>/index.html` 预览地址） |
| GET / POST | `/builder/api/projects` | 列出项目 / 创建项目（`{template}` 从模板创建，或 `{title}` 建空白项目） |
| GET / DELETE | `/builder/api/projects/:id` | 项目详情 / 删除项目（级联清理该项目云运行时数据） |
| POST | `/builder/api/import/project` | 导入本地项目（迁移脚本使用；可带 `publish` / `overwrite`） |
| POST | `/builder/api/generate` | 新建项目并 SSE 演示生成 `{prompt, mode, approve_plan}` |
| POST | `/builder/api/projects/:id/generate` | 在已有项目上 SSE 生成 |
| POST | `/builder/api/runs/:runId/cancel`、`/api/projects/:id/cancel` | 取消进行中的生成 |
| POST | `/builder/api/projects/:id/messages` | 持久化一条生成失败消息（仅追加 `role:"assistant"` 的错误记录，不创建版本；2 分钟内相同错误自动去重） |
| DELETE | `/builder/api/projects/:id/messages/:mid` | 删除一条失败消息（重试或人工移除时调用；非错误消息返回 400 `invalid_operation`） |
| POST | `/builder/api/projects/:id/rename\|restore` | 重命名 / 恢复历史版本 |
| GET | `/builder/api/projects/:id/export` | 导出当前项目 ZIP |
| GET | `/builder/api/projects/:id/publish` | 当前发布记录与历史 |
| POST | `/builder/api/projects/:id/publish/check` | slug 校验、占用检查与安全扫描 |
| POST | `/builder/api/projects/:id/publish` | 发布 / 更新线上快照 `{slug, force}` |
| POST | `/builder/api/projects/:id/publish/pause\|resume\|unpublish` | 暂停 / 恢复 / 取消发布 |
| GET | `/builder/api/projects/:id/publish/history` | 发布历史 |
| POST | `/builder/api/projects/:id/publish/rollback` | 回滚线上到历史版本 `{version}` |
| GET | `/builder/api/projects/:id/deploy` | 部署与数据库状态（Vercel 连接摘要/历史、Turso 状态、部署包可用性、云端诚实 note） |
| POST | `/builder/api/integrations/vercel/test` | 测试 Vercel Token/Team（真实请求 `GET /v2/user`，不回显 Token） |
| POST | `/builder/api/projects/:id/deploy/vercel` | 生成部署包（`dry_run: true`）或真实部署到 Vercel（`mode: "live"`；无 Token 返回 `dry_run`） |
| GET | `/builder/api/projects/:id/deploy/vercel/status` | 刷新并持久化 Vercel 部署状态 |
| PUT / DELETE | `/builder/api/projects/:id/deploy/turso` | 保存（先 `SELECT 1` 校验，换 URL 需重填 Token）/ 清除项目外部 Turso 配置 |
| POST | `/builder/api/projects/:id/deploy/turso/test` | 测试外部 Turso 连接、建表并返回 8 张表行数 |
| POST | `/builder/api/projects/:id/deploy/turso/sync` | 将平台托管运行时数据 `INSERT OR REPLACE` 同步到外部 Turso |
| POST | `/builder/api/projects/:id/deploy/turso/mode` | 记录项目数据库模式（`local` / `turso`；云端仅记录，不改变托管数据库读写） |
| GET | `/builder/preview/:pid/…` | 项目实时预览（需登录且为所有者；HTML 注入运行时） |
| GET | `/builder/templates/:slug/…` | 模板默认预览（公开，不注入运行时） |
| GET | `/builder/p/:slug/…` | 已发布站点（公开；未知 404，暂停/取消发布 410；HTML 注入运行时） |
| GET | `/builder/runtime/sdk.js` | 运行时 SDK（公开） |
| ANY | `/builder/runtime/preview/:pid/api/…` | 预览运行时（平台 Cookie 登录且为所有者） |
| ANY | `/builder/runtime/p/:slug/api/…` | 发布运行时（仅 live 公开；paused/unpublished 410 JSON，未知 404 JSON） |

### 错误可见性与诊断（一期/二期增强，三期延续）

- **请求 ID**：`server.mjs` 为每个请求生成 `req_…` 并回传 `X-Request-Id`；平台错误 JSON 统一包含 `error.request_id`，日志前缀 `[builder] request failed (request_id=…)` / `[builder] generation failed (request_id=…, project_id=…)` 可用同一 ID 在 CloudBase 日志中检索。完整堆栈只写日志，不返回给浏览器；`internal` 错误在 SSE 中附带简短异常信息与请求 ID。
- **错误卡片**：生成失败时对话中显示错误卡片（保留原有视觉风格），包含错误信息、中文错误码说明、HTTP 状态、请求 ID、时间戳，以及「重试」「复制错误详情」按钮（复制内容含时间、错误码、请求 ID、项目、页面与浏览器信息）。
- **流中断排查（`stream_interrupted`）**：错误卡片里的请求 ID 通常是 CloudBase 网关传入的 UUID 形式 `x-request-id`（不是服务端 `req_…`）。若在云函数日志里按该 ID 找不到 `[builder] generation failed` / `[builder] request failed` 记录，说明函数实例在发出终止事件前已被终止（最常见是**云函数超时时间过短**）。处理：控制台把 `atlas-crm` 云函数的超时时间调到 **60 秒**；同时演示流水线的模拟等待已整体压缩（约 1 秒），服务端每 8 秒发送 SSE 注释心跳 `: keepalive` 防止网关空闲断连；新项目流在写回任何内容前中断时，前端会自动清理服务端留下的空占位项目。
- **持久化**：服务端在 SSE 流内失败时直接写入项目 `messages`；客户端在网关/网络/非 SSE 响应等流外失败时调用 `POST /builder/api/projects/:id/messages` 补写（同一错误自动去重）。刷新页面或重新打开项目后错误卡片仍在；重试成功或手动重试时删除对应错误记录。新项目在保存前失败时错误暂存于浏览器 `sessionStorage`，刷新 `#/app/new` 不会丢失。
- **落地页与移动端**：模板创建等落地页操作失败时，除 8 秒错误 toast 外，顶部显示可关闭的持久错误横幅（含错误码 / HTTP 状态 / 请求 ID）；窄屏（≤980px）生成失败会自动切回「对话」标签，错误卡片不会被预览面板遮挡。
- 静态资源（JS/CSS）改为 `Cache-Control: no-cache`，避免浏览器继续使用旧前端而看不到新的错误提示（HTML 仍为 `no-store`）。

### 本地离线验证（模拟 Turso，未接触线上库）

- 构建：`py -3 cloudbase\atlas-crm\build.py` 生成 `dist/atlas-crm/` 与约 385 KB（12 个文件）的 `dist/atlas-crm-cloudbase.zip`；所有产物 `node --check` 通过；zip 内 `scf_bootstrap` 权限 0755、LF 行尾，不含 `.secrets` / `data` / `__pycache__`。
- 一期回归（`builder-test.mjs`）：**99 项通过，0 失败**。覆盖 `/builder` 重定向、静态资源、健康检查（phase 3）、注册/登录/Cookie/登出/令牌吊销、401、`/api/bootstrap`、设置校验（`llm` 缺 Key 返回 400、Vercel Token 只返回 hint、`cloud_phase` 三期）、模板创建、项目 CRUD/重命名/恢复/导出 ZIP、SSE 事件顺序与内容、取消与新项目清理、多用户隔离、发布 check/publish/pause/resume/unpublish/历史/回滚、公开站点 404/410、预览鉴权与越权 404、部署状态与 dry-run、应用重启后会话与项目持久化、仅新增 `atoms_*` 表且不产生意外表。
- 二期接口端到端（`builder-phase2-test.mjs`）：**153 项通过，0 失败**。覆盖 SDK 与预览/发布 HTML 注入、模板不注入、预览网关 Cookie 校验（Bearer 不绕过、非所有者 404）、项目级运行时全部接口与状态码（health/schema、注册登录登出 me、首个用户 owner、API Key 与 scopes、集合 CRUD/字段校验/owner 隔离/admin 权限/filter/limit、对象存储上传/公开读取/隔离/重复/删除、事件与汇总、模拟订单与幂等 409、订阅与取消）、2 MB 对象上传与 2 MB 平台请求体 413 边界、发布运行时共享数据与暂停/取消发布 410、未知 slug 404、多项目隔离、未启用云项目 `cloud_disabled` 例外语义、删除项目级联清理云表、4 个本地项目迁移（dry-run、导入、版本/团队工件/云 Schema/live 快照恢复、ID 冲突重映射与 `--overwrite`、导入后线上运行时真实注册与线索 CRUD）。
- 三期接口端到端与模块单测（`builder-phase3-test.mjs`）：**148 项通过，0 失败**（本地 Mock OpenAI + Mock Vercel + 独立临时模拟平台/外部 Turso，未接触线上库或真实外部服务）。覆盖 LLM 流式/JSON 回退、`response_format`/`max_tokens` 400 重试、超时/不可达/截断/空响应/内容过滤/上下文超限错误映射、JSON 围栏/think/尾逗号/嵌入对象解析与自动修复、规划/编码/QA 修复轮次（`alex-repair-1`、`david-qa-2`）/SEO/增长全流水线、局部修改只报变更文件、`NO_CHANGE` 不升版本、仅规划（`plan_ready`、version 0）→ `approve_plan` 复用计划、问答模式、取消不升版本、SSE 流内错误脱敏与持久化、新项目失败清理；设置保存与脱敏（API Key/Vercel Token 仅服务端、`resolveRuntimeSettings` 换服务商不复用旧 Key）、`/api/settings/test`（草稿模型覆盖、复用已存 Key、401 脱敏）；Vercel 连接测试/manual token 错误、dry-run 不调用 API、live 部署（已发布快照优先、bundle 含 `vercel.json`/`atoms_config.json`/`DEPLOY.md`/`atoms-sdk.js`/`api/atoms.py`/`_atoms/*`/`requirements.txt`、注入 SDK、写 `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` 环境变量、历史与状态刷新、409 复用已有项目、无 Token 不写环境变量）；外部 Turso 配置校验（未配置 400、缺 Token 400、换 URL 不复用 Token）、连通测试建表、通过预览运行时写入 `atoms_cloud_*` 后同步（users/records/events/api_keys 计数、外部 SQLite 行数与列映射、事件 integer id、二次同步幂等不重复）、模式切换诚实 note、断开保留 Vercel 历史、多用户越权 404；演示引擎回退仍可用与前端静态文案无二期/三期占位字样。
- 浏览器端到端（`builder-browser-test.mjs`，无头 Edge）：**32 项通过，0 失败**。除 UI 流程（注册/登录、落地页 7 模板与三期能力文案、SSE 生成、发布、部署卡片展示真实 Vercel/Turso 集成与云端托管数据库说明、退出重登）外，还覆盖：`atlas-crm` 模板预览注入 `window.Atoms` 与预览 API base、界面注册成为 owner 并由运行时写入 4 条示例线索、界面新增客户写入 Turso、刷新预览后会话与线索仍在、发布后线上页面注入发布 API base、线上运行时登录读取共享数据、线上站点注册第二用户为 member 且看不到 owner 线索。
- 错误可见性接口测试（`error-visibility-test.mjs`）：**21 项通过，0 失败**。覆盖错误 JSON 与响应头 `request_id`、非法 JSON、413、静态资源 `no-cache`、错误消息追加 / 去重 / 持久化 / 越权 404 / 非错误消息禁止删除 / 删除、SSE 流内 `busy` 错误由服务端持久化并携带 `request_id` 与 `message_id`、客户端重复上报自动去重。
- 错误可见性浏览器端到端（`local-ui-error-test.mjs`，无头 Edge）：**16 项通过，0 失败**。覆盖强制 500 后错误卡片可见且含错误码 / 请求 ID / HTTP 状态、复制与重试按钮、客户端补写错误消息到项目、刷新后错误卡片仍在、重试成功后移除错误记录、落地页模板创建失败显示可关闭横幅、移动端失败自动切回对话标签、无未捕获异常。
- 引擎模糊测试（`fuzz-engine.mjs`）：**204 组输入 0 失败**（Nova / Atlas CRM 模板的 build/plan/ask 异常输入）。
- Python 侧 `py -3 -m unittest discover -s tests`：17 组测试通过（模板文案与本地版行为未破坏）。
- **未使用线上/共享 Turso 跑任何平台测试**；线上 CRM 已有真实数据，更新 zip 不会清空数据。

## 本地验证记录（CRM 历史记录，非云端部署）

- 构建：`py -3.11 cloudbase/atlas-crm/build.py` 生成 `dist/atlas-crm/` 与 `dist/atlas-crm-cloudbase.zip`（早期 CRM 版本为 52,502 字节；当前含平台三期版本约 385 KB）；zip 内 `scf_bootstrap` 权限 `0755`、LF 行尾、shebang `#!/bin/bash`，按云函数 V2 方式通过 `command -v node` 解析 PATH 中的 `node` 启动 `server.mjs`（找不到时回退探测 `/var/lang/node*/bin/node`），不含 `.secrets` / `__pycache__` / `.pyc`。
- **首次云端上传后的启动报错与修复（2026-12-30）**：上传旧启动脚本后云端返回 `INSTANCE_BOOT_FAILED ... ./scf_bootstrap: line 6: /var/lang/node24/bin/node: No such file or directory`（exit status 127）。原因是旧脚本硬编码了云函数 V1 文档里的绝对路径 `/var/lang/node24/bin/node`，但云函数 V2 运行环境不提供该路径；CloudBase 云函数 V2 官方示例的 `scf_bootstrap` 写法是 `exec node index.js`（使用运行时 PATH 中的 `node`）。现已改为 V2 方式并保留 `/var/lang/node*/bin/node` 回退探测；重新上传修复后的 zip 后，云端 `/healthz` 返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}`，用户完成注册/登录、写入数据并确认成功。
- 本地启动同一份 `dist/atlas-crm/server.mjs`（`HOST=127.0.0.1 PORT=8793`，早期 CRM 版本连接真实 Turso）：使用本机临时便携 Node.js **22.24**（没有本地 Node.js 24；用到的 `node:http`、`fetch`、`Request`/`Response`、`crypto.subtle`、`atob/btoa` 在 Node 22 与 24 均可用）。**云端 Node.js 24 运行时已由用户实际上传部署验证**：`/healthz` 成功返回，并完成登录与写入。
- 新的 `scf_bootstrap` 已在本机用 Git Bash + 便携 Node 实际执行验证（通过 PATH 找到 `node`，`/healthz` 返回 `runtime: "cloudbase"`、`database: "turso"`）。
- 接口冒烟 `node cloudbase/atlas-crm/test-smoke.mjs`（历史记录：`ATLAS_TEST_BASE_URL=http://127.0.0.1:8793`，当时库内为空）：**102 项通过，0 失败**；**该脚本会删除所有表的数据，线上库已有真实 CRM 数据，禁止对线上或共享库运行**。>2 MB 请求体返回 HTTP 413 `payload_too_large`。
- 无头 Edge 浏览器端到端（历史记录）：注册 → 自动生成 4 条示例线索 → 弹窗新建线索 → 刷新后会话与线索仍在（真实 Turso）→ 通过 `[data-edit]` 修改阶段为「已成交」并改金额 → 退出登录回到登录页 → 控制台零错误，**13 项通过，0 失败**。
- `py -3.11 -m unittest discover -s tests`：17 组离线测试通过。

> **警告**：`test-smoke.mjs` 假定数据库初始为空并会**删除所有表的数据**。当前线上 Turso 已有真实 Atlas CRM 用户、会话与线索数据，**不要运行 `test-smoke.mjs`，不要清表或重置**。后续要验证平台，请使用独立临时 mock 库或另建测试库。

## 上线后需要你重点确认的事项

- `/healthz` 是否返回 `runtime: "cloudbase"`、`database: "turso"`，未配置环境变量时会显示 `unconfigured`；
- 默认域名打开时是否出现访问提示中间页，点击后是否正常进入应用；
- 注册 / 登录 / 线索增删改 / 刷新后持久化是否正常完成，以及实际响应时间（国内 → 东京 Turso 的跨境延迟）；
- 控制台「套餐用量」中资源点扣除速度与剩余额度、HTTP 网关调用与外网出流量如何计入；
- 环境有效期与续期提醒。

以上只能在真实 CloudBase 环境中确认，本仓库不会预先声称已经通过。
