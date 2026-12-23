"""Local "Atoms Cloud" runtime: SQLite-backed auth + collections + events.

Each project gets its own SQLite file inside its project directory. The
runtime is intentionally small and declarative: the architect/planner defines
a schema (collections, fields, permissions) and the generated frontend talks to
it through ``/runtime/<project>/api`` and the injected ``window.Atoms`` SDK.
"""

from __future__ import annotations

import base64
import copy
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .errors import AppError
from .turso_db import TursoConnection

FIELD_TYPES = {"text", "email", "number", "boolean", "date"}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SESSION_DAYS = 30
MAX_OBJECT_BYTES = 2_000_000
MAX_TOTAL_OBJECT_BYTES = 30_000_000
STORAGE_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$")
API_KEY_PREFIX = "atoms_sk_"

SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  owner_id TEXT,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_records_collection ON records(collection, owner_id);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  props TEXT NOT NULL,
  user_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS objects (
  id TEXT PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  owner_id TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT UNIQUE NOT NULL,
  label TEXT,
  scopes TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  owner_id TEXT,
  status TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  items TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _ident(value: str, fallback: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_]+", "_", str(value or "").strip()).strip("_").lower()
    if not cleaned:
        cleaned = fallback
    if cleaned[0].isdigit():
        cleaned = f"f_{cleaned}"
    return cleaned[:40]


def normalize_field(raw, index: int) -> dict:
    if isinstance(raw, str):
        raw = {"name": raw}
    if not isinstance(raw, dict):
        raw = {"name": f"field{index}"}
    name = _ident(raw.get("name") or f"field{index}", f"field{index}")
    label = str(raw.get("label") or raw.get("name") or name).strip()[:40] or name
    ftype = raw.get("type") if raw.get("type") in FIELD_TYPES else "text"
    field = {
        "name": name,
        "label": label,
        "type": ftype,
        "required": bool(raw.get("required", False)),
    }
    options = raw.get("options")
    if isinstance(options, list) and options:
        opts = [str(item).strip()[:40] for item in options if str(item).strip()][:12]
        if opts:
            field["options"] = opts
    return field


def normalize_cloud_schema(raw, app_name: str = "App") -> dict | None:
    """Validate an LLM/demo cloud schema and fill in safe defaults."""
    if raw is True:
        raw = {"auth": True, "collections": [{"name": "items", "label": "记录", "fields": [{"name": "title", "label": "标题", "type": "text", "required": True}]}]}
    if not isinstance(raw, dict):
        return None
    if raw.get("enabled") is False:
        return None
    collections_raw = raw.get("collections") or raw.get("models") or raw.get("tables") or []
    if not isinstance(collections_raw, list):
        collections_raw = []
    auth = bool(raw.get("auth", raw.get("authentication", True)))
    collections: list[dict] = []
    for raw_col in collections_raw[:8]:
        if isinstance(raw_col, str):
            raw_col = {"name": raw_col}
        if not isinstance(raw_col, dict):
            continue
        name = _ident(raw_col.get("name") or raw_col.get("label") or "items", f"collection{len(collections) + 1}")
        if any(item["name"] == name for item in collections):
            continue
        label = str(raw_col.get("label") or raw_col.get("name") or name).strip()[:40] or name
        fields = [
            normalize_field(field, idx)
            for idx, field in enumerate((raw_col.get("fields") or [])[:20])
            if isinstance(field, (str, dict))
        ]
        if not fields:
            fields = [{"name": "title", "label": "标题", "type": "text", "required": True}]
        owner_field = raw_col.get("owner_field")
        if isinstance(owner_field, bool):
            owner_field = "owner_id" if owner_field else None
        elif isinstance(owner_field, str) and owner_field.strip():
            owner_field = _ident(owner_field, "owner_id")
        else:
            owner_field = None
        auth_required = bool(raw_col.get("auth_required", True))
        if owner_field:
            auth_required = True
        public_read = bool(raw_col.get("public_read", False)) and not owner_field
        public_write = bool(raw_col.get("public_write", False)) and not auth_required and not owner_field
        collections.append(
            {
                "name": name,
                "label": label,
                "auth_required": auth_required,
                "public_read": public_read,
                "public_write": public_write,
                "owner_field": owner_field,
                "fields": fields,
            }
        )
    if any(c["auth_required"] for c in collections):
        auth = True
    if not collections and not auth:
        return None
    return {
        "enabled": True,
        "app_name": str(app_name or raw.get("app_name") or "App").strip()[:60] or "App",
        "auth": auth,
        "collections": collections,
        "runtime": "atoms-cloud-local",
    }


CRM_SCHEMA_RAW = {
    "auth": True,
    "collections": [
        {
            "name": "leads",
            "label": "客户线索",
            "auth_required": True,
            "owner_field": "owner_id",
            "fields": [
                {"name": "name", "label": "联系人", "type": "text", "required": True},
                {"name": "company", "label": "公司", "type": "text", "required": True},
                {"name": "email", "label": "邮箱", "type": "email"},
                {"name": "phone", "label": "电话", "type": "text"},
                {"name": "stage", "label": "阶段", "type": "text", "required": True, "options": ["新线索", "已联系", "方案报价", "已成交", "已流失"]},
                {"name": "value", "label": "预计金额", "type": "number"},
                {"name": "next_action", "label": "下一步行动", "type": "text"},
                {"name": "notes", "label": "备注", "type": "text"},
            ],
        }
    ],
}


def crm_schema(app_name: str = "Atlas CRM") -> dict:
    return normalize_cloud_schema(copy.deepcopy(CRM_SCHEMA_RAW), app_name)  # type: ignore[return-value]


def generic_schema(app_name: str = "App", label: str = "业务记录") -> dict:
    raw = {
        "auth": True,
        "collections": [
            {
                "name": "items",
                "label": label,
                "auth_required": True,
                "owner_field": "owner_id",
                "fields": [
                    {"name": "title", "label": "标题", "type": "text", "required": True},
                    {"name": "status", "label": "状态", "type": "text"},
                    {"name": "amount", "label": "金额 / 数量", "type": "number"},
                    {"name": "notes", "label": "备注", "type": "text"},
                ],
            }
        ],
    }
    return normalize_cloud_schema(raw, app_name)  # type: ignore[return-value]


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _hash_password(password: str, salt_hex: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120_000).hex()


def _public_user(row) -> dict:
    return {
        "id": row["id"],
        "email": row["email"],
        "name": row["name"],
        "role": row["role"],
        "created_at": row["created_at"],
    }


class CloudRuntime:
    def __init__(self, store):
        self.store = store
        self._lock = threading.RLock()

    # ------------------------------------------------------------- plumbing
    @contextmanager
    def _connection(self, pid: str):
        # Turso mode: the same runtime speaks libSQL over HTTP instead of SQLite.
        turso = None
        loader = getattr(self.store, "turso_config", None)
        if callable(loader):
            try:
                turso = loader(pid)
            except AppError:
                turso = None
        if isinstance(turso, dict) and turso.get("mode") == "turso" and turso.get("url") and turso.get("token"):
            conn = TursoConnection(turso["url"], turso["token"])
            try:
                conn.executescript(SQLITE_SCHEMA)
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()
            return

        path = self.store.project_dir(pid) / "cloud.sqlite3"
        conn = sqlite3.connect(str(path), timeout=15)
        conn.row_factory = sqlite3.Row
        try:
            conn.executescript(SQLITE_SCHEMA)
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def schema(self, pid: str) -> dict:
        meta = self.store.get_meta(pid)
        schema = meta.get("cloud")
        if not isinstance(schema, dict) or not schema.get("enabled"):
            raise AppError("这个项目还没有启用 Atoms Cloud 后端", code="cloud_disabled", status=400)
        return schema

    @staticmethod
    def _collection(schema: dict, name: str) -> dict:
        for col in schema.get("collections", []):
            if col["name"] == name:
                return col
        raise AppError(f"数据集合不存在：{name}", code="collection_not_found", status=404)

    def public_schema(self, pid: str) -> dict:
        schema = self.store.get_meta(pid).get("cloud")
        if not isinstance(schema, dict):
            return {"enabled": False, "auth": False, "collections": []}
        return {
            "enabled": True,
            "app_name": schema.get("app_name"),
            "auth": bool(schema.get("auth")),
            "collections": [
                {"name": c["name"], "label": c.get("label", c["name"]), "auth_required": c.get("auth_required", True), "fields": [f["name"] for f in c.get("fields", [])]}
                for c in schema.get("collections", [])
            ],
        }

    # ------------------------------------------------------------------ auth
    def _issue_session(self, conn, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        now = datetime.now(timezone.utc)
        conn.execute(
            "INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)",
            (_hash_token(token), user_id, now.isoformat(timespec="seconds"), (now + timedelta(days=SESSION_DAYS)).isoformat(timespec="seconds")),
        )
        return token

    def register(self, pid: str, payload: dict) -> dict:
        schema = self.schema(pid)
        if not schema.get("auth"):
            raise AppError("这个项目未开启身份验证", code="auth_disabled", status=400)
        if not isinstance(payload, dict):
            raise AppError("请求格式不正确")
        email = str(payload.get("email") or "").strip().lower()
        password = str(payload.get("password") or "")
        name = str(payload.get("name") or "").strip()[:40] or email.split("@")[0]
        if not EMAIL_RE.match(email):
            raise AppError("请输入有效的邮箱地址", code="invalid_email")
        if len(password) < 6:
            raise AppError("密码至少需要 6 位", code="weak_password")
        if len(password) > 128:
            raise AppError("密码过长", code="weak_password")
        with self._lock, self._connection(pid) as conn:
            if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                raise AppError("这个邮箱已经注册过了，请直接登录", code="email_exists", status=409)
            count = conn.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]
            role = "owner" if count == 0 else "member"
            user_id = "usr_" + uuid.uuid4().hex[:10]
            salt = secrets.token_hex(16)
            conn.execute(
                "INSERT INTO users(id, email, name, password_hash, salt, role, created_at) VALUES (?,?,?,?,?,?,?)",
                (user_id, email, name, _hash_password(password, salt), salt, role, _now()),
            )
            token = self._issue_session(conn, user_id)
            user = _public_user(conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())
        return {"token": token, "user": user}

    def login(self, pid: str, payload: dict) -> dict:
        schema = self.schema(pid)
        if not schema.get("auth"):
            raise AppError("这个项目未开启身份验证", code="auth_disabled", status=400)
        if not isinstance(payload, dict):
            raise AppError("请求格式不正确")
        email = str(payload.get("email") or "").strip().lower()
        password = str(payload.get("password") or "")
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
            if not row or not hmac.compare_digest(row["password_hash"], _hash_password(password, row["salt"])):
                raise AppError("邮箱或密码不正确", code="invalid_credentials", status=401)
            token = self._issue_session(conn, row["id"])
            user = _public_user(row)
        return {"token": token, "user": user}

    def authenticate(self, pid: str, token: str | None) -> dict | None:
        """Resolve a bearer token to a user (session token or project API key).

        Session tokens return the plain user object. API keys return the same
        user with ``auth_type == "api_key"`` and their granted ``scopes``, so
        routes can enforce read/write scopes for third-party/service access.
        """
        if not token:
            return None
        try:
            schema = self.store.get_meta(pid).get("cloud")
        except AppError:
            return None
        if not isinstance(schema, dict) or not schema.get("enabled"):
            return None
        token_hash = _hash_token(token.strip())
        with self._lock, self._connection(pid) as conn:
            row = conn.execute(
                "SELECT u.*, s.expires_at AS session_expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
                (token_hash,),
            ).fetchone()
            if row:
                if row["session_expires_at"] < _now():
                    conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
                    return None
                return _public_user(row)
            api_row = conn.execute("SELECT * FROM api_keys WHERE key_hash = ?", (token_hash,)).fetchone()
            if not api_row:
                return None
            conn.execute("UPDATE api_keys SET last_used_at = ? WHERE id = ?", (_now(), api_row["id"]))
            user_row = conn.execute("SELECT * FROM users WHERE id = ?", (api_row["owner_id"],)).fetchone()
            if not user_row:
                return None
            user = _public_user(user_row)
            user["auth_type"] = "api_key"
            user["api_key_id"] = api_row["id"]
            try:
                user["api_scopes"] = json.loads(api_row["scopes"]) or []
            except (TypeError, ValueError):
                user["api_scopes"] = []
            return user

    def logout(self, pid: str, token: str | None) -> dict:
        self.schema(pid)
        if token:
            with self._lock, self._connection(pid) as conn:
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(token.strip()),))
        return {"ok": True}

    # ------------------------------------------------------------ collections
    @staticmethod
    def _require_user(user: dict | None, message: str = "请先登录") -> dict:
        if not user:
            raise AppError(message, code="unauthorized", status=401)
        return user

    @staticmethod
    def _is_admin(user: dict | None) -> bool:
        return bool(user and user.get("role") == "owner")

    def _coerce_value(self, field: dict, value):
        ftype = field["type"]
        name = field["name"]
        if ftype == "number":
            if isinstance(value, bool) or value is None:
                if field.get("required"):
                    raise AppError(f"字段「{field['label']}」需要填写数字")
                return 0 if value is None else value
            try:
                number = float(value)
            except (TypeError, ValueError):
                raise AppError(f"字段「{field['label']}」需要数字")
            if number != number or number in (float("inf"), float("-inf")):
                raise AppError(f"字段「{field['label']}」需要有效数字")
            if number.is_integer():
                return int(number)
            return round(number, 2)
        if ftype == "boolean":
            if isinstance(value, bool):
                return value
            if isinstance(value, str) and value.lower() in ("true", "false"):
                return value.lower() == "true"
            if value in (0, 1):
                return bool(value)
            raise AppError(f"字段「{field['label']}」需要布尔值")
        text = "" if value is None else str(value).strip()
        limit = 200 if ftype in ("email", "date") else 4000
        if len(text) > limit:
            raise AppError(f"字段「{field['label']}」内容过长（最多 {limit} 字）")
        if ftype == "email" and text and not EMAIL_RE.match(text):
            raise AppError(f"字段「{field['label']}」不是有效的邮箱地址")
        if field.get("options") and text and text not in field["options"]:
            raise AppError(f"字段「{field['label']}」只能取：{'、'.join(field['options'])}")
        return text

    def _validate_data(self, col: dict, payload: dict, *, partial: bool = False) -> dict:
        if not isinstance(payload, dict):
            raise AppError("请求体必须是 JSON 对象")
        fields = {f["name"]: f for f in col.get("fields", [])}
        ignore = {"id", "owner_id", "_owner", "created_at", "updated_at"}
        if col.get("owner_field"):
            ignore.add(col["owner_field"])
        clean: dict = {}
        for key, value in payload.items():
            if key in ignore:
                continue
            if key not in fields:
                raise AppError(f"未知字段：{key}（集合 {col['name']} 支持：{'、'.join(fields)}）")
            field = fields[key]
            if value is None or (isinstance(value, str) and value.strip() == ""):
                if field.get("required"):
                    raise AppError(f"字段「{field['label']}」为必填项")
                clean[key] = 0 if field["type"] == "number" else (False if field["type"] == "boolean" else "")
            else:
                clean[key] = self._coerce_value(field, value)
        if not partial:
            for field in fields.values():
                if field.get("required") and (field["name"] not in clean or clean[field["name"]] in ("", None)):
                    raise AppError(f"字段「{field['label']}」为必填项")
        return clean

    @staticmethod
    def _row_to_record(row) -> dict:
        try:
            data = json.loads(row["data"])
        except (TypeError, ValueError):
            data = {}
        record = {"id": row["id"], "owner_id": row["owner_id"]}
        record.update(data)
        record["created_at"] = row["created_at"]
        record["updated_at"] = row["updated_at"]
        return record

    def list_records(self, pid: str, name: str, user: dict | None, params: dict | None = None) -> dict:
        schema = self.schema(pid)
        col = self._collection(schema, name)
        if (col.get("auth_required") or not col.get("public_read") or col.get("owner_field")) and not user:
            raise AppError("请先登录后再查看数据", code="unauthorized", status=401)
        params = params or {}
        with self._lock, self._connection(pid) as conn:
            sql = "SELECT * FROM records WHERE collection = ?"
            args: list = [name]
            if col.get("owner_field") and not self._is_admin(user):
                sql += " AND owner_id = ?"
                args.append(user["id"])
            rows = conn.execute(sql + " ORDER BY created_at DESC, rowid DESC", args).fetchall()
        records = [self._row_to_record(row) for row in rows]
        known = {f["name"] for f in col.get("fields", [])}
        for key, value in params.items():
            if key.startswith("filter."):
                field = key[len("filter.") :]
                if field in known:
                    records = [r for r in records if str(r.get(field, "")) == str(value)]
        try:
            limit = int(params.get("limit", 500))
        except (TypeError, ValueError):
            limit = 500
        limit = max(1, min(500, limit))
        return {"records": records[:limit], "total": len(records), "collection": name}

    def create_record(self, pid: str, name: str, user: dict | None, payload: dict) -> dict:
        schema = self.schema(pid)
        col = self._collection(schema, name)
        if col.get("auth_required") or col.get("owner_field") or not (col.get("public_write") and not col.get("auth_required")):
            self._require_user(user, "请先登录后再写入数据")
        data = self._validate_data(col, payload, partial=False)
        record_id = "rec_" + uuid.uuid4().hex[:12]
        now = _now()
        with self._lock, self._connection(pid) as conn:
            conn.execute(
                "INSERT INTO records(id, collection, owner_id, data, created_at, updated_at) VALUES (?,?,?,?,?,?)",
                (record_id, name, user["id"] if user else None, json.dumps(data, ensure_ascii=False), now, now),
            )
            row = conn.execute("SELECT * FROM records WHERE id = ?", (record_id,)).fetchone()
        return {"record": self._row_to_record(row)}

    def update_record(self, pid: str, name: str, record_id: str, user: dict | None, payload: dict) -> dict:
        schema = self.schema(pid)
        col = self._collection(schema, name)
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM records WHERE id = ? AND collection = ?", (record_id, name)).fetchone()
            if not row:
                raise AppError("记录不存在", code="not_found", status=404)
            if col.get("owner_field"):
                self._require_user(user, "请先登录后再修改数据")
                if row["owner_id"] != user["id"] and not self._is_admin(user):
                    raise AppError("你没有权限修改这条记录", code="forbidden", status=403)
            elif col.get("auth_required") or not col.get("public_write"):
                self._require_user(user, "请先登录后再修改数据")
            existing = json.loads(row["data"]) if row["data"] else {}
            patch = self._validate_data(col, payload, partial=True)
            existing.update(patch)
            # Re-validate the merged record so required fields stay present.
            full = self._validate_data(col, existing, partial=False)
            conn.execute("UPDATE records SET data = ?, updated_at = ? WHERE id = ?", (json.dumps(full, ensure_ascii=False), _now(), record_id))
            row = conn.execute("SELECT * FROM records WHERE id = ?", (record_id,)).fetchone()
        return {"record": self._row_to_record(row)}

    def delete_record(self, pid: str, name: str, record_id: str, user: dict | None) -> dict:
        schema = self.schema(pid)
        col = self._collection(schema, name)
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM records WHERE id = ? AND collection = ?", (record_id, name)).fetchone()
            if not row:
                raise AppError("记录不存在", code="not_found", status=404)
            if col.get("owner_field"):
                self._require_user(user, "请先登录后再删除数据")
                if row["owner_id"] != user["id"] and not self._is_admin(user):
                    raise AppError("你没有权限删除这条记录", code="forbidden", status=403)
            elif col.get("auth_required") or not col.get("public_write"):
                self._require_user(user, "请先登录后再删除数据")
            conn.execute("DELETE FROM records WHERE id = ?", (record_id,))
        return {"ok": True}

    # --------------------------------------------------------------- events
    def track_event(self, pid: str, payload: dict, user: dict | None = None) -> dict:
        self.schema(pid)
        if not isinstance(payload, dict):
            raise AppError("请求格式不正确")
        name = str(payload.get("name") or "").strip()[:80]
        if not name:
            raise AppError("事件名称不能为空")
        props = payload.get("props") if isinstance(payload.get("props"), dict) else {}
        raw_props = json.dumps(props, ensure_ascii=False)
        if len(raw_props) > 4000:
            raise AppError("事件属性过大")
        with self._lock, self._connection(pid) as conn:
            conn.execute("INSERT INTO events(name, props, user_id, created_at) VALUES (?,?,?,?)", (name, raw_props, user["id"] if user else None, _now()))
        return {"ok": True}

    def event_summary(self, pid: str) -> dict:
        with self._lock, self._connection(pid) as conn:
            rows = conn.execute("SELECT name, COUNT(*) AS n FROM events GROUP BY name ORDER BY n DESC").fetchall()
        return {"events": [{"name": row["name"], "count": row["n"]} for row in rows]}

    # ------------------------------------------------------------ object storage
    def _storage_dir(self, pid: str) -> Path:
        return self.store.project_dir(pid) / "storage"

    @staticmethod
    def _safe_object_key(key: str) -> str:
        key = str(key or "").strip().lstrip("/")
        if not STORAGE_KEY_RE.match(key) or ".." in key:
            raise AppError("对象 key 不合法（允许字母、数字、.、_、/、-，且不能以 / 或 .. 开头）")
        return key

    def put_object(self, pid: str, user: dict | None, payload: dict) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再上传文件")
        if not isinstance(payload, dict):
            raise AppError("请求体必须是 JSON 对象")
        key = self._safe_object_key(payload.get("key"))
        mime = str(payload.get("mime") or "application/octet-stream")[:120]
        raw_b64 = payload.get("data_base64")
        if not isinstance(raw_b64, str):
            raise AppError("缺少 data_base64 字段")
        try:
            data = base64.b64decode(raw_b64, validate=False)
        except Exception:  # noqa: BLE001
            raise AppError("data_base64 不是合法的 base64 编码")
        if len(data) > MAX_OBJECT_BYTES:
            raise AppError(f"单个文件过大（最多 {MAX_OBJECT_BYTES // 1_000_000} MB）", status=413)
        storage_dir = self._storage_dir(pid)
        target = (storage_dir / key).resolve()
        storage_resolved = storage_dir.resolve()
        if target != storage_resolved and storage_resolved not in target.parents:
            raise AppError("对象 key 不合法")
        object_id = "obj_" + uuid.uuid4().hex[:12]
        with self._lock, self._connection(pid) as conn:
            total = conn.execute("SELECT COALESCE(SUM(size), 0) AS n FROM objects").fetchone()["n"]
            if total + len(data) > MAX_TOTAL_OBJECT_BYTES:
                raise AppError(f"项目存储空间不足（总量最多 {MAX_TOTAL_OBJECT_BYTES // 1_000_000} MB）", status=413)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            try:
                conn.execute(
                    "INSERT INTO objects(id, key, owner_id, mime, size, created_at) VALUES (?,?,?,?,?,?)",
                    (object_id, key, user["id"], mime, len(data), _now()),
                )
            except sqlite3.IntegrityError:
                target.unlink(missing_ok=True)
                raise AppError("该 key 已存在，请改用新 key 或先删除", code="object_exists", status=409)
        return {"object": {"id": object_id, "key": key, "size": len(data), "mime": mime, "owner_id": user["id"], "url": f"/runtime/{pid}/api/storage/{key}"}}

    def list_objects(self, pid: str, user: dict | None, params: dict | None = None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再查看文件")
        params = params or {}
        prefix = str(params.get("prefix") or "").lstrip("/")
        with self._lock, self._connection(pid) as conn:
            sql = "SELECT * FROM objects WHERE 1=1"
            args: list = []
            if not self._is_admin(user):
                sql += " AND owner_id = ?"
                args.append(user["id"])
            if prefix:
                sql += " AND key LIKE ?"
                args.append(prefix + "%")
            rows = conn.execute(sql + " ORDER BY created_at DESC", args).fetchall()
        objects = [
            {
                "id": row["id"],
                "key": row["key"],
                "owner_id": row["owner_id"],
                "mime": row["mime"],
                "size": row["size"],
                "created_at": row["created_at"],
                "url": f"/runtime/{pid}/api/storage/{row['key']}",
            }
            for row in rows
        ]
        return {"objects": objects, "total": len(objects)}

    def get_object(self, pid: str, key: str) -> tuple[bytes, str]:
        self.schema(pid)
        key = self._safe_object_key(key)
        storage_dir = self._storage_dir(pid)
        target = (storage_dir / key).resolve()
        storage_resolved = storage_dir.resolve()
        if target != storage_resolved and storage_resolved not in target.parents:
            raise AppError("对象 key 不合法")
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM objects WHERE key = ?", (key,)).fetchone()
            if not row:
                raise AppError("对象不存在", code="not_found", status=404)
            mime = row["mime"]
        if not target.is_file():
            raise AppError("对象文件缺失", code="not_found", status=404)
        try:
            data = target.read_bytes()
        except OSError:
            raise AppError("对象文件读取失败", status=500)
        return data, mime

    def delete_object(self, pid: str, key: str, user: dict | None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再删除文件")
        key = self._safe_object_key(key)
        storage_dir = self._storage_dir(pid)
        target = (storage_dir / key).resolve()
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM objects WHERE key = ?", (key,)).fetchone()
            if not row:
                raise AppError("对象不存在", code="not_found", status=404)
            if row["owner_id"] != user["id"] and not self._is_admin(user):
                raise AppError("你没有权限删除这个文件", code="forbidden", status=403)
            conn.execute("DELETE FROM objects WHERE key = ?", (key,))
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
        return {"ok": True}

    # --------------------------------------------------------------- API keys
    def create_api_key(self, pid: str, user: dict | None, payload: dict) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再创建 API Key")
        payload = payload if isinstance(payload, dict) else {}
        label = str(payload.get("label") or "API Key").strip()[:40] or "API Key"
        scopes = payload.get("scopes")
        if scopes is None:
            scopes = ["read", "write"]
        if not isinstance(scopes, list):
            raise AppError("scopes 必须是数组")
        scopes = [str(s).strip()[:24] for s in scopes if str(s).strip()]
        if not scopes:
            raise AppError("scopes 不能为空")
        plaintext = API_KEY_PREFIX + secrets.token_urlsafe(24)
        key_id = "key_" + uuid.uuid4().hex[:12]
        with self._lock, self._connection(pid) as conn:
            conn.execute(
                "INSERT INTO api_keys(id, key_hash, label, scopes, owner_id, created_at) VALUES (?,?,?,?,?,?)",
                (key_id, _hash_token(plaintext), label, json.dumps(scopes), user["id"], _now()),
            )
        return {
            "api_key": {
                "id": key_id,
                "label": label,
                "scopes": scopes,
                "owner_id": user["id"],
                "created_at": _now(),
                # The secret is returned once, on creation only.
                "secret": plaintext,
            }
        }

    def list_api_keys(self, pid: str, user: dict | None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再查看 API Key")
        with self._lock, self._connection(pid) as conn:
            if self._is_admin(user):
                rows = conn.execute("SELECT * FROM api_keys ORDER BY created_at DESC").fetchall()
            else:
                rows = conn.execute("SELECT * FROM api_keys WHERE owner_id = ? ORDER BY created_at DESC", (user["id"],)).fetchall()
        keys = []
        for row in rows:
            try:
                scopes = json.loads(row["scopes"]) or []
            except (TypeError, ValueError):
                scopes = []
            keys.append(
                {
                    "id": row["id"],
                    "label": row["label"],
                    "scopes": scopes,
                    "owner_id": row["owner_id"],
                    "created_at": row["created_at"],
                    "last_used_at": row["last_used_at"],
                    "key_hint": "••••••••" + row["key_hash"][-4:],
                }
            )
        return {"api_keys": keys}

    def revoke_api_key(self, pid: str, key_id: str, user: dict | None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再撤销 API Key")
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone()
            if not row:
                raise AppError("API Key 不存在", code="not_found", status=404)
            if row["owner_id"] != user["id"] and not self._is_admin(user):
                raise AppError("你没有权限撤销这个 API Key", code="forbidden", status=403)
            conn.execute("DELETE FROM api_keys WHERE id = ?", (key_id,))
        return {"ok": True}

    @staticmethod
    def require_scope(user: dict | None, action: str) -> None:
        """Enforce API-key scopes. Session users always have full access."""
        if not user or user.get("auth_type") != "api_key":
            return
        scopes = user.get("api_scopes") or []
        if action not in scopes:
            raise AppError(f"这个 API Key 没有「{action}」权限", code="forbidden", status=403)

    # --------------------------------------------------------------- payments (local simulation)
    def create_order(self, pid: str, user: dict | None, payload: dict) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再使用支付功能")
        payload = payload if isinstance(payload, dict) else {}
        items = payload.get("items")
        if not isinstance(items, list) or not items:
            raise AppError("订单 items 不能为空")
        currency = (str(payload.get("currency") or "usd")).lower()[:3] or "usd"
        clean_items = []
        amount = 0
        for item in items[:50]:
            if not isinstance(item, dict):
                continue
            unit = max(0, int(item.get("unit_amount") or 0))
            quantity = max(1, int(item.get("quantity") or 1))
            clean_items.append(
                {
                    "sku": str(item.get("sku") or "").strip()[:80],
                    "label": str(item.get("label") or "").strip()[:120],
                    "unit_amount": unit,
                    "quantity": quantity,
                }
            )
            amount += unit * quantity
        if amount <= 0:
            raise AppError("订单金额必须大于 0")
        idempotency = str(payload.get("idempotency_key") or "").strip()[:120]
        number = idempotency or ("ord_" + uuid.uuid4().hex[:12])
        order_id = "ord_" + uuid.uuid4().hex[:12]
        now = _now()
        with self._lock, self._connection(pid) as conn:
            if conn.execute("SELECT 1 FROM orders WHERE number = ?", (number,)).fetchone():
                raise AppError("重复的 idempotency_key，订单已存在", code="duplicate_order", status=409)
            conn.execute(
                "INSERT INTO orders(id, number, owner_id, status, amount, currency, items, metadata, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    order_id,
                    number,
                    user["id"],
                    "succeeded",
                    amount,
                    currency,
                    json.dumps(clean_items, ensure_ascii=False),
                    json.dumps(payload.get("metadata") or {}, ensure_ascii=False),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        return {"order": self._order_payload(row), "note": "本地模拟支付：未发生真实扣款（官方对应 Stripe）。"}

    @staticmethod
    def _order_payload(row) -> dict:
        try:
            items = json.loads(row["items"])
        except (TypeError, ValueError):
            items = []
        try:
            metadata = json.loads(row["metadata"]) if row["metadata"] else {}
        except (TypeError, ValueError):
            metadata = {}
        return {
            "id": row["id"],
            "number": row["number"],
            "owner_id": row["owner_id"],
            "status": row["status"],
            "amount": row["amount"],
            "currency": row["currency"],
            "items": items,
            "metadata": metadata,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def list_orders(self, pid: str, user: dict | None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再使用支付功能")
        with self._lock, self._connection(pid) as conn:
            if self._is_admin(user):
                rows = conn.execute("SELECT * FROM orders ORDER BY created_at DESC").fetchall()
            else:
                rows = conn.execute("SELECT * FROM orders WHERE owner_id = ? ORDER BY created_at DESC", (user["id"],)).fetchall()
        return {"orders": [self._order_payload(row) for row in rows]}

    def get_order(self, pid: str, order_id: str, user: dict | None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再使用支付功能")
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
            if not row:
                raise AppError("订单不存在", code="not_found", status=404)
            if row["owner_id"] != user["id"] and not self._is_admin(user):
                raise AppError("你没有权限查看这个订单", code="forbidden", status=403)
        return {"order": self._order_payload(row)}

    def create_subscription(self, pid: str, user: dict | None, payload: dict) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再使用支付功能")
        payload = payload if isinstance(payload, dict) else {}
        plan = str(payload.get("plan") or "basic").strip()[:40] or "basic"
        sub_id = "sub_" + uuid.uuid4().hex[:12]
        now = datetime.now(timezone.utc)
        period_end = (now + timedelta(days=30)).isoformat(timespec="seconds")
        with self._lock, self._connection(pid) as conn:
            conn.execute(
                "INSERT INTO subscriptions(id, owner_id, plan, status, current_period_end, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
                (sub_id, user["id"], plan, "active", period_end, _now(), _now()),
            )
            row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        return {"subscription": self._subscription_payload(row), "note": "本地模拟订阅：未发生真实扣款（官方对应 Stripe Billing）。"}

    @staticmethod
    def _subscription_payload(row) -> dict:
        return {
            "id": row["id"],
            "owner_id": row["owner_id"],
            "plan": row["plan"],
            "status": row["status"],
            "current_period_end": row["current_period_end"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def list_subscriptions(self, pid: str, user: dict | None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再使用支付功能")
        with self._lock, self._connection(pid) as conn:
            if self._is_admin(user):
                rows = conn.execute("SELECT * FROM subscriptions ORDER BY created_at DESC").fetchall()
            else:
                rows = conn.execute("SELECT * FROM subscriptions WHERE owner_id = ? ORDER BY created_at DESC", (user["id"],)).fetchall()
        return {"subscriptions": [self._subscription_payload(row) for row in rows]}

    def cancel_subscription(self, pid: str, sub_id: str, user: dict | None) -> dict:
        self.schema(pid)
        self._require_user(user, "请先登录后再使用支付功能")
        with self._lock, self._connection(pid) as conn:
            row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
            if not row:
                raise AppError("订阅不存在", code="not_found", status=404)
            if row["owner_id"] != user["id"] and not self._is_admin(user):
                raise AppError("你没有权限取消这个订阅", code="forbidden", status=403)
            conn.execute("UPDATE subscriptions SET status = ?, updated_at = ? WHERE id = ?", ("canceled", _now(), sub_id))
            row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        return {"subscription": self._subscription_payload(row)}
