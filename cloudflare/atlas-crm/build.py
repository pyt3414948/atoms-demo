"""Build the deployable Cloudflare Worker for Atlas CRM.

Inputs (all inside the repo, no credentials):
  * ``cloudflare/atlas-crm/src/worker.js``      worker source template (markers)
  * ``render/atlas-crm/atoms_config.json``       published schema
  * ``render/atlas-crm/{index.html,app.js,styles.css,atoms-sdk.js,favicon.svg}``
                                                 published static site

Output:
  * ``cloudflare/atlas-crm/dist/worker.js``      single ES-module Worker containing
                                                 the runtime, the schema and the
                                                 static site (base64 embedded).

Usage:
    py -3.11 cloudflare/atlas-crm/build.py
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
SRC = HERE / "src" / "worker.js"
DIST = HERE / "dist"
SITE = REPO / "render" / "atlas-crm"

CONFIG_MARKER = "__ATLAS_CONFIG__"
FILES_MARKER = "__ATLAS_STATIC_FILES__"

STATIC_TYPES = {
    "index.html": "text/html; charset=utf-8",
    "app.js": "text/javascript; charset=utf-8",
    "styles.css": "text/css; charset=utf-8",
    "atoms-sdk.js": "text/javascript; charset=utf-8",
    "favicon.svg": "image/svg+xml",
}
# Extra route aliases in addition to "/<name>".
ROUTE_ALIASES = {
    "/": "index.html",
    "/index": "index.html",
    "/index.html": "index.html",
}


def build_config() -> dict:
    config = json.loads((SITE / "atoms_config.json").read_text(encoding="utf-8"))
    config["runtime"] = "cloudflare-workers"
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


def main() -> int:
    source = SRC.read_text(encoding="utf-8")
    if source.count(CONFIG_MARKER) != 1 or source.count(FILES_MARKER) != 1:
        raise SystemExit("worker.js template markers missing or duplicated")
    config = build_config()
    static = build_static()

    output = source.replace(CONFIG_MARKER, json.dumps(config, ensure_ascii=False))
    output = output.replace(
        FILES_MARKER,
        json.dumps(static, ensure_ascii=False, separators=(",", ":")),
    )

    DIST.mkdir(parents=True, exist_ok=True)
    target = DIST / "worker.js"
    target.write_text(output, encoding="utf-8", newline="\n")

    print(f"built {target.relative_to(REPO)} ({target.stat().st_size:,} bytes)")
    for route in sorted(static):
        asset = static[route]
        print(f"  {route:<16} {asset['type']:<28} {len(base64.b64decode(asset['b64'])):>7,} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
