"""Atlas CRM on Render — static site + Atoms Cloud runtime backed by Turso.

Zero third-party dependencies. This server is meant for Render's free Python
Web Service plan:

* serves the published static files (index.html / app.js / styles.css / SDK)
* exposes the Atoms Cloud runtime at ``/api/atoms?p=<runtime path>``
* stores all persistent data in Turso via ``TURSO_DATABASE_URL`` and
  ``TURSO_AUTH_TOKEN`` (Render's filesystem is ephemeral on the free plan)
* ``GET /healthz`` is a lightweight Render health check (does not touch Turso)
"""

from __future__ import annotations

import json
import os
import posixpath
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api.atoms import CONFIG, dispatch  # noqa: E402

MAX_BODY_BYTES = 2_000_000

STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".map": "application/json; charset=utf-8",
}
BLOCKED_FILES = {
    "atoms_config.json",
    "requirements.txt",
    "server.py",
    "README.md",
    "render.yaml",
    "DEPLOY.md",
}
BLOCKED_DIRS = {"api", "_atoms", ".git", ".secrets", "data", "__pycache__", "tests"}


def database_state() -> str:
    return "turso" if (os.environ.get("TURSO_DATABASE_URL") or "").strip() else "unconfigured"


def resolve_static(raw_path: str) -> tuple[Path, str] | None:
    """Map a URL path to a safe static file inside ROOT, or return None."""
    try:
        decoded = unquote(raw_path or "/")
    except Exception:  # noqa: BLE001
        return None
    if "\x00" in decoded or "\\" in decoded:
        return None
    rel = decoded.lstrip("/")
    if not rel or decoded.endswith("/"):
        rel = posixpath.join(rel, "index.html")
    rel = posixpath.normpath(rel)
    if rel in (".", "") or rel.startswith("..") or rel.startswith("/"):
        return None
    parts = rel.split("/")
    if any(part in BLOCKED_DIRS or part.startswith(".") for part in parts):
        return None
    if parts[-1] in BLOCKED_FILES:
        return None

    candidate = (ROOT / rel).resolve()
    try:
        candidate.relative_to(ROOT)
    except ValueError:
        return None
    if not candidate.is_file() and candidate.suffix == "":
        # /index -> index.html (Vercel's cleanUrls convenience)
        alt = candidate.with_suffix(".html")
        try:
            alt.relative_to(ROOT)
        except ValueError:
            return None
        if alt.is_file():
            candidate = alt
    if not candidate.is_file():
        return None
    content_type = STATIC_TYPES.get(candidate.suffix.lower())
    if not content_type:
        return None
    return candidate, content_type


class AtlasHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "AtlasCRM"
    sys_version = ""

    def log_message(self, fmt, *args):  # noqa: A003
        print("[atlas-crm] " + (fmt % args), flush=True)

    # ------------------------------------------------------------- helpers
    def _read_body(self) -> bytes | None:
        """Read the request body so keep-alive connections stay in sync.

        Returns None when the body exceeds the limit (connection is closed).
        """
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            length = 0
        if length <= 0:
            return b""
        if length > MAX_BODY_BYTES:
            self.close_connection = True
            return None
        return self.rfile.read(length)

    def _send(self, status: int, data: bytes, content_type: str, *, cache: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        if self.close_connection:
            self.send_header("Connection", "close")
        if extra:
            for key, value in extra.items():
                self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD" and data:
            self.wfile.write(data)

    def _send_json(self, status: int, payload: dict, *, extra: dict | None = None) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, data, "application/json; charset=utf-8", cache="no-store", extra=extra)

    # ------------------------------------------------------------ dispatch
    def _handle(self, method: str) -> None:
        try:
            raw = self._read_body()
            if raw is None:
                self._send_json(
                    413,
                    {"error": {"message": "请求体过大（上限 2 MB）", "code": "payload_too_large"}},
                )
                return

            parsed = urlsplit(self.path)
            raw_path = parsed.path or "/"

            if raw_path == "/healthz" and method in ("GET", "HEAD"):
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "service": "atlas-crm",
                        "runtime": "render",
                        "database": database_state(),
                    },
                )
                return

            if raw_path == "/api/atoms" or raw_path.startswith("/api/atoms/"):
                self._handle_runtime(method, parsed, raw_path, parsed.query, raw)
                return

            if method not in ("GET", "HEAD"):
                self._send_json(
                    405,
                    {"error": {"message": "不支持的请求方法", "code": "method_not_allowed"}},
                    extra={"Allow": "GET, HEAD"},
                )
                return

            found = resolve_static(raw_path)
            if not found:
                self._send_json(404, {"error": {"message": "页面不存在", "code": "not_found"}})
                return
            file_path, content_type = found
            self._send(
                200,
                file_path.read_bytes(),
                content_type,
                cache="public, max-age=0, must-revalidate",
            )
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            try:
                self._send_json(500, {"error": {"message": "服务器内部错误", "code": "internal"}})
            except Exception:  # noqa: BLE001
                self.close_connection = True

    def _handle_runtime(self, method: str, parsed, raw_path: str, raw_query: str, raw_body: bytes) -> None:
        query = {key: values[-1] for key, values in parse_qs(raw_query, keep_blank_values=True).items() if values}
        runtime_path = query.pop("p", None)
        if runtime_path is None:
            rest = raw_path[len("/api/atoms") :].strip("/")
            runtime_path = "/" + rest if rest else "/health"
        runtime_path = "/" + str(runtime_path).lstrip("/")

        body: object = {}
        if raw_body:
            try:
                body = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(400, {"error": {"message": "请求体不是有效的 JSON", "code": "invalid_json"}})
                return

        headers = {key.lower(): value for key, value in self.headers.items()}
        status, payload = dispatch(method, runtime_path, query, body if isinstance(body, dict) else {}, headers)
        self._send_json(status, payload)

    def do_GET(self):  # noqa: N802
        self._handle("GET")

    def do_HEAD(self):  # noqa: N802
        self._handle("HEAD")

    def do_POST(self):  # noqa: N802
        self._handle("POST")

    def do_PUT(self):  # noqa: N802
        self._handle("PUT")

    def do_PATCH(self):  # noqa: N802
        self._handle("PATCH")

    def do_DELETE(self):  # noqa: N802
        self._handle("DELETE")

    def do_OPTIONS(self):  # noqa: N802
        self._handle("OPTIONS")


class AtlasHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address) -> None:  # noqa: ARG002
        # Browsers close idle keep-alive sockets all the time; don't dump noise.
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
            return
        traceback.print_exc()


def main() -> None:
    host = os.environ.get("HOST") or "0.0.0.0"
    try:
        port = int(os.environ.get("PORT") or "10000")
    except ValueError:
        port = 10000
    server = AtlasHTTPServer((host, port), AtlasHandler)
    print(
        f"[atlas-crm] listening on http://{host}:{port} "
        f"(project={CONFIG.get('project_id')}, database={database_state()})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
