"""Deploy the built Atlas CRM Worker to Cloudflare using the REST API (stdlib only).

No Node.js / Wrangler needed. Reads credentials from environment variables or
from git-ignored files in ``.secrets/`` and never prints them:

  .secrets/cloudflare_token.txt      Cloudflare API token (required)
  .secrets/cloudflare_account.txt    Account ID (optional; auto-detected if omitted)
  .secrets/cloudflare_subdomain.txt  Preferred workers.dev subdomain (optional)
  .secrets/turso_url.txt             TURSO_DATABASE_URL secret value
  .secrets/turso_token.txt           TURSO_AUTH_TOKEN secret value

Usage (from the repository root):
  py -3.11 cloudflare/atlas-crm/deploy.py
  py -3.11 cloudflare/atlas-crm/deploy.py --no-build --name other-worker-name
"""

from __future__ import annotations

import argparse
import json
import os
import secrets as pysecrets
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
SECRETS = REPO / ".secrets"
DIST_WORKER = HERE / "dist" / "worker.js"
API = "https://api.cloudflare.com/client/v4"
DEFAULT_NAME = "atlas-crm-pyt3414948"
PLACEHOLDERS = {"", "REPLACE_WITH_CLOUDFLARE_API_TOKEN", "REPLACE_WITH_ACCOUNT_ID", "REPLACE_WITH_SUBDOMAIN"}
COMPATIBILITY_DATE = "2026-12-01"


def read_secret(name: str) -> str:
    env_key = {
        "turso_url.txt": "TURSO_DATABASE_URL",
        "turso_token.txt": "TURSO_AUTH_TOKEN",
        "cloudflare_token.txt": "CLOUDFLARE_API_TOKEN",
        "cloudflare_account.txt": "CLOUDFLARE_ACCOUNT_ID",
        "cloudflare_subdomain.txt": "CLOUDFLARE_SUBDOMAIN",
    }.get(name, "")
    if env_key and os.environ.get(env_key, "").strip():
        return os.environ[env_key].strip()
    path = SECRETS / name
    if not path.is_file():
        return ""
    return path.read_text(encoding="utf-8").strip()


def mask(value: str) -> str:
    if not value:
        return "(empty)"
    if len(value) <= 8:
        return "***"
    return value[:3] + "…" + value[-3:]


def api(method: str, path: str, token: str, *, json_body=None, data: bytes | None = None, content_type: str | None = None):
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
    body = None
    if json_body is not None:
        body = json.dumps(json_body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    elif data is not None:
        body = data
        headers["Content-Type"] = content_type or "application/octet-stream"
    req = urllib.request.Request(API + path, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read()
            status = resp.status
    except urllib.error.HTTPError as error:
        raw = error.read()
        status = error.code
    except Exception as error:  # noqa: BLE001
        raise SystemExit(f"[cloudflare] 无法连接 Cloudflare API：{error}") from error
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:  # noqa: BLE001
        parsed = {"success": False, "errors": [{"message": f"HTTP {status}: {raw[:300]!r}"}]}
    return status, parsed


def api_errors(parsed: dict) -> str:
    errors = parsed.get("errors") or []
    parts = []
    for item in errors:
        if isinstance(item, dict):
            code = item.get("code")
            message = item.get("message") or item.get("error") or ""
            parts.append(f"[{code}] {message}" if code is not None else str(message))
        else:
            parts.append(str(item))
    return "; ".join(parts) or json.dumps(parsed, ensure_ascii=False)[:400]


def build_worker(name: str) -> bytes:
    sys.path.insert(0, str(HERE))
    import build  # noqa: PLC0415

    config = build.build_config()
    static = build.build_static()
    source = build.SRC.read_text(encoding="utf-8")
    output = source.replace(build.CONFIG_MARKER, json.dumps(config, ensure_ascii=False))
    output = output.replace(build.FILES_MARKER, json.dumps(static, ensure_ascii=False, separators=(",", ":")))
    build.DIST.mkdir(parents=True, exist_ok=True)
    target = build.DIST / "worker.js"
    target.write_text(output, encoding="utf-8", newline="\n")
    print(f"[build] {target.relative_to(REPO)} ({len(output.encode('utf-8')):,} bytes) for script {name}")
    return output.encode("utf-8")


def check_bundle(bundle: bytes) -> None:
    """Refuse to upload if a real credential was accidentally embedded in the bundle."""
    text = bundle.decode("utf-8")
    for secret_name in ("turso_token.txt", "cloudflare_token.txt"):
        value = read_secret(secret_name)
        if len(value) > 16 and value not in PLACEHOLDERS and value in text:
            raise SystemExit(f"[build] 拒绝上传：{secret_name} 的值出现在 Worker 代码里")
    if "REPLACE_WITH" in text:
        raise SystemExit("[build] 拒绝上传：dist/worker.js 里还残留占位符")


def pick_account(token: str) -> str:
    for candidate in (os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip(), read_secret("cloudflare_account.txt")):
        if candidate and candidate not in PLACEHOLDERS:
            return candidate
    status, parsed = api("GET", "/accounts?per_page=50", token)
    if status != 200 or not parsed.get("success"):
        raise SystemExit(
            "[cloudflare] 无法自动读取 Account ID（" + api_errors(parsed) + "）。\n"
            "请把 Account ID 写入 .secrets/cloudflare_account.txt（在 Cloudflare 控制台 Workers & Pages 页面右侧可复制）。"
        )
    accounts = parsed.get("result") or []
    if len(accounts) == 1:
        return str(accounts[0].get("id") or "")
    if not accounts:
        raise SystemExit("[cloudflare] 这个 API Token 看不到任何账号，请确认 Token 权限包含 Account · Workers Scripts: Edit。")
    print("[cloudflare] 该 Token 可访问多个账号：")
    for index, account in enumerate(accounts, 1):
        print(f"  {index}. {account.get('name')}  ({account.get('id')})")
    raise SystemExit("请把目标 Account ID 写入 .secrets/cloudflare_account.txt 后重试。")


def ensure_subdomain(token: str, account: str) -> str:
    status, parsed = api("GET", f"/accounts/{account}/workers/subdomain", token)
    if status == 200 and parsed.get("success"):
        existing = str((parsed.get("result") or {}).get("subdomain") or "")
        if existing:
            return existing

    preferred = read_secret("cloudflare_subdomain.txt")
    candidates: list[str] = []
    if preferred and preferred not in PLACEHOLDERS:
        candidates.append(preferred)
    candidates.append("atlas-crm-" + account[:6].lower())
    candidates.extend("atlas-crm-" + pysecrets.token_hex(3) for _ in range(3))
    last_error = ""
    for candidate in candidates:
        put_status, put_parsed = api("PUT", f"/accounts/{account}/workers/subdomain", token, json_body={"subdomain": candidate})
        if put_status == 200 and put_parsed.get("success"):
            print(f"[cloudflare] workers.dev 子域已创建：{candidate}.workers.dev")
            return candidate
        last_error = api_errors(put_parsed)
        if preferred and candidate == preferred:
            print(f"[cloudflare] 使用自定义子域 {preferred} 失败（{last_error}），尝试自动生成……")
        if put_status in (401, 403):
            break
    raise SystemExit(
        "[cloudflare] 无法创建 workers.dev 子域（" + last_error + "）。\n"
        "可先在 Cloudflare 控制台 Workers & Pages 完成一次初始化（会分配 xxx.workers.dev 子域）后重试。"
    )


def upload(bundle: bytes, token: str, account: str, name: str) -> None:
    boundary = "----atlas-crm-" + pysecrets.token_hex(12)
    metadata = {
        "main_module": "worker.js",
        "compatibility_date": COMPATIBILITY_DATE,
        "keep_bindings": ["secret_text"],
        "annotations": {"workers/message": "Atlas CRM static site + Atoms Cloud runtime (Turso)"},
    }
    parts: list[bytes] = []
    parts.append(
        (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="metadata"\r\n'
            "Content-Type: application/json\r\n\r\n"
        ).encode("utf-8")
        + json.dumps(metadata, ensure_ascii=False).encode("utf-8")
        + b"\r\n"
    )
    parts.append(
        (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="worker.js"; filename="worker.js"\r\n'
            "Content-Type: application/javascript+module\r\n\r\n"
        ).encode("utf-8")
        + bundle
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    status, parsed = api(
        "PUT",
        f"/accounts/{account}/workers/scripts/{name}",
        token,
        data=b"".join(parts),
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    if status != 200 or not parsed.get("success"):
        raise SystemExit(f"[cloudflare] 上传 Worker 失败（HTTP {status}）：{api_errors(parsed)}")
    result = parsed.get("result") or {}
    print(f"[cloudflare] Worker 已上传：{name}（version id={result.get('id') or result.get('etag') or 'n/a'}）")


def put_secret(token: str, account: str, name: str, secret_name: str, value: str) -> None:
    status, parsed = api(
        "PUT",
        f"/accounts/{account}/workers/scripts/{name}/secrets",
        token,
        json_body={"name": secret_name, "text": value, "type": "secret_text"},
    )
    if status != 200 or not parsed.get("success"):
        raise SystemExit(f"[cloudflare] 设置 Secret {secret_name} 失败（HTTP {status}）：{api_errors(parsed)}")
    print(f"[cloudflare] Secret 已设置：{secret_name} = {mask(value)}")


def enable_workers_dev(token: str, account: str, name: str) -> None:
    status, parsed = api(
        "POST",
        f"/accounts/{account}/workers/scripts/{name}/subdomain",
        token,
        json_body={"enabled": True, "previews_enabled": False},
    )
    if status != 200 or not parsed.get("success"):
        raise SystemExit(f"[cloudflare] 开启 workers.dev 访问失败（HTTP {status}）：{api_errors(parsed)}")
    print("[cloudflare] 已开启 workers.dev 路由（预览 URL 关闭）")


def probe(url: str, path: str, attempts: int = 12) -> tuple[int, str]:
    last = ""
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url + path, headers={"Accept": "application/json", "User-Agent": "atlas-crm-deploy/1.0"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                body = resp.read(2000).decode("utf-8", "replace")
                return resp.status, body
        except urllib.error.HTTPError as error:
            last = f"HTTP {error.code}: " + error.read(300).decode("utf-8", "replace")
            if error.code in (401, 403, 404):
                pass
        except Exception as error:  # noqa: BLE001
            last = f"{type(error).__name__}: {error}"
        if attempt < attempts - 1:
            time.sleep(3)
    return 0, last


def main() -> int:
    parser = argparse.ArgumentParser(description="Deploy Atlas CRM Worker to Cloudflare (REST API).")
    parser.add_argument("--name", default=DEFAULT_NAME, help="Worker script name (default: atlas-crm-pyt3414948)")
    parser.add_argument("--no-build", action="store_true", help="Reuse existing dist/worker.js")
    parser.add_argument("--skip-probe", action="store_true", help="Skip the post-deploy HTTP health probe")
    args = parser.parse_args()

    token = read_secret("cloudflare_token.txt")
    if not token or token in PLACEHOLDERS:
        raise SystemExit(
            "还没有 Cloudflare API Token。\n"
            "1) 注册/登录 https://dash.cloudflare.com （免费计划，不需要信用卡）\n"
            "2) 到 https://dash.cloudflare.com/profile/api-tokens 创建 Token，模板选 “Edit Cloudflare Workers”\n"
            "3) 把 Token 写入 .secrets/cloudflare_token.txt（只写进本地文件，不要发到聊天里）\n"
            "4) 重新运行：py -3.11 cloudflare/atlas-crm/deploy.py"
        )
    turso_url = read_secret("turso_url.txt")
    turso_token = read_secret("turso_token.txt")
    if not turso_url or not turso_token:
        raise SystemExit("缺少 .secrets/turso_url.txt 或 .secrets/turso_token.txt。")
    if "REPLACE_WITH" in turso_token:
        raise SystemExit(".secrets/turso_token.txt 还是占位符，请填入真实的 Turso Token。")

    status, parsed = api("GET", "/user/tokens/verify", token)
    if status != 200 or not parsed.get("success"):
        raise SystemExit(f"[cloudflare] API Token 校验失败（HTTP {status}）：{api_errors(parsed)}")
    print(f"[cloudflare] API Token 有效，状态：{(parsed.get('result') or {}).get('status')}")

    account = pick_account(token)
    print(f"[cloudflare] Account ID：{account}")

    if args.no_build and DIST_WORKER.is_file():
        bundle = DIST_WORKER.read_bytes()
        print(f"[build] 复用 {DIST_WORKER.relative_to(REPO)} ({len(bundle):,} bytes)")
    else:
        bundle = build_worker(args.name)
    check_bundle(bundle)

    subdomain = ensure_subdomain(token, account)
    upload(bundle, token, account, args.name)
    put_secret(token, account, args.name, "TURSO_DATABASE_URL", turso_url)
    put_secret(token, account, args.name, "TURSO_AUTH_TOKEN", turso_token)
    enable_workers_dev(token, account, args.name)

    url = f"https://{args.name}.{subdomain}.workers.dev"
    print("\n部署完成：")
    print(f"  站点地址：{url}/")
    print(f"  健康检查：{url}/healthz")
    if not args.skip_probe:
        print("等待边缘节点生效（最多约 40 秒）……")
        code, body = probe(url, "/healthz")
        print(f"  GET /healthz -> {code} {body[:300]}")
        code2, body2 = probe(url, "/api/atoms?p=health", attempts=3)
        print(f"  GET /api/atoms?p=health -> {code2} {body2[:300]}")
        if code != 200 or code2 != 200:
            print(
                "  探测未通过：可能是刚部署仍在生效，或当前网络无法直连 workers.dev（中国大陆网络常需合规的跨境网络）。\n"
                "  Worker 已上传成功，可稍后在浏览器打开上面的地址确认。"
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
