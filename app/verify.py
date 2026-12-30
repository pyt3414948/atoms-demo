"""Deterministic QA verification, pre-publish security scan and SEO deliverables."""

from __future__ import annotations

import html as html_lib
import json
import re
from html.parser import HTMLParser
from pathlib import PurePosixPath

# ---------------------------------------------------------------------------
# HTML inspection
# ---------------------------------------------------------------------------


class _PageParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.ids: list[str] = []
        self.links: list[dict] = []
        self.scripts: list[dict] = []
        self.anchors: list[str] = []
        self.images: list[dict] = []
        self.metas: list[dict] = []
        self.buttons: int = 0
        self.forms: int = 0
        self.inputs: int = 0
        self.title: str = ""
        self._in_title = False
        self.lang: str = ""

    def handle_starttag(self, tag, attrs):
        attr = {k.lower(): (v or "") for k, v in attrs}
        tag = tag.lower()
        if "id" in attr:
            self.ids.append(attr["id"])
        if tag == "html":
            self.lang = attr.get("lang", "")
        elif tag == "title":
            self._in_title = True
        elif tag == "meta":
            self.metas.append(attr)
        elif tag == "link":
            self.links.append(attr)
        elif tag == "script":
            self.scripts.append(attr)
        elif tag == "a" and "href" in attr:
            self.anchors.append(attr["href"])
        elif tag == "img":
            self.images.append(attr)
        elif tag == "button":
            self.buttons += 1
        elif tag == "form":
            self.forms += 1
        elif tag in ("input", "select", "textarea"):
            self.inputs += 1

    def handle_endtag(self, tag):
        if tag.lower() == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._in_title:
            self.title += data


def _parse_html(text: str) -> _PageParser:
    parser = _PageParser()
    try:
        parser.feed(text)
        parser.close()
    except Exception:  # noqa: BLE001 - HTMLParser is lenient; keep what was parsed
        pass
    return parser


# ---------------------------------------------------------------------------
# JavaScript bracket sanity (ignores strings / comments / templates)
# ---------------------------------------------------------------------------
def _js_bracket_balance(code: str) -> tuple[bool, str]:
    stack: list[str] = []
    pairs = {")": "(", "]": "[", "}": "{"}
    i = 0
    n = len(code)
    state = "code"
    quote = ""
    template_depth = 0
    while i < n:
        ch = code[i]
        nxt = code[i + 1] if i + 1 < n else ""
        if state == "code":
            if ch == "/" and nxt == "/":
                state = "line_comment"
                i += 2
                continue
            if ch == "/" and nxt == "*":
                state = "block_comment"
                i += 2
                continue
            if ch in ("'", '"', "`"):
                state = "string"
                quote = ch
                i += 1
                continue
            if ch in "([{":
                stack.append(ch)
            elif ch in ")]}":
                if not stack or stack[-1] != pairs[ch]:
                    return False, f"第 {i + 1} 个字符附近出现不匹配的 “{ch}”"
                stack.pop()
            i += 1
        elif state == "line_comment":
            if ch == "\n":
                state = "code"
            i += 1
        elif state == "block_comment":
            if ch == "*" and nxt == "/":
                state = "code"
                i += 2
                continue
            i += 1
        elif state == "string":
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                state = "code"
            i += 1
    if state == "string":
        return False, "存在未闭合的字符串"
    if state == "block_comment":
        return False, "存在未闭合的块注释"
    if stack:
        return False, f"有 {len(stack)} 个未闭合的 “{stack[-1]}”"
    return True, ""


def _strip_js_for_search(code: str) -> str:
    code = re.sub(r"/\*[\s\S]*?\*/", " ", code)
    code = re.sub(r"(?m)//[^\n]*$", " ", code)
    return code


# ---------------------------------------------------------------------------
# Deterministic verification (David / QA)
# ---------------------------------------------------------------------------
def _issue(check_id: str, severity: str, title: str, detail: str, file: str | None = None) -> dict:
    return {"id": check_id, "severity": severity, "title": title, "detail": detail, "file": file or "", "source": "verifier"}


def _acceptance_status(criterion: str, ctx: dict) -> tuple[str, str]:
    c = criterion.lower()
    code = ctx["code"].lower()
    if any(k in c for k in ("移动", "响应", "手机", "tablet", "mobile", "responsive")):
        ok = ctx["responsive"]
        return ("pass", "已检测到 viewport 与响应式媒体查询") if ok else ("fail", "缺少 viewport 或响应式样式")
    if any(k in c for k in ("登录", "注册", "账号", "身份", "权限", "auth", "login")):
        if ctx["cloud_enabled"] and ctx["auth"] and ("atoms.auth" in code or "register" in code or "login" in code):
            return "pass", "Atoms Cloud 身份验证已接入，运行时提供注册/登录与会话校验"
        if any(k in code for k in ("login", "signin", "登录", "register", "注册")):
            return "pass", "已检测到登录/注册相关代码"
        return "warn", "未检测到明显的身份验证实现，建议人工确认"
    if any(k in c for k in ("数据库", "云", "持久", "保存", "记录", "存储", "同步", "database", "storage")):
        if ctx["cloud_enabled"] and "atoms.db" in code:
            return "pass", "已检测到 Atoms.db 调用，数据写入 Atoms Cloud 本地数据库（SQLite）"
        if "localstorage" in code:
            return "pass", "已检测到 localStorage 持久化逻辑"
        return "warn", "未检测到明确的数据持久化代码，建议人工确认"
    if any(k in c for k in ("seo", "搜索", "元数据", "sitemap", "robots")):
        ok = "robots.txt" in ctx["files"] and "sitemap.xml" in ctx["files"] and "og:title" in code
        return ("pass", "已生成 robots.txt、sitemap.xml、Open Graph 与 JSON-LD") if ok else ("warn", "SEO 资产将在发布前由 Sarah 处理")
    if any(k in c for k in ("按钮", "点击", "交互", "拖拽", "筛选", "搜索", "切换", "播放", "计时", "游戏", "计算", "form", "button")):
        if ctx["interactive"]:
            return "pass", "已检测到事件监听与可交互控件"
        return "fail", "页面包含控件但未检测到交互逻辑"
    if any(k in c for k in ("导出", "下载", "上传", "导入", "csv")):
        if any(k in code for k in ("blob", "download", "filereader", "type=\"file\"", "type='file'")):
            return "pass", "已检测到文件导入/导出相关实现"
        return "warn", "未检测到明确的上传/导出实现，建议人工确认"
    return "pass", "基础验证通过（业务细节建议人工抽查）"


def verify_project(files: dict[str, str], artifacts: dict | None = None, cloud: dict | None = None) -> dict:
    artifacts = artifacts or {}
    files = files or {}
    checks: list[dict] = []
    issues: list[dict] = []

    def add(cid: str, label: str, status: str, detail: str, severity: str = "medium", file: str | None = None):
        checks.append({"id": cid, "label": label, "status": status, "detail": detail, "file": file or ""})
        if status == "fail":
            issues.append(_issue(cid, severity, label, detail, file))
        elif status == "warn":
            issues.append(_issue(cid, "low", label, detail, file))

    html = files.get("index.html")
    if not html or not html.strip():
        add("entry", "入口文件 index.html", "fail", "缺少 index.html 或内容为空", "high", "index.html")
        return {"passed": False, "score": 0, "checks": checks, "issues": issues, "acceptance": [], "summary": "缺少可运行的入口文件"}

    page = _parse_html(html)
    html_ids = set(page.ids)
    duplicate_ids = sorted({i for i in page.ids if page.ids.count(i) > 1})
    if duplicate_ids:
        add("ids", "HTML ID 唯一性", "warn", f"发现重复 ID：{', '.join(duplicate_ids[:6])}", file="index.html")
    else:
        add("ids", "HTML ID 唯一性", "pass", "未发现重复 ID")

    # Local stylesheet / script references resolve to existing files.
    missing_assets: list[str] = []
    for link in page.links:
        href = (link.get("href") or "").strip()
        if link.get("rel", "").lower() == "stylesheet" and href and not re.match(r"^(https?:|data:|//)", href, re.I):
            target = href.split("?")[0].split("#")[0].lstrip("./")
            if target and target not in files:
                missing_assets.append(target)
    for script in page.scripts:
        src = (script.get("src") or "").strip()
        if src and not re.match(r"^(https?:|data:|//)", src, re.I):
            target = src.split("?")[0].split("#")[0].lstrip("./")
            if target and target not in files:
                missing_assets.append(target)
    if missing_assets:
        add("assets", "本地资源引用", "fail", f"HTML 引用了不存在的文件：{', '.join(sorted(set(missing_assets)))}", "high", "index.html")
    else:
        add("assets", "本地资源引用", "pass", "样式与脚本引用均可解析")

    # Missing fragment targets are a warning, not a hard failure (JS may handle them).
    missing_anchors = []
    for href in page.anchors:
        if href.startswith("#") and len(href) > 1 and not href.startswith("#/"):
            if href[1:] not in html_ids:
                missing_anchors.append(href)
    if missing_anchors:
        add("anchors", "页面锚点", "warn", f"发现指向不存在 ID 的锚点：{', '.join(sorted(set(missing_anchors))[:6])}", file="index.html")
    else:
        add("anchors", "页面锚点", "pass", "页内锚点均可定位")

    script_texts = []
    inline_scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html, flags=re.I)
    script_texts.extend(inline_scripts)
    for path, content in files.items():
        if path.endswith(".js") or path.endswith(".mjs"):
            script_texts.append(content)
    all_js = "\n".join(script_texts)
    js_search = _strip_js_for_search(all_js)
    inline_handlers = bool(re.search(r"\son[a-z]+\s*=\s*[\"']", html, flags=re.I))
    interactive = bool(re.search(r"addEventListener\s*\(", js_search)) or inline_handlers or bool(re.search(r"onclick\s*=", all_js))
    controls = page.buttons + page.forms + page.inputs
    if controls and not interactive:
        add("interactive", "交互逻辑", "fail", f"页面有 {page.buttons} 个按钮、{page.forms} 个表单，但没有检测到任何事件监听", "high", "index.html")
    else:
        add("interactive", "交互逻辑", "pass", "已检测到事件监听与页面控件" if controls else "静态展示页，无未绑定控件")

    responsive = any("viewport" in " ".join(f"{k}={v}" for k, v in m.items()).lower() for m in page.metas) and (
        "@media" in "\n".join(v for k, v in files.items() if k.endswith(".css") or k.endswith(".html"))
    )
    if not responsive:
        add("responsive", "响应式布局", "fail", "缺少 viewport 声明或 @media 响应式样式", "medium", "index.html")
    else:
        add("responsive", "响应式布局", "pass", "已配置 viewport 与响应式断点")

    # JS syntax sanity per JS file.
    js_files = [(p, c) for p, c in files.items() if p.endswith(".js") or p.endswith(".mjs")]
    bad_js = []
    for path, content in js_files:
        if not content.strip():
            bad_js.append(f"{path}（空文件）")
            continue
        ok, reason = _js_bracket_balance(content)
        if not ok:
            bad_js.append(f"{path}（{reason}）")
    if bad_js:
        add("js_syntax", "JavaScript 结构检查", "warn", "；".join(bad_js[:4]), file=js_files[0][0] if js_files else None)
    else:
        add("js_syntax", "JavaScript 结构检查", "pass", f"{len(js_files)} 个脚本括号与字符串闭合正常")

    # Placeholder / unfinished markers.
    markers = []
    for path, content in files.items():
        if path.lower() == "readme.md":
            continue
        # Case-sensitive for code markers so HTML `placeholder=` attributes and
        # status keys like "todo" are not mistaken for unfinished work.
        match = re.search(r"\b(TODO|FIXME|PLACEHOLDER)\b|[Ll][Oo][Rr][Ee][Mm] [Ii][Pp][Ss][Uu][Mm]", content)
        if match:
            markers.append(f"{path}: {match.group(0)}")
    if markers:
        add("placeholders", "未完成标记", "fail", f"发现占位/未完成标记：{'; '.join(markers[:4])}", "medium")
    else:
        add("placeholders", "未完成标记", "pass", "未发现 TODO / FIXME / PLACEHOLDER 等未完成标记")

    # Basics: title, lang, alt text.
    if page.title.strip() and page.lang.lower().startswith("zh"):
        add("semantics", "页面语义", "pass", "存在标题与 lang 声明")
    elif page.title.strip():
        add("semantics", "页面语义", "warn", "页面缺少 lang 属性（建议声明页面语言）", file="index.html")
    else:
        add("semantics", "页面语义", "fail", "页面缺少 <title>", "medium", "index.html")
    imgs_no_alt = [img.get("src", "?") for img in page.images if "alt" not in img]
    if imgs_no_alt:
        add("img_alt", "图片替代文本", "warn", f"{len(imgs_no_alt)} 张图片缺少 alt 属性", file="index.html")

    # Cloud wiring check.
    cloud_enabled = bool(isinstance(cloud, dict) and cloud.get("enabled"))
    code_blob = (html + "\n" + all_js).lower()
    if cloud_enabled:
        uses_sdk = "atoms.db" in code_blob or "atoms.auth" in code_blob
        if uses_sdk:
            add("cloud_sdk", "Atoms Cloud 接入", "pass", "前端通过 window.Atoms SDK 调用认证/数据集合")
        else:
            add("cloud_sdk", "Atoms Cloud 接入", "fail", "已启用云后端，但代码中没有调用 Atoms.auth / Atoms.db", "high")
        missing_collections = [
            c["name"]
            for c in cloud.get("collections", [])
            if c["name"] not in code_blob
        ]
        if missing_collections:
            add("cloud_collections", "数据集合使用", "warn", f"以下集合未在前端代码中出现：{', '.join(missing_collections)}")

    # No unexpected server-side execution hooks in static files.
    if re.search(r"<script[^>]+src=[\"']https?://", html, flags=re.I):
        add("external_scripts", "外部脚本", "warn", "页面加载了外部脚本，发布前请确认来源可信", file="index.html")

    failed = [c for c in checks if c["status"] == "fail"]
    warned = [c for c in checks if c["status"] == "warn"]
    score = max(0, 100 - len(failed) * 20 - len(warned) * 5)
    passed = not failed

    # Acceptance criteria heuristic mapping.
    stories = (artifacts.get("prd") or {}).get("stories") or []
    ctx = {
        "files": files,
        "code": html + "\n" + all_js,
        "cloud_enabled": cloud_enabled,
        "auth": bool(cloud_enabled and cloud.get("auth")),
        "responsive": responsive,
        "interactive": interactive,
    }
    acceptance: list[dict] = []
    for story in stories:
        sid = story.get("id") or "US"
        title = story.get("title") or story.get("want") or "验收项"
        criteria = story.get("acceptance") or []
        if not isinstance(criteria, list):
            criteria = [str(criteria)]
        for idx, criterion in enumerate(criteria[:4]):
            status, evidence = _acceptance_status(str(criterion), ctx)
            acceptance.append({"story": sid, "title": title, "criterion": str(criterion), "status": status, "evidence": evidence})
    if not stories:
        acceptance.append({"story": "US-1", "title": "页面可运行与可交互", "criterion": "页面可正常加载并响应主要交互", "status": "pass" if passed else "fail", "evidence": "静态验证通过" if passed else "存在未通过的验证项"})

    return {
        "passed": passed,
        "score": score,
        "checks": checks,
        "issues": issues,
        "acceptance": acceptance,
        "summary": f"{sum(1 for c in checks if c['status'] == 'pass')}/{len(checks)} 项检查通过，得分 {score}",
    }


# ---------------------------------------------------------------------------
# Pre-publish security scan
# ---------------------------------------------------------------------------
SECRET_PATTERNS = [
    (re.compile(r"sk-[A-Za-z0-9_-]{16,}"), "疑似 OpenAI / 兼容接口 API Key"),
    (re.compile(r"AKIA[0-9A-Z]{16}"), "疑似 AWS Access Key"),
    (re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"), "疑似私钥"),
    (re.compile(r"(?i)(?:api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*[\"'][A-Za-z0-9_\-]{16,}[\"']"), "疑似硬编码密钥"),
]


def security_scan(files: dict[str, str], artifacts: dict | None = None, cloud: dict | None = None) -> dict:
    files = files or {}
    cloud = cloud or {}
    issues: list[dict] = []
    checked = 0

    def add(severity: str, file: str, title: str, detail: str, fix: str = ""):
        issues.append({"id": f"sec_{len(issues) + 1}", "severity": severity, "file": file, "title": title, "detail": detail, "fix": fix})

    for path, content in sorted(files.items()):
        if path.lower() == "readme.md" or not isinstance(content, str):
            continue
        checked += 1
        low = content.lower()
        for pattern, label in SECRET_PATTERNS:
            matches = pattern.findall(content)
            if matches:
                add("high", path, f"疑似敏感凭据泄露：{label}", f"文件中出现 {len(matches)} 处疑似密钥字符串，请立即移除并轮换密钥。", "移除硬编码凭据，改用环境变量或 Atoms Cloud 密钥。")
        if path.endswith((".html", ".htm", ".js", ".mjs")):
            code = re.sub(r"/\*[\s\S]*?\*/", " ", content)
            code = re.sub(r"(?m)//[^\n]*$", " ", code)
            dangerous = [
                (r"\beval\s*\(", "使用了 eval()"),
                (r"\bnew\s+Function\s*\(", "使用了 new Function()"),
                (r"\bdocument\.write\s*\(", "使用了 document.write()"),
            ]
            for regex, message in dangerous:
                if re.search(regex, code):
                    add("high", path, f"不安全代码：{message}", "动态执行字符串会放大 XSS 风险，发布前应替换为安全实现。", f"移除或替换 {message} 的实现。")
            if path.endswith((".html", ".htm")):
                for match in re.finditer(r"<script\b[^>]*\bsrc\s*=\s*[\"'](http://[^\"']+)", content, flags=re.I):
                    add("high", path, "混合内容：通过 HTTP 加载脚本", f"外部脚本 {match.group(1)} 使用明文 HTTP，可能被中间人篡改。", "改用 HTTPS 或本地打包脚本。")
                for match in re.finditer(r"target\s*=\s*[\"']_blank[\"'](?![^>]*rel\s*=\s*[\"'][^\"']*noopener)", content, flags=re.I):
                    add("medium", path, "新窗口链接缺少 noopener", "target=\"_blank\" 建议同时设置 rel=\"noopener noreferrer\"，防止反向标签劫持。", "为外链补充 rel=\"noopener noreferrer\"。")
                    break
                if re.search(r"<form\b[^>]*\baction\s*=\s*[\"']http://", content, flags=re.I):
                    add("high", path, "表单提交到明文 HTTP", "表单 action 使用 HTTP，用户输入可能以明文传输。", "将表单提交地址改为 HTTPS。")

    html = files.get("index.html", "")
    if html:
        page = _parse_html(html)
        meta_names = {m.get("name", "").lower() for m in page.metas}
        if "viewport" not in meta_names:
            add("medium", "index.html", "缺少 viewport 元数据", "移动端将按桌面宽度缩放显示。", "在 <head> 中加入 viewport meta。")
        if "description" not in meta_names:
            add("low", "index.html", "缺少页面描述", "搜索引擎无法展示页面摘要。", "由 Sarah 补充 meta description。")
        if "content-security-policy" not in " ".join(
            f"{k}={v}" for m in page.metas if m.get("http-equiv", "").lower() == "content-security-policy" for k, v in m.items()
        ).lower():
            add("low", "index.html", "未设置 Content-Security-Policy", "静态站点可通过 CSP 进一步降低脚本注入风险（演示项目默认未配置）。", "可在服务端响应头或 meta 中按需添加 CSP。")

    if isinstance(cloud, dict) and cloud.get("enabled"):
        for col in cloud.get("collections", []):
            if col.get("public_write") and not col.get("auth_required"):
                add("medium", "cloud.json", f"集合「{col.get('label') or col.get('name')}」允许匿名写入", "public_write=true 意味着任何人都能创建记录，请确认这是有意设计。", "将该集合的 public_write 设为 false，或启用登录要求。")
        if cloud.get("collections") and not cloud.get("auth"):
            add("medium", "cloud.json", "数据集合未启用身份验证", "集合可被访问但未开启 Atoms Cloud 登录保护。", "启用 auth 并为集合设置 auth_required=true。")

    high = [i for i in issues if i["severity"] == "high"]
    medium = [i for i in issues if i["severity"] == "medium"]
    return {
        "passed": not high,
        "issues": issues,
        "checked_files": checked,
        "summary": "Security checked · 未发现高风险问题" if not high else f"发现 {len(high)} 个高风险、{len(medium)} 个中风险问题",
    }


# ---------------------------------------------------------------------------
# Sarah (SEO): inject metadata/structured data + robots.txt + sitemap.xml
# ---------------------------------------------------------------------------
SEO_START = "<!-- atoms-seo:start -->"
SEO_END = "<!-- atoms-seo:end -->"


def _clean_desc(text: str, limit: int = 155) -> str:
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    return text[:limit]


def apply_seo_assets(files: dict[str, str], artifacts: dict | None, *, title: str, brand: str, cloud: dict | None = None) -> tuple[dict[str, str], list[str], dict]:
    artifacts = artifacts or {}
    out = dict(files)
    changed: list[str] = []
    html = out.get("index.html")
    if not html:
        return out, changed, {"files_added": [], "files_modified": [], "checks": [], "keywords": []}

    # Remove a previous SEO block first so rebuilds stay idempotent and the
    # injected description is not mistaken for the page's own description.
    html = re.sub(r"\n?" + re.escape(SEO_START) + r"[\s\S]*?" + re.escape(SEO_END) + r"\n?", "", html)
    page = _parse_html(html)
    existing_desc = ""
    for meta in page.metas:
        if meta.get("name", "").lower() == "description" and meta.get("content"):
            existing_desc = meta["content"].strip()
            break
    prd = artifacts.get("prd") or {}
    meta_desc = _clean_desc(existing_desc or prd.get("problem") or prd.get("summary") or f"{brand}：{title}，由 Atoms AI 团队规划、构建与验证。")
    seo_plan = artifacts.get("seo") or {}
    research = artifacts.get("research") or {}
    raw_keywords = seo_plan.get("keywords") or research.get("keywords") or []
    if not isinstance(raw_keywords, list):
        raw_keywords = []
    keywords = [str(k).strip() for k in raw_keywords if str(k).strip()][:8]
    if not keywords:
        keywords = [brand, title, "官方网站", "产品体验"]
    page_title = page.title.strip() or f"{brand} — {title}"
    is_app = bool(isinstance(cloud, dict) and cloud.get("enabled")) or (artifacts.get("task_brief") or {}).get("app_type") in ("Web 应用", "工具", "SaaS", "CRM")
    schema_type = "SoftwareApplication" if is_app else "WebSite"
    site_url = "https://atoms.local/"

    ld = {
        "@context": "https://schema.org",
        "@type": schema_type,
        "name": brand,
        "description": meta_desc,
        "url": site_url,
    }
    if is_app:
        ld["applicationCategory"] = "BusinessApplication"
        ld["operatingSystem"] = "Web"
    ld_json = json.dumps(ld, ensure_ascii=False).replace("</", "<\\/")
    attr_desc = html_lib.escape(meta_desc, quote=True)
    attr_title = html_lib.escape(page_title, quote=True)
    block = (
        f"\n{SEO_START}\n"
        f'<meta property="og:type" content="website">\n'
        f'<meta property="og:title" content="{attr_title}">\n'
        f'<meta property="og:description" content="{attr_desc}">\n'
        f'<meta name="twitter:card" content="summary_large_image">\n'
        f'<meta name="twitter:title" content="{attr_title}">\n'
        f'<meta name="twitter:description" content="{attr_desc}">\n'
        + (f'<meta name="description" content="{attr_desc}">\n' if not existing_desc else "")
        + f'<meta name="keywords" content="{html_lib.escape(", ".join(keywords), quote=True)}">\n'
        f'<link rel="canonical" href="{site_url}">\n'
        f'<script type="application/ld+json">{ld_json}</script>\n'
        f"{SEO_END}\n"
    )
    if re.search(r"</head\s*>", html, flags=re.I):
        html = re.sub(r"</head\s*>", lambda m: block + m.group(0), html, count=1, flags=re.I)
    elif re.search(r"<body\b", html, flags=re.I):
        html = re.sub(r"<body\b", lambda m: block + m.group(0), html, count=1, flags=re.I)
    else:
        html = block + html
    if html != files.get("index.html"):
        out["index.html"] = html
        changed.append("index.html")

    robots = "User-agent: *\nAllow: /\nSitemap: https://atoms.local/sitemap.xml\n"
    sitemap = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        "  <url>\n    <loc>https://atoms.local/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n"
        "</urlset>\n"
    )
    added: list[str] = []
    for name, content in (("robots.txt", robots), ("sitemap.xml", sitemap)):
        if out.get(name) != content:
            if name not in out:
                added.append(name)
            else:
                changed.append(name)
            out[name] = content

    checks = [
        {"label": "标题标签", "status": "pass", "detail": page_title},
        {"label": "Meta Description", "status": "pass" if (existing_desc or meta_desc) else "warn", "detail": "已保留现有页面描述" if existing_desc else "已根据 PRD 自动生成"},
        {"label": "Open Graph / Twitter Card", "status": "pass", "detail": "已注入社交分享元数据"},
        {"label": "结构化数据", "status": "pass", "detail": f"JSON-LD {schema_type}"},
        {"label": "robots.txt & sitemap.xml", "status": "pass", "detail": "已生成并随项目一起发布"},
        {"label": "规范链接 Canonical", "status": "pass", "detail": "指向本地发布占位域名（发布后可替换为真实域名）"},
    ]
    seo = {
        "title": page_title,
        "description": meta_desc,
        "keywords": keywords,
        "schema_type": schema_type,
        "files_added": sorted(set(added)),
        "files_modified": sorted(set(changed) - {"robots.txt", "sitemap.xml"}),
        "checks": checks,
        "summary": f"注入 {len(checks)} 类 SEO 元数据，新增 {len(added)} 个文件",
    }
    return out, sorted(set(changed + added)), seo
