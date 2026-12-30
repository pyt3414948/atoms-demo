# Atlas CRM 客户管理 · 腾讯云 CloudBase HTTP 云函数版（Node.js 24 / 云函数 V2）

这是由 Atoms Demo 生成并发布的 **Atlas CRM** 全栈应用，面向国内访问的 **腾讯云开发 CloudBase 免费体验版（¥0）** 的适配包。整个后端只有一个 Node.js 标准库 HTTP 服务 `server.mjs`：用 `node:http` 监听 `0.0.0.0:9000`，把请求交给共享的纯 JS Atlas CRM 运行时 `worker.mjs`（与 Cloudflare Workers 版同一份源码），同时托管已发布静态页面与 `/api/atoms?p=…` 云运行时，所有业务数据保存在你的真实 **Turso** 数据库。

> **为什么是 Node.js 24**：新建的 CloudBase 环境使用 **云函数 V2**，官方只支持 **Node.js 24**（`Nodejs24.11` / `Nodejs24.14`），不再支持 Python 等运行时；所以本包不再使用 Python，而是复用 `cloudflare/atlas-crm/src/worker.js` 这份纯 JS 运行时（WebCrypto SHA-256/PBKDF2、Fetch API 访问 Turso）。
>
> **当前状态（2026-12-30）**：已部署到用户的 **CloudBase 云函数 V2 免费体验版环境**。云函数 `/healthz` 返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}`，用户已通过云端默认地址完成登录与数据写入并反馈成功。本机也用 `dist/atlas-crm/` + 真实 Turso 跑通接口冒烟与浏览器端到端。**之前生成的 Python 版 zip 和硬编码 V1 绝对路径的旧 zip 均已作废，当前 `dist/atlas-crm-cloudbase.zip`（约 52 KB）为修复后的 V2 版本。**

## 目录

```
cloudbase/atlas-crm/
├─ server.mjs                 # Node.js 入口：node:http 监听 0.0.0.0:9000，转成 Fetch Request 调 worker.fetch
├─ scf_bootstrap              # 启动脚本（#!/bin/bash、LF；按云函数 V2 方式用 PATH 中的 node 启动 server.mjs，带 /var/lang 回退探测）
├─ package.json               # ESM 标记（无任何 npm 依赖）
├─ build.py                   # 生成 dist/atlas-crm/ 与 dist/atlas-crm-cloudbase.zip（dist/ 已被 .gitignore 忽略）
├─ deploy.py                  # 可选 CLI 部署脚本（仅 Linux / macOS / WSL 使用）
├─ test-smoke.mjs             # 真实 Turso HTTP 冒烟测试（102 项，跑完清理自己创建的数据）
├─ cloudbaserc.example.json   # CloudBase CLI 配置示例（Nodejs24.11，占位符，无凭证）
└─ README.md
```

共享运行时源码：`cloudflare/atlas-crm/src/worker.js`（`build.py` 会把静态页面与 `atoms_config.json` 内嵌进去，并把 `runtime` 标记为 `cloudbase`）。

构建产物（`dist/` 已被 `.gitignore` 忽略，可随时由 `build.py` 重建）：

```
dist/atlas-crm/                    # 云函数代码目录（上传 zip 时根目录直接是这些文件）
  scf_bootstrap                    # 权限 0755，LF 行尾
  package.json
  server.mjs
  worker.mjs                       # 内嵌静态页面 + 运行时，约 181 KB
dist/atlas-crm-cloudbase.zip       # 可直接上传控制台的压缩包（约 52 KB）
```

## 架构与安全

| 部分 | 实现 |
| --- | --- |
| 静态页面 | `worker.mjs` 内嵌五个已发布静态文件（HTML/JS/CSS/SVG），只按精确路径返回；其他路径一律 404，不会暴露 `server.mjs`、`worker.mjs`、`package.json`、`scf_bootstrap` 或任何配置 |
| 云运行时 | `/api/atoms?p=<runtime path>`，与 Vercel / Render / Cloudflare 版的认证、集合 CRUD、事件、API Key、模拟支付一致 |
| 数据库 | 真实 Turso（`libsql://` 自动转为 `https://`，走 SQL-over-HTTP `/v2/pipeline`），首次调用自动建 8 张表 |
| 凭证 | 只从云函数环境变量 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 读取，不写进代码、配置、zip 或仓库；`build.py` 在打包前会扫描是否误嵌入凭证 |
| 入口 | `scf_bootstrap` 按云函数 V2 官方示例通过 PATH 中的 `node` 启动 `server.mjs`（`command -v node`；找不到时再回退探测 `/var/lang/node*/bin/node`），不硬编码 V1 的 `/var/lang/node24/bin/node`；设置 `HOST=0.0.0.0`、`PORT=9000`；`server.mjs` 只使用 Node 内置模块 `node:http`，**没有任何 npm 依赖**，无需安装依赖 |
| 健康检查 | `GET /healthz` 不访问 Turso，返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}` |

云端仍不提供对象存储（`/storage` 返回 HTTP 501 `storage_remote_unsupported`），支付为模拟；业务数据（用户、会话、线索等）全部在真实 Turso。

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

产物为 `cloudbase\atlas-crm\dist\atlas-crm-cloudbase.zip`（约 52 KB，根目录直接是 `scf_bootstrap`、`package.json`、`server.mjs`、`worker.mjs` 四个文件，没有嵌套父目录；`scf_bootstrap` 在 zip 内权限 0755、LF 行尾，使用 V2 运行时 PATH 中的 `node` 启动）。修改 `render/atlas-crm/` 的页面或 `cloudflare/atlas-crm/src/worker.js` 后，需要重新运行 `build.py` 再上传。构建只需本机 Python 3.11，**不需要本机安装 Node.js**。

### 3. 在控制台创建 / 上传云函数

1. 进入 CloudBase 控制台 → 云函数 → 新建云函数，类型选 **HTTP 云函数**（如果只看到普通云函数，也可先建普通云函数，再在「HTTP 访问服务」里把路径 `/` 关联到它），名称如 `atlas-crm`。
2. 运行环境选控制台提供的 **Node.js 24**（如 `Nodejs24.11` / `24.14`；V2 只有 Node.js 24 可选，这是正常的）。
3. 规格 / 超时按免费体验版允许的默认值即可；如果控制台允许选择超时，可先保持较小值，实测后再调整。
4. 代码上传方式选 **上传 ZIP 包 / 通过代码包创建**，选择 `dist\atlas-crm-cloudbase.zip`。不要上传 `dist\atlas-crm\` 的上一级目录，否则 zip 根目录不对、`scf_bootstrap` 无法启动。
5. 在函数配置 → **环境变量** 中添加：
   - `TURSO_DATABASE_URL`：填 `.secrets\turso_url.txt` 的完整内容（`libsql://…` 或 `https://…` 均可）；
   - `TURSO_AUTH_TOKEN`：填 `.secrets\turso_token.txt` 的完整内容。
   - 不要把凭证贴进聊天、截图或提交到 Git。
6. 创建 / 开启 **HTTP 访问**（公网访问，路径 `/`，鉴权选「免鉴权 / 公开访问」；若使用「HTTP 访问服务」，新增一条路径 `/` 指向 `atlas-crm` 函数）。
7. 打开控制台给出的默认访问地址，应看到 Atlas CRM 登录页。可先访问 `GET https://<你的地址>/healthz`，预期返回 `runtime: "cloudbase"`、`database: "turso"`。
8. 用浏览器注册一个账号（首个注册用户为 owner / 管理员），添加一条线索并刷新页面确认写入真实 Turso。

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

## 本地验证记录（已完成，非云端部署）

- 构建：`py -3.11 cloudbase/atlas-crm/build.py` 生成 `dist/atlas-crm/`（`package.json`、`scf_bootstrap`、`server.mjs`、`worker.mjs`）与 `dist/atlas-crm-cloudbase.zip`（52,502 字节）；zip 内 `scf_bootstrap` 权限 `0755`、LF 行尾、shebang `#!/bin/bash`，按云函数 V2 方式通过 `command -v node` 解析 PATH 中的 `node` 启动 `server.mjs`（找不到时回退探测 `/var/lang/node*/bin/node`），不含 `.secrets` / `__pycache__` / `.pyc`。
- **首次云端上传后的启动报错与修复（2026-12-30）**：上传旧启动脚本后云端返回 `INSTANCE_BOOT_FAILED ... ./scf_bootstrap: line 6: /var/lang/node24/bin/node: No such file or directory`（exit status 127）。原因是旧脚本硬编码了云函数 V1 文档里的绝对路径 `/var/lang/node24/bin/node`，但云函数 V2 运行环境不提供该路径；CloudBase 云函数 V2 官方示例的 `scf_bootstrap` 写法是 `exec node index.js`（使用运行时 PATH 中的 `node`）。现已改为 V2 方式并保留 `/var/lang/node*/bin/node` 回退探测；重新上传修复后的 zip 后，云端 `/healthz` 返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}`，用户完成注册/登录、写入数据并确认成功。
- 本地启动同一份 `dist/atlas-crm/server.mjs`（`HOST=127.0.0.1 PORT=8793`，连接真实 Turso）：使用本机临时便携 Node.js **22.24**（没有本地 Node.js 24；用到的 `node:http`、`fetch`、`Request`/`Response`、`crypto.subtle`、`atob/btoa` 在 Node 22 与 24 均可用）。**云端 Node.js 24 运行时已由用户实际上传部署验证**：`/healthz` 成功返回，并完成登录与写入。
- 新的 `scf_bootstrap` 已在本机用 Git Bash + 便携 Node 实际执行验证（通过 PATH 找到 `node`，`/healthz` 返回 `runtime: "cloudbase"`、`database: "turso"`）。
- 接口冒烟 `node cloudbase/atlas-crm/test-smoke.mjs`（`ATLAS_TEST_BASE_URL=http://127.0.0.1:8793`，真实 Turso）：**102 项通过，0 失败**；结束后所有表清空为 0 行。>2 MB 请求体返回 HTTP 413 `payload_too_large`。
- 无头 Edge 浏览器端到端（同一本地地址）：注册 → 自动生成 4 条示例线索 → 弹窗新建线索 → 刷新后会话与线索仍在（真实 Turso）→ 通过 `[data-edit]` 修改阶段为「已成交」并改金额 → 退出登录回到登录页 → 控制台零错误，**13 项通过，0 失败**。
- `py -3.11 -m unittest discover -s tests`：17 组离线测试通过。

在云端部署后，可以用同一个冒烟脚本指向真实地址验证（注意：脚本假定数据库初始为空，并会**删除所有表的数据**，请只在刚部署、库内为空时运行）：

```powershell
$env:ATLAS_TEST_BASE_URL='https://<你的 CloudBase 默认访问地址>'
node cloudbase\atlas-crm\test-smoke.mjs
```

## 上线后需要你重点确认的事项

- `/healthz` 是否返回 `runtime: "cloudbase"`、`database: "turso"`，未配置环境变量时会显示 `unconfigured`；
- 默认域名打开时是否出现访问提示中间页，点击后是否正常进入应用；
- 注册 / 登录 / 线索增删改 / 刷新后持久化是否正常完成，以及实际响应时间（国内 → 东京 Turso 的跨境延迟）；
- 控制台「套餐用量」中资源点扣除速度与剩余额度、HTTP 网关调用与外网出流量如何计入；
- 环境有效期与续期提醒。

以上只能在真实 CloudBase 环境中确认，本仓库不会预先声称已经通过。
