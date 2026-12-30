"""Optional CloudBase CLI deployer for Atlas CRM (Linux / macOS / WSL only).

Windows note: the CloudBase CLI re-packs the function folder with archiver and
does not preserve the Unix 0755 bit on ``scf_bootstrap`` on Windows. That breaks
HTTP function startup (Permission denied). On Windows use the prebuilt zip
``dist/atlas-crm-cloudbase.zip`` and upload it in the CloudBase console instead;
that zip is produced by ``build.py`` with mode 0755 recorded in its headers.

Credential files (all git-ignored under ``.secrets/``; environment variables
override them when present):
  cloudbase_env_id.txt      CloudBase 环境 ID（控制台环境概览可复制）
  cloudbase_secret_id.txt   Tencent Cloud API SecretId
  cloudbase_secret_key.txt  Tencent Cloud API SecretKey
  turso_url.txt             TURSO_DATABASE_URL
  turso_token.txt           TURSO_AUTH_TOKEN

Usage:
  py -3.11 cloudbase/atlas-crm/deploy.py

Requires Node.js and ``npm install -g @cloudbase/cli`` on Linux / macOS / WSL.
Never prints secret values. Generates the git-ignored local config
``cloudbase/atlas-crm/dist/cloudbaserc.local.json`` with envVariables so the
two Turso values are written to the cloud function configuration. The deployed
function uses the CloudBase V2 runtime ``Nodejs24.11`` (V2 only supports Node.js
24).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
SECRETS = REPO / ".secrets"
DIST = HERE / "dist"
LOCAL_CONFIG = DIST / "cloudbaserc.local.json"
ZIP_PATH = DIST / "atlas-crm-cloudbase.zip"

sys.path.insert(0, str(HERE))
import build  # noqa: E402


def read_secret(filename: str, env_key: str) -> str:
    value = os.environ.get(env_key, "").strip()
    if value:
        return value
    path = SECRETS / filename
    if path.is_file():
        return path.read_text(encoding="utf-8").strip()
    return ""


def mask(value: str) -> str:
    if not value:
        return "(未填写)"
    if len(value) <= 8:
        return "***"
    return value[:3] + "…" + value[-3:]


def load_credentials() -> dict[str, str]:
    creds = {
        "envId": read_secret("cloudbase_env_id.txt", "CLOUDBASE_ENV_ID"),
        "secretId": read_secret("cloudbase_secret_id.txt", "TENCENTCLOUD_SECRET_ID"),
        "secretKey": read_secret("cloudbase_secret_key.txt", "TENCENTCLOUD_SECRET_KEY"),
        "tursoUrl": read_secret("turso_url.txt", "TURSO_DATABASE_URL"),
        "tursoToken": read_secret("turso_token.txt", "TURSO_AUTH_TOKEN"),
    }
    missing = [key for key, value in creds.items() if not value]
    if missing:
        labels = {
            "envId": ".secrets/cloudbase_env_id.txt",
            "secretId": ".secrets/cloudbase_secret_id.txt",
            "secretKey": ".secrets/cloudbase_secret_key.txt",
            "tursoUrl": ".secrets/turso_url.txt",
            "tursoToken": ".secrets/turso_token.txt",
        }
        print("[cloudbase] 缺少本地凭证文件：" + "、".join(labels[key] for key in missing))
        print("           请把对应值写入这些被 .gitignore 忽略的文件（不要发到聊天或提交到 Git）。")
        raise SystemExit(2)
    return creds


def write_local_config(creds: dict[str, str]) -> None:
    example = HERE / "cloudbaserc.example.json"
    config = json.loads(example.read_text(encoding="utf-8"))
    config["envId"] = creds["envId"]
    func = config["functions"][0]
    func["dir"] = "./dist/atlas-crm"
    func["envVariables"] = {
        "TURSO_DATABASE_URL": creds["tursoUrl"],
        "TURSO_AUTH_TOKEN": creds["tursoToken"],
    }
    LOCAL_CONFIG.parent.mkdir(parents=True, exist_ok=True)
    with open(LOCAL_CONFIG, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(config, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print(f"[cloudbase] 已生成本地部署配置：{LOCAL_CONFIG.relative_to(REPO)}（含凭证，已被忽略）")
    print(f"[cloudbase] envId = {mask(creds['envId'])}，Turso 凭证已写入 envVariables（不会打印）")


def platform_guard() -> None:
    if os.name == "nt":
        print("[cloudbase] 当前是 Windows：CloudBase CLI 会重新打包目录并丢失 scf_bootstrap 的 0755 权限。")
        print("           请不要在 Windows 上直接用 CLI 部署；改用控制台上传已构建的 zip：")
        print(f"           {ZIP_PATH.relative_to(REPO)}")
        print("           步骤见 cloudbase/atlas-crm/README.md「方式 A：控制台上传（推荐，无需 Node.js）」。")
        raise SystemExit(2)


def find_tcb() -> str:
    explicit = os.environ.get("TCB_CLI", "").strip()
    if explicit:
        return explicit
    found = shutil.which("tcb")
    if found:
        return found
    print("[cloudbase] 未找到 tcb 命令。请安装 Node.js 20+ 后执行：npm install -g @cloudbase/cli")
    print("           或使用控制台上传 zip（见 README）。")
    raise SystemExit(2)


def run(command: list[str]) -> None:
    print("[cloudbase] $ " + " ".join("<已隐藏>" if part in SECRETS_VALUES else part for part in command))
    try:
        subprocess.run(command, cwd=str(HERE), check=True)
    except subprocess.CalledProcessError as exc:
        print(f"[cloudbase] 命令失败（退出码 {exc.returncode}）。常见原因：API 密钥无权限、环境 ID 不对、免费体验版配额/主账号未实名。")
        raise SystemExit(exc.returncode or 1) from exc


SECRETS_VALUES: set[str] = set()


def main() -> int:
    platform_guard()
    build.main()
    creds = load_credentials()
    write_local_config(creds)
    tcb = find_tcb()
    SECRETS_VALUES.update({creds["secretId"], creds["secretKey"], creds["tursoToken"]})
    run([tcb, "login", "--apiKeyId", creds["secretId"], "--apiKey", creds["secretKey"]])
    run(
        [
            tcb,
            "fn",
            "deploy",
            "atlas-crm",
            "--force",
            "--deployMode",
            "cos",
            "--config-file",
            str(LOCAL_CONFIG),
            "--cwd",
            str(HERE),
        ]
    )
    print("[cloudbase] 部署命令完成。请到控制台 HTTP 网关确认路由 / -> atlas-crm，并打开控制台显示的默认访问地址。")
    print("[cloudbase] 提示：*.app.tcloudbase.com 默认域名在浏览器会先显示「访问提示中间页」，点击确定后进入。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
