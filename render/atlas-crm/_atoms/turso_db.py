"""Minimal Turso / libSQL client over the HTTP pipeline API.

The demo intentionally keeps zero third-party dependencies. Turso exposes SQL
over HTTP (``POST <db-url>/v2/pipeline``), so the same code works from the local
Python server and from a Vercel Python function.

``TursoConnection`` implements the tiny slice of the ``sqlite3`` DB-API that
``app/cloud.py`` uses (``execute`` / ``executescript`` / ``commit`` / ``close``),
which lets the local cloud runtime switch its storage from SQLite to Turso.
"""

from __future__ import annotations

import base64
import hashlib
import json
import sqlite3
import threading
import urllib.error
import urllib.request
from typing import Any, Iterable, Sequence

from .errors import AppError

DEFAULT_TIMEOUT = 25
_SCHEMA_CACHE: set[str] = set()
_SCHEMA_LOCK = threading.Lock()


def normalize_url(raw: str) -> str:
    url = str(raw or "").strip()
    if not url:
        raise AppError("请先填写 Turso 数据库 URL，例如 libsql://my-app-org.turso.io", code="turso_url_required")
    if url.startswith("libsql://"):
        url = "https://" + url[len("libsql://") :]
    elif url.startswith("turso://"):
        url = "https://" + url[len("turso://") :]
    if not url.startswith(("http://", "https://")):
        raise AppError("Turso URL 需要以 libsql:// 或 https:// 开头", code="turso_url_invalid")
    return url.rstrip("/")


def _encode_arg(value: Any) -> dict:
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "integer", "value": "1" if value else "0"}
    if isinstance(value, int):
        return {"type": "integer", "value": str(value)}
    if isinstance(value, float):
        return {"type": "float", "value": repr(value)}
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"type": "blob", "base64": base64.b64encode(bytes(value)).decode("ascii")}
    return {"type": "text", "value": str(value)}


def _decode_value(raw: Any) -> Any:
    if not isinstance(raw, dict):
        return raw
    kind = raw.get("type")
    if kind == "null":
        return None
    if kind == "integer":
        try:
            return int(raw.get("value"))
        except (TypeError, ValueError):
            return raw.get("value")
    if kind == "float":
        try:
            return float(raw.get("value"))
        except (TypeError, ValueError):
            return raw.get("value")
    if kind == "blob":
        try:
            return base64.b64decode(raw.get("base64") or "")
        except Exception:  # noqa: BLE001
            return b""
    return raw.get("value")


def split_statements(script: str) -> list[str]:
    """Split a simple SQL script (no procedural bodies) into statements."""
    statements = []
    for chunk in str(script or "").split(";"):
        statement = chunk.strip()
        if statement:
            statements.append(statement)
    return statements


class TursoResult:
    def __init__(self, rows: list[dict], columns: list[str], affected: int = 0, lastrowid=None):
        self.rows = rows
        self.columns = columns
        self.affected = affected
        self.lastrowid = lastrowid


class TursoClient:
    def __init__(self, url: str, token: str, *, timeout: int = DEFAULT_TIMEOUT):
        self.url = normalize_url(url)
        self.token = str(token or "").strip()
        self.timeout = timeout

    # --------------------------------------------------------------- plumbing
    def _post(self, payload: dict) -> dict:
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        request = urllib.request.Request(
            f"{self.url}/v2/pipeline",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                body = json.loads(exc.read().decode("utf-8", "replace") or "{}")
                detail = body.get("message") or body.get("error") or ""
                if isinstance(detail, dict):
                    detail = detail.get("message") or ""
            except Exception:  # noqa: BLE001
                pass
            hint = "请检查 Turso URL 与数据库 Token" if exc.code in (401, 403) else "Turso 请求失败"
            raise AppError(f"{hint}（HTTP {exc.code}）{('：' + str(detail)) if detail else ''}", code="turso_error", status=502)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise AppError(f"无法连接 Turso：{getattr(exc, 'reason', exc)}", code="turso_unreachable", status=502)
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            raise AppError("Turso 返回了无法解析的响应", code="turso_error", status=502)

    def pipeline(self, statements: Sequence[tuple[str, Sequence[Any]]]) -> list[TursoResult]:
        """Run several statements in one HTTP round trip."""
        requests = [
            {"type": "execute", "stmt": {"sql": sql, "args": [_encode_arg(v) for v in args], "want_rows": True}}
            for sql, args in statements
        ]
        requests.append({"type": "close"})
        data = self._post({"requests": requests})
        results = data.get("results")
        if not isinstance(results, list):
            raise AppError("Turso 返回格式不正确", code="turso_error", status=502)
        parsed: list[TursoResult] = []
        for item in results:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "error":
                self._raise_statement_error(item.get("error"))
            response = item.get("response") or {}
            if not isinstance(response, dict):
                continue
            if response.get("type") == "error":
                self._raise_statement_error(response.get("error"))
            if response.get("type") != "execute":
                continue
            result = response.get("result") or {}
            columns = [str(col.get("name")) for col in (result.get("cols") or []) if isinstance(col, dict)]
            rows = [
                {columns[i] if i < len(columns) else str(i): _decode_value(value) for i, value in enumerate(row)}
                for row in (result.get("rows") or [])
                if isinstance(row, list)
            ]
            parsed.append(
                TursoResult(
                    rows=rows,
                    columns=columns,
                    affected=int(result.get("affected_row_count") or 0),
                    lastrowid=result.get("last_insert_rowid"),
                )
            )
        return parsed

    @staticmethod
    def _raise_statement_error(error: Any) -> None:
        if not isinstance(error, dict):
            error = {"message": str(error or "Turso 执行失败")}
        message = str(error.get("message") or "Turso 执行失败")
        if "unique constraint failed" in message.lower() or "constraint failed" in message.lower():
            raise sqlite3.IntegrityError(message)
        raise AppError(f"Turso 执行失败：{message}", code="turso_error", status=502)

    # ------------------------------------------------------------------ query
    def execute(self, sql: str, args: Sequence[Any] = ()) -> TursoResult:
        results = self.pipeline([(sql, args)])
        if not results:
            return TursoResult(rows=[], columns=[])
        return results[0]

    def executescript(self, script: str) -> None:
        statements = [(statement, ()) for statement in split_statements(script)]
        for start in range(0, len(statements), 25):
            self.pipeline(statements[start : start + 25])

    def ensure_schema(self, script: str, *, force: bool = False) -> None:
        key = f"{self.url}|{hashlib.sha256(self.token.encode('utf-8')).hexdigest()[:16]}"
        if not force:
            with _SCHEMA_LOCK:
                if key in _SCHEMA_CACHE:
                    return
        self.executescript(script)
        with _SCHEMA_LOCK:
            _SCHEMA_CACHE.add(key)

    def ping(self) -> dict:
        result = self.execute("SELECT 1 AS ok")
        return {"ok": bool(result.rows and result.rows[0].get("ok") == 1), "url": self.url}

    def table_counts(self, tables: Iterable[str]) -> dict[str, int]:
        names = list(tables)
        statements = [(f"SELECT COUNT(*) AS n FROM {table}", ()) for table in names]
        results = self.pipeline(statements)
        counts: dict[str, int] = {}
        for table, result in zip(names, results):
            counts[table] = int(result.rows[0]["n"]) if result.rows else 0
        return counts


class TursoCursor:
    def __init__(self, rows: list[dict], *, lastrowid=None, affected: int = 0):
        self._rows = rows
        self._index = 0
        self.lastrowid = lastrowid
        self.rowcount = affected

    def fetchone(self):
        if self._index >= len(self._rows):
            return None
        row = self._rows[self._index]
        self._index += 1
        return row

    def fetchall(self):
        rows = self._rows[self._index :]
        self._index = len(self._rows)
        return rows

    def __iter__(self):
        return iter(self._rows)


class TursoConnection:
    """sqlite3-compatible facade used by ``CloudRuntime`` in Turso mode."""

    def __init__(self, url: str, token: str, *, timeout: int = DEFAULT_TIMEOUT):
        self.client = TursoClient(url, token, timeout=timeout)
        self.closed = False

    def execute(self, sql: str, params: Sequence[Any] = ()) -> TursoCursor:
        result = self.client.execute(sql, params)
        return TursoCursor(result.rows, lastrowid=result.lastrowid, affected=result.affected)

    def executescript(self, script: str) -> None:
        self.client.ensure_schema(script)

    def commit(self) -> None:
        # Each HTTP statement is committed by Turso; there is no local txn to flush.
        return None

    def rollback(self) -> None:
        # A failed pipeline request is rolled back server-side; multi-statement
        # Python transactions are not available over SQL-over-HTTP.
        return None

    def close(self) -> None:
        self.closed = True
