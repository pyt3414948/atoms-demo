"""Local project persistence, file safety, snapshots and ZIP export."""

from __future__ import annotations

import io
import json
import os
import re
import shutil
import threading
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from .errors import AppError
from .turso_db import normalize_url

PROJECT_ID_RE = re.compile(r"^p_[a-z0-9]{6,24}$")
PUBLISH_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{5,29}$")
_KEEP = object()
MAX_FILES = 60
MAX_FILE_BYTES = 450_000
MAX_TOTAL_BYTES = 1_600_000
MAX_VERSIONS = 12
MAX_PUBLISH_HISTORY = 10

ALLOWED_EXTENSIONS = {
    ".html",
    ".htm",
    ".css",
    ".js",
    ".mjs",
    ".json",
    ".md",
    ".txt",
    ".xml",
    ".webmanifest",
    ".svg",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".ico",
    ".woff2",
}

CODE_LANGUAGES = {
    ".html": "html",
    ".htm": "html",
    ".css": "css",
    ".js": "javascript",
    ".mjs": "javascript",
    ".json": "json",
    ".md": "markdown",
    ".txt": "text",
    ".xml": "xml",
    ".svg": "xml",
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def safe_rel_path(raw: str) -> str:
    """Validate a project-relative path and return a normalized POSIX path."""
    if not isinstance(raw, str):
        raise AppError("文件路径格式不正确")
    path = raw.strip().replace("\\", "/")
    while path.startswith("./"):
        path = path[2:]
    path = path.lstrip("/")
    if not path or len(path) > 160 or "\x00" in path:
        raise AppError("文件路径不合法")
    pure = PurePosixPath(path)
    parts = pure.parts
    if not parts or any(part in ("..", ".", "") for part in parts):
        raise AppError(f"不安全的文件路径：{raw}")
    if any(part.startswith(".") or ":" in part for part in parts):
        raise AppError(f"不安全的文件路径：{raw}")
    if len(parts) > 4:
        raise AppError(f"目录层级过深：{raw}")
    ext = pure.suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise AppError(f"不支持的文件类型：{raw}")
    return "/".join(parts)


def _lang_for(path: str) -> str:
    return CODE_LANGUAGES.get(PurePosixPath(path).suffix.lower(), "text")


def _sort_key(path: str) -> tuple:
    priority = {"index.html": 0, "styles.css": 1, "app.js": 2, "README.md": 99}
    return (priority.get(path, 50), path)


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def validate_files(files: dict[str, str]) -> dict[str, str]:
    if not isinstance(files, dict) or not files:
        raise AppError("没有可保存的文件")
    if len(files) > MAX_FILES:
        raise AppError(f"项目文件数量过多（最多 {MAX_FILES} 个）")
    clean: dict[str, str] = {}
    total = 0
    for raw_path, content in files.items():
        path = safe_rel_path(raw_path)
        if not isinstance(content, str):
            raise AppError(f"文件 {path} 的内容格式不正确")
        size = len(content.encode("utf-8"))
        if size > MAX_FILE_BYTES:
            raise AppError(f"文件 {path} 过大（{size // 1024} KB），请让模型精简代码后重试")
        total += size
        if total > MAX_TOTAL_BYTES:
            raise AppError("项目代码总量过大（超过 1.6 MB），请让模型减少文件或精简代码")
        clean[path] = content
    return clean


class ProjectStore:
    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)
        self.root = self.data_dir / "projects"
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    # ------------------------------------------------------------- internals
    @staticmethod
    def _valid_pid(pid: str) -> str:
        if not isinstance(pid, str) or not PROJECT_ID_RE.match(pid):
            raise AppError("项目不存在", code="not_found", status=404)
        return pid

    def _pdir(self, pid: str) -> Path:
        return self.root / self._valid_pid(pid)

    def site_dir(self, pid: str) -> Path:
        return self._pdir(pid) / "site"

    def versions_dir(self, pid: str) -> Path:
        return self._pdir(pid) / "versions"

    def _meta_path(self, pid: str) -> Path:
        return self._pdir(pid) / "meta.json"

    def _load_meta(self, pid: str) -> dict:
        path = self._meta_path(pid)
        if not path.exists():
            raise AppError("项目不存在或已被删除", code="not_found", status=404)
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise AppError("项目数据读取失败", code="store_error", status=500) from exc

    def _save_meta(self, meta: dict) -> None:
        _atomic_write(
            self._meta_path(meta["id"]),
            json.dumps(meta, ensure_ascii=False, indent=2).encode("utf-8"),
        )

    def project_dir(self, pid: str) -> Path:
        return self._pdir(pid)

    def get_meta(self, pid: str) -> dict:
        return self._load_meta(pid)

    # ------------------------------------------------------- deploy / database
    def _integrations_path(self, pid: str) -> Path:
        return self._pdir(pid) / "integrations.json"

    def turso_config(self, pid: str) -> dict:
        """Per-project Turso settings (kept out of meta.json / API responses)."""
        path = self._integrations_path(pid)
        if not path.exists():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        turso = data.get("turso") if isinstance(data, dict) else None
        return dict(turso) if isinstance(turso, dict) else {}

    def save_turso_config(self, pid: str, url: str, token: str | None = None, mode: str = "local") -> dict:
        with self._lock:
            current = self.turso_config(pid)
            clean_url = normalize_url(url)
            clean_mode = mode if mode in ("local", "turso") else "local"
            saved_token = str(token or "").strip() or current.get("token") or ""
            if not saved_token:
                raise AppError("请填写 Turso 数据库 Token", code="turso_token_required")
            payload = {"turso": {"url": clean_url, "token": saved_token, "mode": clean_mode}}
            _atomic_write(self._integrations_path(pid), json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"))
            return self.turso_config(pid)

    def set_turso_mode(self, pid: str, mode: str) -> dict:
        with self._lock:
            current = self.turso_config(pid)
            if not current.get("url") or not current.get("token"):
                raise AppError("请先配置 Turso 数据库", code="turso_not_configured")
            if mode not in ("local", "turso"):
                raise AppError("数据库模式不正确")
            current["mode"] = mode
            _atomic_write(
                self._integrations_path(pid),
                json.dumps({"turso": current}, ensure_ascii=False, indent=2).encode("utf-8"),
            )
            return self.turso_config(pid)

    def clear_turso_config(self, pid: str) -> None:
        with self._lock:
            path = self._integrations_path(pid)
            if path.exists():
                path.unlink()

    def deploy_state(self, pid: str) -> dict:
        meta = self._load_meta(pid)
        state = meta.get("deploy")
        return dict(state) if isinstance(state, dict) else {}

    def record_deploy(self, pid: str, section: str, data: dict) -> dict:
        if section not in ("vercel", "turso"):
            raise AppError("未知的部署类型")
        with self._lock:
            meta = self._load_meta(pid)
            state = meta.get("deploy") if isinstance(meta.get("deploy"), dict) else {}
            state[section] = dict(data)
            meta["deploy"] = state
            meta["updated_at"] = now_iso()
            self._save_meta(meta)
            return dict(state)

    @staticmethod
    def _publish_summary(meta: dict) -> dict | None:
        pub = meta.get("publish")
        if not isinstance(pub, dict) or not pub.get("slug"):
            return None
        version = int(meta.get("version", 0))
        live_version = pub.get("live_version")
        up_to_date = pub.get("status") == "live" and live_version == version
        return {
            "slug": pub.get("slug"),
            "status": pub.get("status", "unpublished"),
            "live_version": live_version,
            "current_version": version,
            "url": f"/p/{pub.get('slug')}/",
            "path": f"/p/{pub.get('slug')}/",
            "published_at": pub.get("published_at"),
            "updated_at": pub.get("updated_at"),
            "up_to_date": up_to_date,
            "has_unpublished_changes": bool(pub.get("status") == "live" and live_version != version),
        }

    def _summary(self, meta: dict) -> dict:
        workflow = meta.get("workflow") if isinstance(meta.get("workflow"), dict) else {}
        artifacts = meta.get("artifacts") if isinstance(meta.get("artifacts"), dict) else {}
        return {
            "id": meta["id"],
            "title": meta.get("title") or "未命名项目",
            "created_at": meta.get("created_at"),
            "updated_at": meta.get("updated_at"),
            "version": meta.get("version", 0),
            "has_site": meta.get("version", 0) > 0,
            "has_artifacts": bool(artifacts.get("prd") or artifacts.get("task_brief")),
            "stage": workflow.get("stage", "idle"),
            "cloud_enabled": bool(isinstance(meta.get("cloud"), dict) and meta["cloud"].get("enabled")),
            "template": (meta.get("engine") or {}).get("slug"),
            "engine_type": (meta.get("engine") or {}).get("type", "none"),
            "publish": self._publish_summary(meta),
        }

    def read_site_files(self, pid: str) -> dict[str, str]:
        site = self.site_dir(pid)
        files: dict[str, str] = {}
        if not site.exists():
            return files
        for path in sorted(site.rglob("*")):
            if path.is_file() and path.suffix.lower() in CODE_LANGUAGES:
                rel = path.relative_to(site).as_posix()
                try:
                    files[rel] = path.read_text(encoding="utf-8")
                except (OSError, UnicodeDecodeError):
                    continue
        return files

    def _all_files_payload(self, pid: str) -> list[dict]:
        site = self.site_dir(pid)
        payload: list[dict] = []
        if not site.exists():
            return payload
        disk_files: list[tuple[str, Path]] = []
        for path in site.rglob("*"):
            if path.is_file() and not path.name.endswith(".tmp"):
                disk_files.append((path.relative_to(site).as_posix(), path))
        for rel, path in sorted(disk_files, key=lambda item: _sort_key(item[0])):
            size = path.stat().st_size
            ext = path.suffix.lower()
            if ext in CODE_LANGUAGES and size <= MAX_FILE_BYTES:
                try:
                    content = path.read_text(encoding="utf-8")
                except (OSError, UnicodeDecodeError):
                    content = ""
                payload.append(
                    {
                        "path": rel,
                        "content": content,
                        "size": size,
                        "language": _lang_for(rel),
                        "binary": False,
                    }
                )
            else:
                payload.append(
                    {"path": rel, "content": "", "size": size, "language": "text", "binary": True}
                )
        return payload

    def _snapshot(self, pid: str, meta: dict, label: str) -> None:
        """Save the current site directory as the next version and prune old ones."""
        version = int(meta.get("version", 0)) + 1
        versions_dir = self.versions_dir(pid)
        versions_dir.mkdir(parents=True, exist_ok=True)
        target = versions_dir / f"v{version:04d}"
        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(self.site_dir(pid), target)
        entries = [v for v in meta.get("versions", []) if v.get("version") != version]
        entries.append({"version": version, "label": label or "更新项目", "created_at": now_iso()})
        entries.sort(key=lambda item: item["version"])
        if len(entries) > MAX_VERSIONS:
            removed = entries[:-MAX_VERSIONS]
            entries = entries[-MAX_VERSIONS:]
            for old in removed:
                old_dir = versions_dir / f"v{int(old['version']):04d}"
                if old_dir.exists():
                    shutil.rmtree(old_dir, ignore_errors=True)
        meta["versions"] = entries
        meta["version"] = version

    # ---------------------------------------------------------------- create
    def create(self, title: str, engine: dict | None = None) -> dict:
        with self._lock:
            pid = "p_" + uuid.uuid4().hex[:10]
            pdir = self.root / pid
            (pdir / "site").mkdir(parents=True, exist_ok=True)
            (pdir / "versions").mkdir(parents=True, exist_ok=True)
            stamp = now_iso()
            meta = {
                "id": pid,
                "title": (title or "未命名项目").strip()[:60] or "未命名项目",
                "created_at": stamp,
                "updated_at": stamp,
                "version": 0,
                "versions": [],
                "messages": [],
                "engine": engine or {"type": "none"},
                "artifacts": {},
                "cloud": None,
                "workflow": {"stage": "idle", "plan_approved": False, "last_mode": None},
                "publish": None,
            }
            self._save_meta(meta)
            return meta

    def create_with_files(self, title: str, files: dict[str, str], engine: dict, greeting: str, *, cloud: dict | None = None, artifacts: dict | None = None) -> dict:
        clean = validate_files(files)
        with self._lock:
            meta = self.create(title, engine)
            pid = meta["id"]
            self._write_site(pid, clean, [])
            self._snapshot(pid, meta, "从模板创建")
            if cloud is not None:
                meta["cloud"] = cloud
            if artifacts is not None:
                meta["artifacts"] = artifacts
            meta["messages"].append(
                {
                    "id": uuid.uuid4().hex[:12],
                    "role": "assistant",
                    "content": greeting,
                    "ts": now_iso(),
                    "files": sorted(clean.keys(), key=_sort_key),
                    "summary": "已载入模板",
                    "mode": "template",
                }
            )
            meta["updated_at"] = now_iso()
            self._save_meta(meta)
            return self.get(pid)

    # ------------------------------------------------------------------ read
    def list(self) -> list[dict]:
        items: list[dict] = []
        if not self.root.exists():
            return items
        for pdir in self.root.iterdir():
            if not pdir.is_dir() or not PROJECT_ID_RE.match(pdir.name):
                continue
            try:
                meta = self._load_meta(pdir.name)
                items.append(self._summary(meta))
            except AppError:
                continue
        items.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
        return items

    def get(self, pid: str, *, with_files: bool = True) -> dict:
        meta = self._load_meta(pid)
        detail = dict(meta)
        detail["summary"] = self._summary(meta)
        if with_files:
            detail["files"] = self._all_files_payload(pid)
        return detail

    # ---------------------------------------------------------------- update
    def _write_site(self, pid: str, files: dict[str, str], delete: list[str]) -> None:
        site = self.site_dir(pid)
        site.mkdir(parents=True, exist_ok=True)
        for path in delete:
            rel = safe_rel_path(path)
            target = site / rel
            if target.exists() and target.is_file():
                target.unlink()
        for rel, content in files.items():
            _atomic_write(site / rel, content.encode("utf-8"))

    def write_turn(
        self,
        pid: str,
        *,
        user_content: str,
        assistant_content: str,
        summary: str,
        mode: str,
        files: dict[str, str] | None = None,
        delete: list[str] | None = None,
        title: str | None = None,
        engine: dict | None = None,
        version_label: str | None = None,
        extra_message: dict | None = None,
        artifacts: dict | None = None,
        cloud_update=_KEEP,
        workflow: dict | None = None,
    ) -> dict:
        """Persist a completed agent turn, optionally updating files + artifacts."""
        with self._lock:
            meta = self._load_meta(pid)
            changed_paths: list[str] = []
            if files or delete:
                incoming = validate_files(files) if files else {}
                combined = self.read_site_files(pid)
                # Binary files are not in read_site_files; track their paths so a
                # regenerated text file with the same name replaces them cleanly.
                combined.update(incoming)
                for path in delete or []:
                    rel = safe_rel_path(path)
                    combined.pop(rel, None)
                    if rel == "index.html":
                        raise AppError("入口文件 index.html 不能被删除")
                if not combined.get("index.html"):
                    raise AppError("项目必须保留入口文件 index.html")
                validate_files(combined)
                self._write_site(pid, incoming, delete or [])
                self._snapshot(pid, meta, version_label or summary or "更新项目")
                changed_paths = sorted(incoming.keys(), key=_sort_key)
            if title:
                meta["title"] = str(title).strip()[:60] or meta["title"]
            if engine is not None:
                meta["engine"] = engine
            if artifacts is not None:
                meta["artifacts"] = artifacts
            if cloud_update is not _KEEP:
                meta["cloud"] = cloud_update
            if workflow is not None:
                meta["workflow"] = workflow
            stamp = now_iso()
            meta["messages"].append(
                {"id": uuid.uuid4().hex[:12], "role": "user", "content": user_content, "ts": stamp}
            )
            assistant_msg = {
                "id": uuid.uuid4().hex[:12],
                "role": "assistant",
                "content": assistant_content,
                "ts": now_iso(),
                "files": changed_paths,
                "summary": summary,
                "mode": mode,
                "project_version": int(meta.get("version", 0)),
                "version_created": bool(changed_paths),
            }
            if extra_message:
                assistant_msg.update(extra_message)
            meta["messages"].append(assistant_msg)
            meta["updated_at"] = now_iso()
            self._save_meta(meta)
            return self.get(pid)

    def rename(self, pid: str, title: str) -> dict:
        with self._lock:
            meta = self._load_meta(pid)
            clean = str(title or "").strip()[:60]
            if not clean:
                raise AppError("项目名称不能为空")
            meta["title"] = clean
            meta["updated_at"] = now_iso()
            self._save_meta(meta)
            return self.get(pid)

    def restore(self, pid: str, version: int) -> dict:
        with self._lock:
            meta = self._load_meta(pid)
            try:
                version = int(version)
            except (TypeError, ValueError):
                raise AppError("版本号不正确")
            source = self.versions_dir(pid) / f"v{version:04d}"
            if not source.exists():
                raise AppError("该历史版本已不存在", status=404, code="not_found")
            if not (source / "index.html").is_file():
                raise AppError("历史版本缺少入口文件，无法恢复")
            # Replace the site directory completely (preserves any binary assets).
            site = self.site_dir(pid)
            tmp_site = self._pdir(pid) / "site_restore_tmp"
            if tmp_site.exists():
                shutil.rmtree(tmp_site)
            shutil.copytree(source, tmp_site)
            if site.exists():
                shutil.rmtree(site)
            os.replace(tmp_site, site)
            self._snapshot(pid, meta, f"恢复自 v{version}")
            meta["updated_at"] = now_iso()
            self._save_meta(meta)
            return self.get(pid)

    def delete(self, pid: str) -> None:
        with self._lock:
            pdir = self._pdir(pid)
            if not pdir.exists():
                raise AppError("项目不存在或已被删除", code="not_found", status=404)
            shutil.rmtree(pdir, ignore_errors=True)

    # --------------------------------------------------------------- publish
    @staticmethod
    def validate_publish_slug(slug: str) -> str:
        clean = str(slug or "").strip().lower()
        if not PUBLISH_SLUG_RE.match(clean) or "--" in clean:
            raise AppError("站点地址需为 6–30 个字符，只能包含小写字母、数字和连字符，且不能以连字符开头", code="invalid_slug")
        return clean

    def _all_metas(self) -> list[dict]:
        metas = []
        if not self.root.exists():
            return metas
        for pdir in self.root.iterdir():
            if pdir.is_dir() and PROJECT_ID_RE.match(pdir.name):
                try:
                    metas.append(self._load_meta(pdir.name))
                except AppError:
                    continue
        return metas

    def slug_owner(self, slug: str) -> str | None:
        clean = str(slug or "").strip().lower()
        for meta in self._all_metas():
            pub = meta.get("publish")
            if isinstance(pub, dict) and pub.get("slug") == clean:
                return meta["id"]
        return None

    def slug_available(self, slug: str, pid: str | None = None) -> bool:
        owner = self.slug_owner(slug)
        return owner is None or owner == pid

    def publish_project(self, pid: str, slug: str, *, force: bool = False) -> dict:
        with self._lock:
            meta = self._load_meta(pid)
            if int(meta.get("version", 0)) < 1:
                raise AppError("项目还没有生成可发布的代码版本", code="not_buildable")
            clean = self.validate_publish_slug(slug)
            owner = self.slug_owner(clean)
            if owner and owner != pid:
                raise AppError("这个站点地址已被其他项目占用，请更换一个名称", code="slug_taken", status=409)
            site = self.site_dir(pid)
            if not site.exists() or not (site / "index.html").is_file():
                raise AppError("当前版本缺少 index.html，无法发布", code="not_buildable")
            published = self._pdir(pid) / "published"
            tmp = self._pdir(pid) / "published_tmp"
            if tmp.exists():
                shutil.rmtree(tmp)
            shutil.copytree(site, tmp)
            stamp = now_iso()
            previous = meta.get("publish") if isinstance(meta.get("publish"), dict) else {}
            # Archive the current live snapshot before replacing it, so a later
            # "update" can be rolled back to any previously published version.
            if published.exists() and previous.get("live_version") is not None:
                try:
                    pv = int(previous.get("live_version", 0))
                except (TypeError, ValueError):
                    pv = 0
                hist_dir = self._pdir(pid) / "published_versions"
                hist_dir.mkdir(parents=True, exist_ok=True)
                target_hist = hist_dir / f"pv{pv:04d}"
                tmp_hist = hist_dir / f"pv{pv:04d}.tmp"
                if tmp_hist.exists():
                    shutil.rmtree(tmp_hist)
                shutil.copytree(published, tmp_hist)
                if target_hist.exists():
                    shutil.rmtree(target_hist)
                os.replace(tmp_hist, target_hist)
                history = [e for e in meta.get("publish_history", []) if isinstance(e, dict) and int(e.get("project_version", 0)) != pv]
                history.append({"project_version": pv, "published_at": previous.get("updated_at") or previous.get("published_at"), "label": previous.get("live_title") or ""})
                history.sort(key=lambda e: int(e["project_version"]))
                if len(history) > MAX_PUBLISH_HISTORY:
                    removed = history[:-MAX_PUBLISH_HISTORY]
                    history = history[-MAX_PUBLISH_HISTORY:]
                    for old in removed:
                        old_dir = hist_dir / f"pv{int(old['project_version']):04d}"
                        if old_dir.exists():
                            shutil.rmtree(old_dir, ignore_errors=True)
                meta["publish_history"] = history
            if published.exists():
                shutil.rmtree(published)
            os.replace(tmp, published)
            meta["publish"] = {
                "slug": clean,
                "status": "live",
                "live_version": int(meta.get("version", 0)),
                "live_title": meta.get("title") or "",
                "published_at": previous.get("slug") == clean and previous.get("published_at") or stamp,
                "updated_at": stamp,
            }
            meta["updated_at"] = stamp
            self._save_meta(meta)
            return self.get(pid)

    def set_publish_status(self, pid: str, status: str) -> dict:
        if status not in ("live", "paused", "unpublished"):
            raise AppError("不支持的发布状态")
        with self._lock:
            meta = self._load_meta(pid)
            pub = meta.get("publish")
            if not isinstance(pub, dict) or not pub.get("slug"):
                raise AppError("项目还没有发布过", code="not_published", status=404)
            if status == "live" and not (self._pdir(pid) / "published" / "index.html").is_file():
                raise AppError("已发布的快照不存在，请重新发布", code="not_published")
            pub["status"] = status
            pub["updated_at"] = now_iso()
            meta["updated_at"] = now_iso()
            self._save_meta(meta)
            return self.get(pid)

    def publish_history(self, pid: str) -> list[dict]:
        meta = self._load_meta(pid)
        return [dict(e) for e in (meta.get("publish_history") or [])]

    def rollback_publish(self, pid: str, project_version: int) -> dict:
        with self._lock:
            meta = self._load_meta(pid)
            pub = meta.get("publish")
            if not isinstance(pub, dict) or not pub.get("slug"):
                raise AppError("项目还没有发布过", code="not_published", status=404)
            try:
                project_version = int(project_version)
            except (TypeError, ValueError):
                raise AppError("版本号不正确")
            source = self._pdir(pid) / "published_versions" / f"pv{project_version:04d}"
            if not source.exists() or not (source / "index.html").is_file():
                raise AppError("该发布版本的历史快照不存在", code="not_found", status=404)
            published = self._pdir(pid) / "published"
            tmp = self._pdir(pid) / "published_tmp"
            if tmp.exists():
                shutil.rmtree(tmp)
            shutil.copytree(source, tmp)
            if published.exists():
                shutil.rmtree(published)
            os.replace(tmp, published)
            pub["status"] = "live"
            pub["live_version"] = project_version
            pub["updated_at"] = now_iso()
            for entry in meta.get("publish_history", []):
                if isinstance(entry, dict) and int(entry.get("project_version", 0)) == project_version and entry.get("label"):
                    pub["live_title"] = entry["label"]
                    break
            meta["updated_at"] = now_iso()
            self._save_meta(meta)
            return self.get(pid)

    def published_status(self, slug: str) -> tuple[str, str] | None:
        clean = str(slug or "").strip().lower()
        for meta in self._all_metas():
            pub = meta.get("publish")
            if isinstance(pub, dict) and pub.get("slug") == clean:
                return meta["id"], pub.get("status", "unpublished")
        return None

    def resolve_published_file(self, slug: str, rel_path: str) -> Path | None:
        clean = str(slug or "").strip().lower()
        for meta in self._all_metas():
            pub = meta.get("publish")
            if not isinstance(pub, dict) or pub.get("slug") != clean or pub.get("status") != "live":
                continue
            base = (self._pdir(meta["id"]) / "published").resolve()
            raw = (rel_path or "index.html").lstrip("/")
            candidate = (base / raw).resolve()
            if candidate != base and base not in candidate.parents:
                return None
            if candidate.is_dir():
                candidate = candidate / "index.html"
            if candidate.exists() and candidate.is_file():
                return candidate
            return None
        return None

    # ---------------------------------------------------------------- export
    def export_zip(self, pid: str) -> tuple[bytes, str]:
        meta = self._load_meta(pid)
        site = self.site_dir(pid)
        if not site.exists() or meta.get("version", 0) == 0:
            raise AppError("项目还没有生成任何代码，无法导出")
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            for path in sorted(site.rglob("*"), key=lambda p: _sort_key(p.as_posix())):
                if path.is_file() and not path.name.endswith(".tmp"):
                    rel = path.relative_to(site).as_posix()
                    archive.write(path, rel)
        filename = f"atoms-{meta['id']}.zip"
        return buffer.getvalue(), filename

    # ----------------------------------------------------------- static serve
    def resolve_site_file(self, pid: str, rel_path: str) -> Path | None:
        pdir = self._pdir(pid)
        site = (pdir / "site").resolve()
        raw = (rel_path or "index.html").lstrip("/")
        candidate = (site / raw).resolve()
        if candidate != site and site not in candidate.parents:
            return None
        if candidate.is_dir():
            candidate = candidate / "index.html"
        if not candidate.exists() or not candidate.is_file():
            return None
        return candidate
