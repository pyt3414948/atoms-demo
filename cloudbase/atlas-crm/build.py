"""Build the deployable Tencent CloudBase HTTP function for Atlas CRM.

Inputs (all inside the repo, no credentials):
  * ``render/atlas-crm/`` published static site + Python Atoms Cloud runtime
    (``api/``, ``_atoms/``, ``atoms_config.json`` and the five static assets)
  * ``cloudbase/atlas-crm/server.py``    CloudBase stdlib HTTP server
  * ``cloudbase/atlas-crm/scf_bootstrap`` CloudBase startup script

Outputs:
  * ``cloudbase/atlas-crm/dist/atlas-crm/``              function code directory
  * ``cloudbase/atlas-crm/dist/atlas-crm-cloudbase.zip``  upload package (modes preserved:
                                                          ``scf_bootstrap`` is 0755)

Usage:
    py -3.11 cloudbase/atlas-crm/build.py
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
SITE = REPO / "render" / "atlas-crm"
DIST = HERE / "dist"
FUNCTION_DIR = DIST / "atlas-crm"
ZIP_PATH = DIST / "atlas-crm-cloudbase.zip"

STATIC_FILES = ["index.html", "app.js", "styles.css", "atoms-sdk.js", "favicon.svg"]
RUNTIME_FILES = [
    ("api/__init__.py", "api/__init__.py"),
    ("api/atoms.py", "api/atoms.py"),
    ("_atoms/__init__.py", "_atoms/__init__.py"),
    ("_atoms/cloud.py", "_atoms/cloud.py"),
    ("_atoms/errors.py", "_atoms/errors.py"),
    ("_atoms/turso_db.py", "_atoms/turso_db.py"),
]
FIXED_TIMESTAMP = (2026, 1, 1, 0, 0, 0)


def read_secret(name: str) -> str:
    path = REPO / ".secrets" / name
    if not path.is_file():
        return ""
    return path.read_text(encoding="utf-8").strip()


def write_text_lf(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def copy_file(source: Path, target: Path) -> None:
    if not source.is_file():
        raise SystemExit(f"missing source file: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)


def build_function_dir() -> None:
    if FUNCTION_DIR.exists():
        shutil.rmtree(FUNCTION_DIR)
    FUNCTION_DIR.mkdir(parents=True, exist_ok=True)

    # CloudBase-specific entry files.
    copy_file(HERE / "server.py", FUNCTION_DIR / "server.py")

    bootstrap = (HERE / "scf_bootstrap").read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    if not bootstrap.startswith(b"#!/bin/bash\n") or not bootstrap.endswith(b"\n"):
        raise SystemExit("scf_bootstrap must start with #!/bin/bash and end with LF")
    (FUNCTION_DIR / "scf_bootstrap").write_bytes(bootstrap)
    # Keep scf_bootstrap executable on disk too, so CLI uploads from Linux /
    # macOS / WSL (which re-zip the directory with file modes) work as well.
    try:
        os.chmod(FUNCTION_DIR / "scf_bootstrap", 0o755)
    except OSError:
        pass

    # Published Python runtime (stdlib only).
    for source_rel, target_rel in RUNTIME_FILES:
        copy_file(SITE / source_rel, FUNCTION_DIR / target_rel)

    # Published static site snapshot.
    for name in STATIC_FILES:
        copy_file(SITE / name, FUNCTION_DIR / name)

    # Runtime label only; credentials never enter this file.
    config = json.loads((SITE / "atoms_config.json").read_text(encoding="utf-8"))
    config["runtime"] = "cloudbase"
    write_text_lf(FUNCTION_DIR / "atoms_config.json", json.dumps(config, ensure_ascii=False, indent=2) + "\n")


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
            info.external_attr = (mode & 0xFFFF) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, path.read_bytes())


def verify_zip() -> None:
    with zipfile.ZipFile(ZIP_PATH) as archive:
        names = archive.namelist()
        if "scf_bootstrap" not in names or "server.py" not in names:
            raise SystemExit("zip 缺少 scf_bootstrap 或 server.py")
        info = archive.getinfo("scf_bootstrap")
        mode = (info.external_attr >> 16) & 0o777
        if mode != 0o755:
            raise SystemExit(f"zip 内 scf_bootstrap 权限异常：{oct(mode)}")
        bootstrap = archive.read("scf_bootstrap")
        if b"\r" in bootstrap or not bootstrap.startswith(b"#!/bin/bash\n"):
            raise SystemExit("zip 内 scf_bootstrap 行尾或 shebang 不正确")
        for name in names:
            lower = name.lower()
            if "__pycache__" in lower or lower.endswith((".pyc", ".zip", ".log")) or ".secrets" in lower:
                raise SystemExit(f"zip 包含不应打包的文件：{name}")


def main() -> int:
    build_function_dir()
    scan_for_secrets()
    zip_function()
    verify_zip()

    print(f"built {FUNCTION_DIR.relative_to(REPO)}")
    for path in sorted(p for p in FUNCTION_DIR.rglob("*") if p.is_file()):
        print(f"  {path.relative_to(FUNCTION_DIR).as_posix():<24} {path.stat().st_size:>7,} bytes")
    print(f"zip   {ZIP_PATH.relative_to(REPO)} ({ZIP_PATH.stat().st_size:,} bytes)")
    print("scf_bootstrap 在 zip 内权限：0755，LF 行尾")
    return 0


if __name__ == "__main__":
    sys.exit(main())
