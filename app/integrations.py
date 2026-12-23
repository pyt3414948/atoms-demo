"""Real deployment integrations for the local Atoms demo.

Two official Atoms platform capabilities are emulated here with real protocols:

* **Vercel deployment** — publishes the current production snapshot through the
  Vercel REST API (inline-file deployments). Without a token the same bundle is
  written to ``data/projects/<id>/deploy/vercel`` so it can be deployed manually.
* **Turso database** — the cloud runtime can store its SQLite schema/data in a
  hosted Turso (libSQL) database over the HTTP pipeline API. The generated
  Vercel function reuses the same runtime against ``TURSO_DATABASE_URL``.

Nothing here pretends to be hosted by Atoms: tokens stay in ``settings.json`` /
``integrations.json`` and every response is explicit about what actually ran.
"""

from __future__ import annotations

import base64
import json
import re
import shutil
import sqlite3
import time
from pathlib import Path
from urllib.parse import urlencode

from .errors import AppError
from .turso_db import TursoClient, normalize_url

ROOT = Path(__file__).resolve().parent.parent
SDK_SOURCE = ROOT / "static" / "js" / "atoms-cloud-sdk.js"
CLOUD_SOURCE = ROOT / "app" / "cloud.py"
ERRORS_SOURCE = ROOT / "app" / "errors.py"
TURSO_SOURCE = ROOT / "app" / "turso_db.py"

VERCEL_API_DEFAULT = "https://api.vercel.com"
MAX_DEPLOY_HISTORY = 10
DEPLOY_DIR = "deploy/vercel"
TURSO_TABLES = (
    "users",
    "sessions",
    "records",
    "events",
    "objects",
    "api_keys",
    "orders",
    "subscriptions",
)


# --------------------------------------------------------------------------- http
def _json_request(method: str, url: str, payload: dict | None, token: str, timeout: int = 30) -> tuple[int, dict, dict]:
    import urllib.error
    import urllib.request

    headers = {"Accept": "application/json"}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            parsed = json.loads(raw.decode("utf-8") or "{}") if raw else {}
            return response.status, parsed if isinstance(parsed, dict) else {"data": parsed}, dict(response.headers)
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            parsed = json.loads(raw.decode("utf-8", "replace") or "{}")
        except json.JSONDecodeError:
            parsed = {"message": raw.decode("utf-8", "replace")[:400]}
        return exc.code, parsed if isinstance(parsed, dict) else {"message": str(parsed)}, dict(exc.headers)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise AppError(f"无法连接 Vercel：{getattr(exc, 'reason', exc)}", code="vercel_unreachable", status=502)


class VercelClient:
    def __init__(self, token: str, team: str = "", api_base: str = VERCEL_API_DEFAULT):
        self.token = str(token or "").strip()
        self.team = str(team or "").strip()
        self.api_base = (str(api_base or VERCEL_API_DEFAULT).strip() or VERCEL_API_DEFAULT).rstrip("/")
        if not self.token:
            raise AppError("请先配置 Vercel Access Token", code="vercel_token_required")

    def _url(self, path: str, query: dict | None = None) -> str:
        params = dict(query or {})
        if self.team:
            if self.team.startswith("team_"):
                params.setdefault("teamId", self.team)
            else:
                params.setdefault("slug", self.team)
        suffix = ("?" + urlencode(params)) if params else ""
        return f"{self.api_base}{path}{suffix}"

    def _call(self, method: str, path: str, payload: dict | None = None, query: dict | None = None) -> dict:
        status, data, _headers = _json_request(method, self._url(path, query), payload, self.token)
        if status >= 400:
            error = data.get("error") if isinstance(data.get("error"), dict) else {}
            message = error.get("message") or data.get("message") or data.get("error") or f"HTTP {status}"
            if status in (401, 403):
                message = f"Vercel 鉴权失败：{message}"
            raise AppError(str(message), code="vercel_error", status=502 if status >= 500 else 400)
        return data

    def whoami(self) -> dict:
        data = self._call("GET", "/v2/user")
        user = data.get("user") if isinstance(data.get("user"), dict) else {}
        return {
            "username": user.get("username") or user.get("name") or "",
            "email": user.get("email") or "",
            "name": user.get("name") or "",
        }

    def ensure_project(self, name: str) -> dict:
        status, data, _headers = _json_request(
            "POST",
            self._url("/v11/projects"),
            {"name": name, "framework": None},
            self.token,
        )
        if status < 400:
            project = data.get("project") if isinstance(data.get("project"), dict) else data
            return {"id": project.get("id") or name, "name": project.get("name") or name, "created": True}
        if status in (409, 400) and ("exist" in json.dumps(data).lower() or status == 409):
            status2, data2, _ = _json_request("GET", self._url(f"/v9/projects/{name}"), None, self.token)
            if status2 < 400:
                project = data2.get("project") if isinstance(data2.get("project"), dict) else data2
                return {"id": project.get("id") or name, "name": project.get("name") or name, "created": False}
        message = data.get("error") if isinstance(data.get("error"), str) else None
        if not message and isinstance(data.get("error"), dict):
            message = data["error"].get("message")
        raise AppError(f"创建 Vercel 项目失败：{message or data.get('message') or status}", code="vercel_error")

    def set_env(self, project: str, key: str, value: str) -> None:
        payload = {
            "key": key,
            "value": value,
            "type": "encrypted",
            "target": ["production", "preview", "development"],
        }
        status, data, _headers = _json_request(
            "POST",
            self._url(f"/v10/projects/{project}/env", {"upsert": "true"}),
            payload,
            self.token,
        )
        if status < 400:
            return
        # Older/newer API variants may reject upsert; try patching the existing key.
        status2, listing, _ = _json_request("GET", self._url(f"/v9/projects/{project}/env"), None, self.token)
        if status2 < 400:
            envs = listing.get("envs") if isinstance(listing.get("envs"), list) else []
            for item in envs:
                if isinstance(item, dict) and item.get("key") == key:
                    patch_status, _data, _ = _json_request(
                        "PATCH",
                        self._url(f"/v9/projects/{project}/env/{item.get('id')}"),
                        {"value": value, "target": ["production", "preview", "development"]},
                        self.token,
                    )
                    if patch_status < 400:
                        return
        message = data.get("error") if isinstance(data.get("error"), str) else None
        if not message and isinstance(data.get("error"), dict):
            message = data["error"].get("message")
        raise AppError(f"写入 Vercel 环境变量 {key} 失败：{message or data.get('message') or status}", code="vercel_error")

    def create_deployment(self, name: str, files: dict[str, bytes]) -> dict:
        payload_files = [
            {
                "file": path,
                "data": base64.b64encode(content).decode("ascii"),
                "encoding": "base64",
            }
            for path, content in sorted(files.items())
        ]
        payload = {
            "name": name,
            "files": payload_files,
            "target": "production",
            "projectSettings": {"framework": None},
        }
        data = self._call(
            "POST",
            "/v13/deployments",
            payload,
            {"forceNew": "1", "skipAutoDetectionConfirmation": "1"},
        )
        url = str(data.get("url") or "").strip()
        if url and not url.startswith(("http://", "https://")):
            url = "https://" + url
        return {
            "id": data.get("id") or "",
            "url": url,
            "ready_state": data.get("readyState") or "QUEUED",
            "inspector_url": data.get("inspectorUrl") or "",
            "aliases": data.get("alias") if isinstance(data.get("alias"), list) else [],
            "target": data.get("target") or "production",
        }

    def deployment_status(self, deployment_id: str) -> dict:
        data = self._call("GET", f"/v13/deployments/{deployment_id}")
        url = str(data.get("url") or "").strip()
        if url and not url.startswith(("http://", "https://")):
            url = "https://" + url
        return {
            "id": data.get("id") or deployment_id,
            "url": url,
            "ready_state": data.get("readyState") or "",
            "inspector_url": data.get("inspectorUrl") or "",
        }


# --------------------------------------------------------------------- bundle
def _slugify_project_name(raw: str, fallback: str) -> str:
    name = re.sub(r"[^a-z0-9-]+", "-", str(raw or "").lower()).strip("-")
    name = re.sub(r"-{2,}", "-", name)
    if not name:
        name = fallback
    return name[:90].strip("-") or fallback


def _inject_deploy_sdk(html: str, project_ctx: dict) -> str:
    if "data-atoms-deploy" in html:
        return html
    ctx = json.dumps(project_ctx, ensure_ascii=False).replace("</", "<\\/")
    snippet = (
        f'<script data-atoms-deploy="1">window.__ATOMS_PROJECT__ = {ctx};'
        'window.__ATOMS_RUNTIME_BASE__ = "/api/atoms?p=";</script>'
        '<script data-atoms-deploy="1" src="/atoms-sdk.js" defer></script>'
    )
    if re.search(r"</head\s*>", html, flags=re.I):
        return re.sub(r"</head\s*>", lambda m: snippet + m.group(0), html, count=1, flags=re.I)
    if re.search(r"</body\s*>", html, flags=re.I):
        return re.sub(r"</body\s*>", lambda m: snippet + m.group(0), html, count=1, flags=re.I)
    return snippet + html


def _read_tree(base: Path) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    if not base.exists():
        return files
    for path in sorted(base.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(base).as_posix()
        if rel.startswith(".") or "/." in rel or "__pycache__" in rel or rel.endswith(".tmp"):
            continue
        try:
            files[rel] = path.read_bytes()
        except OSError:
            continue
    return files


def build_vercel_bundle(store, pid: str) -> dict[str, bytes]:
    meta = store.get_meta(pid)
    project_dir = store.project_dir(pid)
    published = project_dir / "published"
    source = published if (published / "index.html").is_file() else store.site_dir(pid)
    if not (source / "index.html").is_file():
        raise AppError("当前项目还没有可部署的 index.html", code="not_buildable")
    files = _read_tree(source)
    cloud_schema = meta.get("cloud") if isinstance(meta.get("cloud"), dict) and meta["cloud"].get("enabled") else None
    project_ctx = {"id": pid, "name": meta.get("title") or ""}
    if cloud_schema:
        for path, content in list(files.items()):
            if path.lower().endswith((".html", ".htm")):
                try:
                    text = content.decode("utf-8")
                except UnicodeDecodeError:
                    continue
                files[path] = _inject_deploy_sdk(text, project_ctx).encode("utf-8")

    sdk = SDK_SOURCE.read_text(encoding="utf-8")
    files["atoms-sdk.js"] = sdk.encode("utf-8")

    if "vercel.json" not in files:
        files["vercel.json"] = json.dumps(
            {
                "version": 2,
                "cleanUrls": True,
                "trailingSlash": False,
                "headers": [
                    {"source": "/api/(.*)", "headers": [{"key": "Cache-Control", "value": "no-store"}]},
                    {"source": "/(.*)\\.html", "headers": [{"key": "Cache-Control", "value": "public, max-age=0, must-revalidate"}]},
                ],
            },
            indent=2,
        ).encode("utf-8")

    turso = store.turso_config(pid)
    config = {
        "project_id": pid,
        "title": meta.get("title") or "",
        "cloud": cloud_schema,
        "database": "turso" if (turso and turso.get("url")) else "unconfigured",
    }
    files["atoms_config.json"] = json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8")

    if cloud_schema:
        files["api/atoms.py"] = _ENTRY_SOURCE.encode("utf-8")
        files["_atoms/__init__.py"] = b'"""Vendored Atoms Cloud runtime for Vercel deployments."""\n'
        files["_atoms/cloud.py"] = CLOUD_SOURCE.read_bytes()
        files["_atoms/errors.py"] = ERRORS_SOURCE.read_bytes()
        files["_atoms/turso_db.py"] = TURSO_SOURCE.read_bytes()
        files["requirements.txt"] = b"# No third-party dependencies: the function only uses the Python standard library.\n"
        # Vercel needs to bundle the vendored package with the function.
        vercel = json.loads(files["vercel.json"].decode("utf-8")) if "vercel.json" in files else {}
        if isinstance(vercel, dict):
            functions = vercel.get("functions") if isinstance(vercel.get("functions"), dict) else {}
            functions["api/atoms.py"] = {"includeFiles": "_atoms/**", "maxDuration": 30}
            vercel["functions"] = functions
            files["vercel.json"] = json.dumps(vercel, ensure_ascii=False, indent=2).encode("utf-8")

    files["DEPLOY.md"] = _deploy_readme(meta, bool(cloud_schema), turso).encode("utf-8")
    return files


def _deploy_readme(meta: dict, cloud_enabled: bool, turso: dict | None) -> str:
    lines = [
        f"# {meta.get('title') or 'Atoms 应用'} · Vercel 部署包",
        "",
        "这个目录由本地 Atoms Demo 生成，可直接 `vercel deploy --prod`，也可以在 Vercel 控制台导入。",
        "",
        "## 环境变量",
        "",
    ]
    if cloud_enabled:
        lines += [
            "- `TURSO_DATABASE_URL`：Turso 数据库 URL（`libsql://…` 或 `https://…`）",
            "- `TURSO_AUTH_TOKEN`：该数据库的 Token",
            "",
            "云能力（认证 / 数据集合 / 事件 / 本地模拟支付）由 `api/atoms.py` 提供，数据保存在 Turso。",
            "对象存储仍只在本地运行时可用，部署环境会返回 501。",
        ]
    else:
        lines.append("这是一个纯静态站点，不需要环境变量。")
    if turso and turso.get("url"):
        lines += ["", f"生成时使用的 Turso 数据库：`{turso.get('url')}`（Token 不会写入部署包）。"]
    lines += [
        "",
        "## 说明",
        "",
        "Vercel 部署的是**已发布快照**，不是本地预览目录；后续修改需要重新发布 / 重新部署。",
        "本地 Demo 的 `/p/<slug>/` 与这里的 Vercel 域名互不影响。",
        "",
    ]
    return "\n".join(lines)


# ------------------------------------------------------------------ turso sync
def sync_to_turso(store, pid: str) -> dict:
    cfg = store.turso_config(pid)
    if not cfg or not cfg.get("url") or not cfg.get("token"):
        raise AppError("请先配置 Turso 数据库 URL 与 Token", code="turso_not_configured")
    client = TursoClient(cfg["url"], cfg["token"])
    from .cloud import SQLITE_SCHEMA

    client.ensure_schema(SQLITE_SCHEMA, force=True)
    source = store.project_dir(pid) / "cloud.sqlite3"
    pushed: dict[str, int] = {}
    if source.is_file():
        connection = sqlite3.connect(str(source), timeout=15)
        connection.row_factory = sqlite3.Row
        try:
            for table in TURSO_TABLES:
                try:
                    rows = [dict(row) for row in connection.execute(f"SELECT * FROM {table}").fetchall()]
                except sqlite3.Error:
                    continue
                if not rows:
                    pushed[table] = 0
                    continue
                columns = list(rows[0].keys())
                placeholders = ",".join("?" for _ in columns)
                column_sql = ",".join(columns)
                statements = [
                    (
                        f"INSERT OR REPLACE INTO {table} ({column_sql}) VALUES ({placeholders})",
                        [row.get(column) for column in columns],
                    )
                    for row in rows
                ]
                for start in range(0, len(statements), 40):
                    client.pipeline(statements[start : start + 40])
                pushed[table] = len(rows)
        finally:
            connection.close()
    remote_counts = client.table_counts(TURSO_TABLES)
    result = {
        "url": normalize_url(cfg["url"]),
        "pushed": pushed,
        "tables": remote_counts,
        "synced_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "note": "同步为按主键覆盖写入（INSERT OR REPLACE），不会删除远端多出的记录。",
    }
    store.record_deploy(pid, "turso", result)
    return result


def turso_status(store, pid: str) -> dict:
    cfg = store.turso_config(pid)
    configured = bool(cfg and cfg.get("url") and cfg.get("token"))
    state = (store.deploy_state(pid).get("turso") if isinstance(store.deploy_state(pid).get("turso"), dict) else {})
    if not configured:
        state = {}
    return {
        "configured": configured,
        "url": (cfg or {}).get("url") or "",
        "has_token": bool((cfg or {}).get("token")),
        "mode": (cfg or {}).get("mode") or "local",
        "last_sync": state.get("synced_at") or "",
        "tables": state.get("tables") if isinstance(state.get("tables"), dict) else {},
        "note": "数据库可用 Turso（libSQL over HTTP）；本地 SQLite 仍是默认存储，切换后预览会直接读写 Turso。",
    }


def vercel_status(store, pid: str) -> dict:
    meta = store.get_meta(pid)
    state = meta.get("deploy") if isinstance(meta.get("deploy"), dict) else {}
    vercel = state.get("vercel") if isinstance(state.get("vercel"), dict) else {}
    return {
        "project": vercel.get("project") or "",
        "url": vercel.get("url") or "",
        "deployment_id": vercel.get("deployment_id") or "",
        "ready_state": vercel.get("ready_state") or "",
        "deployed_at": vercel.get("deployed_at") or "",
        "history": vercel.get("history") if isinstance(vercel.get("history"), list) else [],
        "bundle_dir": str(store.project_dir(pid) / DEPLOY_DIR),
        "note": "部署使用已发布快照；未配置 Token 时会生成可手动部署的本地包。",
    }


def write_bundle(store, pid: str, files: dict[str, bytes]) -> Path:
    target = store.project_dir(pid) / DEPLOY_DIR
    if target.exists():
        shutil.rmtree(target, ignore_errors=True)
    for rel, content in files.items():
        path = target / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    return target


def record_vercel_deploy(store, pid: str, deployment: dict, project_name: str) -> dict:
    meta = store.get_meta(pid)
    state = meta.get("deploy") if isinstance(meta.get("deploy"), dict) else {}
    vercel = state.get("vercel") if isinstance(state.get("vercel"), dict) else {}
    history = vercel.get("history") if isinstance(vercel.get("history"), list) else []
    entry = {
        "id": deployment.get("id") or "",
        "url": deployment.get("url") or "",
        "ready_state": deployment.get("ready_state") or "QUEUED",
        "project": project_name,
        "deployed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    history = [item for item in history if isinstance(item, dict) and item.get("id") != entry["id"]]
    history.append(entry)
    vercel.update(
        {
            "project": project_name,
            "url": entry["url"],
            "deployment_id": entry["id"],
            "ready_state": entry["ready_state"],
            "deployed_at": entry["deployed_at"],
            "history": history[-MAX_DEPLOY_HISTORY:],
        }
    )
    state["vercel"] = vercel
    store.record_deploy(pid, "vercel", vercel)
    return vercel


# --------------------------------------------------------------- generated code
_ENTRY_SOURCE = r'''"""Atoms Cloud runtime for Vercel (Python serverless function).

Generated by the local Atoms Demo. Routes are addressed through ``?p=<path>``
because the browser SDK is injected with ``/api/atoms?p=`` as its base URL.
"""

from __future__ import annotations

import json
import os
import sys
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from _atoms.cloud import CloudRuntime, SQLITE_SCHEMA  # noqa: E402
from _atoms.errors import AppError  # noqa: E402
from _atoms.turso_db import TursoConnection  # noqa: E402

with open(os.path.join(ROOT, "atoms_config.json"), encoding="utf-8") as _fh:
    CONFIG = json.load(_fh)

PID = str(CONFIG.get("project_id") or "project")
RUNTIME = str(CONFIG.get("runtime") or "vercel")


class BundledStore:
    """Minimal ProjectStore facade for CloudRuntime inside a serverless function."""

    def __init__(self, config):
        self.config = config
        self.base = Path("/tmp") / "atoms-deploy" / PID

    def get_meta(self, pid):
        return {"id": PID, "title": self.config.get("title") or "", "cloud": self.config.get("cloud")}

    def project_dir(self, pid):
        self.base.mkdir(parents=True, exist_ok=True)
        return self.base


class DeployedCloud(CloudRuntime):
    @contextmanager
    def _connection(self, pid):
        url = (os.environ.get("TURSO_DATABASE_URL") or "").strip()
        token = (os.environ.get("TURSO_AUTH_TOKEN") or "").strip()
        if not url:
            raise AppError(
                "部署环境还没有配置 TURSO_DATABASE_URL / TURSO_AUTH_TOKEN",
                code="turso_not_configured",
                status=503,
            )
        conn = TursoConnection(url, token)
        try:
            conn.executescript(SQLITE_SCHEMA)
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


STORE = BundledStore(CONFIG)
CLOUD = DeployedCloud(STORE)


def _parts(path):
    return [unquote(part) for part in str(path or "").split("/") if part]


def route(method, path, params, body, headers):
    parts = _parts(path)
    token = headers.get("authorization") or ""
    token = token[7:].strip() if token.lower().startswith("bearer ") else ""

    if parts == ["health"] and method == "GET":
        database = "turso" if (os.environ.get("TURSO_DATABASE_URL") or "").strip() else "unconfigured"
        return 200, {"ok": True, "project": PID, "cloud": CLOUD.public_schema(PID), "runtime": RUNTIME, "database": database}

    if parts and parts[0] == "auth" and len(parts) == 2:
        action = parts[1]
        if action == "register" and method == "POST":
            return 201, CLOUD.register(PID, body)
        if action == "login" and method == "POST":
            return 200, CLOUD.login(PID, body)
        if action == "logout" and method == "POST":
            return 200, CLOUD.logout(PID, token)
        if action == "me" and method == "GET":
            user = CLOUD.authenticate(PID, token)
            if not user:
                raise AppError("请先登录", code="unauthorized", status=401)
            return 200, {"user": user}

    if parts and parts[0] == "auth" and len(parts) in (2, 3) and parts[1] == "api-keys":
        user = CLOUD.authenticate(PID, token)
        if method == "GET" and len(parts) == 2:
            return 200, CLOUD.list_api_keys(PID, user)
        if method == "POST" and len(parts) == 2:
            CLOUD.require_scope(user, "write")
            return 201, CLOUD.create_api_key(PID, user, body)
        if method == "DELETE" and len(parts) == 3:
            CLOUD.require_scope(user, "write")
            return 200, CLOUD.revoke_api_key(PID, parts[2], user)

    if parts and parts[0] == "collections" and len(parts) in (2, 3):
        name = parts[1]
        user = CLOUD.authenticate(PID, token)
        if len(parts) == 2:
            if method == "GET":
                CLOUD.require_scope(user, "read")
                return 200, CLOUD.list_records(PID, name, user, params)
            if method == "POST":
                CLOUD.require_scope(user, "write")
                return 201, CLOUD.create_record(PID, name, user, body)
        if len(parts) == 3:
            if method in ("PATCH", "PUT"):
                CLOUD.require_scope(user, "write")
                return 200, CLOUD.update_record(PID, name, parts[2], user, body)
            if method == "DELETE":
                CLOUD.require_scope(user, "write")
                return 200, CLOUD.delete_record(PID, name, parts[2], user)

    if parts == ["events"]:
        if method == "POST":
            user = CLOUD.authenticate(PID, token)
            CLOUD.require_scope(user, "write")
            return 201, CLOUD.track_event(PID, body, user)
        if method == "GET":
            return 200, CLOUD.event_summary(PID)

    if parts and parts[0] == "payments":
        if len(parts) == 2 and parts[1] == "orders":
            user = CLOUD.authenticate(PID, token)
            if method == "GET":
                CLOUD.require_scope(user, "read")
                return 200, CLOUD.list_orders(PID, user)
            if method == "POST":
                CLOUD.require_scope(user, "write")
                return 201, CLOUD.create_order(PID, user, body)
        if len(parts) == 3 and parts[1] == "orders" and method == "GET":
            user = CLOUD.authenticate(PID, token)
            CLOUD.require_scope(user, "read")
            return 200, CLOUD.get_order(PID, parts[2], user)
        if len(parts) == 2 and parts[1] == "subscriptions":
            user = CLOUD.authenticate(PID, token)
            if method == "GET":
                CLOUD.require_scope(user, "read")
                return 200, CLOUD.list_subscriptions(PID, user)
            if method == "POST":
                CLOUD.require_scope(user, "write")
                return 201, CLOUD.create_subscription(PID, user, body)
        if len(parts) == 4 and parts[1] == "subscriptions" and parts[3] == "cancel" and method == "POST":
            user = CLOUD.authenticate(PID, token)
            CLOUD.require_scope(user, "write")
            return 200, CLOUD.cancel_subscription(PID, parts[2], user)

    if parts and parts[0] == "storage":
        raise AppError(
            "云端部署暂不提供对象存储；请在本地预览中使用 Atoms.storage，或接入外部对象存储。",
            code="storage_remote_unsupported",
            status=501,
        )

    raise AppError("运行时接口不存在", code="not_found", status=404)


def dispatch(method, path, query, body, headers):
    try:
        return route(method, path, query, body, headers)
    except AppError as exc:
        return exc.status, exc.to_dict()
    except Exception as exc:  # noqa: BLE001
        return 500, {"error": {"message": "云端函数内部错误：" + str(exc), "code": "internal"}}


class handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: A003
        return

    def _handle(self, method):
        parsed = urlsplit(self.path)
        query = {key: values[-1] for key, values in parse_qs(parsed.query).items() if values}
        path = query.get("p") or parsed.path
        length = 0
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            length = 0
        raw = self.rfile.read(min(length, 2_000_000)) if length > 0 else b""
        body = {}
        if raw:
            try:
                body = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                body = {}
        headers = {key.lower(): value for key, value in self.headers.items()}
        status, payload = dispatch(method, path, query, body if isinstance(body, dict) else {}, headers)
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802
        self._handle("GET")

    def do_POST(self):  # noqa: N802
        self._handle("POST")

    def do_PUT(self):  # noqa: N802
        self._handle("PUT")

    def do_PATCH(self):  # noqa: N802
        self._handle("PATCH")

    def do_DELETE(self):  # noqa: N802
        self._handle("DELETE")
'''
