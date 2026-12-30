"""Build the deployable Tencent CloudBase HTTP function (V2, Node.js 24).

One zip serves both surfaces of the existing environment:
  * ``/``         Atlas CRM (reuses ``cloudflare/atlas-crm/src/worker.js``)
  * ``/builder``  Atoms Demo platform, phase 3 (``builder.mjs``)

CloudBase 云函数 V2 只支持 Node.js 24（Nodejs24.11 / Nodejs24.14），不再支持
Python 等其他运行时。``server.mjs`` 用 ``node:http`` 监听 ``0.0.0.0:9000``，
按路径分发到 CRM Worker 或 Builder；Builder 的模板/内容包/静态前端数据在
构建期由本脚本从仓库的 ``app/``、``templates/``、``static/`` 烘焙成 JS 模块，
运行时不依赖 Python、文件系统或第三方 npm 包。

Inputs (all inside the repo, no credentials):
  * ``cloudflare/atlas-crm/src/worker.js``      shared JS runtime template (markers)
  * ``cloudbase/atlas-crm/{server,builder,builder-store,builder-cloud,builder-engine,builder-llm,builder-integrations}.mjs``
  * ``cloudbase/atlas-crm/scf_bootstrap``       launcher (resolves ``node`` via PATH, falls back to /var/lang/node*/bin/node)
  * ``cloudbase/atlas-crm/package.json``        ESM package marker (no dependencies)
  * ``render/atlas-crm/atoms_config.json`` + static site files (CRM)
  * ``app/{catalog,generator,team,settings_store}.py``, ``templates/*``, ``static/*``
    (baked at build time into builder-assets.mjs / builder-static.mjs)

Outputs:
  * ``cloudbase/atlas-crm/dist/atlas-crm/``              function code directory
  * ``cloudbase/atlas-crm/dist/atlas-crm-cloudbase.zip`` upload package (modes preserved:
                                                         ``scf_bootstrap`` is 0755; LF only)

Usage:
    py -3.11 cloudbase/atlas-crm/build.py
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import stat
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
SITE = REPO / "render" / "atlas-crm"
WORKER_SOURCE = REPO / "cloudflare" / "atlas-crm" / "src" / "worker.js"
DIST = HERE / "dist"
FUNCTION_DIR = DIST / "atlas-crm"
ZIP_PATH = DIST / "atlas-crm-cloudbase.zip"
STATIC_DIR = REPO / "static"
TEMPLATES_DIR = REPO / "templates"

CONFIG_MARKER = "__ATLAS_CONFIG__"
FILES_MARKER = "__ATLAS_STATIC_FILES__"

STATIC_TYPES = {
    "index.html": "text/html; charset=utf-8",
    "app.js": "text/javascript; charset=utf-8",
    "styles.css": "text/css; charset=utf-8",
    "atoms-sdk.js": "text/javascript; charset=utf-8",
    "favicon.svg": "image/svg+xml",
}
ROUTE_ALIASES = {
    "/": "index.html",
    "/index": "index.html",
    "/index.html": "index.html",
}

FILES = [
    "package.json",
    "scf_bootstrap",
    "server.mjs",
    "worker.mjs",
    "builder.mjs",
    "builder-store.mjs",
    "builder-cloud.mjs",
    "builder-engine.mjs",
    "builder-llm.mjs",
    "builder-integrations.mjs",
    "builder-assets.mjs",
    "builder-static.mjs",
]
FIXED_TIMESTAMP = (2026, 1, 1, 0, 0, 0)

STATIC_MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}
TEXT_MIME_PREFIXES = ("text/", "application/json", "application/xml", "image/svg+xml", "application/manifest+json")


def read_secret(name: str) -> str:
    path = REPO / ".secrets" / name
    if not path.is_file():
        return ""
    return path.read_text(encoding="utf-8").strip()


def build_config() -> dict:
    config = json.loads((SITE / "atoms_config.json").read_text(encoding="utf-8"))
    config["runtime"] = "cloudbase"
    return config


def build_static() -> dict:
    routes: dict[str, dict[str, str]] = {}
    for name, content_type in STATIC_TYPES.items():
        path = SITE / name
        if not path.is_file():
            raise SystemExit(f"missing static file: {path}")
        routes["/" + name] = {
            "type": content_type,
            "b64": base64.b64encode(path.read_bytes()).decode("ascii"),
        }
    for route, name in ROUTE_ALIASES.items():
        routes[route] = routes["/" + name]
    return routes


def render_worker() -> str:
    if not WORKER_SOURCE.is_file():
        raise SystemExit(f"missing worker source: {WORKER_SOURCE}")
    source = WORKER_SOURCE.read_text(encoding="utf-8")
    if source.count(CONFIG_MARKER) != 1 or source.count(FILES_MARKER) != 1:
        raise SystemExit("worker.js template markers missing or duplicated")
    output = source.replace(CONFIG_MARKER, json.dumps(build_config(), ensure_ascii=False))
    output = output.replace(
        FILES_MARKER,
        json.dumps(build_static(), ensure_ascii=False, separators=(",", ":")),
    )
    return output.replace("\r\n", "\n").replace("\r", "\n")


def write_text_lf(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def normalize_newlines(data: bytes) -> bytes:
    return data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def render_builder_assets() -> str:
    """Bake template/content metadata from Python modules into a JS module.

    Runtime rendering, demo generation, QA and SEO are implemented in
    ``builder-engine.mjs``; this only serialises the static data it needs so we
    never hand-copy the ~38 KB template catalog.
    """
    if str(REPO) not in sys.path:
        sys.path.insert(0, str(REPO))
    from app import catalog, generator, integrations, settings_store, team  # noqa: PLC0415

    data = {
        "templates": catalog.TEMPLATES,
        "landingPacks": catalog.LANDING_PACKS,
        "packNames": generator.PACK_NAMES,
        "demoKindLabels": generator.DEMO_KIND_LABELS,
        "demoReplies": generator.DEMO_REPLIES,
        "icons": catalog.ICONS,
        "colorMap": [list(item) for item in catalog.COLOR_MAP],
        "accentNames": catalog.ACCENT_NAMES,
        "packByKeyword": [[key, list(words)] for key, words in catalog.PACK_BY_KEYWORD],
        "demoTemplateKeywords": [[key, list(words)] for key, words in catalog.DEMO_TEMPLATE_KEYWORDS],
        "defaultProfile": team.DEFAULT_PROFILE,
        "baseProfiles": team.BASE_PROFILES,
        "agents": team.AGENTS,
        "providers": settings_store.PROVIDERS,
        "defaultSettings": settings_store.DEFAULT_SETTINGS,
        "appName": "Atoms Demo",
        "appVersion": "1.0.0",
    }
    sources: dict[str, dict[str, str]] = {}
    if not TEMPLATES_DIR.is_dir():
        raise SystemExit(f"missing templates dir: {TEMPLATES_DIR}")
    for folder in sorted(p for p in TEMPLATES_DIR.iterdir() if p.is_dir()):
        files: dict[str, str] = {}
        for path in sorted(folder.iterdir()):
            if not path.is_file() or path.suffix.lower() == ".md":
                continue
            files[path.name] = path.read_text(encoding="utf-8").replace("\r\n", "\n").replace("\r", "\n")
        if not files:
            raise SystemExit(f"template has no files: {folder}")
        sources[folder.name] = files
    if not sources:
        raise SystemExit("no templates found to bake")
    def read_app_source(name: str) -> str:
        path = REPO / "app" / name
        if not path.is_file():
            raise SystemExit(f"missing python source for deploy bundle: {path}")
        return normalize_newlines(path.read_bytes()).decode("utf-8")

    # Sources embedded into the Vercel Python deploy bundle (single source of
    # truth from the repo; the CloudBase runtime itself never executes Python).
    python_sources = {
        "api/atoms.py": integrations._ENTRY_SOURCE.replace("\r\n", "\n").replace("\r", "\n"),
        "_atoms/__init__.py": '"""Vendored Atoms Cloud runtime for Vercel deployments."""\n',
        "_atoms/cloud.py": read_app_source("cloud.py"),
        "_atoms/errors.py": read_app_source("errors.py"),
        "_atoms/turso_db.py": read_app_source("turso_db.py"),
        "requirements.txt": "# No third-party dependencies: the function only uses the Python standard library.\n",
    }
    header = "// Generated by build.py from app/ and templates/. Do not edit by hand.\n"
    body = "export const DATA = " + json.dumps(data, ensure_ascii=False) + ";\n"
    body += "export const TEMPLATE_SOURCES = " + json.dumps(sources, ensure_ascii=False) + ";\n"
    body += "export const PYTHON_SOURCES = " + json.dumps(python_sources, ensure_ascii=False) + ";\n"
    return header + body


def render_builder_static() -> str:
    """Embed the Atoms Demo SPA (static/) so /builder works without a disk."""
    if not STATIC_DIR.is_dir():
        raise SystemExit(f"missing static dir: {STATIC_DIR}")
    files: dict[str, dict[str, str]] = {}
    for path in sorted(p for p in STATIC_DIR.rglob("*") if p.is_file()):
        rel = path.relative_to(STATIC_DIR).as_posix()
        if "__pycache__" in rel or rel.endswith((".pyc", ".map")):
            continue
        mime = STATIC_MIME.get(path.suffix.lower(), "application/octet-stream")
        if mime.startswith(TEXT_MIME_PREFIXES):
            try:
                text = path.read_text(encoding="utf-8").replace("\r\n", "\n").replace("\r", "\n")
            except UnicodeDecodeError:
                files[rel] = {"type": mime, "b64": base64.b64encode(path.read_bytes()).decode("ascii")}
            else:
                files[rel] = {"type": mime, "text": text}
        else:
            files[rel] = {"type": mime, "b64": base64.b64encode(path.read_bytes()).decode("ascii")}
    if "index.html" not in files or "js/app.js" not in files:
        raise SystemExit("static/ is missing index.html or js/app.js")
    header = "// Generated by build.py from static/. Do not edit by hand.\n"
    return header + "export const STATIC_FILES = " + json.dumps(files, ensure_ascii=False) + ";\n"


def build_function_dir() -> None:
    if FUNCTION_DIR.exists():
        shutil.rmtree(FUNCTION_DIR)
    FUNCTION_DIR.mkdir(parents=True, exist_ok=True)

    for name in (
        "package.json", "server.mjs", "builder.mjs", "builder-store.mjs", "builder-cloud.mjs",
        "builder-engine.mjs", "builder-llm.mjs", "builder-integrations.mjs",
    ):
        source = HERE / name
        if not source.is_file():
            raise SystemExit(f"missing source file: {source}")
        (FUNCTION_DIR / name).write_bytes(normalize_newlines(source.read_bytes()))

    write_text_lf(FUNCTION_DIR / "builder-assets.mjs", render_builder_assets())
    write_text_lf(FUNCTION_DIR / "builder-static.mjs", render_builder_static())

    bootstrap = normalize_newlines((HERE / "scf_bootstrap").read_bytes())
    if not bootstrap.startswith(b"#!/bin/bash\n") or not bootstrap.endswith(b"\n"):
        raise SystemExit("scf_bootstrap must start with #!/bin/bash and end with LF")
    (FUNCTION_DIR / "scf_bootstrap").write_bytes(bootstrap)
    # Keep scf_bootstrap executable on disk too, so CLI uploads from Linux /
    # macOS / WSL (which re-zip the directory with file modes) work as well.
    try:
        os.chmod(FUNCTION_DIR / "scf_bootstrap", 0o755)
    except OSError:
        pass

    write_text_lf(FUNCTION_DIR / "worker.mjs", render_worker())


def _secret_values() -> dict[str, str]:
    return {
        "turso_url.txt": read_secret("turso_url.txt"),
        "turso_token.txt": read_secret("turso_token.txt"),
        "cloudbase_secret_id.txt": read_secret("cloudbase_secret_id.txt"),
        "cloudbase_secret_key.txt": read_secret("cloudbase_secret_key.txt"),
    }


def scan_for_secrets() -> None:
    """Refuse to package if a real local credential was accidentally embedded."""
    secrets = _secret_values()
    for path in FUNCTION_DIR.rglob("*"):
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for name, value in secrets.items():
            if len(value) > 16 and value in text:
                raise SystemExit(f"拒绝打包：{name} 的值出现在 {path.relative_to(FUNCTION_DIR)}")


def zip_function() -> None:
    files = sorted(path for path in FUNCTION_DIR.rglob("*") if path.is_file())
    DIST.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(ZIP_PATH, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in files:
            arcname = path.relative_to(FUNCTION_DIR).as_posix()
            mode = 0o755 if arcname == "scf_bootstrap" else 0o644
            info = zipfile.ZipInfo(arcname, date_time=FIXED_TIMESTAMP)
            info.create_system = 3  # Unix, so external_attr carries permissions
            # Include S_IFREG: strict unzip/validators treat entries without the
            # regular-file type bits as non-files and reject the package.
            info.external_attr = ((stat.S_IFREG | mode) & 0xFFFF) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, path.read_bytes())


def verify_zip() -> None:
    with zipfile.ZipFile(ZIP_PATH) as archive:
        names = archive.namelist()
        if sorted(names) != sorted(FILES):
            raise SystemExit(f"zip 内容不符合预期：{names}")
        info = archive.getinfo("scf_bootstrap")
        full_mode = (info.external_attr >> 16) & 0xFFFF
        mode = full_mode & 0o777
        if mode != 0o755:
            raise SystemExit(f"zip 内 scf_bootstrap 权限异常：{oct(mode)}")
        for item in archive.infolist():
            item_mode = (item.external_attr >> 16) & 0xFFFF
            if not stat.S_ISREG(item_mode):
                raise SystemExit(f"zip 条目缺少普通文件类型位：{item.filename} ({oct(item_mode)})")
        bootstrap = archive.read("scf_bootstrap")
        if b"\r" in bootstrap or not bootstrap.startswith(b"#!/bin/bash\n"):
            raise SystemExit("zip 内 scf_bootstrap 行尾或 shebang 不正确")
        if b"exec /var/lang/" in bootstrap:
            raise SystemExit("zip 内 scf_bootstrap 硬编码了 /var/lang 绝对路径")
        if b"server.mjs" not in bootstrap or b"node" not in bootstrap:
            raise SystemExit("zip 内 scf_bootstrap 未使用 node 启动 server.mjs")
        for name in names:
            lower = name.lower()
            if "__pycache__" in lower or lower.endswith((".pyc", ".zip", ".log")) or ".secrets" in lower:
                raise SystemExit(f"zip 包含不应打包的文件：{name}")
        worker = archive.read("worker.mjs").decode("utf-8")
        if '"runtime":"cloudbase"' not in worker.replace(" ", ""):
            raise SystemExit("worker.mjs 的 runtime 不是 cloudbase")
        for required in (
            "builder.mjs", "builder-store.mjs", "builder-cloud.mjs", "builder-engine.mjs",
            "builder-llm.mjs", "builder-integrations.mjs", "builder-assets.mjs", "builder-static.mjs",
        ):
            if not archive.read(required).strip():
                raise SystemExit(f"{required} 为空")
        assets = archive.read("builder-assets.mjs").decode("utf-8")
        if (
            "export const DATA = " not in assets
            or "export const TEMPLATE_SOURCES = " not in assets
            or "export const PYTHON_SOURCES = " not in assets
        ):
            raise SystemExit("builder-assets.mjs 缺少导出的 DATA / TEMPLATE_SOURCES / PYTHON_SOURCES")
        static_module = archive.read("builder-static.mjs").decode("utf-8")
        if "export const STATIC_FILES = " not in static_module:
            raise SystemExit("builder-static.mjs 缺少 STATIC_FILES")
        # Guard against accidentally baking local credentials into generated modules.
        for name, value in _secret_values().items():
            if len(value) > 16:
                for required in ("builder-assets.mjs", "builder-static.mjs"):
                    if value in archive.read(required).decode("utf-8", errors="ignore"):
                        raise SystemExit(f"拒绝打包：{name} 的值出现在 {required}")


def main() -> int:
    build_function_dir()
    scan_for_secrets()
    zip_function()
    verify_zip()

    print(f"built {FUNCTION_DIR.relative_to(REPO)} (CloudBase 云函数 V2 / Node.js 24)")
    for path in sorted(p for p in FUNCTION_DIR.rglob("*") if p.is_file()):
        print(f"  {path.relative_to(FUNCTION_DIR).as_posix():<24} {path.stat().st_size:>7,} bytes")
    print(f"zip   {ZIP_PATH.relative_to(REPO)} ({ZIP_PATH.stat().st_size:,} bytes)")
    print("scf_bootstrap 在 zip 内权限：0755，LF 行尾；按云函数 V2 方式用 PATH 中的 node 启动 server.mjs（带 /var/lang 回退）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
