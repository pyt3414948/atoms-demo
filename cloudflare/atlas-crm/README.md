# Atlas CRM 客户管理 · Cloudflare Workers 免卡部署版

这是由 Atoms Demo 生成并发布的 **Atlas CRM** 全栈应用，针对 **Cloudflare Workers 免费计划（无需信用卡）** 做了适配。整个服务只有一个 Worker 脚本 `dist/worker.js`：既托管网页，也提供 `/api/atoms?p=…` 云运行时，所有数据保存在你的真实 **Turso** 数据库。

> 为什么不用 Render？Render 现在即使 Free 计划也要求先绑定信用卡验证（Add Card），没有卡就无法创建服务。Cloudflare Workers Free 计划不需要绑卡。

## 架构

| 部分 | 实现 |
| --- | --- |
| 静态页面 | `index.html`、`app.js`、`styles.css`、`atoms-sdk.js`、`favicon.svg` 以 base64 内嵌进 `dist/worker.js`，由 Worker 直接返回 |
| 云运行时 | `src/worker.js`：`/api/atoms?p=<路径>`，把 Python 版 `app/cloud.py` 的认证、集合 CRUD、事件、API Key、模拟支付逻辑移植为纯 JS（WebCrypto SHA-256 / PBKDF2） |
| 数据库 | 真实 Turso，通过 HTTP `/v2/pipeline` 访问；首次请求自动建表（8 张表） |
| 密钥 | `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN` 作为 **Worker Secret** 保存在 Cloudflare，不写进代码或仓库 |
| 健康检查 | `GET /healthz`（静态，不访问 Turso，返回 `runtime: cloudflare-workers` 及 `database: turso/unconfigured`）；`GET /api/atoms?p=health` 返回完整运行时信息 |

仓库里的 `dist/worker.js` 是构建产物，可以直接上传/部署；源码不包含任何凭证。

## 部署方式 A：一键脚本（推荐，只需 Python 标准库）

不需要 Node.js、不需要 Wrangler，直接调用 Cloudflare REST API 完成：校验 Token → 找账号 → 创建/复用 `workers.dev` 子域 → 上传 Worker → 写入两个 Turso Secret → 开启 `workers.dev` 访问 → 探测健康检查。

### 1. 注册 Cloudflare（不需要信用卡）

1. 打开 https://dash.cloudflare.com/sign-up ，用邮箱注册并验证（免费计划，全程无需银行卡）。
2. 登录后打开 https://dash.cloudflare.com/profile/api-tokens ，点 **Create Token**。
3. 选择模板 **Edit Cloudflare Workers**（或自定义权限：Account → **Workers Scripts: Edit**，以及 Account → **Account Settings: Read** 用于列出账号），创建并复制 Token（只显示一次）。
   - 不需要 Global API Key；不要开启无关权限。

### 2. 把 Token 写进本地文件（不要发到聊天或提交到 Git）

```powershell
# 在仓库根目录执行，把占位符替换成你的真实 Token
notepad .secrets\cloudflare_token.txt
```

- `.secrets/` 已被 `.gitignore` 忽略，不会被提交或上传。
- 可选：如果你有多个 Cloudflare 账号，把目标 **Account ID** 写入 `.secrets\cloudflare_account.txt`（在控制台 Workers & Pages 页面右侧复制）；否则脚本自动列出/选择唯一账号。
- 可选：把想要的 `workers.dev` 子域（不带 `.workers.dev`）写入 `.secrets\cloudflare_subdomain.txt`；不填则自动生成 `atlas-crm-xxxxxx`。

### 3. 执行部署

```powershell
py -3.11 cloudflare\atlas-crm\deploy.py
```

脚本会读取 `.secrets\` 里的 Turso URL / Token（之前已配置）并自动完成剩余步骤。成功后会打印站点地址，例如：

```
https://atlas-crm-pyt3414948.<子域>.workers.dev/
```

之后每次修改 `src/worker.js` 或 `render/atlas-crm/` 里的静态页面后，重新运行该脚本即可更新（会保留已设置的 Secret）。

> 也可以运行 `py -3.11 cloudflare\atlas-crm\build.py` 只重新生成 `dist/worker.js`，再用 `--no-build` 部署已有产物。

## 部署方式 B：Wrangler CLI（需要 Node.js 20+）

```powershell
cd cloudflare\atlas-crm
npx wrangler deploy
npx wrangler secret put TURSO_DATABASE_URL
npx wrangler secret put TURSO_AUTH_TOKEN
```

首次使用 `wrangler` 需要 `npx wrangler login` 或设置 `CLOUDFLARE_API_TOKEN`。`wrangler.toml` 已指定 `name = "atlas-crm-pyt3414948"`、`main = "dist/worker.js"`、`workers_dev = true`。

## 部署方式 C：Cloudflare 控制台（不推荐大文件粘贴）

控制台可以作为备用：Workers & Pages → Create → Create Worker，名称 `atlas-crm-pyt3414948`，然后编辑代码粘贴 `dist/worker.js` 全部内容并 Deploy；再在 Settings → Variables and Secrets 添加两个 **Secret**：`TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN`。`dist/worker.js` 约 180 KB（含内嵌静态页面），控制台编辑器粘贴大文件容易卡顿，优先用方式 A。

## 本地验证（可选）

1. 语法/行为冒烟：用 Node.js 22（仅测试用，不是部署依赖）：

   ```powershell
   node cloudflare\atlas-crm\test-smoke.mjs
   ```

   会自动读取 `.secrets` 中的 Turso 凭证，真实执行 98 项检查（静态页面、安全拦截、注册/登录、权限隔离、线索增删改查、事件、API Key、模拟支付），完成后删除本次创建的全部数据（数据库恢复 0 行）。

2. 针对线上地址执行同一套检查（会用到真实数据库并在结束时清空测试数据，**若已有真实用户/线索请先不要运行**）：

   ```powershell
   $env:ATLAS_TEST_BASE_URL = "https://atlas-crm-pyt3414948.<子域>.workers.dev"
   node cloudflare\atlas-crm\test-smoke.mjs
   ```

3. 使用 `wrangler dev` 可在本地 workerd 运行时中预览（需要 Node.js 20+），通过环境变量或 `.dev.vars` 提供 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`（`.dev.vars*` 已加入 `.gitignore`，不要提交）。

## 文件说明

```
cloudflare/atlas-crm/
├─ src/worker.js        Worker 源码模板（运行时 + 请求处理，含 __ATLAS_CONFIG__ / __ATLAS_STATIC_FILES__ 标记）
├─ build.py             纯标准库构建脚本：注入 atoms_config.json 与静态文件 → dist/worker.js
├─ deploy.py            纯标准库部署脚本（Cloudflare REST API）
├─ package.json         仅声明 type=module，便于 Node 直接测试（无 npm 依赖）
├─ wrangler.toml        Wrangler 配置（可选部署方式）
├─ test-smoke.mjs       真实 Turso 冒烟测试（Node 22+，测试后自动清库）
├─ dist/worker.js       构建产物（部署内容，无凭证）
└─ README.md
```

静态页面复用 `render/atlas-crm/` 中已发布的同一份快照（`index.html`、`app.js`、`styles.css`、`atoms-sdk.js`、`favicon.svg`），SDK 的 `/api/atoms?p=` 路由保持不变，前端无需改动。

## 免费计划限制与如实说明

- **CPU 时间**：Workers Free 每请求约 **10 ms CPU**（网络等待不计入）。密码哈希用 WebCrypto PBKDF2-SHA256 **30,000 次迭代**（Cloudflare 运行时上限是 100,000 次且 100k 在 Free 计划会超 CPU；30k 实测中位数约 5 ms）。个人 CRM 的低频登录没问题；Cloudflare 允许偶发超额，但如果短时间内持续大量登录/注册，可能触发 `Error 1102` 资源限制。若未来用户量变大，升级 Workers Paid（$5/月，需卡）或换回 Python 后端即可。
- **旧哈希兼容**：Python 版用 120,000 次迭代，超出 Workers WebCrypto 的 100,000 上限。当前数据库为空（0 用户），不存在旧哈希；本版本创建的哈希均可在 Workers 上验证。
- **无对象存储**：云端部署不提供 Atoms.storage，`POST /storage` 返回 HTTP 501 `storage_remote_unsupported`。
- **支付为模拟**：`/payments/*` 返回订单/订阅记录并明确标注“未发生真实扣款（官方对应 Stripe）”，不接真实支付。
- **数据库是真实的**：所有用户、会话、线索、事件、订单都存在你的 Turso 数据库；Worker 内存不保存业务数据。
- **中国大陆网络**：`*.workers.dev` 在中国大陆经常无法直连或访问不稳定。Cloudflare 免费版可以绑定自己的域名作为自定义域（需要你拥有一个域名）；当前未绑定。访问页面需要合规的跨境网络环境。
- **首位注册用户**自动成为 CRM 的 `owner`（管理员），之后注册的是 `member`（只能看到/修改自己的线索）。
- **`.secrets/` 与 `.dev.vars*` 不会提交到 Git**；Token/Turso 凭证只应保存在本地 `.secrets/` 和 Cloudflare 控制台/Secret 中。若 Token 泄露，请立即在 Cloudflare 控制台撤销并重建。
- 部署脚本不会打印 Token、Turso Token 或 Worker Secret 的完整值；上传前还会扫描构建产物，确认没有意外内嵌真实凭证。
