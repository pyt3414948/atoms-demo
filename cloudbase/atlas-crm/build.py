"""Build the deployable Tencent CloudBase HTTP function (V2, Node.js 24) for Atlas CRM.

CloudBase 云函数 V2 只支持 Node.js 24（Nodejs24.11 / Nodejs24.14），不再支持
Python 等其他运行时。因此本包复用仓库里同一份纯 JS 运行时
``cloudflare/atlas-crm/src/worker.js``，由 ``server.mjs`` 在 Node.js 中用
``node:http`` 监听 ``0.0.0.0:9000``。

Inputs (all inside the repo, no credentials):
  * ``cloudflare/atlas-crm/src/worker.js``      shared JS runtime template (markers)
  * ``cloudbase/atlas-crm/server.mjs``          Node.js http adapter
  * ``cloudbase/atlas-crm/scf_bootstrap``       launcher (V2 runtime: resolves ``node`` via PATH, then falls back to /var/lang/node*/bin/node)
  * ``cloudbase/atlas-crm/package.json``        ESM package marker (no dependencies)
  * ``render/atlas-crm/atoms_config.json``      published schema
  * ``render/atlas-crm/{index.html,app.js,styles.css,atoms-sdk.js,favicon.svg}``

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

FILES = ["package.json", "scf_bootstrap", "server.mjs", "worker.mjs"]
FIXED_TIMESTAMP = (2026, 1, 1, 0, 0, 0)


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


def build_function_dir() -> None:
    if FUNCTION_DIR.exists():
        shutil.rmtree(FUNCTION_DIR)
    FUNCTION_DIR.mkdir(parents=True, exist_ok=True)

    for name in ("package.json", "server.mjs"):
        source = HERE / name
        if not source.is_file():
            raise SystemExit(f"missing source file: {source}")
        (FUNCTION_DIR / name).write_bytes(normalize_newlines(source.read_bytes()))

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


def scan_for_secrets() -> None:
    """Refuse to package if a real local credential was accidentally embedded."""
    secrets = {
        "turso_url.txt": read_secret("turso_url.txt"),
        "turso_token.txt": read_secret("turso_token.txt"),
        "cloudbase_secret_id.txt": read_secret("cloudbase_secret_id.txt"),
        "cloudbase_secret_key.txt": read_secret("cloudbase_secret_key.txt"),
    }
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
