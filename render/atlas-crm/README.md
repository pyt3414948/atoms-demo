# Atlas CRM 客户管理 · Render 部署版

这是由 Atoms Demo 生成并发布的 **Atlas CRM** 全栈应用，针对 **Render 免费 Python Web Service** 做了适配：

- 零第三方依赖（只用 Python 标准库），`pip install -r requirements.txt` 实际不安装任何包
- 同一个进程同时托管静态页面和 `/api/atoms` 云运行时（认证、集合 CRUD、事件、API Key、模拟支付）
- 所有数据保存在 **Turso**，Render 免费实例的临时磁盘不会影响数据
- `GET /healthz` 供 Render 健康检查

## 一键部署（Render Blueprint）

仓库根目录的 `render.yaml` 已配置好这个服务（`rootDir: render/atlas-crm`）。

1. 登录 https://dashboard.render.com
2. 点击 **New +** → **Blueprint**
3. 连接 GitHub 仓库 `pyt3414948/atoms-demo`，分支 `main`
4. Blueprint 会识别 `atlas-crm-pyt3414948` 服务，并提示填写两个环境变量：
   - `TURSO_DATABASE_URL`：你的 Turso Database URL（`libsql://...` 或 `https://...`）
   - `TURSO_AUTH_TOKEN`：你的 Turso Database Token
5. 选择 **Free** 计划 → **Apply**，等待构建和部署完成

> 如果 `atlas-crm-pyt3414948` 名字已被占用，可以把 `render.yaml` 里的 `name` 改成别的（只能小写字母、数字、连字符）。

## 手动创建（不用 Blueprint）

在 Render 点击 **New +** → **Web Service**，连接本仓库后填写：

| 设置 | 值 |
| --- | --- |
| Root Directory | `render/atlas-crm` |
| Runtime | `Python 3` |
| Build Command | `pip install -r requirements.txt` |
| Start Command | `python server.py` |
| Health Check Path | `/healthz` |
| Instance Type | `Free` |
| Region | `Singapore`（或离用户更近的区域） |
| 环境变量 | `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN`（必须）；`PYTHON_VERSION=3.11.9`（建议） |

服务启动时自动读取 Render 注入的 `PORT`，监听 `0.0.0.0`。

## 本地验证

```powershell
$env:TURSO_DATABASE_URL = "libsql://..."
$env:TURSO_AUTH_TOKEN = "eyJ..."
$env:PORT = "8899"
py -3.11 server.py
# 打开 http://127.0.0.1:8899/
```

健康检查：`http://127.0.0.1:8899/healthz`

## 说明与边界

- 第一位在网页上注册的用户自动成为该 CRM 的 `owner`（管理员），之后注册的是 `member`。
- 免费实例 15 分钟无访问会休眠，再次访问约 1 分钟唤醒；本地文件系统在重启后清空，但数据在 Turso。
- 云端部署不提供对象存储（`/storage` 返回 HTTP 501），支付为模拟。
- `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` 只在 Render 环境变量中配置，**不会写进本仓库**。
- 需要更新应用内容时：在本地 Atoms Demo 重新发布并重新生成此目录，或直接修改本目录中的静态文件后提交推送，Render 会自动重新部署。
