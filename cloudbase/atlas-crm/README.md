# Atlas CRM 客户管理 · 腾讯云 CloudBase HTTP 云函数版

这是由 Atoms Demo 生成并发布的 **Atlas CRM** 全栈应用，面向国内访问的 **腾讯云开发 CloudBase（免费体验版，¥0）** 做的适配包。整个后端只有一个 Python 标准库 HTTP 服务 `server.py`：既托管已发布静态页面，也提供 `/api/atoms?p=…` 云运行时，所有业务数据保存在你的真实 **Turso** 数据库。

> **当前状态**：产物已构建，并在本机用同一份 `dist/atlas-crm/` + 真实 Turso 跑通接口冒烟与浏览器端到端；**尚未部署到 CloudBase 云端**（需要你先注册腾讯云账号、完成实名认证并创建体验版环境）。

## 为什么选 CloudBase

- 只需一个标准 Python Web 服务监听 `0.0.0.0:9000`，现有 `render/atlas-crm/` 的运行时几乎原样复用（`api/` + `_atoms/`）。
- 免费体验版 ¥0，不需要信用卡；但**需要腾讯云账号 + 实名认证**。
- 国内节点访问通常比 Vercel / Render / Cloudflare Workers 更稳定，但仍受下面「免费体验版限制」约束。

## 目录

```
cloudbase/atlas-crm/
├─ server.py                  # CloudBase 标准库 HTTP 服务（静态站点 + /api/atoms + /healthz）
├─ scf_bootstrap              # CloudBase 启动脚本（#!/bin/bash，LF，绝对路径 Python 3.11，监听 9000）
├─ build.py                   # 生成 dist/atlas-crm/ 与 dist/atlas-crm-cloudbase.zip（已忽略）
├─ deploy.py                  # 可选 CLI 部署脚本（仅 Linux / macOS / WSL 使用）
├─ test-smoke.mjs             # 真实 Turso HTTP 冒烟测试（99 项，跑完清理自己创建的数据）
├─ cloudbaserc.example.json   # CloudBase CLI 配置示例（占位符，无凭证）
└─ README.md
```

构建产物（`dist/` 已被 `.gitignore` 忽略，可随时由 `build.py` 重建）：

```
dist/atlas-crm/                    # 云函数代码目录
  scf_bootstrap                    # 权限 0755，LF 行尾
  server.py
  index.html / app.js / styles.css / atoms-sdk.js / favicon.svg
  atoms_config.json                # runtime 标记为 cloudbase，不含凭证
  api/__init__.py, api/atoms.py
  _atoms/__init__.py, _atoms/cloud.py, _atoms/errors.py, _atoms/turso_db.py
dist/atlas-crm-cloudbase.zip       # 可直接上传控制台的压缩包（根目录即 scf_bootstrap）
```

## 架构与安全

| 部分 | 实现 |
| --- | --- |
| 静态页面 | 五个已发布静态文件由同一个 Python 进程直接返回；`atoms_config.json`、`server.py`、`scf_bootstrap`、`api/`、`_atoms/` 等被明确禁止静态访问 |
| 云运行时 | `api/atoms.py` + `_atoms/cloud.py`，路径 `/api/atoms?p=<runtime path>`，与原 Vercel / Render 版一致 |
| 数据库 | 真实 Turso（`libsql://` 自动转为 `https://`，走 SQL-over-HTTP `/v2/pipeline`），首次调用自动建 8 张表 |
| 凭证 | 只从云函数环境变量 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 读取，不写进代码、配置、zip 或仓库；`build.py` 在打包前会扫描是否误嵌入凭证 |
| 健康检查 | `GET /healthz` 不访问 Turso，返回 `{"ok":true,"service":"atlas-crm","runtime":"cloudbase","database":"turso"}` |
| 启动脚本 | `scf_bootstrap`：`#!/bin/bash`、LF 行尾、zip 内权限 `0755`、`exec /var/lang/python311/bin/python3.11 server.py`，服务监听 `0.0.0.0:9000` |

云端仍不提供对象存储（`/storage` 返回 HTTP 501 `storage_remote_unsupported`），支付为模拟；业务数据（用户、会话、线索等）全部在真实 Turso。

## 免费体验版限制（部署前请以控制台实际显示为准）

- **领取方式**：关注微信公众号「腾讯云开发 CloudBase」，按官方指引发送「领取兑换码」获取一次性兑换码，在云开发购买页 / 控制台用兑换码创建 1 个免费体验环境。一个账号限领一次，兑换码领取后有时效（官方说明为 30 天内使用），活动与截止时间以控制台页面为准。
- **额度**：免费体验版每月约 **3,000 资源点**；资源点如何扣减（包括 HTTP 网关下行流量等计费项）以控制台「套餐用量」页为准。
- **期限**：体验环境有固定有效期（约 6 个月），仅在到期前一段时间内可手动续费；续期方式（分享续期 / 低价升级等限时活动）及活动截止日期以控制台为准，不支持自动续费。
- **规格**：免费体验版云函数固定 **256 MB 内存、3 秒超时**（控制台可能不允许调高）。
- **默认域名**：CloudBase 提供的默认 `*.app.tcloudbase.com` 域名在浏览器直接访问时可能先出现「访问提示」中间页，点击继续后进入，并可能有限流；官方定位是开发 / 测试用途。如需自定义域名通常要升级到付费版（本包未使用自定义域名）。
- **跨境延迟风险**：云函数位于国内，Turso 数据库在东京，每次 API 请求多一次跨境往返；**3 秒超时是否够用必须在真实部署后用 `/healthz`、登录与线索读写实测**。若超时频繁，长期方案是把数据库迁到国内（会改变“数据在真实 Turso”的前提，需要你另行确认，本包未做迁移）。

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

产物为 `cloudbase\atlas-crm\dist\atlas-crm-cloudbase.zip`（约 44 KB，根目录直接是 `scf_bootstrap`、`server.py` 等，无嵌套父目录；`scf_bootstrap` 在 zip 内权限 0755、LF 行尾）。重新修改 `render/atlas-crm/` 的页面后，需要重新运行 `build.py` 再上传。

### 3. 在控制台创建 / 上传云函数

1. 进入 CloudBase 控制台 → 云函数 → 新建云函数（**HTTP 云函数** / 通过 HTTP 访问），名称如 `atlas-crm`。
2. 运行环境选 **Python 3.11**；内存 256 MB、超时 3 秒（免费体验版默认值即可）。
3. 代码上传方式选 **ZIP 包上传**，选择 `dist\atlas-crm-cloudbase.zip`。不要上传 `dist\atlas-crm\` 的上一级目录，否则 zip 根目录不对、`scf_bootstrap` 无法启动。
4. 在函数配置 → **环境变量** 中添加：
   - `TURSO_DATABASE_URL`：填 `.secrets\turso_url.txt` 的完整内容（`libsql://…` 或 `https://…` 均可）；
   - `TURSO_AUTH_TOKEN`：填 `.secrets\turso_token.txt` 的完整内容。
   - 不要把凭证贴进聊天、截图或提交到 Git。
5. 创建 / 开启 **HTTP 访问**（公网访问，路径 `/`，鉴权选「免鉴权 / 公开访问」；若控制台只提供「HTTP 访问服务」，则新增一条路径 `/` 指向 `atlas-crm` 函数）。
6. 打开控制台给出的默认访问地址，应看到 Atlas CRM 登录页。可先访问 `GET https://<你的地址>/healthz`，预期返回 `runtime: "cloudbase"`、`database: "turso"`。
7. 用浏览器注册一个账号（首个注册用户为 owner / 管理员），添加一条线索并刷新页面确认写入真实 Turso。

> 如果控制台只允许上传「函数代码文件夹」而不是 ZIP，可以把 `dist\atlas-crm\` 内的全部文件作为代码目录上传；关键是 `scf_bootstrap` 必须位于函数根目录且具备可执行权限（控制台 ZIP 上传会自动保留 zip 内的 0755 权限，最稳妥）。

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

脚本会先重新构建 `dist/`，生成被忽略的 `dist/cloudbaserc.local.json`（把 Turso 两个凭证写入 `envVariables`），然后执行 `tcb login --apiKeyId … --apiKey …` 与 `tcb fn deploy atlas-crm --force --deployMode cos --config-file dist/cloudbaserc.local.json --cwd cloudbase/atlas-crm`。命令回显中会隐藏凭证，但 **API 密钥仍会出现在进程参数里**，请在可信机器上使用。
4. 部署后仍需在控制台确认函数为 HTTP 访问、公网路径 `/`、环境变量已生效，并打开默认地址验证。免费体验版 / 子账号权限 / 网关配置若与预期不同，以控制台与 CLI 报错为准（脚本不会假装成功）。

也可以不通过脚本，手动参考 `cloudbaserc.example.json` 复制出本地配置（含 `envId` 与 `envVariables`，不要提交）后执行：

```bash
tcb fn deploy atlas-crm --force --deployMode cos --config-file <本地配置路径> --cwd cloudbase/atlas-crm
```

## 本地验证记录（已完成，非云端部署）

- 构建：`py -3.11 cloudbase/atlas-crm/build.py` 生成 `dist/atlas-crm/` 与 `dist/atlas-crm-cloudbase.zip`（43,509 字节）；zip 内 `scf_bootstrap` 权限 `0755`、LF 行尾、shebang `#!/bin/bash`，不含 `.secrets` / `__pycache__` / `.pyc`。
- 本地启动同一份 `dist/atlas-crm/server.py`（`HOST=127.0.0.1 PORT=8792`，连接真实 Turso）：`/healthz` 返回 `runtime: "cloudbase"`、`database: "turso"`。
- 接口冒烟 `node cloudbase/atlas-crm/test-smoke.mjs`（`ATLAS_TEST_BASE_URL=http://127.0.0.1:8792`，真实 Turso）：**99 项通过，0 失败**，结束后所有表清空为 0 行。
- 无头 Edge 浏览器端到端（同一本地地址）：注册 → 自动生成 4 条示例线索 → 弹窗新建线索 → 刷新后会话与线索仍在（真实 Turso）→ 通过 `[data-edit]` 修改阶段为「已成交」并改金额 → 退出登录回到登录页 → 控制台零错误，**13 项通过，0 失败**。
- `py -3.11 -m unittest discover -s tests`：17 组离线测试通过。

在云端部署后，可以用同一个冒烟脚本指向真实地址验证（注意：脚本假定数据库初始为空，并会**删除所有表的数据**，请只在刚部署、库内为空时运行）：

```powershell
$env:ATLAS_TEST_BASE_URL='https://<你的 CloudBase 默认访问地址>'
node cloudbase\atlas-crm\test-smoke.mjs
```

## 上线后需要你重点确认的事项

- 默认域名打开时是否出现访问提示中间页，点击后是否正常进入应用；
- 注册 / 登录 / 线索增删改 / 刷新后持久化是否在 **3 秒超时**内完成（国内 → 东京 Turso 的跨境延迟）；
- 控制台「套餐用量」中资源点扣除速度与剩余额度、HTTP 网关下行流量是否计入；
- 环境有效期与续期提醒。

以上只能在真实 CloudBase 环境中确认，本仓库不会预先声称已经通过。
