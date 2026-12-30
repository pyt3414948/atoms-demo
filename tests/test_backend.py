"""End-to-end backend tests for the Atoms-style multi-agent demo.

Covers:
- team planning/approval, build, deterministic verification, LLM QA + repair loop
- ask / plan / build modes, run cancellation, partial plan preservation
- Cloud runtime (SQLite auth + collections + RBAC + SDK)
- publish snapshots, security scan, update / pause / resume / unpublish
- JSON repair, empty-file rejection, response_format & max_tokens fallbacks

Run from atoms-demo/:
    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import base64
import http.client
import importlib.util
import io
import json
import os
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app import catalog, cloud as cloud_mod  # noqa: E402
from server import create_server  # noqa: E402

GOOD_KEY = "test-key-12345"
MOCK_CALLS: list[dict] = []


def mock_index_html(marker: str = "GENERATED") -> str:
    return (
        '<!DOCTYPE html>\n<html lang="zh-CN"><head><meta charset="UTF-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
        '<meta name="description" content="Mock App">'
        f"<title>{marker} App</title>"
        '<link rel="stylesheet" href="styles.css"></head><body>'
        f'<h1 id="title">{marker} App</h1><button id="btn" type="button">点击我</button>'
        '<script src="app.js"></script></body></html>'
    )


MOCK_CSS = "@media (max-width: 600px){body{padding:12px}}body{font-family:system-ui;background:#f5f5f0;color:#111}h1{color:#3152e0}"


def mock_app_js(user_content: str, cloud_needed: bool = False) -> str:
    base = (
        "'use strict';\n"
        "function bind(){\n"
        "  var btn = document.getElementById('btn');\n"
        "  if (btn) btn.addEventListener('click', function(){ document.getElementById('title').textContent = '已点击'; });\n"
        "}\n"
    )
    if cloud_needed:
        base += (
            "async function loadLeads(){ var res = await Atoms.db.list('leads'); return res.records || []; }\n"
            "async function loginUser(email, password){ await Atoms.auth.login({email: email, password: password}); return loadLeads(); }\n"
            "async function createLead(title){ return Atoms.db.create('leads', {title: title, status: '新线索'}); }\n"
        )
    if "QA_FORCE_ISSUE" in user_content:
        base += "// QA_BUG_PRESENT\nfunction brokenCart(){ return 0; }\n"
    if "UNSAFE_CODE" in user_content:
        base += "function unsafeEval(x){ return eval(x); }\n"
    base += "bind();\n"
    return base


def mock_generated_project(marker: str = "GENERATED", user_content: str = "", cloud_needed: bool = False) -> str:
    html = mock_index_html(marker)
    if cloud_needed:
        html = html.replace("<h1", '<p id="cloud-status">Atoms Cloud 已接入</p><h1')
    files = {
        "index.html": html,
        "styles.css": MOCK_CSS,
        "app.js": mock_app_js(user_content, cloud_needed),
        "README.md": f"# Mock App\n\n由 Mock LLM 团队生成（{marker}）。",
    }
    return json.dumps(
        {
            "name": "Mock 测试应用",
            "reply": f"已用 Mock 团队生成「Mock 测试应用」（{marker}），点击按钮可以看到交互效果。",
            "summary": "生成 Mock 测试应用",
            "files": files,
        },
        ensure_ascii=False,
    )


def mock_plan_json(user_content: str) -> str:
    cloud_needed = any(k in user_content for k in ("登录", "注册", "云数据库", "数据库", "CRM", "客户管理", "全栈", "多用户"))
    cloud = None
    if cloud_needed:
        cloud = {
            "auth": True,
            "collections": [
                {
                    "name": "leads", "label": "客户线索", "auth_required": True, "owner_field": "owner_id",
                    "fields": [
                        {"name": "title", "label": "标题", "type": "text", "required": True},
                        {"name": "status", "label": "状态", "type": "text"},
                    ],
                }
            ],
        }
    stories = [
        {"id": "US-1", "title": "访问页面并看到完整界面", "as_a": "目标用户", "want": "打开页面看到清晰完整的产品界面", "so_that": "可以快速理解并开始使用", "acceptance": ["核心页面正常渲染，样式和脚本资源无缺失", "在手机与桌面端都有响应式布局"]},
        {"id": "US-2", "title": "使用核心交互", "as_a": "目标用户", "want": "点击页面上的主要按钮完成核心操作", "so_that": "任务可以顺利完成", "acceptance": ["页面上的主要按钮和表单在点击后都有真实反馈"]},
    ]
    if cloud_needed:
        stories.append({"id": "US-3", "title": "注册登录并使用云端数据", "as_a": "团队用户", "want": "登录后创建和管理自己的记录", "so_that": "数据安全保存在服务端", "acceptance": ["用户可以通过邮箱注册登录并只能查看自己的记录", "数据通过 Atoms.db 保存到云数据库并在刷新后保留"]})
    else:
        stories.append({"id": "US-3", "title": "刷新后保留状态", "as_a": "回访用户", "want": "刷新页面后仍能看到之前的数据", "so_that": "不需要重新开始", "acceptance": ["用户数据保存在 localStorage，刷新页面后仍然保留"]})
    stories.append({"id": "US-4", "title": "发布就绪的 SEO 信息", "as_a": "产品负责人", "want": "页面具备基础 SEO 与分享信息", "so_that": "上线后可以被搜索引擎理解", "acceptance": ["生成 robots.txt、sitemap.xml 与 SEO 元数据"]})
    plan = {
        "task_brief": {
            "title": "Mock 测试应用", "brand": "MockApp", "summary": "Mock 团队根据用户需求规划并交付一个可运行的应用。",
            "app_type": "全栈 Web 应用" if cloud_needed else "Web 应用", "audience": "需要快速验证想法的团队",
            "goals": ["完成核心流程", "通过 QA 验收"], "constraints": ["原生 HTML/CSS/JS", "响应式布局"],
            "quality_rules": ["无未完成占位符", "核心交互真实可用"],
            "required_specialists": ["Mike", "Iris", "Emma", "Bob", "Alex", "David", "Sarah", "Adrian"],
            "needs_backend": cloud_needed, "needs_auth": cloud_needed, "needs_data": cloud_needed,
        },
        "research": {
            "summary": "Mock 研究假设：用户希望打开即用、核心流程清晰。", "market": "轻量应用市场需求稳定。",
            "audience": "需要快速验证想法的团队", "competitors": ["通用模板：缺少真实交互", "定制开发：交付周期长"],
            "opportunity": "用可运行、可验证的产品快速验证需求。", "keywords": ["Mock 应用", "在线工具", "团队协作"],
            "assumptions": ["Mock 研究未进行实时联网检索。"],
        },
        "prd": {
            "problem": "需要一个可运行并经过验证的 Mock 应用。", "goals": ["完成核心流程", "通过 QA 验收"],
            "users": ["需要快速验证想法的团队"], "in_scope": ["首屏展示", "核心交互", "数据持久化", "SEO 元数据"],
            "out_of_scope": ["真实支付"], "stories": stories, "metrics": ["核心任务完成率"], "risks": ["需求范围蔓延"],
        },
        "architecture": {
            "summary": "原生 HTML/CSS/JS 前端" + ("加 Atoms Cloud 本地运行时（SQLite）" if cloud_needed else "加 localStorage 持久化") + "。",
            "stack": ["HTML5", "CSS3", "原生 JavaScript"] + (["Atoms Cloud（SQLite）", "window.Atoms SDK"] if cloud_needed else ["localStorage"]),
            "pages": ["index.html — 单页应用"], "modules": ["index.html", "styles.css", "app.js"],
            "data_models": ([{"name": "leads", "label": "客户线索", "fields": "title:text, status:text", "storage": "Atoms Cloud（SQLite）", "owner_field": "owner_id"}] if cloud_needed else [{"name": "localState", "label": "本地状态", "fields": "title", "storage": "localStorage", "owner_field": None}]),
            "api_endpoints": (["/runtime/:project/api/auth/register", "/runtime/:project/api/collections/leads"] if cloud_needed else ["无后端 API（纯前端静态应用）"]),
            "decisions": [
                {"decision": "使用原生前端", "reason": "零构建、可直接预览导出", "tradeoff": "无组件框架生态"},
                {"decision": "使用 Atoms Cloud" if cloud_needed else "使用 localStorage", "reason": "满足数据持久化要求", "tradeoff": "需要对应运行环境"},
            ],
            "non_functional": ["响应式布局", "用户输入转义", "发布前安全扫描"],
        },
        "cloud": cloud,
        "seo": {"title": "Mock 测试应用", "description": "Mock 团队规划、构建并验证的可运行应用。", "keywords": ["Mock 应用", "在线工具", "团队协作"]},
    }
    return json.dumps(plan, ensure_ascii=False)


class MockLLMHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: A003
        return

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:  # noqa: BLE001
            self._json(400, {"error": {"message": "bad json"}})
            return
        MOCK_CALLS.append({"body": body, "auth": self.headers.get("Authorization", ""), "path": self.path})
        if self.headers.get("Authorization") != f"Bearer {GOOD_KEY}":
            self._json(401, {"error": {"message": "Invalid API key provided."}})
            return
        if not self.path.endswith("/chat/completions"):
            self._json(404, {"error": {"message": "Not found"}})
            return
        model = str(body.get("model") or "")
        if model == "mock-no-jsonmode" and "response_format" in body:
            self._json(400, {"error": {"message": "response_format is not supported by this model"}})
            return
        if model == "mock-limited" and int(body.get("max_tokens") or 0) > 4096:
            self._json(400, {"error": {"message": "Invalid max_tokens value, the valid range of max_tokens is [1, 4096]"}})
            return
        if model == "mock-context":
            self._json(400, {"error": {"message": "This model's maximum context length is 8192 tokens. However, your messages resulted in 10000 tokens. Please reduce the length of the messages."}})
            return

        messages = body.get("messages") or []
        system = " ".join(str(m.get("content", "")) for m in messages if m.get("role") == "system")
        user_messages = [str(m.get("content", "")) for m in messages if m.get("role") == "user"]
        last_user = user_messages[-1] if user_messages else ""
        is_planner = "ATOMS_PLANNER" in system
        is_qa = "ATOMS_QA" in system
        is_ask = "ATOMS_ASK" in system
        is_repair = "JSON 修复器" in system
        is_refine = "修改一个已经存在的项目" in system
        is_initial = "你是 Atoms 团队里的 Alex" in system and not is_refine

        slow = model == "mock-slow" or (model == "mock-slow-engineer" and not (is_planner or is_qa or is_ask))
        if "connectivity test" in system:
            content = "连接成功"
            slow = False
        elif is_repair:
            content = mock_generated_project("REPAIRED")
        elif is_ask:
            content = "这是 Mock 团队的回答：项目采用原生 HTML/CSS/JS，当前验证通过，发布前会经过安全扫描。"
        elif is_planner:
            content = mock_plan_json(last_user)
        elif is_qa:
            if "QA_BUG_PRESENT" in last_user:
                content = json.dumps({
                    "verdict": "needs_fix", "score": 62, "summary": "发现核心交互缺陷：购物车按钮仍为占位逻辑。",
                    "issues": [{"severity": "high", "file": "app.js", "title": "核心交互未实现：购物车按钮无效", "detail": "app.js 中存在 QA_BUG_PRESENT 占位逻辑，点击按钮不会更新购物车。", "fix": "移除占位逻辑并实现真实按钮行为，返回已修复的 app.js", "acceptance": "US-2"}],
                }, ensure_ascii=False)
            else:
                content = json.dumps({"verdict": "pass", "score": 93, "summary": "AI 审查通过：核心流程、响应式与验收标准一致。", "issues": []}, ensure_ascii=False)
        elif is_initial:
            if "BROKEN_JSON" in last_user:
                content = "这不是 JSON，只是一个坏掉的回答。"
            else:
                # Cloud is enabled when the compact plan JSON contains a non-null cloud object.
                cloud_needed = '"cloud":{' in last_user.replace(" ", "")
                content = mock_generated_project("GENERATED", last_user, cloud_needed)
        elif is_refine:
            cloud_needed = '"cloud":{' in last_user.replace(" ", "")
            if "QA 修复指令" in last_user and "QA_BUG_PRESENT" in last_user:
                fixed_js = mock_app_js("", cloud_needed).replace("bind();", "// QA_BUG_FIXED\nbind();")
                content = "```json\n" + json.dumps({"reply": "已修复购物车按钮逻辑。", "summary": "修复 QA 发现的核心交互问题", "files": {"app.js": fixed_js}}, ensure_ascii=False) + "\n```"
            elif "把标题改成新标题" in last_user:
                updated = mock_index_html("REFINED").replace("<h1", "<!-- REFINED_MARKER --><h1").replace("REFINED App", "新标题 App")
                payload = {"name": "Mock 测试应用", "reply": "已按你的要求把标题改成「新标题」。", "summary": "更新页面标题", "files": {"index.html": updated}}
                content = "```json\n" + json.dumps(payload, ensure_ascii=False) + "\n```"
            elif "删除说明" in last_user:
                payload = {"reply": "已删除 README.md。", "summary": "删除说明文件", "files": {}, "delete": ["README.md"]}
                content = json.dumps(payload, ensure_ascii=False)
            elif "坏输出" in last_user:
                content = json.dumps({"reply": "无效输出", "files": {"index.html": ""}}, ensure_ascii=False)
            elif "UNSAFE_CODE" in last_user:
                unsafe = mock_app_js("").replace("bind();", "function unsafeEval(x){ return eval(x); }\nbind();")
                content = json.dumps({"reply": "已插入不安全示例。", "summary": "插入不安全代码", "files": {"app.js": unsafe}}, ensure_ascii=False)
            else:
                content = json.dumps({"reply": "已更新。", "summary": "更新项目", "files": {"index.html": mock_index_html("REFINED")}}, ensure_ascii=False)
        else:
            content = mock_generated_project("GENERATED", last_user, False)

        if body.get("stream"):
            self._send_stream(body, content, slow=slow)
        else:
            self._json(200, {"choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": "stop"}]})

    def _send_stream(self, body: dict, content: str, slow: bool = False) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        model = body.get("model") or "mock-model"
        pieces = [content[i : i + 11] for i in range(0, len(content), 11)]
        try:
            first = {"id": "mock", "object": "chat.completion.chunk", "model": model, "choices": [{"index": 0, "delta": {"role": "assistant", "content": ""}, "finish_reason": None}]}
            self.wfile.write(f"data: {json.dumps(first, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.flush()
            for piece in pieces:
                if slow:
                    time.sleep(0.035)
                chunk = {"id": "mock", "object": "chat.completion.chunk", "model": model, "choices": [{"index": 0, "delta": {"content": piece}, "finish_reason": None}]}
                self.wfile.write(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.flush()
            final = {"id": "mock", "object": "chat.completion.chunk", "model": model, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
            self.wfile.write(f"data: {json.dumps(final, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass


def _typed_arg(value) -> dict:
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "integer", "value": "1" if value else "0"}
    if isinstance(value, int):
        return {"type": "integer", "value": str(value)}
    if isinstance(value, float):
        return {"type": "float", "value": repr(value)}
    if isinstance(value, (bytes, bytearray)):
        return {"type": "blob", "base64": base64.b64encode(bytes(value)).decode("ascii")}
    return {"type": "text", "value": str(value)}


def _untyped_arg(raw) -> object:
    if not isinstance(raw, dict):
        return raw
    kind = raw.get("type")
    if kind == "null":
        return None
    if kind == "integer":
        return int(raw.get("value"))
    if kind == "float":
        return float(raw.get("value"))
    if kind == "blob":
        return base64.b64decode(raw.get("base64") or "")
    return raw.get("value")


class MockTursoHandler(BaseHTTPRequestHandler):
    """SQL-over-HTTP /v2/pipeline server backed by a local in-memory SQLite DB."""

    def log_message(self, fmt, *args):  # noqa: A003
        return

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):  # noqa: N802
        parsed = urlsplit(self.path)
        if parsed.path != "/v2/pipeline":
            self._json(404, {"error": "not found"})
            return
        if self.headers.get("Authorization") != f"Bearer {self.server.token}":
            self._json(401, {"error": {"message": "invalid turso token"}})
            return
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:  # noqa: BLE001
            self._json(400, {"error": {"message": "bad json"}})
            return
        self.server.requests.append(body)
        results = []
        with self.server.db_lock:
            for request in body.get("requests", []):
                req_type = request.get("type")
                if req_type == "close":
                    results.append({"type": "ok", "response": {"type": "close"}})
                    continue
                if req_type != "execute":
                    results.append({"type": "error", "error": {"message": f"unsupported request {req_type}"}})
                    continue
                stmt = request.get("stmt") or {}
                sql = stmt.get("sql") or ""
                args = [_untyped_arg(arg) for arg in stmt.get("args", [])]
                try:
                    cursor = self.server.db.execute(sql, args)
                    columns = [{"name": col[0]} for col in (cursor.description or [])]
                    rows = [[_typed_arg(value) for value in row] for row in cursor.fetchall()] if cursor.description else []
                    affected = cursor.rowcount if cursor.rowcount is not None and cursor.rowcount >= 0 else 0
                    self.server.db.commit()
                    results.append({
                        "type": "ok",
                        "response": {
                            "type": "execute",
                            "result": {
                                "cols": columns,
                                "rows": rows,
                                "affected_row_count": affected,
                                "last_insert_rowid": str(cursor.lastrowid) if cursor.lastrowid is not None else None,
                            },
                        },
                    })
                except Exception as exc:  # noqa: BLE001
                    results.append({"type": "error", "error": {"message": str(exc)}})
        self._json(200, {"results": results})


class MockVercelHandler(BaseHTTPRequestHandler):
    """Minimal Vercel REST API mock: user, projects, env vars and deployments."""

    def log_message(self, fmt, *args):  # noqa: A003
        return

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        if self.headers.get("Authorization") != f"Bearer {self.server.token}":
            self._json(401, {"error": {"message": "Invalid token"}})
            return False
        return True

    def _read_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:  # noqa: BLE001
            return {}

    def _record(self, method: str, parsed, body: dict | None = None) -> None:
        self.server.requests.append({
            "method": method,
            "path": parsed.path,
            "query": {key: values[-1] for key, values in parse_qs(parsed.query).items() if values},
            "body": body,
        })

    def do_GET(self):  # noqa: N802
        if not self._authorized():
            return
        parsed = urlsplit(self.path)
        self._record("GET", parsed)
        parts = [p for p in parsed.path.split("/") if p]
        if parsed.path == "/v2/user":
            self._json(200, {"user": {"username": self.server.username, "email": "mock@vercel.test", "name": "Mock Vercel"}})
            return
        if len(parts) == 3 and parts[0] == "v9" and parts[1] == "projects":
            name = unquote(parts[2])
            project = next((p for p in self.server.projects.values() if p["name"] == name or p["id"] == name), None)
            if not project:
                self._json(404, {"error": {"message": "Project not found"}})
                return
            self._json(200, {"project": project})
            return
        if len(parts) == 4 and parts[0] == "v9" and parts[1] == "projects" and parts[3] == "env":
            envs = [{"id": f"env_{index}", "key": key, "value": value} for index, (key, value) in enumerate(self.server.envs.get(parts[2], {}).items())]
            self._json(200, {"envs": envs})
            return
        if len(parts) == 3 and parts[0] == "v13" and parts[1] == "deployments":
            deployment = self.server.deployments.get(parts[2])
            if not deployment:
                self._json(404, {"error": {"message": "Deployment not found"}})
                return
            deployment["readyState"] = "READY"
            self._json(200, {"id": parts[2], "url": deployment["url"], "readyState": "READY", "inspectorUrl": deployment["inspectorUrl"], "target": "production"})
            return
        self._json(404, {"error": {"message": "Not found"}})

    def do_POST(self):  # noqa: N802
        if not self._authorized():
            return
        parsed = urlsplit(self.path)
        body = self._read_body()
        self._record("POST", parsed, body)
        parts = [p for p in parsed.path.split("/") if p]
        if parsed.path == "/v11/projects":
            name = str(body.get("name") or "")
            if not name:
                self._json(400, {"error": {"message": "name is required"}})
                return
            if any(p["name"] == name for p in self.server.projects.values()):
                self._json(409, {"error": {"code": "project_already_exists", "message": "Project already exists"}})
                return
            project_id = f"prj_{len(self.server.projects) + 1}"
            project = {"id": project_id, "name": name}
            self.server.projects[project_id] = project
            self._json(200, {"project": project})
            return
        if len(parts) == 4 and parts[0] == "v10" and parts[1] == "projects" and parts[3] == "env":
            project_id = parts[2]
            if project_id not in self.server.projects:
                self._json(404, {"error": {"message": "Project not found"}})
                return
            self.server.envs.setdefault(project_id, {})[body.get("key")] = body.get("value")
            self.server.env_requests.append(body)
            self._json(201, {"created": {"key": body.get("key")}})
            return
        if parsed.path == "/v13/deployments":
            name = str(body.get("name") or "")
            project = next((p for p in self.server.projects.values() if p["name"] == name), None)
            if not project:
                self._json(400, {"error": {"message": "project not found"}})
                return
            deployment_id = f"dpl_{len(self.server.deployments) + 1}"
            files = {}
            for item in body.get("files") or []:
                try:
                    files[item["file"]] = base64.b64decode(item.get("data") or "")
                except Exception:  # noqa: BLE001
                    files[item["file"]] = b""
            self.server.files[deployment_id] = files
            deployment = {
                "id": deployment_id,
                "name": name,
                "url": f"mock-{deployment_id}.vercel.test",
                "readyState": "QUEUED",
                "inspectorUrl": f"https://vercel.test/inspect/{deployment_id}",
                "target": body.get("target"),
                "files": [item.get("file") for item in body.get("files") or []],
            }
            self.server.deployments[deployment_id] = deployment
            self._json(200, {"id": deployment_id, "url": deployment["url"], "readyState": "QUEUED", "inspectorUrl": deployment["inspectorUrl"], "target": "production"})
            return
        self._json(404, {"error": {"message": "Not found"}})

    def do_PATCH(self):  # noqa: N802
        if not self._authorized():
            return
        parsed = urlsplit(self.path)
        body = self._read_body()
        self._record("PATCH", parsed, body)
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) == 5 and parts[0] == "v9" and parts[1] == "projects" and parts[3] == "env":
            envs = self.server.envs.setdefault(parts[2], {})
            target_key = None
            for index, key in enumerate(list(envs.keys())):
                if f"env_{index}" == parts[4]:
                    target_key = key
                    break
            if target_key is not None:
                envs[target_key] = body.get("value")
                self._json(200, {"updated": {"key": target_key}})
                return
        self._json(404, {"error": {"message": "Not found"}})


class StreamCollector(threading.Thread):
    """Read an SSE response incrementally so a test can cancel mid-run."""

    def __init__(self, opener, url: str, payload: dict):
        super().__init__(daemon=True)
        self.opener = opener
        self.url = url
        self.payload = payload
        self.events: list[tuple[str, dict]] = []
        self.error: Exception | None = None
        self.done = threading.Event()

    def run(self):
        try:
            req = urllib.request.Request(
                self.url, data=json.dumps(self.payload, ensure_ascii=False).encode("utf-8"),
                headers={"Content-Type": "application/json", "Accept": "text/event-stream"}, method="POST",
            )
            with self.opener.open(req, timeout=30) as resp:
                name = None
                data_lines: list[str] = []
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if line.startswith("event:"):
                        name = line[6:].strip()
                    elif line.startswith("data:"):
                        data_lines.append(line[5:].strip())
                    elif not line and data_lines:
                        try:
                            self.events.append((name or "message", json.loads("\n".join(data_lines))))
                        except json.JSONDecodeError:
                            pass
                        name, data_lines = None, []
        except Exception as exc:  # noqa: BLE001
            self.error = exc
        finally:
            self.done.set()

    def wait_for(self, predicate, timeout=15.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            for name, data in list(self.events):
                if predicate(name, data):
                    return data
            if self.done.is_set():
                break
            time.sleep(0.03)
        return None


class AtomsDemoTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mock = ThreadingHTTPServer(("127.0.0.1", 0), MockLLMHandler)
        cls.mock.daemon_threads = True
        cls.mock_thread = threading.Thread(target=cls.mock.serve_forever, daemon=True)
        cls.mock_thread.start()
        cls.mock_base = f"http://127.0.0.1:{cls.mock.server_address[1]}/v1"

    @classmethod
    def tearDownClass(cls):
        cls.mock.shutdown()
        cls.mock.server_close()

    def setUp(self):
        MOCK_CALLS.clear()
        self.tmp = tempfile.TemporaryDirectory(prefix="atoms-demo-test-", ignore_cleanup_errors=True)
        self.httpd = create_server("127.0.0.1", 0, data_dir=self.tmp.name, quiet=True)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    # ------------------------------------------------------------------ helpers
    def request(self, method: str, path: str, payload: dict | None = None, *, headers: dict | None = None, timeout: int = 40, raw_body: bool = False):
        data = None
        if payload is not None:
            data = payload if raw_body else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req_headers = dict(headers or {})
        if data is not None and "Content-Type" not in req_headers:
            req_headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, headers=req_headers, method=method)
        try:
            with self.opener.open(req, timeout=timeout) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as exc:
            return exc.code, dict(exc.headers), exc.read()

    def json_request(self, method: str, path: str, payload: dict | None = None, **kwargs):
        status, headers, raw = self.request(method, path, payload, **kwargs)
        try:
            return status, json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            return status, {"_raw": raw.decode("utf-8", errors="replace")}

    def sse(self, path: str, payload: dict, timeout: int = 60):
        status, headers, raw = self.request("POST", path, payload, headers={"Accept": "text/event-stream"}, timeout=timeout)
        self.assertEqual(status, 200, raw[:500])
        self.assertIn("text/event-stream", headers.get("Content-Type", ""))
        events = []
        for block in raw.decode("utf-8").split("\n\n"):
            block = block.strip()
            if not block:
                continue
            name = "message"
            data_lines = []
            for line in block.splitlines():
                if line.startswith("event:"):
                    name = line[6:].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[5:].strip())
            if data_lines:
                events.append((name, json.loads("\n".join(data_lines))))
        return events

    @staticmethod
    def event(events, name):
        return [data for ev, data in events if ev == name]

    def save_mock_llm_settings(self, model: str = "mock-coder", max_tokens: int = 6000, api_key: str | None = GOOD_KEY):
        payload = {"mode": "llm", "provider": "custom", "base_url": self.mock_base, "model": model, "temperature": 0.3, "max_tokens": max_tokens}
        if api_key is not None:
            payload["api_key"] = api_key
        status, data = self.json_request("PUT", "/api/settings", payload)
        self.assertEqual(status, 200, data)
        return data["settings"]

    def create_demo_project(self, prompt: str = "为「山雾咖啡」做一个精品咖啡品牌官网") -> dict:
        events = self.sse("/api/generate", {"prompt": prompt})
        done = self.event(events, "done")
        self.assertTrue(done, events[-1:] if events else events)
        return done[0]["project"]

    def start_mock(self, handler_cls, **attrs):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
        server.daemon_threads = True
        for key, value in attrs.items():
            setattr(server, key, value)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server, f"http://127.0.0.1:{server.server_address[1]}"

    # -------------------------------------------------------------------- tests
    def test_bootstrap_templates_and_sdk(self):
        status, data = self.json_request("GET", "/api/bootstrap")
        self.assertEqual(status, 200)
        settings = data["settings"]
        self.assertEqual(settings["mode"], "demo")
        self.assertEqual(settings["max_tokens"], 8192)
        self.assertEqual(settings["max_input_tokens"], 128000)
        self.assertFalse(settings["has_key"])
        self.assertNotIn("api_key", settings)
        self.assertEqual(len(data["templates"]), 7)
        slugs = {t["slug"] for t in data["templates"]}
        self.assertEqual(slugs, {"nova", "flowboard", "focus", "ledger", "memory", "pulse", "atlas-crm"})
        for slug in slugs:
            status, _, raw = self.request("GET", f"/templates/{slug}/index.html")
            self.assertEqual(status, 200, slug)
            html = raw.decode("utf-8")
            self.assertNotIn("{{", html, slug)
        status, _, raw = self.request("GET", "/templates/atlas-crm/index.html")
        self.assertIn("Atlas CRM", raw.decode("utf-8"))
        self.assertIn("登录你的工作台", raw.decode("utf-8"))
        status, headers, raw = self.request("GET", "/runtime/sdk.js")
        self.assertEqual(status, 200)
        self.assertIn("javascript", headers.get("Content-Type", ""))
        self.assertIn("window.Atoms", raw.decode("utf-8"))
        status, _, raw = self.request("GET", "/templates/atlas-crm/app.js")
        self.assertIn("Atoms.db.list", raw.decode("utf-8"))
        status, _, raw = self.request("GET", "/static/js/workspace.js")
        self.assertEqual(status, 200)
        workspace_js = raw.decode("utf-8")
        for needle in ("submitPrompt", "data-approve-plan", "openPublishModal", "chatQueue", "chatStop", "renderTeamView"):
            self.assertIn(needle, workspace_js)
        for asset in ("/static/js/team-view.js", "/static/js/publish.js", "/static/css/team.css"):
            status, _, raw = self.request("GET", asset)
            self.assertEqual(status, 200, asset)
            self.assertGreater(len(raw), 500, asset)
        status, _, raw = self.request("GET", "/")
        home = raw.decode("utf-8")
        # index.html uses relative asset paths so the same SPA works under /builder on CloudBase.
        self.assertIn('href="static/css/team.css"', home)
        self.assertIn('src="static/js/app.js"', home)
        self.assertNotIn('href="/static/', home)

    def test_template_catalog_and_cloud_schema_normalization(self):
        files, engine = catalog.template_files("nova", pack="coffee", brand="测试咖啡", accent="#123456")
        self.assertIn("测试咖啡", files["index.html"])
        self.assertIn("晨雾冷萃", files["index.html"])
        self.assertIn("--accent:#123456", files["styles.css"])
        self.assertNotIn("{{", files["index.html"])
        self.assertEqual(catalog.pick_demo_spec("做一个拖拽式任务看板，品牌名叫「小满工作台」，主色换成森林绿")["slug"], "flowboard")
        self.assertEqual(catalog.pick_demo_spec("为山雾咖啡做一个有质感的品牌官网")["pack"], "coffee")
        crm_spec = catalog.pick_demo_spec("做一个带登录和云数据库的客户管理系统")
        self.assertEqual(crm_spec["slug"], "atlas-crm")
        schema = cloud_mod.normalize_cloud_schema(
            {"auth": False, "collections": [{"name": "Notes List", "auth_required": True, "owner_field": True, "fields": [{"name": "Title", "required": True}, {"name": "amount", "type": "number"}]}]},
            "My App",
        )
        self.assertTrue(schema["auth"])
        self.assertEqual(schema["collections"][0]["name"], "notes_list")
        self.assertEqual(schema["collections"][0]["owner_field"], "owner_id")
        self.assertEqual(schema["collections"][0]["fields"][1]["type"], "number")
        self.assertIsNone(cloud_mod.normalize_cloud_schema({"auth": False, "collections": []}, "Noop"))

    def test_demo_team_build_artifacts_qa_seo_and_refine(self):
        events = self.sse("/api/generate", {"prompt": "为「山雾咖啡」做一个精品咖啡品牌官网"})
        names = [n for n, _ in events]
        self.assertEqual(names[0], "run")
        self.assertIn("project", names)
        agent_names = {a["agent"] for a in self.event(events, "agent")}
        self.assertTrue({"Mike", "Iris", "Emma", "Bob", "Alex", "David", "Sarah", "Adrian"}.issubset(agent_names), agent_names)
        done = self.event(events, "done")[0]["project"]
        pid = done["id"]
        self.assertEqual(done["version"], 1)
        self.assertEqual(done["workflow"]["stage"], "built")
        self.assertTrue(done["summary"]["has_artifacts"])
        arts = done["artifacts"]
        for key in ("task_brief", "research", "prd", "architecture", "qa", "seo", "growth", "last_run"):
            self.assertIn(key, arts)
        self.assertGreaterEqual(len(arts["prd"]["stories"]), 3)
        self.assertTrue(arts["qa"]["passed"], arts["qa"])
        self.assertEqual(arts["qa"]["score"], 100)
        self.assertEqual(arts["qa"]["issues"], [])
        self.assertTrue(all(c["status"] == "pass" for c in arts["qa"]["checks"]))
        self.assertTrue(arts["seo"]["checks"])
        self.assertTrue(arts["growth"]["ad_variants"])
        files = {f["path"]: f["content"] for f in done["files"]}
        self.assertEqual(set(files), {"index.html", "styles.css", "app.js", "robots.txt", "sitemap.xml", "README.md"})
        self.assertIn("atoms-seo:start", files["index.html"])
        self.assertIn("og:title", files["index.html"])
        self.assertIn("application/ld+json", files["index.html"])
        self.assertIn("Sitemap:", files["robots.txt"])
        self.assertIn("<urlset", files["sitemap.xml"])
        self.assertIn("团队工件与验证", files["README.md"])
        last = done["messages"][-1]
        self.assertEqual(last["mode"], "demo")
        self.assertEqual(last["stage"], "built")
        self.assertFalse(last["plan_ready"])
        self.assertEqual(len(last["agents"]), 8)
        self.assertTrue(last["verification"]["passed"])
        self.assertEqual(last["version_label"], "生成山雾咖啡 · 精品咖啡官网")
        self.assertEqual(last["project_version"], 1)

        # Preview injects runtime SDK but the on-disk source stays clean.
        status, _, raw = self.request("GET", f"/preview/{pid}/index.html?v=1")
        self.assertEqual(status, 200)
        html = raw.decode("utf-8")
        self.assertIn("__ATOMS_PROJECT__", html)
        self.assertIn("/runtime/sdk.js", html)
        self.assertIn("晨雾冷萃", html)
        self.assertNotIn("__ATOMS_PROJECT__", files["index.html"])
        status, _, raw = self.request("GET", f"/preview/{pid}/robots.txt")
        self.assertEqual(status, 200)

        # Demo refinement: brand + accent, new version.
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "把品牌名改为「晨光咖啡」，主色换成莓果粉"})
        done2 = self.event(events, "done")[0]["project"]
        self.assertEqual(done2["version"], 2)
        self.assertIn("晨光咖啡", done2["title"])
        files = {f["path"]: f["content"] for f in done2["files"]}
        self.assertIn("晨光咖啡", files["index.html"])
        self.assertNotIn("山雾咖啡", files["index.html"])
        self.assertIn("--accent:#D9537A", files["styles.css"])
        self.assertTrue(done2["artifacts"]["qa"]["passed"])
        self.assertEqual(done2["artifacts"]["qa"]["checks"][0]["status"], "pass")
        self.assertEqual(done2["artifacts"]["task_brief"]["brand"], "晨光咖啡")
        self.assertNotIn("山雾咖啡", done2["artifacts"]["seo"]["title"])
        version_label = done2["messages"][-1]["version_label"]
        self.assertIn("品牌名已从「山雾咖啡」更新为「晨光咖啡」", version_label)
        self.assertIn("主题色已切换为莓果粉（#D9537A）", version_label)

        # Demo no-op refinement keeps version + artifacts, but records the turn.
        before_arts = done2["artifacts"]
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "你好，今天天气怎么样"})
        done3 = self.event(events, "done")[0]["project"]
        self.assertEqual(done3["version"], 2)
        self.assertEqual(len(done3["messages"]), len(done2["messages"]) + 2)
        self.assertEqual(done3["artifacts"]["task_brief"]["title"], before_arts["task_brief"]["title"])
        self.assertEqual(done3["artifacts"]["prd"]["stories"], before_arts["prd"]["stories"])
        self.assertTrue(done3["messages"][-1]["no_version"])
        self.assertIn("没有改动任何文件", done3["messages"][-1]["content"])

        # Export + versions still work.
        status, headers, raw = self.request("GET", f"/api/projects/{pid}/export")
        self.assertEqual(status, 200)
        archive = zipfile.ZipFile(io.BytesIO(raw))
        self.assertIn("index.html", archive.namelist())
        self.assertIn("robots.txt", archive.namelist())
        status, restored = self.json_request("POST", f"/api/projects/{pid}/restore", {"version": 1})
        self.assertEqual(status, 200, restored)
        self.assertEqual(restored["project"]["version"], 3)
        self.assertEqual(restored["project"]["workflow"]["stage"], "built")

    def test_plan_approval_and_ask_modes_offline(self):
        events = self.sse("/api/generate", {"prompt": "为「山雾咖啡」做一个精品咖啡品牌官网", "mode": "plan"})
        done = self.event(events, "done")
        self.assertEqual(len(done), 1, events[-2:])
        project = done[0]["project"]
        pid = project["id"]
        self.assertEqual(project["version"], 0)
        self.assertEqual(project["files"], [])
        self.assertEqual(project["workflow"]["stage"], "planned")
        self.assertFalse(project["workflow"]["plan_approved"])
        self.assertTrue(project["artifacts"]["prd"]["stories"])
        self.assertTrue(project["artifacts"]["architecture"]["decisions"])
        msg = project["messages"][-1]
        self.assertTrue(msg["plan_ready"])
        self.assertEqual(msg["stage"], "planned")
        self.assertTrue(msg["no_version"])
        self.assertIn("批准计划并开始构建", msg["content"])
        self.assertFalse(project["engine"].get("slug") if isinstance(project["engine"], dict) else False)
        status, _ = self.json_request("GET", f"/preview/{pid}/index.html")
        self.assertEqual(status, 404)

        # Ask mode works on the planned project without building.
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "目前团队计划包含哪些内容？", "mode": "ask"})
        done_ask = self.event(events, "done")[0]["project"]
        self.assertEqual(done_ask["version"], 0)
        self.assertEqual(done_ask["workflow"]["stage"], "planned")
        self.assertEqual(done_ask["messages"][-1]["stage"], "ask")
        self.assertIn("PRD", done_ask["messages"][-1]["content"])
        self.assertEqual(done_ask["files"], [])

        # Approve and build using the stored plan.
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "批准计划并开始构建", "mode": "build", "approve_plan": True})
        done_build = self.event(events, "done")
        self.assertEqual(len(done_build), 1, events[-2:])
        built = done_build[0]["project"]
        self.assertEqual(built["version"], 1)
        self.assertEqual(built["title"], "山雾咖啡 · 精品咖啡官网")
        self.assertEqual(built["workflow"]["stage"], "built")
        self.assertTrue(built["workflow"]["plan_approved"])
        self.assertEqual(built["engine"]["slug"], "nova")
        self.assertTrue(built["artifacts"]["qa"]["passed"])
        self.assertEqual({f["path"] for f in built["files"]}, {"index.html", "styles.css", "app.js", "robots.txt", "sitemap.xml", "README.md"})
        status, _, raw = self.request("GET", f"/preview/{pid}/index.html")
        self.assertEqual(status, 200)
        self.assertIn("晨雾冷萃", raw.decode("utf-8"))

        # Demo ask on a built project.
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "这个项目用了什么技术栈？", "mode": "ask"})
        asked = self.event(events, "done")[0]["project"]
        self.assertEqual(asked["version"], 1)
        self.assertIn("HTML5", asked["messages"][-1]["content"])
        self.assertEqual(asked["messages"][-1]["mode"], "demo")

    def test_cloud_runtime_auth_crud_rbac_and_events(self):
        # Template creation with the full-stack CRM template enables cloud immediately.
        status, data = self.json_request("POST", "/api/projects", {"template": "atlas-crm"})
        self.assertEqual(status, 201, data)
        project = data["project"]
        pid = project["id"]
        self.assertTrue(project["cloud"]["enabled"])
        self.assertTrue(project["cloud"]["auth"])
        self.assertEqual(project["cloud"]["collections"][0]["name"], "leads")
        self.assertIn("Atoms Cloud", project["messages"][0]["content"])

        status, _, raw = self.request("GET", f"/preview/{pid}/index.html")
        self.assertEqual(status, 200)
        self.assertIn("/runtime/sdk.js", raw.decode("utf-8"))

        rbase = f"/runtime/{pid}/api"
        status, health = self.json_request("GET", f"{rbase}/health")
        self.assertEqual(status, 200)
        self.assertEqual([c["name"] for c in health["cloud"]["collections"]], ["leads"])

        # Unauthenticated reads are rejected.
        status, data = self.json_request("GET", f"{rbase}/collections/leads")
        self.assertEqual(status, 401)
        # Validation errors.
        status, data = self.json_request("POST", f"{rbase}/auth/register", {"email": "bad", "password": "123456"})
        self.assertEqual(status, 400)
        status, data = self.json_request("POST", f"{rbase}/auth/register", {"email": "a@example.com", "password": "123"})
        self.assertEqual(status, 400)

        # First user becomes owner.
        status, reg1 = self.json_request("POST", f"{rbase}/auth/register", {"email": "owner@example.com", "password": "secret1", "name": "Owner"})
        self.assertEqual(status, 201, reg1)
        self.assertEqual(reg1["user"]["role"], "owner")
        token1 = reg1["token"]
        h1 = {"Authorization": f"Bearer {token1}"}
        status, data = self.json_request("POST", f"{rbase}/auth/register", {"email": "owner@example.com", "password": "secret2"})
        self.assertEqual(status, 409)
        status, data = self.json_request("POST", f"{rbase}/auth/login", {"email": "owner@example.com", "password": "wrong"})
        self.assertEqual(status, 401)
        status, login = self.json_request("POST", f"{rbase}/auth/login", {"email": "owner@example.com", "password": "secret1"})
        self.assertEqual(status, 200)
        token1b = login["token"]
        status, me = self.json_request("GET", f"{rbase}/auth/me", headers=h1)
        self.assertEqual(me["user"]["email"], "owner@example.com")

        # Create + validate records.
        lead = {"name": "林小满", "company": "山雾咖啡", "email": "lin@example.com", "phone": "13800000000", "stage": "方案报价", "value": 36000, "next_action": "发送方案", "notes": "重点客户"}
        status, created = self.json_request("POST", f"{rbase}/collections/leads", lead, headers=h1)
        self.assertEqual(status, 201, created)
        rec1 = created["record"]
        self.assertEqual(rec1["owner_id"], reg1["user"]["id"])
        self.assertEqual(rec1["value"], 36000)
        status, data = self.json_request("POST", f"{rbase}/collections/leads", dict(lead, unknown_field="x"), headers=h1)
        self.assertEqual(status, 400)
        status, data = self.json_request("POST", f"{rbase}/collections/leads", {"name": "缺公司"}, headers=h1)
        self.assertEqual(status, 400)
        status, data = self.json_request("POST", f"{rbase}/collections/leads", dict(lead, stage="无效阶段"), headers=h1)
        self.assertEqual(status, 400)
        status, data = self.json_request("POST", f"{rbase}/collections/leads", dict(lead, email="not-an-email"), headers=h1)
        self.assertEqual(status, 400)
        lead2 = dict(lead, name="陈先生", company="灶间小馆", stage="已成交", value=58000)
        status, created2 = self.json_request("POST", f"{rbase}/collections/leads", lead2, headers=h1)
        self.assertEqual(status, 201)
        status, listed = self.json_request("GET", f"{rbase}/collections/leads?filter.stage={quote('已成交')}", headers=h1)
        self.assertEqual(status, 200)
        self.assertEqual([r["name"] for r in listed["records"]], ["陈先生"])

        # Second user is a member with isolated records.
        status, reg2 = self.json_request("POST", f"{rbase}/auth/register", {"email": "member@example.com", "password": "secret2", "name": "Member"})
        self.assertEqual(status, 201)
        self.assertEqual(reg2["user"]["role"], "member")
        token2 = reg2["token"]
        h2 = {"Authorization": f"Bearer {token2}"}
        status, listed2 = self.json_request("GET", f"{rbase}/collections/leads", headers=h2)
        self.assertEqual(listed2["records"], [])
        status, data = self.json_request("PATCH", f"{rbase}/collections/leads/{rec1['id']}", {"stage": "已成交"}, headers=h2)
        self.assertEqual(status, 403)
        status, data = self.json_request("DELETE", f"{rbase}/collections/leads/{rec1['id']}", headers=h2)
        self.assertEqual(status, 403)
        status, own = self.json_request("POST", f"{rbase}/collections/leads", dict(lead, name="苏苏", company="花间集"), headers=h2)
        self.assertEqual(status, 201)
        own_id = own["record"]["id"]
        status, listed2 = self.json_request("GET", f"{rbase}/collections/leads", headers=h2)
        self.assertEqual(len(listed2["records"]), 1)
        self.assertEqual(listed2["records"][0]["name"], "苏苏")
        # Owner (admin) can see all records, and update/delete member records.
        status, owner_list = self.json_request("GET", f"{rbase}/collections/leads", headers=h1)
        self.assertEqual(len(owner_list["records"]), 3)
        status, updated = self.json_request("PATCH", f"{rbase}/collections/leads/{own_id}", {"stage": "已联系"}, headers=h1)
        self.assertEqual(status, 200)
        self.assertEqual(updated["record"]["stage"], "已联系")
        status, data = self.json_request("PATCH", f"{rbase}/collections/leads/{own_id}", {"stage": "不存在"}, headers=h2)
        self.assertEqual(status, 400)
        status, deleted = self.json_request("DELETE", f"{rbase}/collections/leads/{own_id}", headers=h2)
        self.assertEqual(status, 200)
        status, data = self.json_request("GET", f"{rbase}/collections/leads/missing", headers=h2)
        self.assertEqual(status, 404)

        # Events + logout/session invalidation.
        status, ev = self.json_request("POST", f"{rbase}/events", {"name": "cta_click", "props": {"source": "hero"}}, headers=h2)
        self.assertEqual(status, 201)
        status, summary = self.json_request("GET", f"{rbase}/events")
        self.assertEqual(summary["events"][0]["name"], "cta_click")
        status, data = self.json_request("POST", f"{rbase}/auth/logout", headers=h1)
        self.assertEqual(status, 200)
        status, data = self.json_request("GET", f"{rbase}/auth/me", headers=h1)
        self.assertEqual(status, 401)
        status, data = self.json_request("GET", f"{rbase}/auth/me", headers={"Authorization": f"Bearer {token1b}"})
        self.assertEqual(status, 200)

        # Demo engine generating a CRM from a raw prompt also wires cloud + passes QA.
        events = self.sse("/api/generate", {"prompt": "做一个带登录和云数据库的客户管理系统"})
        done = self.event(events, "done")[0]["project"]
        self.assertEqual(done["engine"]["slug"], "atlas-crm")
        self.assertTrue(done["cloud"]["enabled"])
        self.assertTrue(done["artifacts"]["qa"]["passed"], [i for i in done["artifacts"]["qa"]["issues"] if i.get("severity") in ("high", "medium")])
        self.assertIn("Atoms.db.list", {f["path"]: f["content"] for f in done["files"]}["app.js"])

    def test_cloud_storage_api_keys_payments_and_publish_rollback(self):
        status, data = self.json_request("POST", "/api/projects", {"template": "atlas-crm"})
        self.assertEqual(status, 201, data)
        pid = data["project"]["id"]
        rbase = f"/runtime/{pid}/api"

        status, reg1 = self.json_request("POST", f"{rbase}/auth/register", {"email": "owner@example.com", "password": "secret1", "name": "Owner"})
        self.assertEqual(status, 201)
        token1 = reg1["token"]
        h1 = {"Authorization": f"Bearer {token1}"}
        status, reg2 = self.json_request("POST", f"{rbase}/auth/register", {"email": "member@example.com", "password": "secret2", "name": "Member"})
        self.assertEqual(status, 201)
        token2 = reg2["token"]
        h2 = {"Authorization": f"Bearer {token2}"}

        # ---- object storage ----
        status, data = self.json_request("POST", f"{rbase}/storage", {"key": "x.txt", "data_base64": base64.b64encode(b"hi").decode()})
        self.assertEqual(status, 401)
        status, up = self.json_request("POST", f"{rbase}/storage", {"key": "assets/hello.txt", "mime": "text/plain", "data_base64": base64.b64encode("你好 Atoms".encode("utf-8")).decode()}, headers=h1)
        self.assertEqual(status, 201, up)
        obj = up["object"]
        self.assertEqual(obj["key"], "assets/hello.txt")
        self.assertEqual(obj["url"], f"/runtime/{pid}/api/storage/assets/hello.txt")
        # Public read: raw bytes served without auth.
        status, _, raw = self.request("GET", f"{rbase}/storage/assets/hello.txt")
        self.assertEqual(status, 200)
        self.assertEqual(raw, "你好 Atoms".encode("utf-8"))
        status, data = self.json_request("POST", f"{rbase}/storage", {"key": "../evil.txt", "data_base64": base64.b64encode(b"x").decode()}, headers=h1)
        self.assertEqual(status, 400)
        status, data = self.json_request("POST", f"{rbase}/storage", {"key": "assets/hello.txt", "data_base64": base64.b64encode(b"again").decode()}, headers=h1)
        self.assertEqual(status, 409)
        status, listed = self.json_request("GET", f"{rbase}/storage", headers=h1)
        self.assertEqual(status, 200)
        self.assertEqual([o["key"] for o in listed["objects"]], ["assets/hello.txt"])
        # Member isolation + permission.
        status, data = self.json_request("GET", f"{rbase}/storage", headers=h2)
        self.assertEqual(data["objects"], [])
        status, up2 = self.json_request("POST", f"{rbase}/storage", {"key": "m.txt", "data_base64": base64.b64encode(b"m").decode()}, headers=h2)
        self.assertEqual(status, 201)
        status, owner_list = self.json_request("GET", f"{rbase}/storage", headers=h1)
        self.assertEqual(len(owner_list["objects"]), 2)
        status, data = self.json_request("DELETE", f"{rbase}/storage/assets/hello.txt", headers=h2)
        self.assertEqual(status, 403)
        status, data = self.json_request("DELETE", f"{rbase}/storage/m.txt", headers=h1)
        self.assertEqual(status, 200)
        status, data = self.json_request("GET", f"{rbase}/storage/m.txt")
        self.assertEqual(status, 404)

        # ---- API keys ----
        status, key1 = self.json_request("POST", f"{rbase}/auth/api-keys", {"label": "CI 服务"}, headers=h1)
        self.assertEqual(status, 201, key1)
        secret1 = key1["api_key"]["secret"]
        self.assertTrue(secret1.startswith("atoms_sk_"))
        status, keylist = self.json_request("GET", f"{rbase}/auth/api-keys", headers=h1)
        self.assertEqual(len(keylist["api_keys"]), 1)
        self.assertNotIn("secret", keylist["api_keys"][0])
        self.assertIn("••••••••", keylist["api_keys"][0]["key_hint"])
        # API key authenticates as its owner (owner-level read access).
        status, me = self.json_request("GET", f"{rbase}/auth/me", headers={"Authorization": f"Bearer {secret1}"})
        self.assertEqual(status, 200)
        self.assertEqual(me["user"]["email"], "owner@example.com")
        self.assertEqual(me["user"]["auth_type"], "api_key")
        status, listed = self.json_request("GET", f"{rbase}/collections/leads", headers={"Authorization": f"Bearer {secret1}"})
        self.assertEqual(status, 200)
        # Read-only scoped key cannot write records.
        status, rok = self.json_request("POST", f"{rbase}/auth/api-keys", {"label": "只读", "scopes": ["read"]}, headers=h1)
        ro_secret = rok["api_key"]["secret"]
        status, data = self.json_request("POST", f"{rbase}/collections/leads", {"name": "A", "company": "B", "stage": "新线索"}, headers={"Authorization": f"Bearer {ro_secret}"})
        self.assertEqual(status, 403)
        status, data = self.json_request("GET", f"{rbase}/collections/leads", headers={"Authorization": f"Bearer {ro_secret}"})
        self.assertEqual(status, 200)
        status, data = self.json_request("DELETE", f"{rbase}/auth/api-keys/{rok['api_key']['id']}", headers=h2)
        self.assertEqual(status, 403)  # member can't revoke owner's key
        status, data = self.json_request("DELETE", f"{rbase}/auth/api-keys/{rok['api_key']['id']}", headers=h1)
        self.assertEqual(status, 200)
        status, data = self.json_request("GET", f"{rbase}/auth/me", headers={"Authorization": f"Bearer {ro_secret}"})
        self.assertEqual(status, 401)

        # ---- payments (local simulation) ----
        order_payload = {"items": [{"sku": "pro", "label": "专业版", "unit_amount": 9900, "quantity": 1}], "currency": "usd", "idempotency_key": "order-1"}
        status, order = self.json_request("POST", f"{rbase}/payments/orders", order_payload, headers=h1)
        self.assertEqual(status, 201, order)
        self.assertEqual(order["order"]["amount"], 9900)
        self.assertEqual(order["order"]["status"], "succeeded")
        self.assertIn("未发生真实扣款", order["note"])
        status, data = self.json_request("POST", f"{rbase}/payments/orders", order_payload, headers=h1)
        self.assertEqual(status, 409)
        status, orders = self.json_request("GET", f"{rbase}/payments/orders", headers=h1)
        self.assertEqual(len(orders["orders"]), 1)
        status, data = self.json_request("POST", f"{rbase}/payments/orders", {"items": [{"sku": "x", "label": "X", "unit_amount": 100, "quantity": 2}]}, headers=h2)
        self.assertEqual(status, 201)
        status, member_orders = self.json_request("GET", f"{rbase}/payments/orders", headers=h2)
        self.assertEqual(len(member_orders["orders"]), 1)
        status, owner_orders = self.json_request("GET", f"{rbase}/payments/orders", headers=h1)
        self.assertEqual(len(owner_orders["orders"]), 2)
        status, sub = self.json_request("POST", f"{rbase}/payments/subscriptions", {"plan": "pro", "interval": "month"}, headers=h1)
        self.assertEqual(status, 201)
        self.assertEqual(sub["subscription"]["status"], "active")
        status, sub2 = self.json_request("POST", f"{rbase}/payments/subscriptions", {"plan": "basic", "interval": "month"}, headers=h2)
        self.assertEqual(status, 201)
        status, subs = self.json_request("GET", f"{rbase}/payments/subscriptions", headers=h1)
        self.assertEqual(len(subs["subscriptions"]), 2)
        status, data = self.json_request("POST", f"{rbase}/payments/subscriptions/{sub['subscription']['id']}/cancel", headers=h2)
        self.assertEqual(status, 403)
        status, canceled = self.json_request("POST", f"{rbase}/payments/subscriptions/{sub2['subscription']['id']}/cancel", headers=h2)
        self.assertEqual(status, 200)
        self.assertEqual(canceled["subscription"]["status"], "canceled")

        # ---- publish history + rollback ----
        events = self.sse("/api/generate", {"prompt": "为「山雾咖啡」做一个有质感的精品咖啡品牌官网"})
        done = self.event(events, "done")[0]["project"]
        pid2 = done["id"]
        status, data = self.json_request("POST", f"/api/projects/{pid2}/publish", {"slug": "app-cloud-rollback"})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["project"]["summary"]["publish"]["live_version"], 1)
        status, hist = self.json_request("GET", f"/api/projects/{pid2}/publish/history")
        self.assertEqual(status, 200)
        self.assertEqual(hist["history"], [])  # first publish has nothing to archive
        events = self.sse(f"/api/projects/{pid2}/generate", {"prompt": "把品牌名改为「晨光咖啡」，主色换成莓果粉"})
        done2 = self.event(events, "done")[0]["project"]
        self.assertEqual(done2["version"], 2)
        status, data = self.json_request("POST", f"/api/projects/{pid2}/publish", {"slug": "app-cloud-rollback"})
        self.assertEqual(data["project"]["summary"]["publish"]["live_version"], 2)
        status, hist = self.json_request("GET", f"/api/projects/{pid2}/publish/history")
        self.assertEqual(len(hist["history"]), 1)
        self.assertEqual(hist["history"][0]["project_version"], 1)
        status, _, raw = self.request("GET", "/p/app-cloud-rollback/")
        self.assertIn("晨光咖啡", raw.decode("utf-8"))
        status, rollback = self.json_request("POST", f"/api/projects/{pid2}/publish/rollback", {"version": 1})
        self.assertEqual(status, 200, rollback)
        self.assertEqual(rollback["project"]["summary"]["publish"]["live_version"], 1)
        self.assertTrue(rollback["project"]["summary"]["publish"]["has_unpublished_changes"])
        status, _, raw = self.request("GET", "/p/app-cloud-rollback/")
        live_text = raw.decode("utf-8")
        self.assertIn('<span class="brand-name">山雾咖啡</span>', live_text)
        self.assertNotIn("晨光咖啡", live_text)
        status, data = self.json_request("POST", f"/api/projects/{pid2}/publish/rollback", {"version": 99})
        self.assertEqual(status, 404)

    def test_publish_snapshots_security_scan_update_pause_resume_unpublish(self):
        project = self.create_demo_project()
        pid = project["id"]
        self.assertIsNone(project["summary"]["publish"])

        # Check endpoint: invalid + valid slug, scan results.
        status, chk = self.json_request("POST", f"/api/projects/{pid}/publish/check", {"slug": "ab"})
        self.assertEqual(status, 200)
        self.assertFalse(chk["slug_valid"])
        self.assertFalse(chk["slug_available"])
        status, chk = self.json_request("POST", f"/api/projects/{pid}/publish/check", {"slug": "app-coffee-live"})
        self.assertEqual(status, 200)
        self.assertTrue(chk["slug_valid"])
        self.assertTrue(chk["slug_available"])
        self.assertTrue(chk["security"]["passed"], chk["security"])
        self.assertTrue(chk["security"]["issues"])
        self.assertTrue(all(i["severity"] in ("low", "medium") for i in chk["security"]["issues"]))
        self.assertEqual(chk["suggested_slug"], "app-" + pid[2:10])

        # Invalid slug + unavailable slug rejected.
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish", {"slug": "Bad Slug!"})
        self.assertEqual(status, 400)
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish", {"slug": "app-coffee-live"})
        self.assertEqual(status, 200, data)
        published = data["project"]
        pub = published["summary"]["publish"]
        self.assertEqual(pub["status"], "live")
        self.assertEqual(pub["live_version"], 1)
        self.assertEqual(pub["url"], "/p/app-coffee-live/")
        self.assertTrue(pub["up_to_date"])
        self.assertFalse(pub["has_unpublished_changes"])

        # Live snapshot is served with runtime injection, independent of /preview.
        status, _, raw = self.request("GET", "/p/app-coffee-live/")
        self.assertEqual(status, 200)
        live_html = raw.decode("utf-8")
        self.assertIn("山雾咖啡", live_html)
        self.assertIn("/runtime/sdk.js", live_html)
        self.assertIn("__ATOMS_PROJECT__", live_html)
        status, _, raw = self.request("GET", "/p/app-coffee-live/robots.txt")
        self.assertEqual(status, 200)
        status, data = self.json_request("GET", "/p/does-not-exist/")
        self.assertEqual(status, 404)

        # Slug uniqueness across projects (even before/after publish status changes).
        other = self.create_demo_project("做一个番茄专注钟")
        status, data = self.json_request("POST", f"/api/projects/{other['id']}/publish", {"slug": "app-coffee-live"})
        self.assertEqual(status, 409)
        status, chk = self.json_request("POST", f"/api/projects/{other['id']}/publish/check", {"slug": "app-coffee-live"})
        self.assertFalse(chk["slug_available"])
        status, chk = self.json_request("POST", f"/api/projects/{other['id']}/publish/check", {"slug": ""})
        self.assertTrue(chk["slug_valid"])
        self.assertEqual(chk["slug"], "app-" + other["id"][2:10])

        # Edit after publish: preview changes, live snapshot stays on v1 until Update.
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "把品牌名改为「晨光咖啡」，主色换成莓果粉"})
        edited = self.event(events, "done")[0]["project"]
        self.assertEqual(edited["version"], 2)
        self.assertTrue(edited["summary"]["publish"]["has_unpublished_changes"])
        self.assertEqual(edited["summary"]["publish"]["live_version"], 1)
        status, _, raw = self.request("GET", "/p/app-coffee-live/")
        live_text = raw.decode("utf-8")
        self.assertIn('<span class="brand-name">山雾咖啡</span>', live_text)
        self.assertNotIn("晨光咖啡", live_text)
        status, _, raw = self.request("GET", f"/preview/{pid}/index.html")
        self.assertIn("晨光咖啡", raw.decode("utf-8"))

        # Update live snapshot.
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish", {"slug": "app-coffee-live"})
        self.assertEqual(status, 200)
        self.assertEqual(data["project"]["summary"]["publish"]["live_version"], 2)
        self.assertTrue(data["project"]["summary"]["publish"]["up_to_date"])
        status, _, raw = self.request("GET", "/p/app-coffee-live/")
        self.assertIn("晨光咖啡", raw.decode("utf-8"))

        # Pause -> 410, resume -> 200, unpublish -> 410 and slug stays reserved.
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish/pause")
        self.assertEqual(data["project"]["summary"]["publish"]["status"], "paused")
        status, _, _ = self.request("GET", "/p/app-coffee-live/")
        self.assertEqual(status, 410)
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish/resume")
        self.assertEqual(status, 200)
        status, _, _ = self.request("GET", "/p/app-coffee-live/")
        self.assertEqual(status, 200)
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish/unpublish")
        self.assertEqual(data["project"]["summary"]["publish"]["status"], "unpublished")
        status, _, _ = self.request("GET", "/p/app-coffee-live/")
        self.assertEqual(status, 410)

        # A project without code cannot be published.
        status, data = self.json_request("POST", "/api/projects", {"title": "空项目"})
        empty_id = data["project"]["id"]
        status, chk = self.json_request("POST", f"/api/projects/{empty_id}/publish/check", {})
        self.assertEqual(status, 200)
        self.assertTrue(chk["slug_valid"])
        status, data = self.json_request("POST", f"/api/projects/{empty_id}/publish", {"slug": "app-empty-one"})
        self.assertEqual(status, 400)

    def test_security_scan_blocks_unpublishable_code_until_forced(self):
        self.save_mock_llm_settings()
        events = self.sse("/api/generate", {"prompt": "做一个 UNSAFE_CODE 的测试应用"})
        done = self.event(events, "done")
        self.assertEqual(len(done), 1, events[-2:])
        pid = done[0]["project"]["id"]
        status, chk = self.json_request("POST", f"/api/projects/{pid}/publish/check", {"slug": "app-unsafe-demo"})
        self.assertEqual(status, 200)
        self.assertFalse(chk["security"]["passed"])
        high = [i for i in chk["security"]["issues"] if i["severity"] == "high"]
        self.assertTrue(any("eval" in i["title"] for i in high), high)
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish", {"slug": "app-unsafe-demo"})
        self.assertEqual(status, 409)
        self.assertIn("安全检查", data["error"]["message"])
        status, _, _ = self.request("GET", "/p/app-unsafe-demo/")
        self.assertEqual(status, 404)
        # Force publish succeeds and records the live version.
        status, data = self.json_request("POST", f"/api/projects/{pid}/publish", {"slug": "app-unsafe-demo", "force": True})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["project"]["summary"]["publish"]["live_version"], 1)

    def test_llm_team_pipeline_ask_refine_repair_and_cloud_plan(self):
        self.save_mock_llm_settings()
        events = self.sse("/api/generate", {"prompt": "做一个测试应用，带一个按钮"})
        names = [n for n, _ in events]
        self.assertIn("done", names, events[-2:])
        agents = [a["agent"] for a in self.event(events, "agent")]
        for agent in ("Mike", "Iris", "Emma", "Bob", "Alex", "David", "Sarah", "Adrian"):
            self.assertIn(agent, agents)
        files_event = self.event(events, "files")[0]
        self.assertEqual(files_event["mode"], "llm")
        self.assertEqual(files_event["name"], "Mock 测试应用")
        done = self.event(events, "done")[0]["project"]
        pid = done["id"]
        self.assertEqual(done["version"], 1)
        self.assertEqual(done["engine"]["type"], "llm")
        arts = done["artifacts"]
        self.assertTrue(arts["qa"]["passed"], arts["qa"])
        self.assertGreaterEqual(arts["qa"]["ai_review"]["score"], 80)
        self.assertEqual(arts["qa"]["rounds"], 0)
        files = {f["path"]: f["content"] for f in done["files"]}
        self.assertEqual(set(files), {"index.html", "styles.css", "app.js", "robots.txt", "sitemap.xml", "README.md"})
        self.assertIn("GENERATED App", files["index.html"])
        msg = done["messages"][-1]
        self.assertEqual(msg["mode"], "llm")
        self.assertEqual(len(msg["agents"]), 8)
        self.assertTrue(msg["verification"]["passed"])
        self.assertEqual(msg["stage"], "built")
        systems = [c["body"]["messages"][0]["content"] for c in MOCK_CALLS]
        self.assertTrue(any("ATOMS_PLANNER" in s for s in systems))
        self.assertTrue(any("ATOMS_QA" in s for s in systems))
        self.assertTrue(any("你是 Atoms 团队里的 Alex" in s for s in systems))
        self.assertTrue(all(c["auth"] == f"Bearer {GOOD_KEY}" for c in MOCK_CALLS))

        # Ask mode: plain answer, no file changes, no version bump.
        before_calls = len(MOCK_CALLS)
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "这个项目用了什么技术栈？", "mode": "ask"})
        asked = self.event(events, "done")[0]["project"]
        self.assertEqual(asked["version"], 1)
        self.assertIn("Mock 团队的回答", asked["messages"][-1]["content"])
        self.assertEqual(asked["messages"][-1]["stage"], "ask")
        self.assertFalse(asked["messages"][-1]["version_created"])
        self.assertEqual(len(MOCK_CALLS), before_calls + 1)
        self.assertIn("ATOMS_ASK", MOCK_CALLS[-1]["body"]["messages"][0]["content"])
        self.assertNotIn("response_format", MOCK_CALLS[-1]["body"])

        # Refine existing project (fenced JSON partial update).
        before_calls = len(MOCK_CALLS)
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "把标题改成新标题"})
        done2 = self.event(events, "done")[0]["project"]
        self.assertEqual(done2["version"], 2)
        files = {f["path"]: f["content"] for f in done2["files"]}
        self.assertIn("REFINED_MARKER", files["index.html"])
        self.assertIn("新标题 App", files["index.html"])
        self.assertNotIn("__ATOMS_PROJECT__", files["index.html"])
        self.assertIn("atoms-seo:start", files["index.html"])
        self.assertIn("addEventListener", files["app.js"])  # untouched file preserved
        user_msgs = [c["body"]["messages"] for c in MOCK_CALLS[before_calls:]]
        self.assertGreaterEqual(len(user_msgs), 3)  # planner, engineer refine, QA
        engineer_call = [m for m in user_msgs if "=== index.html ===" in m[-1]["content"]]
        self.assertTrue(engineer_call)
        self.assertIn("GENERATED App", engineer_call[0][-1]["content"])
        self.assertIn("把标题改成新标题", engineer_call[0][-1]["content"])

        # Delete a file in refinement (README.md).
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "删除说明"})
        done3 = self.event(events, "done")[0]["project"]
        self.assertEqual(done3["version"], 3)
        self.assertEqual({f["path"] for f in done3["files"]}, {"index.html", "styles.css", "app.js", "robots.txt", "sitemap.xml"})

        # QA forced issue -> repair loop -> final pass.
        before_calls = len(MOCK_CALLS)
        events = self.sse("/api/generate", {"prompt": "做一个带按钮的应用 QA_FORCE_ISSUE"})
        done4 = self.event(events, "done")
        self.assertEqual(len(done4), 1, events[-2:])
        repaired = done4[0]["project"]
        self.assertTrue(repaired["artifacts"]["qa"]["passed"], repaired["artifacts"]["qa"])
        self.assertEqual(repaired["artifacts"]["qa"]["rounds"], 1)
        self.assertEqual(repaired["artifacts"]["qa"]["issues"], [])
        repaired_files = {f["path"]: f["content"] for f in repaired["files"]}
        self.assertIn("QA_BUG_FIXED", repaired_files["app.js"])
        self.assertNotIn("QA_BUG_PRESENT", repaired_files["app.js"])
        self.assertIn("第 1 轮修复", repaired["messages"][-1]["content"])
        repair_events = [a for a in self.event(events, "agent") if a.get("step_id") in ("alex-repair-1", "david-qa-2")]
        self.assertTrue(any(e["status"] == "done" for e in repair_events if e["step_id"] == "alex-repair-1"))
        repair_calls = [c for c in MOCK_CALLS[before_calls:] if "QA 修复指令" in c["body"]["messages"][-1]["content"]]
        self.assertEqual(len(repair_calls), 1)

        # LLM plan mode with cloud schema, then approve -> build uses stored plan.
        before_calls = len(MOCK_CALLS)
        events = self.sse("/api/generate", {"prompt": "做一个团队任务管理 SaaS，带登录和云数据库", "mode": "plan"})
        planned = self.event(events, "done")[0]["project"]
        self.assertEqual(planned["version"], 0)
        self.assertTrue(planned["cloud"]["enabled"])
        self.assertEqual(planned["cloud"]["collections"][0]["name"], "leads")
        self.assertEqual(planned["workflow"]["stage"], "planned")
        self.assertTrue(planned["artifacts"]["prd"]["stories"])
        self.assertEqual(len(MOCK_CALLS), before_calls + 1)  # only planner, no engineer yet
        self.assertIn("ATOMS_PLANNER", MOCK_CALLS[-1]["body"]["messages"][0]["content"])
        before_approve = len(MOCK_CALLS)
        events = self.sse(f"/api/projects/{planned['id']}/generate", {"prompt": "批准计划并开始构建", "mode": "build", "approve_plan": True})
        built = self.event(events, "done")[0]["project"]
        self.assertEqual(built["version"], 1)
        self.assertEqual(built["workflow"]["stage"], "built")
        built_app_js = {f["path"]: f["content"] for f in built["files"]}["app.js"]
        self.assertIn("Atoms.db", built_app_js)
        self.assertIn("leads", built_app_js)
        self.assertTrue(built["artifacts"]["qa"]["passed"], built["artifacts"]["qa"])
        new_calls = MOCK_CALLS[before_approve:]
        self.assertFalse(any("ATOMS_PLANNER" in c["body"]["messages"][0]["content"] for c in new_calls))
        self.assertTrue(any("你是 Atoms 团队里的 Alex" in c["body"]["messages"][0]["content"] for c in new_calls))

    def test_json_repair_empty_file_and_provider_fallbacks(self):
        self.save_mock_llm_settings()
        events = self.sse("/api/generate", {"prompt": "BROKEN_JSON 请生成一个应用"})
        done = self.event(events, "done")
        self.assertEqual(len(done), 1, events[-2:])
        repaired = done[0]["project"]
        self.assertIn("REPAIRED App", {f["path"]: f["content"] for f in repaired["files"]}["index.html"])
        self.assertTrue(any("JSON 修复器" in c["body"]["messages"][0]["content"] for c in MOCK_CALLS))

        # Empty file in a refinement is rejected and the project is not changed.
        pid = repaired["id"]
        before = self.json_request("GET", f"/api/projects/{pid}")[1]["project"]
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": "坏输出"})
        errors = self.event(events, "error")
        self.assertEqual(len(errors), 1, events[-2:])
        self.assertIn("内容为空", errors[0]["message"])
        after = self.json_request("GET", f"/api/projects/{pid}")[1]["project"]
        self.assertEqual(after["version"], before["version"])
        self.assertEqual([m["id"] for m in after["messages"]], [m["id"] for m in before["messages"]])

        # Provider without response_format: automatic retry without it.
        MOCK_CALLS.clear()
        self.save_mock_llm_settings(model="mock-no-jsonmode")
        events = self.sse("/api/generate", {"prompt": "做一个兼容性测试应用"})
        self.assertEqual(len(self.event(events, "done")), 1, events[-2:])
        self.assertTrue(any("response_format" in c["body"] for c in MOCK_CALLS))
        self.assertTrue(any("response_format" not in c["body"] for c in MOCK_CALLS))

        # Provider with a 4096 max_tokens cap: engineer call retries with 4096.
        MOCK_CALLS.clear()
        status, data = self.json_request("PUT", "/api/settings", {"mode": "llm", "provider": "custom", "base_url": self.mock_base, "model": "mock-limited", "temperature": 0.2, "max_tokens": 6000})
        self.assertEqual(status, 200, data)
        events = self.sse("/api/generate", {"prompt": "做一个 Token 上限测试应用"})
        self.assertEqual(len(self.event(events, "done")), 1, events[-2:])
        engineer_calls = [c["body"] for c in MOCK_CALLS if "你是 Atoms 团队里的 Alex" in c["body"]["messages"][0]["content"]]
        self.assertTrue(any(c.get("max_tokens") == 6000 for c in engineer_calls), [c.get("max_tokens") for c in engineer_calls])
        self.assertEqual(engineer_calls[-1]["max_tokens"], 4096)

    def test_custom_max_output_tokens_persisted(self):
        base = {"mode": "llm", "provider": "custom", "base_url": self.mock_base, "model": "mock-coder", "temperature": 0.2, "max_input_tokens": 128000, "api_key": GOOD_KEY}
        status, data = self.json_request("PUT", "/api/settings", {**base, "max_tokens": 128000})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["settings"]["max_tokens"], 128000)
        stored = json.loads((Path(self.tmp.name) / "settings.json").read_text(encoding="utf-8"))
        self.assertEqual(stored["max_tokens"], 128000)
        status, data = self.json_request("GET", "/api/settings")
        self.assertEqual(data["settings"]["max_tokens"], 128000)
        status, data = self.json_request("PUT", "/api/settings", {**base, "max_tokens": 5_000_000})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["settings"]["max_tokens"], 1000000)
        status, data = self.json_request("PUT", "/api/settings", {**base, "max_tokens": 100})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["settings"]["max_tokens"], 512)

    def test_max_input_tokens_long_prompt_and_context_mapping(self):
        from app import generator

        # Default + validation + clamping.
        status, data = self.json_request("GET", "/api/settings")
        self.assertEqual(status, 200)
        self.assertEqual(data["settings"]["max_input_tokens"], 128000)
        status, data = self.json_request("PUT", "/api/settings", {"mode": "demo", "max_input_tokens": "abc"})
        self.assertEqual(status, 400)
        self.assertIn("最大输入 Tokens", data["error"]["message"])
        base = {"mode": "llm", "provider": "custom", "base_url": self.mock_base, "model": "mock-coder", "temperature": 0.2, "max_tokens": 6000, "api_key": GOOD_KEY}
        status, data = self.json_request("PUT", "/api/settings", {**base, "max_input_tokens": 5_000_000})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["settings"]["max_input_tokens"], 1000000)
        status, data = self.json_request("PUT", "/api/settings", {**base, "max_input_tokens": 100})
        self.assertEqual(data["settings"]["max_input_tokens"], 4096)
        status, data = self.json_request("PUT", "/api/settings", {**base, "max_input_tokens": 128000})
        self.assertEqual(data["settings"]["max_input_tokens"], 128000)
        stored = json.loads((Path(self.tmp.name) / "settings.json").read_text(encoding="utf-8"))
        self.assertEqual(stored["max_input_tokens"], 128000)

        # Budget helpers scale with the configured input tokens (and match the frontend formula).
        self.assertEqual(generator.prompt_char_limit({"max_input_tokens": 128000}), 64000)
        self.assertEqual(generator.prompt_char_limit({"max_input_tokens": 32000}), 16000)
        self.assertEqual(generator.prompt_char_limit({"max_input_tokens": 4096}), 8000)
        self.assertEqual(generator.prompt_char_limit({"max_input_tokens": 1000000}), 160000)
        self.assertEqual(generator.prompt_char_limit({}), 64000)
        big = generator.input_budgets({"max_input_tokens": 128000})
        small = generator.input_budgets({"max_input_tokens": 32000})
        for key in ("plan_context", "planner_artifacts", "planner_cloud", "refine_plan", "refine_code_chars", "refine_history_chars", "qa_context", "qa_code_chars", "ask_context", "ask_files", "ask_file_snippet"):
            self.assertGreater(big[key], small[key], key)
        self.assertEqual(big["refine_code_chars"], 192000)
        self.assertEqual(small["refine_code_chars"], 48000)
        # Refining an existing project checks the code size against the configured budget.
        with self.assertRaises(generator.AppError) as ctx:
            generator._call_engineer_refine(
                {"mode": "llm", "max_input_tokens": 8192, "max_tokens": 1000}, "改一下", {}, None, {"app.js": "x" * 30000}, []
            )
        self.assertEqual(ctx.exception.code, "llm_context")
        self.assertIn("最大输入 Tokens", ctx.exception.message)

        # A prompt far beyond the old 8000-char cap is accepted and reaches the planner untruncated.
        tail = "LONG_PROMPT_TAIL_MARKER"
        long_prompt = "做一个测试应用，带一个按钮。" + ("这是用于验证长文本输入预算的需求背景说明。" * 700) + tail
        self.assertGreater(len(long_prompt), 12000)
        events = self.sse("/api/generate", {"prompt": long_prompt})
        done = self.event(events, "done")
        self.assertEqual(len(done), 1, events[-2:])
        self.assertEqual(done[0]["project"]["version"], 1)
        planner_calls = [c for c in MOCK_CALLS if "ATOMS_PLANNER" in c["body"]["messages"][0]["content"]]
        self.assertTrue(planner_calls)
        self.assertIn(tail, planner_calls[0]["body"]["messages"][-1]["content"])
        pid = done[0]["project"]["id"]

        # Lowering the input budget lowers the prompt limit (8000 chars minimum) on both endpoints.
        status, data = self.json_request("PUT", "/api/settings", {**base, "max_input_tokens": 8192})
        self.assertEqual(data["settings"]["max_input_tokens"], 8192)
        too_long = "需" * 9000
        status, data = self.json_request("POST", "/api/generate", {"prompt": too_long})
        self.assertEqual(status, 400, data)
        self.assertEqual(data["error"]["code"], "error")
        self.assertIn("最大输入 Tokens", data["error"]["message"])
        self.assertIn("8,000", data["error"]["message"])
        status, data = self.json_request("POST", f"/api/projects/{pid}/generate", {"prompt": too_long})
        self.assertEqual(status, 400, data)
        self.assertIn("最大输入 Tokens", data["error"]["message"])

        # An 8000-char prompt is still accepted under the minimum limit.
        prompt_8k = ("做一个测试应用" + " 背景" * 4000)[:8000]
        self.assertEqual(len(prompt_8k), 8000)
        events = self.sse(f"/api/projects/{pid}/generate", {"prompt": prompt_8k})
        self.assertEqual(len(self.event(events, "done")), 1, events[-2:])

        # Provider context-length errors map to an actionable llm_context error.
        status, data = self.json_request("POST", "/api/settings/test", {"draft": {**base, "model": "mock-context", "max_input_tokens": 8192}})
        self.assertEqual(status, 400, data)
        self.assertEqual(data["error"]["code"], "llm_context")
        self.assertIn("最大输入 Tokens", data["error"]["message"])

    def test_cancel_run_and_partial_plan_is_preserved(self):
        # Existing template project: cancel while the planner is streaming.
        status, data = self.json_request("POST", "/api/projects", {"template": "flowboard"})
        pid = data["project"]["id"]
        self.save_mock_llm_settings(model="mock-slow")
        collector = StreamCollector(self.opener, self.base + f"/api/projects/{pid}/generate", {"prompt": "把主色换成森林绿"})
        collector.start()
        self.assertIsNotNone(collector.wait_for(lambda n, d: n == "run", timeout=5), collector.events)
        time.sleep(0.35)
        status, cancel_res = self.json_request("POST", f"/api/projects/{pid}/cancel")
        self.assertEqual(status, 200, cancel_res)
        self.assertTrue(cancel_res["cancelled"])
        collector.join(timeout=15)
        self.assertFalse(collector.is_alive(), collector.events)
        cancel_events = [d for n, d in collector.events if n == "cancelled"]
        self.assertEqual(len(cancel_events), 1, collector.events[-3:])
        self.assertIsNotNone(cancel_events[0]["project"])
        self.assertFalse(cancel_events[0]["plan_ready"])
        after = self.json_request("GET", f"/api/projects/{pid}")[1]["project"]
        self.assertEqual(after["version"], 1)
        self.assertNotEqual(after["workflow"]["stage"], "planned")
        self.assertEqual(after["messages"][-1]["summary"], "已停止")
        self.assertIn("已停止生成", after["messages"][-1]["content"])

        # New project: cancel during engineering after planning finished -> plan saved, project kept, version 0.
        self.save_mock_llm_settings(model="mock-slow-engineer")
        collector2 = StreamCollector(self.opener, self.base + "/api/generate", {"prompt": "做一个新的慢速应用"})
        collector2.start()
        project_ev = collector2.wait_for(lambda n, d: n == "run", timeout=5)
        new_pid = project_ev["project_id"] if project_ev else None
        self.assertTrue(new_pid)
        build_started = collector2.wait_for(lambda n, d: n == "agent" and d.get("step_id") == "alex-build", timeout=10)
        self.assertIsNotNone(build_started, collector2.events[-5:])
        time.sleep(0.25)
        status, data = self.json_request("POST", f"/api/runs/{project_ev['run_id']}/cancel")
        self.assertEqual(status, 200, data)
        collector2.join(timeout=20)
        self.assertFalse(collector2.is_alive(), collector2.events[-5:])
        cancel_events = [d for n, d in collector2.events if n == "cancelled"]
        self.assertEqual(len(cancel_events), 1, collector2.events[-3:])
        partial_project = cancel_events[0]["project"]
        self.assertIsNotNone(partial_project)
        self.assertEqual(partial_project["id"], new_pid)
        self.assertEqual(partial_project["version"], 0)
        self.assertEqual(partial_project["files"], [])
        self.assertTrue(partial_project["workflow"]["plan_approved"] is False)
        self.assertEqual(partial_project["workflow"]["stage"], "planned")
        self.assertTrue(partial_project["artifacts"]["prd"]["stories"])
        self.assertTrue(partial_project["messages"][-1]["plan_ready"])
        self.assertTrue(cancel_events[0]["plan_ready"])
        # Project still listed and plan can be approved later.
        listed = self.json_request("GET", "/api/projects")[1]["projects"]
        self.assertTrue(any(p["id"] == new_pid for p in listed))
        # Cancel endpoint for unknown run -> 404.
        status, data = self.json_request("POST", "/api/runs/run_missing/cancel")
        self.assertEqual(status, 404)

    def test_settings_masking_validation_and_connection(self):
        status, data = self.json_request("GET", "/api/settings")
        self.assertNotIn("api_key", data["settings"])
        status, data = self.json_request("PUT", "/api/settings", {"mode": "llm", "provider": "deepseek", "base_url": "https://api.deepseek.com/v1", "model": "deepseek-chat"})
        self.assertEqual(status, 400)
        self.assertIn("API Key", data["error"]["message"])
        status, data = self.json_request("POST", "/api/settings/test", {"draft": {"provider": "custom", "base_url": self.mock_base, "api_key": "wrong-key", "model": "mock-coder"}})
        self.assertEqual(status, 502)
        self.assertIn("API Key 无效", data["error"]["message"])
        self.assertNotIn("wrong-key", json.dumps(data))
        status, data = self.json_request("POST", "/api/settings/test", {"draft": {"provider": "custom", "base_url": self.mock_base, "api_key": GOOD_KEY, "model": "mock-coder"}})
        self.assertEqual(status, 200, data)
        self.assertTrue(data["ok"])
        self.assertEqual(data["sample"], "连接成功")

        saved = self.save_mock_llm_settings()
        self.assertTrue(saved["has_key"])
        self.assertTrue(saved["key_hint"].endswith("2345"))
        self.assertNotIn(GOOD_KEY, json.dumps(saved))
        self.assertIn(GOOD_KEY, (Path(self.tmp.name) / "settings.json").read_text(encoding="utf-8"))
        # Reuse saved key for the same endpoint without re-sending it.
        status, data = self.json_request("POST", "/api/settings/test", {"draft": {"provider": "custom", "base_url": self.mock_base, "model": "mock-coder"}})
        self.assertEqual(status, 200, data)
        # A different endpoint must NOT receive the saved key.
        status, data = self.json_request("POST", "/api/settings/test", {"draft": {"provider": "custom", "base_url": "http://127.0.0.1:9/v1", "model": "other"}})
        self.assertEqual(status, 502)
        # Switch back to demo keeps the key for later.
        status, data = self.json_request("PUT", "/api/settings", {"mode": "demo"})
        self.assertEqual(status, 200)
        self.assertEqual(data["settings"]["mode"], "demo")
        self.assertTrue(data["settings"]["has_key"])
        # Empty demo still works without any key.
        events = self.sse("/api/generate", {"prompt": "做一个拖拽式任务看板"})
        self.assertEqual(self.event(events, "files")[0]["mode"], "demo")
        # Unreachable LLM endpoint: clear error and no leftover empty project.
        count_before = len(self.json_request("GET", "/api/projects")[1]["projects"])
        status, data = self.json_request("PUT", "/api/settings", {"mode": "llm", "provider": "custom", "base_url": "http://127.0.0.1:9/v1", "model": "none", "api_key": ""})
        self.assertEqual(status, 200, data)
        events = self.sse("/api/generate", {"prompt": "做一个会失败的官网"})
        errors = self.event(events, "error")
        self.assertEqual(len(errors), 1)
        self.assertIn("无法连接到模型服务", errors[0]["message"])
        self.assertEqual(len(self.json_request("GET", "/api/projects")[1]["projects"]), count_before)


    # ------------------------------------------------ Vercel / Turso integrations
    def test_keepalive_unread_request_body_does_not_corrupt_next_request(self):
        status, data = self.json_request("POST", "/api/projects", {"title": "长连接测试"})
        self.assertEqual(status, 201, data)
        pid = data["project"]["id"]
        conn = http.client.HTTPConnection("127.0.0.1", self.httpd.server_address[1], timeout=10)
        try:
            # This route answers without reading its request body; a browser fetch
            # sends "{}" and then reuses the same keep-alive connection for GET.
            conn.request("POST", f"/api/projects/{pid}/cancel", body="{}", headers={"Content-Type": "application/json"})
            first = conn.getresponse()
            first_body = json.loads(first.read().decode("utf-8"))
            self.assertEqual(first.status, 200, first_body)
            conn.request("GET", "/api/bootstrap")
            second = conn.getresponse()
            second_body = json.loads(second.read().decode("utf-8"))
            self.assertEqual(second.status, 200, second_body)
            self.assertIn("projects", second_body)
        finally:
            conn.close()

    def test_integration_settings_masking_and_vercel_connection(self):
        vercel, vbase = self.start_mock(
            MockVercelHandler,
            token="vercel-secret-token",
            username="mock-user",
            projects={},
            envs={},
            deployments={},
            files={},
            requests=[],
            env_requests=[],
        )
        status, data = self.json_request(
            "PUT",
            "/api/settings",
            {"vercel_token": "vercel-secret-token", "vercel_team": "team_demo", "vercel_api_base": vbase},
        )
        self.assertEqual(status, 200, data)
        settings = data["settings"]
        self.assertTrue(settings["has_vercel_token"])
        self.assertNotIn("vercel_token", settings)
        self.assertNotIn("vercel-secret-token", json.dumps(settings))
        self.assertTrue(settings["vercel"]["connected"])
        self.assertEqual(settings["vercel"]["team"], "team_demo")
        self.assertTrue(settings["vercel_token_hint"].endswith("oken"))
        # Saving other settings with an empty token field keeps the saved token.
        status, data = self.json_request("PUT", "/api/settings", {"vercel_team": "team_demo", "vercel_token": ""})
        self.assertEqual(status, 200, data)
        self.assertTrue(data["settings"]["has_vercel_token"])
        # Real connection test against the mock Vercel API using the saved token.
        status, data = self.json_request("POST", "/api/integrations/vercel/test", {})
        self.assertEqual(status, 200, data)
        self.assertTrue(data["ok"])
        self.assertEqual(data["user"]["username"], "mock-user")
        self.assertEqual(data["api_base"], vbase)
        user_req = vercel.requests[-1]
        self.assertEqual(user_req["path"], "/v2/user")
        self.assertEqual(user_req["query"].get("teamId"), "team_demo")
        # A wrong draft token fails honestly instead of reporting success.
        status, data = self.json_request("POST", "/api/integrations/vercel/test", {"token": "wrong-token"})
        self.assertEqual(status, 400, data)
        self.assertIn("Vercel 鉴权失败", data["error"]["message"])
        # Clearing removes the token permanently.
        status, data = self.json_request("PUT", "/api/settings", {"clear_vercel_token": True})
        self.assertEqual(status, 200, data)
        self.assertFalse(data["settings"]["has_vercel_token"])
        self.assertFalse(data["settings"]["vercel"]["connected"])

    def test_turso_sync_remote_runtime_and_generated_vercel_function(self):
        turso_token = "turso-secret-token"
        turso_db = sqlite3.connect(":memory:", check_same_thread=False)
        turso, tbase = self.start_mock(
            MockTursoHandler,
            token=turso_token,
            db=turso_db,
            db_lock=threading.Lock(),
            requests=[],
        )
        self.addCleanup(turso_db.close)

        status, data = self.json_request("POST", "/api/projects", {"template": "atlas-crm"})
        self.assertEqual(status, 201, data)
        pid = data["project"]["id"]
        rbase = f"/runtime/{pid}/api"

        status, st = self.json_request("GET", f"/api/projects/{pid}/deploy")
        self.assertEqual(status, 200, st)
        self.assertFalse(st["vercel"]["connected"])
        self.assertFalse(st["turso"]["configured"])
        self.assertFalse(st["bundle"])

        # Seed data in the default local SQLite database.
        status, reg1 = self.json_request("POST", f"{rbase}/auth/register", {"email": "owner@example.com", "password": "secret1", "name": "Owner"})
        self.assertEqual(status, 201, reg1)
        token1 = reg1["token"]
        status, reg2 = self.json_request("POST", f"{rbase}/auth/register", {"email": "member@example.com", "password": "secret2", "name": "Member"})
        self.assertEqual(status, 201, reg2)
        h1 = {"Authorization": f"Bearer {token1}"}
        status, rec = self.json_request("POST", f"{rbase}/collections/leads", {"name": "本地客户", "company": "本地公司", "stage": "新线索"}, headers=h1)
        self.assertEqual(status, 201, rec)

        status, cfg = self.json_request(
            "PUT",
            f"/api/projects/{pid}/deploy/turso",
            {"url": tbase + "/", "token": turso_token, "mode": "local", "test": True},
        )
        self.assertEqual(status, 200, cfg)
        self.assertTrue(cfg["turso"]["configured"])
        self.assertTrue(cfg["turso"]["has_token"])
        self.assertEqual(cfg["turso"]["url"], tbase)
        self.assertEqual(cfg["turso"]["mode"], "local")
        self.assertNotIn(turso_token, json.dumps(cfg))

        status, tested = self.json_request("POST", f"/api/projects/{pid}/deploy/turso/test", {})
        self.assertEqual(status, 200, tested)
        self.assertTrue(tested["ok"])
        self.assertEqual(tested["url"], tbase)
        self.assertIn("users", tested["tables"])
        self.assertEqual(tested["tables"]["users"], 0)

        # One-click sync pushes all local rows and reports remote counts.
        status, synced = self.json_request("POST", f"/api/projects/{pid}/deploy/turso/sync", {})
        self.assertEqual(status, 200, synced)
        sync = synced["sync"]
        self.assertEqual(sync["pushed"]["users"], 2)
        self.assertEqual(sync["pushed"]["records"], 1)
        self.assertEqual(sync["tables"]["users"], 2)
        self.assertEqual(sync["tables"]["records"], 1)
        self.assertGreaterEqual(sync["tables"]["sessions"], 2)
        self.assertEqual(synced["turso"]["last_sync"], sync["synced_at"])
        self.assertEqual(synced["turso"]["tables"]["records"], 1)
        with turso.db_lock:
            self.assertEqual(turso_db.execute("SELECT COUNT(*) FROM users").fetchone()[0], 2)
            self.assertEqual(turso_db.execute("SELECT COUNT(*) FROM records").fetchone()[0], 1)

        # Switch runtime to Turso: existing local session + new writes now use remote.
        status, mode = self.json_request("POST", f"/api/projects/{pid}/deploy/turso/mode", {"mode": "turso"})
        self.assertEqual(status, 200, mode)
        self.assertEqual(mode["turso"]["mode"], "turso")
        self.assertIn("Turso", mode["note"])

        status, me = self.json_request("GET", f"{rbase}/auth/me", headers=h1)
        self.assertEqual(status, 200, me)
        self.assertEqual(me["user"]["email"], "owner@example.com")
        status, reg3 = self.json_request("POST", f"{rbase}/auth/register", {"email": "remote@example.com", "password": "secret3", "name": "Remote"})
        self.assertEqual(status, 201, reg3)
        h3 = {"Authorization": f"Bearer {reg3['token']}"}
        status, rec3 = self.json_request("POST", f"{rbase}/collections/leads", {"name": "远端客户", "company": "远端公司", "stage": "新线索"}, headers=h3)
        self.assertEqual(status, 201, rec3)
        # Remote writes are visible through remote queries immediately.
        status, listed = self.json_request("GET", f"{rbase}/collections/leads", headers=h1)
        self.assertEqual(status, 200, listed)
        self.assertEqual(len(listed["records"]), 2)
        with turso.db_lock:
            self.assertEqual(turso_db.execute("SELECT COUNT(*) FROM users").fetchone()[0], 3)
            self.assertEqual(turso_db.execute("SELECT COUNT(*) FROM records").fetchone()[0], 2)
        local_db = Path(self.tmp.name) / "projects" / pid / "cloud.sqlite3"
        local_conn = sqlite3.connect(str(local_db))
        try:
            self.assertEqual(local_conn.execute("SELECT COUNT(*) FROM users").fetchone()[0], 2)
            self.assertEqual(local_conn.execute("SELECT COUNT(*) FROM records").fetchone()[0], 1)
        finally:
            local_conn.close()

        # Switch back to local: new writes only touch SQLite, remote rows remain.
        status, mode = self.json_request("POST", f"/api/projects/{pid}/deploy/turso/mode", {"mode": "local"})
        self.assertEqual(status, 200, mode)
        self.assertEqual(mode["turso"]["mode"], "local")
        status, reg4 = self.json_request("POST", f"{rbase}/auth/register", {"email": "local2@example.com", "password": "secret4", "name": "Local2"})
        self.assertEqual(status, 201, reg4)
        local_conn = sqlite3.connect(str(local_db))
        try:
            self.assertEqual(local_conn.execute("SELECT COUNT(*) FROM users").fetchone()[0], 3)
        finally:
            local_conn.close()
        with turso.db_lock:
            self.assertEqual(turso_db.execute("SELECT COUNT(*) FROM users").fetchone()[0], 3)

        status, st = self.json_request("GET", f"/api/projects/{pid}/deploy")
        self.assertEqual(status, 200, st)
        self.assertEqual(st["turso"]["mode"], "local")
        self.assertTrue(st["turso"]["configured"])
        self.assertNotIn(turso_token, json.dumps(st))

        # Without a Vercel token, deploy writes a real, manually deployable bundle.
        status, dry = self.json_request("POST", f"/api/projects/{pid}/deploy/vercel", {"dry_run": True})
        self.assertEqual(status, 200, dry)
        self.assertEqual(dry["mode"], "dry_run")
        self.assertGreaterEqual(dry["files"], 9)
        bundle = Path(dry["bundle_dir"])
        self.assertTrue((bundle / "index.html").is_file())
        index_html = (bundle / "index.html").read_text(encoding="utf-8")
        self.assertIn("__ATOMS_RUNTIME_BASE__", index_html)
        self.assertIn("/api/atoms?p=", index_html)
        self.assertIn("atoms-sdk.js", index_html)
        vercel_json = json.loads((bundle / "vercel.json").read_text(encoding="utf-8"))
        self.assertIn("api/atoms.py", vercel_json.get("functions", {}))
        config = json.loads((bundle / "atoms_config.json").read_text(encoding="utf-8"))
        self.assertEqual(config["project_id"], pid)
        self.assertEqual(config["database"], "turso")
        self.assertTrue(config["cloud"]["enabled"])
        for name in ("api/atoms.py", "_atoms/cloud.py", "_atoms/errors.py", "_atoms/turso_db.py", "atoms-sdk.js", "DEPLOY.md"):
            self.assertTrue((bundle / name).is_file(), name)
        self.assertIn("TURSO_DATABASE_URL", (bundle / "DEPLOY.md").read_text(encoding="utf-8"))
        for path in bundle.rglob("*"):
            if path.is_file():
                self.assertNotIn(turso_token.encode("utf-8"), path.read_bytes(), path.name)
        status, st = self.json_request("GET", f"/api/projects/{pid}/deploy")
        self.assertTrue(st["bundle"])

        # Generated Vercel function is importable and dispatches against Turso.
        saved_env = {key: os.environ.get(key) for key in ("TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN")}
        saved_modules = {key: sys.modules.pop(key) for key in list(sys.modules) if key == "_atoms" or key.startswith("_atoms.")}
        os.environ["TURSO_DATABASE_URL"] = tbase
        os.environ["TURSO_AUTH_TOKEN"] = turso_token
        try:
            spec = importlib.util.spec_from_file_location("atoms_deploy_entry", bundle / "api" / "atoms.py")
            entry = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(entry)

            code, health = entry.dispatch("GET", "/health", {}, {}, {})
            self.assertEqual(code, 200, health)
            self.assertEqual(health["runtime"], "vercel")
            self.assertEqual(health["database"], "turso")
            self.assertTrue(health["cloud"]["enabled"])
            code, reg = entry.dispatch("POST", "/auth/register", {}, {"email": "deploy@example.com", "password": "secret5", "name": "Deploy"}, {})
            self.assertEqual(code, 201, reg)
            auth_headers = {"authorization": f"Bearer {reg['token']}"}
            code, created = entry.dispatch("POST", "/collections/leads", {}, {"name": "部署客户", "company": "Vercel", "stage": "新线索"}, auth_headers)
            self.assertEqual(code, 201, created)
            code, listed = entry.dispatch("GET", "/collections/leads", {"limit": "1"}, {}, auth_headers)
            self.assertEqual(code, 200, listed)
            self.assertEqual(len(listed["records"]), 1)
            code, listed_all = entry.dispatch("GET", "/collections/leads", {}, {}, auth_headers)
            self.assertEqual(code, 200, listed_all)
            # The newly registered deployed user is a member: only their own record is visible.
            self.assertEqual(len(listed_all["records"]), 1)
            code, storage = entry.dispatch("POST", "/storage", {}, {"key": "x.txt", "data_base64": ""}, auth_headers)
            self.assertEqual(code, 501, storage)
            self.assertEqual(storage["error"]["code"], "storage_remote_unsupported")
            with turso.db_lock:
                self.assertEqual(turso_db.execute("SELECT COUNT(*) FROM records").fetchone()[0], 3)

            # Without Turso env vars the deployed function fails honestly instead of faking data.
            os.environ.pop("TURSO_DATABASE_URL", None)
            os.environ.pop("TURSO_AUTH_TOKEN", None)
            code, health_off = entry.dispatch("GET", "/health", {}, {}, {})
            self.assertEqual(code, 200, health_off)
            self.assertEqual(health_off["database"], "unconfigured")
            code, offline = entry.dispatch("POST", "/auth/register", {}, {"email": "offline@example.com", "password": "secret6", "name": "Offline"}, {})
            self.assertEqual(code, 503, offline)
            self.assertEqual(offline["error"]["code"], "turso_not_configured")
            os.environ["TURSO_DATABASE_URL"] = tbase
            os.environ["TURSO_AUTH_TOKEN"] = turso_token
        finally:
            for key, value in saved_env.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            for key in list(sys.modules):
                if key == "_atoms" or key.startswith("_atoms.") or key == "atoms_deploy_entry":
                    sys.modules.pop(key, None)
            sys.modules.update(saved_modules)
            if str(bundle) in sys.path:
                sys.path.remove(str(bundle))

        # Switching to a different database URL requires a new token and resets sync stats.
        status, other = self.json_request(
            "PUT",
            f"/api/projects/{pid}/deploy/turso",
            {"url": "libsql://other-db.turso.io", "token": "", "mode": "local", "test": False},
        )
        self.assertEqual(status, 400, other)
        self.assertEqual(other["error"]["code"], "turso_config_incomplete")
        status, other = self.json_request(
            "PUT",
            f"/api/projects/{pid}/deploy/turso",
            {"url": "libsql://other-db.turso.io", "token": "new-db-token", "mode": "local", "test": False},
        )
        self.assertEqual(status, 200, other)
        self.assertEqual(other["turso"]["url"], "https://other-db.turso.io")
        self.assertEqual(other["turso"]["last_sync"], "")
        self.assertEqual(other["turso"]["tables"], {})
        status, cleared = self.json_request("DELETE", f"/api/projects/{pid}/deploy/turso")
        self.assertEqual(status, 200, cleared)
        self.assertFalse(cleared["turso"]["configured"])
        self.assertFalse(cleared["turso"]["has_token"])
        self.assertEqual(cleared["turso"]["tables"], {})
        self.assertEqual(cleared["turso"]["last_sync"], "")

    def test_vercel_deploy_env_status_history_and_failure(self):
        vercel, vbase = self.start_mock(
            MockVercelHandler,
            token="vercel-secret-token",
            username="mock-user",
            projects={},
            envs={},
            deployments={},
            files={},
            requests=[],
            env_requests=[],
        )
        turso_token = "turso-secret-token"
        turso, tbase = self.start_mock(
            MockTursoHandler,
            token=turso_token,
            db=sqlite3.connect(":memory:", check_same_thread=False),
            db_lock=threading.Lock(),
            requests=[],
        )
        self.addCleanup(turso.db.close)

        status, data = self.json_request("POST", "/api/projects", {"template": "atlas-crm"})
        self.assertEqual(status, 201, data)
        pid = data["project"]["id"]
        status, pub = self.json_request("POST", f"/api/projects/{pid}/publish", {"slug": "app-vercel-deploy"})
        self.assertEqual(status, 200, pub)

        status, data = self.json_request(
            "PUT",
            f"/api/projects/{pid}/deploy/turso",
            {"url": tbase, "token": turso_token, "mode": "local", "test": True},
        )
        self.assertEqual(status, 200, data)
        status, data = self.json_request(
            "PUT",
            "/api/settings",
            {"vercel_token": "vercel-secret-token", "vercel_team": "team_demo", "vercel_api_base": vbase},
        )
        self.assertEqual(status, 200, data)

        status, res = self.json_request("POST", f"/api/projects/{pid}/deploy/vercel", {"project_name": "Demo App!"})
        self.assertEqual(status, 200, res)
        self.assertEqual(res["mode"], "live")
        self.assertEqual(res["project"]["name"], "demo-app")
        self.assertTrue(res["project"]["created"])
        self.assertEqual(res["deployment"]["id"], "dpl_1")
        self.assertEqual(res["deployment"]["ready_state"], "QUEUED")
        self.assertEqual(res["url"], "https://mock-dpl_1.vercel.test")
        self.assertEqual(res["warnings"], [])
        self.assertGreaterEqual(res["files"], 9)

        project_id = next(iter(vercel.projects))
        self.assertEqual(vercel.envs[project_id].get("TURSO_DATABASE_URL"), tbase)
        self.assertEqual(vercel.envs[project_id].get("TURSO_AUTH_TOKEN"), turso_token)
        self.assertEqual(len(vercel.env_requests), 2)
        for env_body in vercel.env_requests:
            self.assertEqual(env_body.get("type"), "encrypted")
            self.assertEqual(env_body.get("target"), ["production", "preview", "development"])
        create_req = next(item for item in vercel.requests if item["method"] == "POST" and item["path"] == "/v11/projects")
        self.assertEqual(create_req["query"].get("teamId"), "team_demo")
        deploy_req = next(item for item in vercel.requests if item["method"] == "POST" and item["path"] == "/v13/deployments")
        self.assertEqual(deploy_req["query"].get("teamId"), "team_demo")
        self.assertEqual(deploy_req["query"].get("forceNew"), "1")
        self.assertEqual(deploy_req["body"]["name"], "demo-app")
        self.assertEqual(deploy_req["body"]["target"], "production")
        self.assertEqual(deploy_req["body"]["projectSettings"], {"framework": None})
        uploaded = vercel.files["dpl_1"]
        self.assertIn("index.html", uploaded)
        self.assertIn("api/atoms.py", uploaded)
        self.assertIn("vercel.json", uploaded)
        self.assertIn("_atoms/cloud.py", uploaded)
        self.assertIn("_atoms/turso_db.py", uploaded)
        self.assertIn("atoms-sdk.js", uploaded)
        self.assertIn("DEPLOY.md", uploaded)
        self.assertIn("__ATOMS_RUNTIME_BASE__", uploaded["index.html"].decode("utf-8"))
        for name, content in uploaded.items():
            self.assertNotIn("vercel-secret-token".encode("utf-8"), content, name)
            self.assertNotIn(turso_token.encode("utf-8"), content, name)

        # Deploying again reuses the existing project and appends history.
        status, res2 = self.json_request("POST", f"/api/projects/{pid}/deploy/vercel", {"project_name": "Demo App!"})
        self.assertEqual(status, 200, res2)
        self.assertEqual(res2["deployment"]["id"], "dpl_2")
        self.assertFalse(res2["project"]["created"])
        self.assertEqual(res2["project"]["id"], project_id)
        self.assertEqual(len(res2["state"]["history"]), 2)
        self.assertEqual(len(vercel.projects), 1)

        # Refresh build status from Vercel (QUEUED -> READY) and persist it.
        status, refreshed = self.json_request("GET", f"/api/projects/{pid}/deploy/vercel/status")
        self.assertEqual(status, 200, refreshed)
        self.assertEqual(refreshed["vercel"]["ready_state"], "READY")
        self.assertEqual(refreshed["vercel"]["url"], "https://mock-dpl_2.vercel.test")
        self.assertEqual(len(refreshed["vercel"]["history"]), 2)
        self.assertEqual(refreshed["vercel"]["deployment_id"], "dpl_2")

        status, st = self.json_request("GET", f"/api/projects/{pid}/deploy")
        self.assertEqual(status, 200, st)
        self.assertTrue(st["vercel"]["connected"])
        self.assertEqual(st["vercel"]["project"], "demo-app")
        self.assertEqual(st["vercel"]["ready_state"], "READY")
        self.assertEqual(st["vercel"]["history"][0]["id"], "dpl_1")
        self.assertNotIn("vercel-secret-token", json.dumps(st))
        self.assertTrue(st["bundle"])

        # Bad credentials surface a real error and never fake success.
        status, bad = self.json_request("POST", f"/api/integrations/vercel/test", {"token": "bad-token"})
        self.assertEqual(status, 400, bad)
        self.assertIn("Vercel 鉴权失败", bad["error"]["message"])

        # A publish snapshot is required for a meaningful deploy bundle.
        status, empty = self.json_request("POST", "/api/projects", {"title": "空项目"})
        status, failed = self.json_request("POST", f"/api/projects/{empty['project']['id']}/deploy/vercel", {"dry_run": True})
        self.assertEqual(status, 400, failed)
        self.assertIn("index.html", failed["error"]["message"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
