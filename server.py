#!/usr/bin/env python3
"""Atoms Demo HTTP server (Python standard library only).

Run:
    python server.py --port 8787
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sys
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from app import catalog, integrations, verify
from app.cloud import CloudRuntime, crm_schema
from app.errors import AppError, RunCancelled
from app.generator import prompt_char_limit, run_team_pipeline
from app.llm_client import test_connection
from app.project_store import ProjectStore, now_iso
from app.settings_store import PROVIDERS, SettingsStore

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = Path(os.environ.get("ATOMS_DATA_DIR") or (BASE_DIR / "data"))

APP_NAME = "Atoms Demo"
APP_VERSION = "1.0.0"

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".zip": "application/zip",
}


class AppContext:
    def __init__(self, data_dir: Path | None = None, static_dir: Path | None = None):
        self.data_dir = Path(data_dir) if data_dir else DATA_DIR
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.static_dir = Path(static_dir) if static_dir else STATIC_DIR
        self.settings = SettingsStore(self.data_dir)
        self.projects = ProjectStore(self.data_dir)
        self.cloud = CloudRuntime(self.projects)
        self._busy_lock = threading.Lock()
        self._busy: set[str] = set()
        self._runs_lock = threading.Lock()
        self._runs: dict[str, dict] = {}

    def acquire(self, pid: str) -> bool:
        with self._busy_lock:
            if pid in self._busy:
                return False
            self._busy.add(pid)
            return True

    def release(self, pid: str) -> None:
        with self._busy_lock:
            self._busy.discard(pid)

    # ------------------------------------------------------------ run registry
    def create_run(self, pid: str) -> tuple[str, threading.Event]:
        run_id = "run_" + uuid.uuid4().hex[:12]
        event = threading.Event()
        with self._runs_lock:
            self._runs[run_id] = {"pid": pid, "event": event, "started_at": now_iso()}
        return run_id, event

    def finish_run(self, run_id: str) -> None:
        with self._runs_lock:
            self._runs.pop(run_id, None)

    def cancel_run(self, run_id: str) -> bool:
        with self._runs_lock:
            info = self._runs.get(run_id)
        if not info:
            return False
        info["event"].set()
        return True

    def cancel_project_runs(self, pid: str) -> bool:
        with self._runs_lock:
            infos = [info for info in self._runs.values() if info["pid"] == pid]
        for info in infos:
            info["event"].set()
        return bool(infos)


def _derive_initial_title(prompt: str) -> str:
    clean = re.sub(r"\s+", " ", (prompt or "")).strip()
    clean = clean.strip("，。,.!！?？ ")
    if not clean:
        return "新项目"
    return clean[:22] + ("…" if len(clean) > 22 else "")


class AtomsHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "AtomsDemo/1.0"
    sys_version = ""

    # ------------------------------------------------------------- utilities
    @property
    def ctx(self) -> AppContext:
        return self.server.context  # type: ignore[attr-defined]

    def log_message(self, fmt: str, *args) -> None:  # noqa: A003
        if getattr(self.server, "quiet", False):
            return
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def _send_bytes(
        self,
        status: int,
        data: bytes,
        content_type: str,
        *,
        cache: str = "no-store",
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def _send_json(
        self,
        status: int,
        payload: dict,
        *,
        cache: str = "no-store",
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8", cache=cache, extra_headers=extra_headers)

    def _send_error_obj(self, exc: AppError) -> None:
        self._send_json(exc.status, exc.to_dict())

    def _read_json(self) -> dict:
        length = 0
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise AppError("请求格式不正确")
        if length > 8_000_000:
            self._body_drained = True
            self.close_connection = True
            raise AppError("请求内容过大", status=413, code="too_large")
        if length <= 0:
            self._body_drained = True
            return {}
        raw = self.rfile.read(length)
        self._body_drained = True
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise AppError("请求体不是合法的 JSON")
        if not isinstance(data, dict):
            raise AppError("请求体必须是 JSON 对象")
        return data

    def _drain_request_body(self) -> None:
        """Discard any unread request body so keep-alive connections stay in sync."""
        self._body_drained = True
        if self.close_connection:
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (ValueError, AttributeError):
            return
        remaining = length
        while remaining > 0:
            try:
                chunk = self.rfile.read(min(remaining, 65536))
            except OSError:
                break
            if not chunk:
                break
            remaining -= len(chunk)
        if remaining > 0:
            self.close_connection = True

    def handle_one_request(self) -> None:
        self._body_drained = False
        try:
            super().handle_one_request()
        finally:
            if not self._body_drained:
                self._drain_request_body()

    @staticmethod
    def _content_type(path: Path) -> str:
        ext = path.suffix.lower()
        if ext in MIME_TYPES:
            return MIME_TYPES[ext]
        guessed, _ = mimetypes.guess_type(str(path))
        return guessed or "application/octet-stream"

    def _serve_path(self, path: Path) -> None:
        try:
            data = path.read_bytes()
        except OSError:
            self._send_json(404, {"error": {"message": "文件不存在", "code": "not_found"}})
            return
        self._send_bytes(200, data, self._content_type(path), cache="no-store")

    @staticmethod
    def _inject_runtime(html_text: str, pid: str, title: str = "") -> str:
        """Inject the project context + Atoms Cloud SDK into served HTML documents."""
        if "__ATOMS_PROJECT__" in html_text and "/runtime/sdk.js" in html_text:
            return html_text
        ctx_json = json.dumps({"id": pid, "name": title or ""}, ensure_ascii=False).replace("</", "<\\/")
        snippet = (
            f'<script>window.__ATOMS_PROJECT__ = {ctx_json};</script>'
            '<script src="/runtime/sdk.js"></script>'
        )
        if re.search(r"</head\s*>", html_text, flags=re.I):
            return re.sub(r"</head\s*>", lambda m: snippet + m.group(0), html_text, count=1, flags=re.I)
        return snippet + html_text

    def _serve_site_file(self, target: Path, pid: str, title: str = "") -> None:
        ext = target.suffix.lower()
        if ext in (".html", ".htm"):
            try:
                text = target.read_text(encoding="utf-8", errors="replace")
            except OSError:
                self._not_found("文件不存在")
                return
            text = self._inject_runtime(text, pid, title)
            self._send_bytes(200, text.encode("utf-8"), MIME_TYPES.get(ext, "text/html; charset=utf-8"))
            return
        self._serve_path(target)

    def _bearer_token(self) -> str | None:
        header = self.headers.get("Authorization") or ""
        if header.lower().startswith("bearer "):
            return header[7:].strip() or None
        return None

    def _handle_runtime(self, method: str, path: str, query: str = "") -> None:
        """Local Atoms Cloud runtime API: auth, collections, storage, API keys, payments, events."""
        cloud = self.ctx.cloud
        parts = [p for p in path.split("/") if p]
        if len(parts) < 4 or parts[0] != "runtime" or parts[2] != "api":
            self._not_found("运行时接口不存在")
            return
        pid = parts[1]
        rest = parts[3:]
        token = self._bearer_token()
        params = {key: values[-1] for key, values in parse_qs(query).items() if values}

        if rest == ["health"] and method == "GET":
            self._send_json(200, {"ok": True, "project": pid, "cloud": cloud.public_schema(pid)})
            return

        # ------------------------------------------------------------- auth
        if rest and rest[0] == "auth" and len(rest) == 2:
            action = rest[1]
            if action == "register" and method == "POST":
                self._send_json(201, cloud.register(pid, self._read_json()))
                return
            if action == "login" and method == "POST":
                self._send_json(200, cloud.login(pid, self._read_json()))
                return
            if action == "logout" and method == "POST":
                self._send_json(200, cloud.logout(pid, token))
                return
            if action == "me" and method == "GET":
                user = cloud.authenticate(pid, token)
                if not user:
                    raise AppError("请先登录", code="unauthorized", status=401)
                self._send_json(200, {"user": user})
                return

        # -------------------------------------------------------- API keys
        if rest and rest[0] == "auth" and len(rest) in (2, 3) and rest[1] == "api-keys":
            if method == "GET" and len(rest) == 2:
                user = cloud.authenticate(pid, token)
                self._send_json(200, cloud.list_api_keys(pid, user))
                return
            if method == "POST" and len(rest) == 2:
                user = cloud.authenticate(pid, token)
                cloud.require_scope(user, "write")
                self._send_json(201, cloud.create_api_key(pid, user, self._read_json()))
                return
            if method == "DELETE" and len(rest) == 3:
                user = cloud.authenticate(pid, token)
                cloud.require_scope(user, "write")
                self._send_json(200, cloud.revoke_api_key(pid, unquote(rest[2]), user))
                return

        # ------------------------------------------------------------ storage
        if rest and rest[0] == "storage":
            if len(rest) == 1:
                if method == "GET":
                    user = cloud.authenticate(pid, token)
                    cloud.require_scope(user, "read")
                    self._send_json(200, cloud.list_objects(pid, user, params))
                    return
                if method == "POST":
                    user = cloud.authenticate(pid, token)
                    cloud.require_scope(user, "write")
                    self._send_json(201, cloud.put_object(pid, user, self._read_json()))
                    return
            if len(rest) >= 2:
                key = "/".join(rest[1:])
                if method == "GET":
                    # Public read: like an object-storage public URL (no auth header needed).
                    data, mime = cloud.get_object(pid, key)
                    self._send_bytes(
                        200,
                        data,
                        mime or "application/octet-stream",
                        extra_headers={"Content-Disposition": f'inline; filename="{key.split("/")[-1]}"'},
                    )
                    return
                if method == "DELETE":
                    user = cloud.authenticate(pid, token)
                    cloud.require_scope(user, "write")
                    self._send_json(200, cloud.delete_object(pid, key, user))
                    return

        # ----------------------------------------------------------- payments
        if rest and rest[0] == "payments":
            if len(rest) == 2 and rest[1] == "orders":
                if method == "GET":
                    user = cloud.authenticate(pid, token)
                    cloud.require_scope(user, "read")
                    self._send_json(200, cloud.list_orders(pid, user))
                    return
                if method == "POST":
                    user = cloud.authenticate(pid, token)
                    cloud.require_scope(user, "write")
                    self._send_json(201, cloud.create_order(pid, user, self._read_json()))
                    return
            if len(rest) == 3 and rest[1] == "orders" and method == "GET":
                user = cloud.authenticate(pid, token)
                cloud.require_scope(user, "read")
                self._send_json(200, cloud.get_order(pid, unquote(rest[2]), user))
                return
            if len(rest) == 2 and rest[1] == "subscriptions":
                if method == "GET":
                    user = cloud.authenticate(pid, token)
                    cloud.require_scope(user, "read")
                    self._send_json(200, cloud.list_subscriptions(pid, user))
                    return
                if method == "POST":
                    user = cloud.authenticate(pid, token)
                    cloud.require_scope(user, "write")
                    self._send_json(201, cloud.create_subscription(pid, user, self._read_json()))
                    return
            if len(rest) == 4 and rest[1] == "subscriptions" and rest[3] == "cancel" and method == "POST":
                user = cloud.authenticate(pid, token)
                cloud.require_scope(user, "write")
                self._send_json(200, cloud.cancel_subscription(pid, unquote(rest[2]), user))
                return

        # ------------------------------------------------------------ events
        if rest and rest[0] == "events" and len(rest) == 1:
            if method == "POST":
                user = cloud.authenticate(pid, token)
                cloud.require_scope(user, "write")
                self._send_json(201, cloud.track_event(pid, self._read_json(), user))
                return
            if method == "GET":
                self._send_json(200, cloud.event_summary(pid))
                return

        # -------------------------------------------------------- collections
        if rest and rest[0] == "collections" and len(rest) in (2, 3):
            name = unquote(rest[1])
            user = cloud.authenticate(pid, token)
            if len(rest) == 2:
                if method == "GET":
                    cloud.require_scope(user, "read")
                    self._send_json(200, cloud.list_records(pid, name, user, params))
                    return
                if method == "POST":
                    cloud.require_scope(user, "write")
                    self._send_json(201, cloud.create_record(pid, name, user, self._read_json()))
                    return
            if len(rest) == 3:
                rid = unquote(rest[2])
                if method in ("PATCH", "PUT"):
                    cloud.require_scope(user, "write")
                    self._send_json(200, cloud.update_record(pid, name, rid, user, self._read_json()))
                    return
                if method == "DELETE":
                    cloud.require_scope(user, "write")
                    self._send_json(200, cloud.delete_record(pid, name, rid, user))
                    return
        self._not_found("运行时接口不存在")

    @staticmethod
    def _resolve_under(base: Path, rel: str) -> Path | None:
        try:
            base_resolved = base.resolve()
            candidate = (base_resolved / rel).resolve()
        except (OSError, ValueError):
            return None
        if candidate != base_resolved and base_resolved not in candidate.parents:
            return None
        return candidate

    def _redirect(self, location: str) -> None:
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _not_found(self, message: str = "页面不存在") -> None:
        self._send_json(404, {"error": {"message": message, "code": "not_found"}})

    # --------------------------------------------------------------- GET/HEAD
    def do_GET(self) -> None:  # noqa: N802
        self._route_get(head=False)

    def do_HEAD(self) -> None:  # noqa: N802
        self._route_get(head=True)

    def _route_get(self, head: bool) -> None:
        parsed = urlsplit(self.path)
        path = unquote(parsed.path)
        try:
            if path == "/runtime/sdk.js":
                sdk = self.ctx.static_dir / "js" / "atoms-cloud-sdk.js"
                if not sdk.is_file():
                    self._not_found("运行时 SDK 不存在")
                    return
                self._serve_path(sdk)
                return
            if path.startswith("/runtime/"):
                self._handle_runtime("GET", path, parsed.query)
                return
            if path == "/api/health":
                self._send_json(200, {"ok": True, "app": APP_NAME, "version": APP_VERSION, "time": now_iso()})
                return
            if path == "/api/bootstrap":
                self._send_json(
                    200,
                    {
                        "app": {"name": APP_NAME, "version": APP_VERSION},
                        "settings": self.ctx.settings.public(),
                        "templates": catalog.public_templates(),
                        "projects": self.ctx.projects.list(),
                    },
                )
                return
            if path == "/api/settings":
                self._send_json(200, {"settings": self.ctx.settings.public()})
                return
            if path == "/api/templates":
                self._send_json(200, {"templates": catalog.public_templates()})
                return
            if path == "/api/projects":
                self._send_json(200, {"projects": self.ctx.projects.list()})
                return
            if path.startswith("/api/projects/"):
                parts = [p for p in path.split("/") if p]
                if len(parts) == 3:
                    project = self.ctx.projects.get(parts[2])
                    self._send_json(200, {"project": project})
                    return
                if len(parts) == 4 and parts[3] == "export":
                    data, filename = self.ctx.projects.export_zip(parts[2])
                    self._send_bytes(
                        200,
                        data,
                        "application/zip",
                        extra_headers={"Content-Disposition": f'attachment; filename="{filename}"'},
                    )
                    return
                if len(parts) == 5 and parts[3] == "publish" and parts[4] == "history":
                    self._send_json(200, {"history": self.ctx.projects.publish_history(parts[2])})
                    return
                if len(parts) == 4 and parts[3] == "deploy":
                    self._send_deploy_status(parts[2])
                    return
                if len(parts) == 6 and parts[3] == "deploy" and parts[4] == "vercel" and parts[5] == "status":
                    self._refresh_vercel_status(parts[2])
                    return
                self._not_found("接口不存在")
                return

            if path == "/p" or path.startswith("/p/"):
                rest = path[len("/p") :].lstrip("/")
                if not rest:
                    self._send_json(404, {"error": {"message": "未指定站点地址", "code": "not_found"}})
                    return
                if "/" not in rest:
                    self._redirect(f"/p/{rest}/")
                    return
                slug, rel = rest.split("/", 1)
                rel = rel or "index.html"
                info = self.ctx.projects.published_status(slug)
                if not info:
                    self._send_bytes(
                        404,
                        "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>站点不存在</title></head>"
                        "<body style=\"font-family:system-ui;background:#f5f4f0;color:#111;display:grid;place-items:center;min-height:100vh;margin:0\"><div style=\"text-align:center;padding:24px\"><h1>404 · 站点不存在</h1><p style=\"color:#666\">这个地址还没有发布任何应用。</p></div></body></html>".encode("utf-8"),
                        "text/html; charset=utf-8",
                    )
                    return
                pub_pid, pub_status = info
                if pub_status != "live":
                    label = "已暂停" if pub_status == "paused" else "已下线"
                    self._send_bytes(
                        410,
                        f"<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>应用{label}</title></head>"
                        f"<body style=\"font-family:system-ui;background:#f5f4f0;color:#111;display:grid;place-items:center;min-height:100vh;margin:0\"><div style=\"text-align:center;padding:24px\"><h1>应用{label}</h1><p style=\"color:#666\">该项目当前不可访问（状态：{pub_status}）。</p></div></body></html>".encode("utf-8"),
                        "text/html; charset=utf-8",
                    )
                    return
                target = self.ctx.projects.resolve_published_file(slug, rel)
                if not target:
                    self._not_found("线上站点文件不存在")
                    return
                try:
                    meta = self.ctx.projects.get_meta(pub_pid)
                    pub_info = meta.get("publish") if isinstance(meta.get("publish"), dict) else {}
                    title = pub_info.get("live_title") or meta.get("title") or ""
                except AppError:
                    title = ""
                self._serve_site_file(target, pub_pid, title)
                return

            if path == "/preview" or path.startswith("/preview/"):
                rest = path[len("/preview") :].lstrip("/")
                if not rest:
                    self._not_found("预览不存在")
                    return
                if "/" not in rest:
                    self._redirect(f"/preview/{rest}/")
                    return
                pid, rel = rest.split("/", 1)
                rel = rel or "index.html"
                target = self.ctx.projects.resolve_site_file(pid, rel)
                if not target:
                    self._not_found("预览文件不存在")
                    return
                try:
                    meta = self.ctx.projects.get_meta(pid)
                    title = meta.get("title") or ""
                except AppError:
                    title = ""
                self._serve_site_file(target, pid, title)
                return

            if path == "/templates" or path.startswith("/templates/"):
                rest = path[len("/templates") :].lstrip("/")
                if not rest:
                    self._redirect("/#/templates")
                    return
                if "/" not in rest:
                    slug = rest
                    if slug in catalog.TEMPLATE_BY_SLUG:
                        self._redirect(f"/templates/{slug}/")
                    else:
                        self._not_found("模板不存在")
                    return
                slug, rel = rest.split("/", 1)
                if slug not in catalog.TEMPLATE_BY_SLUG:
                    self._not_found("模板不存在")
                    return
                rel = rel or "index.html"
                if rel.endswith("/"):
                    rel += "index.html"
                try:
                    files = catalog.template_default_files(slug)
                except (KeyError, FileNotFoundError):
                    self._not_found("模板文件缺失")
                    return
                content = files.get(rel)
                if content is None:
                    self._not_found("模板文件不存在")
                    return
                ext = Path(rel).suffix.lower() or ".html"
                self._send_bytes(200, content.encode("utf-8"), MIME_TYPES.get(ext, "text/plain; charset=utf-8"))
                return

            if path.startswith("/static/"):
                rel = path[len("/static/") :]
                if not rel:
                    self._not_found()
                    return
                target = self._resolve_under(self.ctx.static_dir, rel)
                if not target or not target.is_file():
                    self._not_found()
                    return
                self._serve_path(target)
                return

            if path in ("/", "/index.html"):
                index_file = self.ctx.static_dir / "index.html"
                if not index_file.is_file():
                    self._send_json(500, {"error": {"message": "前端文件缺失：static/index.html", "code": "missing_static"}})
                    return
                self._serve_path(index_file)
                return

            if path == "/favicon.ico":
                self._send_bytes(204, b"", "image/x-icon")
                return

            self._not_found()
        except AppError as exc:
            self._send_error_obj(exc)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            try:
                self._send_json(500, {"error": {"message": f"服务器内部错误：{exc}", "code": "internal"}})
            except OSError:
                pass

    # ------------------------------------------------------------------ POST
    def do_POST(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        path = unquote(parsed.path)
        try:
            if path.startswith("/runtime/"):
                self._handle_runtime("POST", path, parsed.query)
                return
            if path.startswith("/api/runs/") and path.endswith("/cancel"):
                parts = [p for p in path.split("/") if p]
                if len(parts) == 4:
                    ok = self.ctx.cancel_run(parts[2])
                    if not ok:
                        raise AppError("该任务已经结束或不存在", code="run_not_found", status=404)
                    self._send_json(200, {"ok": True, "run_id": parts[2]})
                    return
            if path == "/api/settings/test":
                body = self._read_json()
                draft = body.get("draft") if isinstance(body.get("draft"), dict) else body
                runtime = self.ctx.settings.runtime(draft)
                result = test_connection(runtime)
                result["engine_label"] = self._engine_label_from(runtime)
                self._send_json(200, result)
                return

            if path == "/api/generate":
                body = self._read_json()
                prompt = str(body.get("prompt") or "").strip()
                if not prompt:
                    raise AppError("请先描述你想构建的内容")
                prompt_limit = prompt_char_limit(self.ctx.settings.runtime())
                if len(prompt) > prompt_limit:
                    raise AppError(
                        f"需求描述太长了，请精简到 {prompt_limit:,} 字以内（当前「最大输入 Tokens」配置可在 LLM 配置中调大）"
                    )
                mode = str(body.get("mode") or "build")
                if mode not in ("build", "plan", "ask"):
                    raise AppError("不支持的工作模式")
                self._stream_generation(prompt, project=None, mode=mode, approve_plan=bool(body.get("approve_plan")))
                return

            if path == "/api/projects":
                body = self._read_json()
                slug = body.get("template")
                if slug:
                    self._create_from_template(str(slug))
                    return
                title = str(body.get("title") or "未命名项目").strip() or "未命名项目"
                meta = self.ctx.projects.create(title)
                self._send_json(201, {"project": self.ctx.projects.get(meta["id"])})
                return

            if path.startswith("/api/projects/"):
                parts = [p for p in path.split("/") if p]
                if len(parts) == 4 and parts[3] == "generate":
                    pid = parts[2]
                    body = self._read_json()
                    prompt = str(body.get("prompt") or "").strip()
                    if not prompt:
                        raise AppError("请输入你想修改的内容")
                    prompt_limit = prompt_char_limit(self.ctx.settings.runtime())
                    if len(prompt) > prompt_limit:
                        raise AppError(
                            f"修改需求太长了，请精简到 {prompt_limit:,} 字以内（当前「最大输入 Tokens」配置可在 LLM 配置中调大）"
                        )
                    mode = str(body.get("mode") or "build")
                    if mode not in ("build", "plan", "ask"):
                        raise AppError("不支持的工作模式")
                    project = self.ctx.projects.get(pid, with_files=False)
                    self._stream_generation(prompt, project=project, mode=mode, approve_plan=bool(body.get("approve_plan")))
                    return
                if len(parts) == 4 and parts[3] == "cancel":
                    pid = parts[2]
                    self.ctx.projects.get_meta(pid)
                    cancelled = self.ctx.cancel_project_runs(pid)
                    self._send_json(200, {"ok": True, "pid": pid, "cancelled": cancelled})
                    return
                if len(parts) == 4 and parts[3] == "publish":
                    self._handle_publish(parts[2])
                    return
                if len(parts) == 5 and parts[3] == "publish" and parts[4] == "rollback":
                    body = self._read_json()
                    project = self.ctx.projects.rollback_publish(parts[2], body.get("version"))
                    self._send_json(200, {"project": project})
                    return
                if len(parts) == 5 and parts[3] == "publish" and parts[4] in ("check", "pause", "resume", "unpublish"):
                    if parts[4] == "check":
                        self._handle_publish_check(parts[2])
                    else:
                        status = {"pause": "paused", "resume": "live", "unpublish": "unpublished"}[parts[4]]
                        project = self.ctx.projects.set_publish_status(parts[2], status)
                        self._send_json(200, {"project": project})
                    return
                if len(parts) == 4 and parts[3] == "restore":
                    pid = parts[2]
                    body = self._read_json()
                    project = self.ctx.projects.restore(pid, body.get("version"))
                    self._send_json(200, {"project": project})
                    return
                if len(parts) == 4 and parts[3] == "rename":
                    pid = parts[2]
                    body = self._read_json()
                    project = self.ctx.projects.rename(pid, body.get("title") or "")
                    self._send_json(200, {"project": project})
                    return
                if len(parts) == 5 and parts[3] == "deploy" and parts[4] == "vercel":
                    self._handle_vercel_deploy(parts[2])
                    return
                if len(parts) == 6 and parts[3] == "deploy" and parts[4] == "turso":
                    action = parts[5]
                    if action == "test":
                        self._handle_turso_test(parts[2])
                        return
                    if action == "sync":
                        self._handle_turso_sync(parts[2])
                        return
                    if action == "mode":
                        self._handle_turso_mode(parts[2])
                        return
            if path == "/api/integrations/vercel/test":
                self._handle_vercel_test()
                return
            self._not_found("接口不存在")
        except AppError as exc:
            self._send_error_obj(exc)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            try:
                self._send_json(500, {"error": {"message": f"服务器内部错误：{exc}", "code": "internal"}})
            except OSError:
                pass

    def do_PUT(self) -> None:  # noqa: N802
        path = unquote(urlsplit(self.path).path)
        try:
            if path == "/api/settings":
                body = self._read_json()
                updated = self.ctx.settings.update(body)
                self._send_json(200, {"settings": updated})
                return
            if path.startswith("/api/projects/"):
                parts = [p for p in path.split("/") if p]
                if len(parts) == 5 and parts[3] == "deploy" and parts[4] == "turso":
                    self._handle_turso_config(parts[2])
                    return
            self._not_found("接口不存在")
        except AppError as exc:
            self._send_error_obj(exc)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            try:
                self._send_json(500, {"error": {"message": f"服务器内部错误：{exc}", "code": "internal"}})
            except OSError:
                pass

    def do_PATCH(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        path = unquote(parsed.path)
        try:
            if path.startswith("/runtime/"):
                self._handle_runtime("PATCH", path, parsed.query)
                return
            self._not_found("接口不存在")
        except AppError as exc:
            self._send_error_obj(exc)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            try:
                self._send_json(500, {"error": {"message": f"服务器内部错误：{exc}", "code": "internal"}})
            except OSError:
                pass

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        path = unquote(parsed.path)
        try:
            if path.startswith("/runtime/"):
                self._handle_runtime("DELETE", path, parsed.query)
                return
            if path.startswith("/api/projects/"):
                parts = [p for p in path.split("/") if p]
                if len(parts) == 5 and parts[3] == "deploy" and parts[4] == "turso":
                    self.ctx.projects.get_meta(parts[2])
                    self.ctx.projects.clear_turso_config(parts[2])
                    self.ctx.projects.record_deploy(parts[2], "turso", {})
                    self._send_json(200, {"ok": True, "turso": integrations.turso_status(self.ctx.projects, parts[2])})
                    return
                if len(parts) == 3:
                    pid = parts[2]
                    if not self.ctx.acquire(pid):
                        raise AppError("该项目正在生成中，请稍后再删除", status=409, code="busy")
                    try:
                        self.ctx.projects.delete(pid)
                    finally:
                        self.ctx.release(pid)
                    self._send_json(200, {"ok": True, "id": pid})
                    return
            self._not_found("接口不存在")
        except AppError as exc:
            self._send_error_obj(exc)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            try:
                self._send_json(500, {"error": {"message": f"服务器内部错误：{exc}", "code": "internal"}})
            except OSError:
                pass

    # ------------------------------------------------------------- templates
    def _create_from_template(self, slug: str) -> None:
        meta = catalog.TEMPLATE_BY_SLUG.get(slug)
        if not meta:
            raise AppError("模板不存在", code="not_found", status=404)
        try:
            files, engine = catalog.template_files(slug)
        except (KeyError, FileNotFoundError) as exc:
            raise AppError("模板文件缺失，请检查 templates 目录", code="missing_template", status=500) from exc
        files["README.md"] = catalog.make_readme(meta["name"], meta["description"])
        cloud_schema = crm_schema(engine.get("brand") or meta["brand"]) if slug == "atlas-crm" else None
        cloud_note = (
            "\n\n这个模板已经接入本地 **Atoms Cloud**：预览会自动注入 `window.Atoms` SDK，可真实注册 / 登录并把客户数据写入服务端 SQLite；第一位注册用户是团队管理员（owner）。"
            if cloud_schema
            else ""
        )
        greeting = (
            f"已载入模板 **{meta['name']}**：{meta['tagline']}。\n\n"
            f"右侧可以直接体验完整功能，切换到「代码」标签可以查看全部源码。\n\n"
            f"{meta['starter']}\n\n"
            "当前引擎若为「演示引擎」，可离线修改品牌名与主题色；在「LLM 配置」中接入真实模型后，可以进行任意结构与功能定制。"
            + cloud_note
        )
        project = self.ctx.projects.create_with_files(meta["name"], files, engine, greeting, cloud=cloud_schema)
        self._send_json(201, {"project": project})

    # --------------------------------------------------------------- streaming
    @staticmethod
    def _engine_label_from(settings: dict) -> str:
        provider = PROVIDERS.get(settings.get("provider"), {}).get("label", "自定义")
        return f"{provider} · {settings.get('model') or '未设置模型'}"

    def _start_sse(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        try:
            self.wfile.flush()
        except OSError:
            pass

    def _sse(self, event: str, data: dict) -> bool:
        payload = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8")
        try:
            self.wfile.write(payload)
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            return False

    def _send_deploy_status(self, pid: str) -> None:
        self.ctx.projects.get_meta(pid)
        settings = self.ctx.settings.public()
        vercel = integrations.vercel_status(self.ctx.projects, pid)
        vercel["connected"] = bool(settings.get("has_vercel_token"))
        vercel["team"] = settings.get("vercel_team") or ""
        vercel["token_hint"] = settings.get("vercel_token_hint") or ""
        vercel["api_base"] = settings.get("vercel_api_base") or integrations.VERCEL_API_DEFAULT
        turso = integrations.turso_status(self.ctx.projects, pid)
        bundle_dir = self.ctx.projects.project_dir(pid) / integrations.DEPLOY_DIR
        self._send_json(
            200,
            {
                "vercel": vercel,
                "turso": turso,
                "bundle": (bundle_dir / "index.html").is_file(),
                "bundle_dir": str(bundle_dir),
                "note": "Vercel 部署使用已发布快照；Turso 是项目的真实远程数据库，未配置时仍使用本地 SQLite。",
            },
        )

    def _refresh_vercel_status(self, pid: str) -> None:
        self.ctx.projects.get_meta(pid)
        state = integrations.vercel_status(self.ctx.projects, pid)
        deployment_id = state.get("deployment_id")
        if not deployment_id:
            self._send_json(200, {"vercel": state, "note": "还没有 Vercel 部署记录"})
            return
        settings = self.ctx.settings.runtime()
        client = integrations.VercelClient(
            settings.get("vercel_token") or "",
            settings.get("vercel_team") or "",
            settings.get("vercel_api_base") or integrations.VERCEL_API_DEFAULT,
        )
        latest = client.deployment_status(deployment_id)
        meta = self.ctx.projects.get_meta(pid)
        section = (meta.get("deploy") or {}).get("vercel") if isinstance(meta.get("deploy"), dict) else None
        section = dict(section) if isinstance(section, dict) else {}
        section["ready_state"] = latest.get("ready_state") or section.get("ready_state")
        if latest.get("url"):
            section["url"] = latest["url"]
        if latest.get("inspector_url"):
            section["inspector_url"] = latest["inspector_url"]
        self.ctx.projects.record_deploy(pid, "vercel", section)
        state = integrations.vercel_status(self.ctx.projects, pid)
        self._send_json(200, {"vercel": state, "note": "已从 Vercel 刷新构建状态"})

    def _handle_vercel_deploy(self, pid: str) -> None:
        meta = self.ctx.projects.get_meta(pid)
        body = self._read_json()
        settings = self.ctx.settings.runtime()
        files = integrations.build_vercel_bundle(self.ctx.projects, pid)
        token = str(settings.get("vercel_token") or "").strip()
        if body.get("dry_run") or not token:
            target = integrations.write_bundle(self.ctx.projects, pid, files)
            note = (
                "已生成可手动部署的本地包（包含 vercel.json 与云端函数），未调用 Vercel API。"
                if token
                else "未配置 Vercel Token，已生成可手动部署的本地包（包含 vercel.json 与云端函数）。"
            )
            self._send_json(
                200,
                {
                    "mode": "dry_run",
                    "files": len(files),
                    "bundle_dir": str(target),
                    "note": note,
                },
            )
            return

        client = integrations.VercelClient(
            token,
            settings.get("vercel_team") or "",
            settings.get("vercel_api_base") or integrations.VERCEL_API_DEFAULT,
        )
        raw_name = str(body.get("project_name") or "").strip()
        fallback = "atoms-" + pid[2:12]
        project_name = integrations._slugify_project_name(raw_name or meta.get("title") or fallback, fallback)
        project = client.ensure_project(project_name)
        warnings = []
        turso = self.ctx.projects.turso_config(pid)
        if turso.get("url") and turso.get("token"):
            for key, value in (("TURSO_DATABASE_URL", turso["url"]), ("TURSO_AUTH_TOKEN", turso["token"])):
                try:
                    client.set_env(project["id"], key, value)
                except AppError as exc:
                    warnings.append(f"{key}: {exc.message}")
        deployment = client.create_deployment(project_name, files)
        state = integrations.record_vercel_deploy(self.ctx.projects, pid, deployment, project_name)
        bundle_dir = integrations.write_bundle(self.ctx.projects, pid, files)
        self._send_json(
            200,
            {
                "mode": "live",
                "files": len(files),
                "bundle_dir": str(bundle_dir),
                "project": project,
                "deployment": deployment,
                "url": deployment.get("url") or "",
                "state": state,
                "warnings": warnings,
                "note": "已提交到 Vercel；构建可能仍处于 QUEUED / BUILDING，可稍后刷新状态。",
            },
        )

    def _handle_vercel_test(self) -> None:
        body = self._read_json()
        settings = self.ctx.settings.runtime()
        token = str(body.get("token") or settings.get("vercel_token") or "").strip()
        team = str(body.get("team") if body.get("team") is not None else settings.get("vercel_team") or "").strip()
        api_base = str(body.get("api_base") or settings.get("vercel_api_base") or integrations.VERCEL_API_DEFAULT).strip()
        client = integrations.VercelClient(token, team, api_base)
        started = time.monotonic()
        user = client.whoami()
        self._send_json(
            200,
            {
                "ok": True,
                "latency_ms": int((time.monotonic() - started) * 1000),
                "user": user,
                "api_base": api_base,
                "note": "Vercel Token 有效；部署时会复用或创建同名项目。",
            },
        )

    def _handle_turso_config(self, pid: str) -> None:
        self.ctx.projects.get_meta(pid)
        body = self._read_json()
        url = str(body.get("url") or "").strip()
        token = str(body.get("token") or "").strip()
        mode = str(body.get("mode") or "local")
        saved = self.ctx.projects.turso_config(pid)
        if not url:
            raise AppError("请填写 Turso 数据库 URL 与 Token", code="turso_config_incomplete")
        new_url = integrations.normalize_url(url)
        old_url = integrations.normalize_url(saved["url"]) if saved.get("url") else ""
        # A saved token is only reused for the same database host; switching to
        # another URL requires re-entering the token (never send it to a new host).
        if not token and saved.get("token") and old_url and new_url == old_url:
            token = saved["token"]
        if not token:
            raise AppError("请填写 Turso 数据库 URL 与 Token", code="turso_config_incomplete")
        if body.get("test", True):
            started = time.monotonic()
            integrations.TursoClient(url, token).ping()
            latency = int((time.monotonic() - started) * 1000)
        else:
            latency = 0
        self.ctx.projects.save_turso_config(pid, url, token, mode)
        if old_url and old_url != new_url:
            # Sync stats belong to the previous database.
            self.ctx.projects.record_deploy(pid, "turso", {})
        status = integrations.turso_status(self.ctx.projects, pid)
        self._send_json(
            200,
            {
                "turso": status,
                "latency_ms": latency,
                "note": "Turso 连接已保存。切到 Turso 模式前建议先点击「同步数据」。",
            },
        )

    def _handle_turso_test(self, pid: str) -> None:
        self.ctx.projects.get_meta(pid)
        body = self._read_json()
        saved = self.ctx.projects.turso_config(pid)
        url = str(body.get("url") or saved.get("url") or "").strip()
        token = str(body.get("token") or "").strip()
        if url and not token and saved.get("token") and saved.get("url"):
            if integrations.normalize_url(url) == integrations.normalize_url(saved["url"]):
                token = saved["token"]
        if not url or not token:
            raise AppError("请先配置 Turso 数据库 URL 与 Token", code="turso_not_configured")
        started = time.monotonic()
        client = integrations.TursoClient(url, token)
        client.ping()
        from app.cloud import SQLITE_SCHEMA

        client.ensure_schema(SQLITE_SCHEMA)
        tables = client.table_counts(integrations.TURSO_TABLES)
        self._send_json(
            200,
            {
                "ok": True,
                "latency_ms": int((time.monotonic() - started) * 1000),
                "url": client.url,
                "tables": tables,
                "note": "Turso 连接正常，云端表结构已就绪。",
            },
        )

    def _handle_turso_sync(self, pid: str) -> None:
        self.ctx.projects.get_meta(pid)
        result = integrations.sync_to_turso(self.ctx.projects, pid)
        self._send_json(200, {"ok": True, "sync": result, "turso": integrations.turso_status(self.ctx.projects, pid)})

    def _handle_turso_mode(self, pid: str) -> None:
        self.ctx.projects.get_meta(pid)
        body = self._read_json()
        mode = str(body.get("mode") or "").strip()
        self.ctx.projects.set_turso_mode(pid, mode)
        note = (
            "已切换为 Turso 模式：预览与发布后的运行时都会直接读写 Turso。"
            if mode == "turso"
            else "已切回本地 SQLite；Turso 中的数据仍保留。"
        )
        self._send_json(200, {"turso": integrations.turso_status(self.ctx.projects, pid), "note": note})

    def _handle_publish_check(self, pid: str) -> None:
        store = self.ctx.projects
        meta = store.get_meta(pid)
        body = self._read_json()
        raw_slug = str(body.get("slug") or "").strip().lower()
        existing_pub = meta.get("publish") if isinstance(meta.get("publish"), dict) else {}
        suggested = existing_pub.get("slug") or ("app-" + pid[2:10])
        slug = raw_slug or suggested
        slug_valid = True
        slug_message = ""
        try:
            clean = store.validate_publish_slug(slug)
        except AppError as exc:
            clean = slug
            slug_valid = False
            slug_message = exc.message
        available = False
        if slug_valid:
            owner = store.slug_owner(clean)
            available = owner is None or owner == pid
            if not available:
                slug_message = "这个站点地址已被其他项目占用，请更换一个名称"
        files = store.read_site_files(pid)
        scan = verify.security_scan(files, meta.get("artifacts") or {}, meta.get("cloud"))
        self._send_json(
            200,
            {
                "slug": clean,
                "slug_valid": slug_valid,
                "slug_available": available,
                "slug_message": slug_message,
                "suggested_slug": suggested,
                "version": int(meta.get("version", 0)),
                "publish": store._publish_summary(meta),
                "security": scan,
                "checked_at": now_iso(),
            },
        )

    def _handle_publish(self, pid: str) -> None:
        store = self.ctx.projects
        body = self._read_json()
        meta = store.get_meta(pid)
        if int(meta.get("version", 0)) < 1:
            raise AppError("项目还没有生成可发布的代码，请先完成一次构建", code="not_buildable")
        slug = body.get("slug") or (meta.get("publish") or {}).get("slug") or ""
        clean = store.validate_publish_slug(slug)
        scan = verify.security_scan(store.read_site_files(pid), meta.get("artifacts") or {}, meta.get("cloud"))
        force = bool(body.get("force"))
        if not scan.get("passed") and not force:
            high = [i for i in scan.get("issues", []) if i.get("severity") == "high"]
            detail = high[0].get("title", "") if high else ""
            raise AppError(
                f"发布前安全检查发现 {len(high)} 个高风险问题（{detail}）。请先修复，或在发布面板确认「仍然发布」。",
                code="security_issues",
                status=409,
            )
        project = store.publish_project(pid, clean, force=force)
        self._send_json(200, {"project": project, "security": scan})

    def _stream_generation(self, prompt: str, project: dict | None, *, mode: str = "build", approve_plan: bool = False) -> None:
        store = self.ctx.projects
        new_project = project is None
        if new_project:
            meta = store.create(_derive_initial_title(prompt), {"type": "none"})
            pid = meta["id"]
            project = meta
            acquired = self.ctx.acquire(pid)
        else:
            pid = project["id"]
            acquired = self.ctx.acquire(pid)

        run_id, cancel_event = self.ctx.create_run(pid)
        self._start_sse()
        alive = {"ok": True}

        def emit(event: str, data: dict) -> None:
            if alive["ok"]:
                alive["ok"] = self._sse(event, data)

        cleanup = False
        try:
            if not acquired:
                raise AppError("这个项目正在生成中，请等待当前任务完成", code="busy", status=409)
            runtime = self.ctx.settings.runtime()
            is_llm = runtime.get("mode") == "llm"
            emit("run", {"run_id": run_id, "mode": mode, "project_id": pid, "engine": "llm" if is_llm else "demo"})
            if new_project:
                emit("project", {"id": pid, "title": project["title"], "run_id": run_id})
            if is_llm:
                preset = PROVIDERS.get(runtime.get("provider"), {})
                if preset.get("requires_key") and not runtime.get("api_key"):
                    raise AppError("尚未配置 API Key，请点击「LLM 配置」填写后再生成", code="llm_config")
                if not runtime.get("base_url"):
                    raise AppError("LLM 配置缺少 Base URL，请打开「LLM 配置」补充", code="llm_config")
                if not runtime.get("model"):
                    raise AppError("LLM 配置缺少模型名称，请打开「LLM 配置」补充", code="llm_config")

            fresh = store.get_meta(pid)
            existing_files = {} if new_project else store.read_site_files(pid)
            result = run_team_pipeline(
                runtime,
                prompt,
                mode=mode,
                approve_plan=approve_plan,
                existing_files=existing_files,
                history=fresh.get("messages") or [],
                existing_artifacts=fresh.get("artifacts") or {},
                existing_workflow=fresh.get("workflow") or {},
                existing_cloud=fresh.get("cloud"),
                existing_engine=fresh.get("engine"),
                current_title=fresh.get("title") or "",
                emit=emit,
                run_id=run_id,
                cancel_event=cancel_event,
            )
            cancelled = bool(result.get("cancelled"))
            files = result.get("files") or None
            delete = result.get("delete") or None
            arts = result.get("artifacts") or {}
            has_files = bool(files or delete)

            if cancelled and new_project and not has_files and not arts:
                cleanup = True
                emit("cancelled", {"project": None, "message": result.get("reply") or "已停止生成。", "stage": "idle", "plan_ready": False, "run_id": run_id})
                return

            title = result.get("name") or (fresh.get("title") if not new_project else None)
            if new_project and not title:
                title = (arts.get("task_brief") or {}).get("title") or fresh.get("title")
            engine = result.get("engine")
            if engine is None and new_project:
                engine = {"type": "llm", "slug": None} if is_llm else fresh.get("engine")
            if has_files and is_llm and engine is None and (new_project or (fresh.get("engine") or {}).get("type") in (None, "none")):
                engine = {"type": "llm", "slug": None}
            if isinstance(engine, dict) and engine.get("type") == "none" and has_files and is_llm:
                engine = {"type": "llm", "slug": None}

            commit = store.write_turn(
                pid,
                user_content=prompt,
                assistant_content=result.get("reply") or "已完成。",
                summary=result.get("summary") or "更新项目",
                mode=result.get("mode") or ("llm" if is_llm else "demo"),
                files=files,
                delete=delete,
                title=title,
                engine=engine,
                version_label=(result.get("summary") or "更新项目") if has_files else None,
                extra_message=result.get("extra_message") or {},
                artifacts=arts,
                cloud_update=result.get("cloud"),
                workflow=result.get("workflow"),
            )
            assistant = commit["messages"][-1] if commit.get("messages") else {}
            if cancelled:
                emit(
                    "cancelled",
                    {
                        "project": commit,
                        "message": result.get("reply") or "已停止生成。",
                        "stage": result.get("stage") or "idle",
                        "plan_ready": bool(result.get("plan_ready")),
                        "run_id": run_id,
                    },
                )
                return

            changed = assistant.get("files") or []
            size_by_path = {f["path"]: f["size"] for f in commit.get("files", [])}
            emit(
                "files",
                {
                    "files": [{"path": p, "size": size_by_path.get(p, 0)} for p in changed],
                    "reply": assistant.get("content", ""),
                    "summary": assistant.get("summary", ""),
                    "name": commit.get("title"),
                    "mode": result.get("mode") or "demo",
                    "engine_label": self._engine_label_from(runtime) if is_llm else "演示引擎",
                    "stage": result.get("stage") or ("built" if has_files else "idle"),
                    "plan_ready": bool(result.get("plan_ready")),
                    "version": int(commit.get("version", 0)),
                },
            )
            emit("done", {"project": commit})
        except RunCancelled:
            if new_project and project.get("version", 0) == 0:
                cleanup = True
            emit("cancelled", {"project": None, "message": "已停止生成。", "stage": "idle", "plan_ready": False, "run_id": run_id})
        except AppError as exc:
            if new_project:
                cleanup = True
            emit("error", {"message": exc.message, "code": exc.code})
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            if new_project and project.get("version", 0) == 0:
                cleanup = True
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            if new_project:
                cleanup = True
            emit("error", {"message": f"生成失败：{exc}", "code": "internal"})
        finally:
            self.ctx.finish_run(run_id)
            if cleanup and new_project:
                try:
                    store.delete(pid)
                except Exception:  # noqa: BLE001
                    pass
            if acquired:
                self.ctx.release(pid)


class AtomsHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address) -> None:
        # Browsers routinely close idle keep-alive sockets and iframes; those
        # disconnects are harmless and should not print noisy tracebacks.
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def create_server(
    host: str = "127.0.0.1",
    port: int = 8787,
    *,
    data_dir: Path | str | None = None,
    static_dir: Path | str | None = None,
    quiet: bool = False,
) -> AtomsHTTPServer:
    context = AppContext(Path(data_dir) if data_dir else None, Path(static_dir) if static_dir else None)
    httpd = AtomsHTTPServer((host, port), AtomsHandler)
    httpd.context = context  # type: ignore[attr-defined]
    httpd.quiet = quiet  # type: ignore[attr-defined]
    return httpd


def main() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

    parser = argparse.ArgumentParser(description="Atoms Demo - AI app builder demo server")
    parser.add_argument("--host", default=os.environ.get("ATOMS_HOST", "127.0.0.1"), help="Bind host")
    parser.add_argument("--port", type=int, default=int(os.environ.get("ATOMS_PORT", "8787")), help="Bind port")
    parser.add_argument("--data-dir", default=None, help="Directory for settings and generated projects")
    parser.add_argument("--quiet", action="store_true", help="Disable request logging")
    args = parser.parse_args()

    try:
        httpd = create_server(args.host, args.port, data_dir=args.data_dir, quiet=args.quiet)
    except OSError as exc:
        print(f"Failed to start server on {args.host}:{args.port}: {exc}")
        print("The port may be in use. Try: python server.py --port 8788")
        raise SystemExit(1)

    display_host = "localhost" if args.host in ("127.0.0.1", "0.0.0.0") else args.host
    print("")
    print("  Atoms Demo is running")
    print(f"  -> http://{display_host}:{args.port}")
    print(f"  -> data directory: {httpd.context.data_dir}")  # type: ignore[attr-defined]
    print("  Press Ctrl+C to stop.")
    print("")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Atoms Demo...")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
