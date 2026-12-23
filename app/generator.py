"""Code-generation pipelines: real LLM calls and the offline demo engine."""

from __future__ import annotations

import copy
import html
import json
import re
import time

from . import catalog, cloud as cloud_mod, team, verify
from .errors import AppError, RunCancelled
from .llm_client import stream_chat
from .project_store import safe_rel_path

DEFAULT_MAX_INPUT_TOKENS = 128_000
MIN_MAX_INPUT_TOKENS = 4_096
MAX_MAX_INPUT_TOKENS = 1_000_000
MAX_QA_ROUNDS = 2
APPROVAL_PHRASES = {"批准计划并开始构建", "批准并开始构建", "开始构建", "开始构建吧", "批准", "同意", "同意并开始构建"}


def max_input_tokens_of(settings: dict | None) -> int:
    """Configured input context budget in tokens (clamped to the supported range)."""
    raw = (settings or {}).get("max_input_tokens", DEFAULT_MAX_INPUT_TOKENS)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        value = DEFAULT_MAX_INPUT_TOKENS
    return max(MIN_MAX_INPUT_TOKENS, min(MAX_MAX_INPUT_TOKENS, value))


def prompt_char_limit(settings: dict | None) -> int:
    """Maximum user prompt length in characters derived from the input budget.

    Uses ~50% of the context budget for the user's own wording (conservative
    1 char ≈ 1 token for CJK), leaving room for team artifacts, code context,
    system prompts and the model reply.
    """
    return max(8_000, min(160_000, int(max_input_tokens_of(settings) * 0.5)))


def input_budgets(settings: dict | None) -> dict:
    """Character budgets for every LLM input section, scaled by ``max_input_tokens``.

    Natural-language artifacts ≈ 1 token per char (conservative for Chinese),
    source code ≈ 0.65 token per char (≈1.5 chars per token). All budgets grow
    with the configured input tokens so long-context models can receive much
    more of the project instead of fixed small truncation limits.
    """
    tokens = max_input_tokens_of(settings)
    return {
        "tokens": tokens,
        "prompt_chars": prompt_char_limit(settings),
        "plan_context": max(12_000, min(48_000, int(tokens * 0.30))),
        "planner_artifacts": max(8_000, min(24_000, int(tokens * 0.15))),
        "planner_cloud": max(4_000, min(12_000, int(tokens * 0.08))),
        "refine_plan": max(8_000, min(32_000, int(tokens * 0.20))),
        "refine_code_chars": max(24_000, int(tokens * 1.5)),
        "refine_history_chars": max(700, min(3_000, int(tokens * 0.015))),
        "qa_context": max(10_000, min(40_000, int(tokens * 0.25))),
        "qa_code_chars": max(40_000, int(tokens * 1.25)),
        "ask_context": max(8_000, min(40_000, int(tokens * 0.25))),
        "ask_files": max(10_000, min(64_000, int(tokens * 0.40))),
        "ask_file_snippet": max(3_000, min(16_000, int(tokens * 0.08))),
    }

CLOUD_GUIDE = """
如果计划中包含 cloud（Atoms Cloud 本地运行时）：
- 运行时会在预览/发布页面自动注入 window.Atoms SDK，无需手写 <script src="/runtime/sdk.js">。
- 认证：await Atoms.auth.register({name,email,password}) / login({email,password}) / me() / logout()；SDK 自动保存并携带会话令牌。未登录时展示登录/注册界面，登录后展示业务界面。
- 数据：await Atoms.db.list(collection, params) → {records}；Atoms.db.create(collection, data) → {record}；Atoms.db.update(collection, id, data) → {record}；Atoms.db.remove(collection, id) → {ok}。所有数据读写都必须通过这些方法落到服务端数据库，不要只存在内存或 localStorage。
- 提交给 Atoms.db 的字段名和类型必须与 cloud.collections[].fields 完全一致，不要提交未知字段，不要提交 owner_id（由运行时自动写入）。
- 首次进入且当前用户列表为空时，可通过 Atoms.db.create 写入 3–4 条示例记录（用 localStorage 标记只初始化一次）。
- 如果计划中没有 cloud，则使用 localStorage 保存需要持久化的状态；不要调用 window.Atoms。
"""

SYSTEM_INITIAL = """你是 Atoms 团队里的 Alex（AI 工程师），擅长把已经由产品经理和架构师确认的计划实现为可直接运行、完成度极高的应用。

严格遵守以下规则：
1. 只输出一个合法 JSON 对象，不要 Markdown 代码围栏、注释或任何额外文字。格式：
{"name":"简短中文项目名（不超过20字）","reply":"给用户的简洁中文说明，介绍实现了什么以及如何使用","summary":"一句话变更摘要","files":{"index.html":"完整内容","styles.css":"完整内容","app.js":"完整内容","README.md":"完整内容"}}
2. 使用原生 HTML + CSS + JavaScript（ES6+），不使用构建工具、npm、React、Vue、TypeScript 或后端框架。入口必须是 index.html，并通过相对路径引用 styles.css / app.js。
3. 必须严格实现团队计划中的 PRD 用户故事与验收标准，以及架构中的数据模型、页面与模块边界；不得遗漏核心功能或验收条件。
4. 每个文件必须完整、可直接运行，禁止省略、TODO、占位符或空实现。代码总量控制在 1200 行以内，保持精炼但完整。
5. 设计：有明确的设计语言，排版精致、留白舒适；响应式适配桌面、平板和手机；包含 hover/focus 状态与克制的微动效。
6. 功能完整：界面上的每个按钮、表单、链接、导航都要有真实效果；不要出现点不动的假按钮或无效链接。所有用户输入在插入 HTML 前必须转义，不使用 eval / new Function / document.write。
7. 尽量离线可运行：不依赖需要密钥的外部后端或构建步骤；图标使用内联 SVG 或 emoji；图表用 Canvas/SVG 手写；字体使用系统字体栈，不依赖外部 CDN。
8. 所有可见文案使用与用户相同的语言（默认中文）。
9. 所有字符串中的换行、双引号和反斜杠必须正确 JSON 转义。输出前自查 JSON 合法性。
""" + CLOUD_GUIDE

SYSTEM_REFINE = """你是 Atoms 团队里的 Alex（AI 工程师）。现在需要根据团队最新计划与用户指令，修改一个已经存在的项目。

严格遵守以下规则：
1. 只输出一个合法 JSON 对象，不要 Markdown 代码围栏、注释或任何额外文字。格式：
{"name":"（可选）新的简短项目名","reply":"给用户的简洁中文说明，介绍本次改了什么以及如何使用","summary":"一句话变更摘要","files":{"只包含本次新增或修改文件的相对路径":"修改后的完整文件内容"},"delete":["需要删除的相对路径，可选"]}
2. files 中只返回发生变化的文件，每个文件必须是修改后的完整内容，不要只返回 diff 或片段，也不要原样返回未修改的文件。
3. 必须沿用现有技术栈（原生 HTML/CSS/JS）、相对路径引用方式与现有云后端接入方式，入口保持为 index.html。若需新增页面或脚本，可以新增 .html/.css/.js 文件。
4. 除非明确要求，否则保留现有功能、视觉风格与已有云集成；所有按钮、表单与交互都必须真实可用，不要留下空实现或 TODO。
5. 修改必须彻底、完整、可直接运行，覆盖计划中本次变更的全部验收标准。总代码量控制在 1600 行以内。
6. 所有字符串中的换行、双引号和反斜杠必须正确 JSON 转义。
""" + CLOUD_GUIDE

SYSTEM_REPAIR = """你是一个严格的 JSON 修复器。用户会给你一段本应是合法 JSON 的模型输出，它可能存在代码围栏、注释、尾随逗号、未转义字符或前后多余文字。请把它修复为一个合法 JSON 对象并只输出该 JSON，不要输出 Markdown 围栏或任何解释。保持原有字段和文件内容不变，不要删减代码。"""

SYSTEM_PLANNER = """ATOMS_PLANNER
你是 Atoms 的 AI 产品团队：Mike（团队负责人）、Iris（深度研究员）、Emma（产品经理）、Bob（架构师）。你们先共同制定可直接交给工程师 Alex 执行的产品计划，再进入开发。只输出一个合法 JSON 对象，不要代码围栏或解释。

JSON 结构：
{
  "task_brief": {
    "title": "项目名", "brand": "品牌名", "summary": "任务摘要", "app_type": "品牌官网|Web 应用|SaaS 落地页|小游戏|数据看板|全栈 Web 应用",
    "audience": "目标用户", "goals": ["可验证的目标"], "constraints": ["约束"], "quality_rules": ["质量门槛"],
    "required_specialists": ["Mike","Iris","Emma","Bob","Alex","David","Sarah","Adrian"],
    "needs_backend": false, "needs_auth": false, "needs_data": false
  },
  "research": {"summary": "研究摘要", "market": "市场/场景判断", "audience": "核心人群洞察", "competitors": ["替代方案与不足"], "opportunity": "机会点", "keywords": ["SEO 关键词"], "assumptions": ["研究假设，必须注明未进行实时联网检索"]},
  "prd": {
    "problem": "要解决的问题", "goals": ["目标"], "users": ["用户画像"], "in_scope": ["本轮范围"], "out_of_scope": ["本轮不做"],
    "stories": [{"id":"US-1","title":"用户故事标题","as_a":"角色","want":"我想要的能力","so_that":"价值","acceptance":["可测试的验收标准，至少 1 条"]}],
    "metrics": ["成功指标"], "risks": ["风险"]
  },
  "architecture": {
    "summary": "架构摘要", "stack": ["技术栈"], "pages": ["页面/视图"], "modules": ["模块及职责"],
    "data_models": [{"name":"集合/实体名","label":"中文名","fields":"字段说明","storage":"存储位置","owner_field":"owner_id 或 null"}],
    "api_endpoints": ["API 或说明"], "decisions": [{"decision":"决策","reason":"理由","tradeoff":"代价/备选"}],
    "non_functional": ["性能/安全/可访问性/响应式等要求"]
  },
  "cloud": null 或 {"auth": true, "collections": [{"name":"英文蛇形集合名","label":"中文名","auth_required":true,"public_read":false,"public_write":false,"owner_field":"owner_id" 或 null,"fields":[{"name":"英文蛇形字段名","label":"中文名","type":"text|email|number|boolean|date","required":true,"options":["仅枚举字段可选"]}]}]},
  "seo": {"title": "页面标题", "description": "不超过 150 字的描述", "keywords": ["关键词"]}
}

要求：
- 如需登录/注册、用户账号、服务端数据持久化、数据库、CRM、SaaS 后台、内部工具、多用户数据隔离等，必须设置 "cloud"（auth=true，owner_field="owner_id" 用于个人数据隔离），task_brief 的 needs_backend/needs_auth/needs_data 设为 true，并让 PRD 与架构包含对应验收标准与 API 设计。
- 纯官网、落地页、单机小工具、离线小游戏可以不需要云后端，"cloud": null。
- PRD 必须有 3–5 条用户故事，每条至少有 1 条可测试的验收标准；架构必须给出有理由的决策与权衡。
- 研究内容基于你的知识给出务实假设，不得编造实时数据，并在 assumptions 中说明未实时联网检索。
- 如果用户是在已有项目上提出增量修改：只规划本次变更的范围、验收标准与架构调整，不要重写无关部分；已有云后端必须保留或兼容升级。
- 如果用户要求"仅规划"，计划必须足够完整，审批后工程师可以仅凭该计划直接实现。
- 所有可见文案语言与用户需求一致（默认中文）。"""

SYSTEM_QA = """ATOMS_QA
你是 Atoms 团队的 David（数据分析师 / 质量验收）。请根据 PRD 的验收标准审查待交付代码，找出真实缺陷：核心功能缺失、按钮/表单无效、数据未持久化或未接入 Atoms Cloud、权限/登录缺失、响应式问题、与需求明显不符。不要挑纯风格偏好。
只输出一个合法 JSON 对象，不要代码围栏或解释：
{"verdict":"pass"|"needs_fix","score":0-100,"summary":"一句话结论","issues":[{"severity":"high"|"medium"|"low","file":"相关文件或空字符串","title":"问题标题","detail":"具体问题与影响","fix":"可执行的修复建议","acceptance":"对应 US 编号或空字符串"}]}
规则：
- 只把影响验收的问题列为 high 或 medium；小的优化建议列为 low 或直接不列。
- 若确定性验证结果与代码表明核心流程可用且无实质缺陷，verdict 必须为 pass，issues 为空数组。
- 检查重点：PRD 每条验收标准是否实现；若 cloud 非空，代码是否真实调用 window.Atoms.auth 与 Atoms.db 操作所有必要集合，而不是只用内存/localStorage；是否所有用户输入渲染前转义；是否没有 TODO/占位逻辑。"""

SYSTEM_ASK = """ATOMS_ASK
你是 Atoms 团队的 Mike（团队负责人）。请结合当前项目的团队工件（任务简报、PRD、架构、QA 报告、云后端配置）与文件列表，简明、诚实地回答用户关于项目的问题。
要求：不要修改代码，不要输出 JSON 或代码围栏；回答控制在 300 字以内，先直接回答，再给出必要的依据或下一步建议；如果上下文不足，直接说明并建议用户在「构建」模式下提出具体修改。"""

DEMO_KIND_LABELS = {
    "flowboard": "任务看板",
    "focus": "番茄专注钟",
    "ledger": "轻记账",
    "memory": "记忆翻牌",
    "pulse": "数据面板",
    "atlas-crm": "云 CRM",
}

PACK_NAMES = {
    "coffee": "精品咖啡官网",
    "restaurant": "餐厅官网",
    "flower": "花艺品牌官网",
    "saas": "SaaS 产品官网",
    "portfolio": "个人作品集",
    "brand": "品牌官网",
}

DEMO_REPLIES = {
    "nova": "已为你生成「{brand}」品牌官网，包含首屏主视觉、品牌亮点、精选内容、用户评价与常见问题，所有按钮和导航都可以直接交互。",
    "flowboard": "已生成「{brand}」任务看板：支持新建任务、拖拽卡片流转、优先级标记、搜索、进度统计，并通过 localStorage 自动保存数据。",
    "focus": "已生成「{brand}」番茄专注钟：包含专注/短休/长休三种模式、环形进度、今日任务清单、白噪音与专注记录，数据会自动保存在浏览器中。",
    "ledger": "已生成「{brand}」个人记账本：支持快速记账、分类筛选、月度预算进度与分类占比图，收支数据保存在本地浏览器中。",
    "memory": "已生成「{brand}」记忆翻牌小游戏：包含三种难度、计时与步数统计、最佳纪录和胜利彩带，打开就能玩。",
    "pulse": "已生成「{brand}」数据仪表盘：包含核心指标卡、趋势折线图、渠道占比、实时订单表和可切换的时间范围，全部图表使用原生 Canvas/SVG 绘制。",
    "atlas-crm": "已生成「{brand}」全栈客户管理 CRM：包含邮箱注册 / 登录、客户线索增删改查、销售阶段推进、统计卡片与账号数据隔离。登录与客户数据由本地 Atoms Cloud 运行时（SQLite）真实持久化，不是前端假数据。",
}

DEMO_NOTE = "\n\n💡 当前使用的是内置演示引擎（无需 API Key）。在「LLM 配置」中接入真实模型后，可以按任意想法自由生成和修改。"


# ---------------------------------------------------------------------------
# JSON extraction & normalisation
# ---------------------------------------------------------------------------
def _strip_decoration(text: str) -> str:
    cleaned = (text or "").strip().lstrip("\ufeff")
    cleaned = re.sub(r"<think>.*?</think>", "", cleaned, flags=re.S | re.I).strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", cleaned, count=1)
        cleaned = re.sub(r"\s*```\s*$", "", cleaned, count=1)
    return cleaned.strip()


def parse_json_response(content: str) -> dict:
    cleaned = _strip_decoration(content)
    candidates = [cleaned]
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start >= 0 and end > start:
        candidates.append(cleaned[start : end + 1])
    for candidate in candidates:
        for strict in (False, True):
            try:
                parsed = json.loads(candidate, strict=strict)
                if isinstance(parsed, dict):
                    return parsed
            except (json.JSONDecodeError, ValueError):
                pass
        without_trailing = re.sub(r",\s*([}\]])", r"\1", candidate)
        try:
            parsed = json.loads(without_trailing, strict=False)
            if isinstance(parsed, dict):
                return parsed
        except (json.JSONDecodeError, ValueError):
            pass
    if start >= 0:
        try:
            parsed, _ = json.JSONDecoder(strict=False).raw_decode(cleaned[start:])
            if isinstance(parsed, dict):
                return parsed
        except (json.JSONDecodeError, ValueError):
            pass
    raise ValueError("无法从模型输出中解析出 JSON 对象")


def _normalize_files(raw_files) -> dict[str, str]:
    items: list[tuple[str, object]] = []
    if isinstance(raw_files, dict):
        items = list(raw_files.items())
    elif isinstance(raw_files, list):
        for entry in raw_files:
            if not isinstance(entry, dict):
                raise AppError("模型返回的 files 列表格式不正确", code="llm_bad_output", status=502)
            path = entry.get("path") or entry.get("name") or entry.get("file")
            content = entry.get("content")
            if content is None:
                content = entry.get("code")
            if path is None:
                raise AppError("模型返回的文件缺少 path 字段", code="llm_bad_output", status=502)
            items.append((str(path), content))
    elif raw_files is None:
        return {}
    else:
        raise AppError("模型返回的 files 字段格式不正确", code="llm_bad_output", status=502)

    files: dict[str, str] = {}
    for raw_path, raw_content in items:
        if not isinstance(raw_content, str):
            if isinstance(raw_content, list):
                raw_content = "\n".join(str(part) for part in raw_content)
            elif raw_content is None:
                continue
            else:
                raw_content = str(raw_content)
        try:
            path = safe_rel_path(str(raw_path))
        except AppError as exc:
            raise AppError(f"模型返回了不合法的文件路径：{raw_path}", code="llm_bad_output", status=502) from exc
        files[path] = raw_content

    if files and "index.html" not in files:
        # Some models wrap all files in a project folder such as "my-app/index.html".
        parts = [p.split("/") for p in files]
        if all(len(part) > 1 for part in parts):
            first = {part[0] for part in parts}
            if len(first) == 1:
                stripped = {"/".join(part[1:]): content for part, content in zip(parts, files.values())}
                if "index.html" in stripped:
                    files = stripped
    return files


def _result_text(data: dict, keys: tuple[str, ...], default: str = "") -> str:
    for key in keys:
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return default


def normalize_result(data: dict, existing_files: dict[str, str] | None = None) -> dict:
    if not isinstance(data, dict):
        raise AppError("模型输出格式不正确", code="llm_bad_output", status=502)

    raw_files = data.get("files")
    if raw_files is None:
        top_level_files = {
            key: value
            for key, value in data.items()
            if isinstance(key, str) and re.search(r"\.(html?|css|js|mjs|md|svg|json)$", key, re.I)
        }
        if top_level_files:
            raw_files = top_level_files

    files = _normalize_files(raw_files)
    for path, content in list(files.items()):
        if not content.strip():
            raise AppError(f"模型返回的文件 {path} 内容为空，请重试", code="llm_bad_output", status=502)

    delete_raw = data.get("delete") or []
    if isinstance(delete_raw, str):
        delete_raw = [delete_raw]
    delete: list[str] = []
    if isinstance(delete_raw, list):
        for path in delete_raw:
            if not isinstance(path, str) or not path.strip():
                continue
            try:
                clean = safe_rel_path(path)
            except AppError:
                continue
            if clean == "index.html":
                continue
            if existing_files is None or clean in existing_files:
                delete.append(clean)

    is_refine = existing_files is not None
    if not is_refine and "index.html" not in files:
        root_html = [p for p in files if p.count("/") == 0 and p.endswith(".html")]
        if len(root_html) == 1:
            files["index.html"] = files.pop(root_html[0])
        else:
            raise AppError(
                "模型没有返回入口文件 index.html，无法作为可预览的项目保存。请重试或换一个模型。",
                code="llm_bad_output",
                status=502,
            )

    name = re.sub(r"\s+", " ", _result_text(data, ("name", "project_name", "title"))).strip()[:28]
    reply = _result_text(data, ("reply", "message", "explanation"), "已完成更新，预览已刷新。")
    summary = re.sub(r"\s+", " ", _result_text(data, ("summary", "description"), "更新项目")).strip()[:80]

    if not reply:
        reply = "已完成更新，预览已刷新。"
    return {
        "name": name or None,
        "reply": reply[:4000],
        "summary": summary or "更新项目",
        "files": files,
        "delete": list(dict.fromkeys(delete)),
    }


# ---------------------------------------------------------------------------
# Real LLM pipeline
# ---------------------------------------------------------------------------
def _repair_json(settings: dict, raw: str, on_status=None) -> dict:
    if on_status:
        on_status("repair", "模型输出格式需要修复，正在重试解析…")
    messages = [
        {"role": "system", "content": SYSTEM_REPAIR},
        {"role": "user", "content": raw[:160_000]},
    ]
    try:
        repaired, finish = stream_chat(settings, messages, json_mode=True)
    except AppError as exc:
        raise AppError(f"模型输出不是合法 JSON，自动修复失败：{exc.message}", code="llm_bad_json", status=502) from exc
    if finish == "length":
        raise AppError("模型输出被截断，无法解析为完整代码。请调大「最大输出 Tokens」后重试。", code="llm_truncated", status=502)
    try:
        return parse_json_response(repaired)
    except ValueError as exc:
        raise AppError(
            "模型返回的内容无法解析为合法 JSON，请重试，或换用指令遵循能力更强的模型（如 deepseek-chat / gpt-4o-mini）。",
            code="llm_bad_json",
            status=502,
        ) from exc


def run_llm_generation(
    settings: dict,
    prompt: str,
    *,
    existing_files: dict[str, str] | None = None,
    history: list[dict] | None = None,
    on_status=None,
) -> dict:
    """Generate or refine a project using an OpenAI-compatible model."""
    if not (settings.get("base_url") or "").strip():
        raise AppError("LLM 配置不完整：请先填写 Base URL", code="llm_config")
    if not (settings.get("model") or "").strip():
        raise AppError("LLM 配置不完整：请先填写模型名称", code="llm_config")

    budgets = input_budgets(settings)
    is_refine = existing_files is not None
    if is_refine:
        code_files = {k: v for k, v in existing_files.items() if k.lower() != "readme.md"}
        total = sum(len(v) for v in code_files.values())
        if total > budgets["refine_code_chars"]:
            raise AppError(
                f"当前项目代码过长（{total:,} 字符），超出当前「最大输入 Tokens」配置（{budgets['tokens']:,}）的上下文容量。"
                "可以在「LLM 配置」中调大最大输入 Tokens，或换用支持更长上下文的模型，也可以精简代码。",
                code="llm_context",
            )
        file_blocks = "\n\n".join(
            f"=== {path} ===\n```{_fence_lang(path)}\n{content}\n```" for path, content in code_files.items()
        )
        messages: list[dict] = [{"role": "system", "content": SYSTEM_REFINE}]
        for item in (history or [])[-6:]:
            role = item.get("role")
            content = str(item.get("content") or "").strip()
            if role in ("user", "assistant") and content:
                messages.append({"role": role, "content": content[: budgets["refine_history_chars"]]})
        user_content = (
            f"用户最新指令：\n{prompt}\n\n"
            f"当前项目文件如下（共 {len(code_files)} 个代码文件，{total} 字符）：\n\n{file_blocks}\n\n"
            "请根据用户最新指令修改项目，只返回新增或修改过的文件（完整内容）以及需要删除的文件列表，输出合法 JSON。"
        )
        messages.append({"role": "user", "content": user_content})
        if on_status:
            on_status("thinking", "正在分析现有代码与你的修改需求…")
    else:
        messages = [{"role": "system", "content": SYSTEM_INITIAL}, {"role": "user", "content": prompt}]
        if on_status:
            on_status("thinking", "正在连接模型，理解需求并规划页面结构…")

    state = {"chars": 0, "last_emit": 0.0}

    def on_delta(chars: int) -> None:
        state["chars"] = chars
        now = time.time()
        if on_status and (now - state["last_emit"]) >= 0.35:
            state["last_emit"] = now
            on_status("coding", f"正在编写代码 · 已接收 {chars:,} 字符", chars=chars)

    content, finish_reason = stream_chat(settings, messages, on_delta=on_delta, json_mode=True)
    if on_status:
        on_status("coding", f"代码已接收（{state['chars']:,} 字符），正在校验…", chars=state["chars"])

    if finish_reason == "length":
        raise AppError(
            "模型的输出达到长度上限被截断了，代码不完整。请在「LLM 配置」中调大「最大输出 Tokens」后重试。",
            code="llm_truncated",
            status=502,
        )
    if finish_reason == "content_filter":
        raise AppError("模型因内容策略中止了本次生成，请调整描述后重试。", code="llm_filtered", status=502)

    try:
        data = parse_json_response(content)
    except ValueError:
        data = _repair_json(settings, content, on_status=on_status)

    if on_status:
        on_status("saving", "正在整理文件并写入项目…")
    result = normalize_result(data, existing_files=existing_files)
    result["mode"] = "llm"
    return result


# ---------------------------------------------------------------------------
# Agent team pipeline helpers
# ---------------------------------------------------------------------------
def _emit_event(emit, event: str, data: dict) -> None:
    if not emit:
        return
    try:
        emit(event, data)
    except Exception:  # noqa: BLE001 - never let a closed stream break the run
        pass


def _agent_event(emit, step_id: str, agent: str, status: str, title: str, summary: str = "", tools: list | None = None) -> None:
    meta = team.AGENTS.get(agent, {"role": "AI 团队成员"})
    payload = {"step_id": step_id, "agent": agent, "role": meta["role"], "status": status, "title": title}
    if summary:
        payload["summary"] = summary
    if tools:
        payload["tools"] = [str(t)[:180] for t in tools[:8]]
    _emit_event(emit, "agent", payload)


def _status_event(emit, phase: str, message: str, agent: str = "", chars: int = 0) -> None:
    data = {"phase": phase, "message": message}
    if agent:
        data["agent"] = agent
    if chars:
        data["chars"] = chars
    _emit_event(emit, "status", data)


def _is_approval_prompt(prompt: str) -> bool:
    clean = re.sub(r"[\s。.!！,，]", "", prompt or "")
    return clean in {re.sub(r"[\s。.!！,，]", "", p) for p in APPROVAL_PHRASES} or clean.startswith("批准")


def _call_llm_json(settings: dict, messages: list[dict], *, on_delta=None, cancel_event=None, max_tokens: int | None = None, temperature: float | None = None) -> dict:
    should_cancel = lambda: bool(cancel_event and cancel_event.is_set())  # noqa: E731
    try:
        content, finish = stream_chat(
            settings, messages, max_tokens=max_tokens, temperature=temperature,
            json_mode=True, on_delta=on_delta, should_cancel=should_cancel,
        )
    except RunCancelled:
        raise
    if finish == "length":
        raise AppError("模型输出达到长度上限被截断，无法生成完整结果。请调大「最大输出 Tokens」后重试。", code="llm_truncated", status=502)
    if finish == "content_filter":
        raise AppError("模型因内容策略中止了本次输出，请调整描述后重试。", code="llm_filtered", status=502)
    try:
        return parse_json_response(content)
    except ValueError:
        try:
            repaired, finish2 = stream_chat(
                settings,
                [{"role": "system", "content": SYSTEM_REPAIR}, {"role": "user", "content": content[:150_000]}],
                max_tokens=max_tokens, temperature=0.1, json_mode=True, should_cancel=should_cancel,
            )
        except RunCancelled:
            raise
        except AppError as exc:
            raise AppError(f"模型输出不是合法 JSON，自动修复失败：{exc.message}", code="llm_bad_json", status=502) from exc
        if finish2 == "length":
            raise AppError("模型输出被截断，无法解析为完整结果。请调大「最大输出 Tokens」后重试。", code="llm_truncated", status=502)
        try:
            return parse_json_response(repaired)
        except ValueError as exc:
            raise AppError(
                "模型返回的内容无法解析为合法 JSON，请重试，或换用指令遵循能力更强的模型（如 deepseek-chat / gpt-4o-mini）。",
                code="llm_bad_json", status=502,
            ) from exc


def _plan_context_json(artifacts: dict, cloud_schema: dict | None, *, max_chars: int = 16_000) -> str:
    payload = {
        "task_brief": artifacts.get("task_brief"),
        "research": artifacts.get("research"),
        "prd": artifacts.get("prd"),
        "architecture": artifacts.get("architecture"),
        "seo": artifacts.get("seo"),
        "cloud": cloud_schema,
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(text) > max_chars:
        text = text[:max_chars] + "…(上下文已截断)"
    return text


def _call_plan_llm(settings: dict, prompt: str, *, existing_files: dict | None, existing_artifacts: dict | None, existing_cloud: dict | None, mode: str, cancel_event=None, emit=None) -> tuple[dict, dict | None, str | None]:
    existing_files = existing_files or {}
    existing_artifacts = existing_artifacts or {}
    budgets = input_budgets(settings)
    has_code = bool(existing_files)
    demo_fb = None
    if not has_code:
        demo_fb = team.build_demo_plan(prompt, catalog.pick_demo_spec(prompt), None, mode=mode)

    def fallback_plan(reason: str):
        if demo_fb is not None:
            return copy.deepcopy(demo_fb), None, f"{reason}，已回退到本地团队计划。"
        fb = team.build_demo_plan(prompt, catalog.pick_demo_spec(prompt), existing_cloud, mode=mode)
        return fb, copy.deepcopy(existing_cloud) if existing_cloud else None, f"{reason}，已回退到本地变更计划。"

    user_content = (
        f"用户最新需求：\n{prompt}\n\n"
        f"任务类型：{'增量修改已有项目' if has_code else '从零构建新项目'}；输出模式：{'仅规划，等待用户批准' if mode == 'plan' else '规划并准备构建'}。\n"
    )
    if has_code:
        user_content += f"\n当前项目文件：{', '.join(sorted(existing_files.keys()))[:2400]}\n"
        if existing_artifacts:
            prev = {
                "task_brief": existing_artifacts.get("task_brief"),
                "prd": existing_artifacts.get("prd"),
                "architecture": existing_artifacts.get("architecture"),
            }
            user_content += "\n已有团队工件（增量修改时保留并兼容，不要重写无关部分）：\n" + json.dumps(prev, ensure_ascii=False)[: budgets["planner_artifacts"]] + "\n"
        if existing_cloud:
            user_content += "\n当前项目已启用 Atoms Cloud 后端（增量修改必须保留兼容）：\n" + json.dumps(existing_cloud, ensure_ascii=False)[: budgets["planner_cloud"]] + "\n"
    user_content += "\n请输出完整的团队计划 JSON。"
    messages = [{"role": "system", "content": SYSTEM_PLANNER}, {"role": "user", "content": user_content}]
    progress = {"chars": 0, "last": 0.0}

    def on_delta(chars: int) -> None:
        progress["chars"] = chars
        now = time.time()
        if now - progress["last"] >= 0.35:
            progress["last"] = now
            _status_event(emit, "planning", f"AI 团队正在研究、规划与设计架构… 已接收 {chars:,} 字符", "Mike", chars)

    max_tokens = max(1024, min(int(settings.get("max_tokens") or 8192), 4096))
    temperature = max(0.0, min(0.7, float(settings.get("temperature", 0.6) or 0.6)))
    try:
        raw = _call_llm_json(settings, messages, on_delta=on_delta, cancel_event=cancel_event, max_tokens=max_tokens, temperature=temperature)
    except RunCancelled:
        raise
    except AppError as exc:
        if exc.code in ("llm_bad_json", "llm_truncated"):
            return fallback_plan(f"规划输出异常（{exc.message}）")
        raise
    if isinstance(raw.get("plan"), dict):
        raw = raw["plan"]
    if not any(k in raw for k in ("task_brief", "taskBrief", "prd", "research", "architecture")):
        return fallback_plan("规划结果缺少必要字段")
    artifacts_plan = team.normalize_plan(raw, prompt=prompt, fallback=demo_fb)
    brief = artifacts_plan["task_brief"]
    app_name = brief.get("brand") or brief.get("title") or "App"
    raw_cloud = raw.get("cloud") if isinstance(raw.get("cloud"), dict) else None
    if raw_cloud is None and isinstance(raw.get("architecture"), dict) and isinstance(raw["architecture"].get("cloud"), dict):
        raw_cloud = raw["architecture"]["cloud"]
    if raw_cloud is None and raw.get("cloud") is True:
        raw_cloud = True
    schema = cloud_mod.normalize_cloud_schema(raw_cloud, app_name) if raw_cloud else None
    if schema is None and (brief["needs_backend"] or brief["needs_auth"] or brief["needs_data"]):
        schema = cloud_mod.generic_schema(app_name)
    if schema is None and existing_cloud:
        schema = copy.deepcopy(existing_cloud)
    if schema:
        schema["app_name"] = app_name
        brief["needs_backend"] = True
        brief["needs_auth"] = bool(schema.get("auth"))
        brief["needs_data"] = True
        arch = artifacts_plan["architecture"]
        if not arch.get("data_models"):
            arch["data_models"] = [
                {"name": c["name"], "label": c.get("label", c["name"]), "fields": "、".join(f["name"] for f in c["fields"]), "storage": "Atoms Cloud（SQLite）", "owner_field": c.get("owner_field")}
                for c in schema.get("collections", [])
            ]
        if not arch.get("api_endpoints") or (len(arch.get("api_endpoints", [])) == 1 and str(arch["api_endpoints"][0]).startswith("无后端")):
            arch["api_endpoints"] = ["POST /runtime/:project/api/auth/register", "POST /runtime/:project/api/auth/login", "GET /runtime/:project/api/auth/me"] + [
                f"/runtime/:project/api/collections/{c['name']}" for c in schema.get("collections", [])
            ]
    return artifacts_plan, schema, None


def _engineer_json_call(settings: dict, messages: list[dict], *, cancel_event=None, emit=None, label: str = "Alex 正在编写代码") -> dict:
    progress = {"chars": 0, "last": 0.0}

    def on_delta(chars: int) -> None:
        progress["chars"] = chars
        now = time.time()
        if now - progress["last"] >= 0.35:
            progress["last"] = now
            _status_event(emit, "coding", f"{label} · 已接收 {chars:,} 字符", "Alex", chars)

    data = _call_llm_json(
        settings, messages, on_delta=on_delta, cancel_event=cancel_event,
        max_tokens=int(settings.get("max_tokens") or 8192), temperature=float(settings.get("temperature", 0.6) or 0.0),
    )
    _status_event(emit, "coding", f"{label} · 已接收 {progress['chars']:,} 字符，正在校验输出…", "Alex", progress["chars"])
    return data


def _call_engineer_initial(settings: dict, prompt: str, artifacts: dict, cloud_schema: dict | None, *, cancel_event=None, emit=None) -> dict:
    budgets = input_budgets(settings)
    user_content = (
        f"【团队已批准的计划】\n{_plan_context_json(artifacts, cloud_schema, max_chars=budgets['plan_context'])}\n\n"
        f"【用户原始需求】\n{prompt}\n\n"
        "请作为 Alex 直接实现完整项目并输出合法 JSON（包含 index.html、styles.css、app.js、README.md；"
        "若计划启用 cloud，必须真实接入 window.Atoms，不得只用内存或 localStorage 假装持久化）。"
    )
    messages = [{"role": "system", "content": SYSTEM_INITIAL}, {"role": "user", "content": user_content}]
    data = _engineer_json_call(settings, messages, cancel_event=cancel_event, emit=emit, label="Alex 正在编写完整代码")
    return normalize_result(data, existing_files=None)


def _call_engineer_refine(settings: dict, prompt: str, artifacts: dict, cloud_schema: dict | None, existing_files: dict, history: list | None, *, cancel_event=None, emit=None) -> dict:
    budgets = input_budgets(settings)
    code_files = {p: c for p, c in existing_files.items() if p.lower() not in ("readme.md", "robots.txt", "sitemap.xml")}
    total = sum(len(v) for v in code_files.values())
    if total > budgets["refine_code_chars"]:
        raise AppError(
            f"当前项目代码过长（{total:,} 字符），超出当前「最大输入 Tokens」配置（{budgets['tokens']:,}）的上下文容量。"
            "可以在「LLM 配置」中调大最大输入 Tokens，或换用支持更长上下文的模型，也可以精简代码。",
            code="llm_context",
        )
    file_blocks = "\n\n".join(f"=== {path} ===\n```{_fence_lang(path)}\n{content}\n```" for path, content in code_files.items())
    messages: list[dict] = [{"role": "system", "content": SYSTEM_REFINE}]
    for item in (history or [])[-4:]:
        role = item.get("role")
        content = str(item.get("content") or "").strip()
        if role in ("user", "assistant") and content and not item.get("error"):
            messages.append({"role": role, "content": content[: budgets["refine_history_chars"]]})
    user_content = (
        f"用户最新指令 / 修复指令：\n{prompt}\n\n"
        f"【团队计划 / 本次变更范围】\n{_plan_context_json(artifacts, cloud_schema, max_chars=budgets['refine_plan'])}\n\n"
        f"当前项目文件如下（共 {len(code_files)} 个代码文件，{total} 字符）：\n\n{file_blocks}\n\n"
        "请根据团队计划与最新指令修改项目，只返回新增或修改过的文件（完整内容）以及需要删除的文件列表，输出合法 JSON。"
    )
    messages.append({"role": "user", "content": user_content})
    data = _engineer_json_call(settings, messages, cancel_event=cancel_event, emit=emit, label="Alex 正在修改代码")
    return normalize_result(data, existing_files=existing_files)


def _call_qa_llm(settings: dict, *, prompt: str, artifacts: dict, files: dict, cloud_schema: dict | None, verification: dict, cancel_event=None, emit=None, round_no: int = 1) -> tuple[dict | None, str | None]:
    budgets = input_budgets(settings)
    code_files = {p: c for p, c in files.items() if p.lower() not in ("readme.md", "robots.txt", "sitemap.xml")}
    blocks = []
    budget = budgets["qa_code_chars"]
    per_file_cap = max(30_000, min(60_000, budgets["qa_code_chars"] // 2))
    for path, content in code_files.items():
        snippet = content[:per_file_cap]
        if budget - len(snippet) < 0:
            snippet = snippet[: max(0, budget)]
        blocks.append(f"=== {path} ===\n{snippet}")
        budget -= len(snippet)
        if budget <= 0:
            break
    context = {
        "user_request": prompt,
        "task_brief": artifacts.get("task_brief"),
        "prd": artifacts.get("prd"),
        "architecture": artifacts.get("architecture"),
        "cloud": cloud_schema,
        "deterministic_verification": {
            "passed": verification.get("passed"),
            "score": verification.get("score"),
            "checks": [{"label": c["label"], "status": c["status"], "detail": c["detail"]} for c in verification.get("checks", [])],
        },
    }
    user_content = (
        "请审查以下待交付项目，对照 PRD 验收标准给出 verdict 与问题列表。\n\n"
        "【计划、云配置与确定性检查】\n" + json.dumps(context, ensure_ascii=False)[: budgets["qa_context"]] + "\n\n"
        "【当前项目代码】\n" + "\n\n".join(blocks)[: budgets["qa_context"] + budgets["qa_code_chars"]]
    )
    messages = [{"role": "system", "content": SYSTEM_QA}, {"role": "user", "content": user_content}]
    progress = {"chars": 0, "last": 0.0}

    def on_delta(chars: int) -> None:
        progress["chars"] = chars
        now = time.time()
        if now - progress["last"] >= 0.35:
            progress["last"] = now
            _status_event(emit, "qa", f"David 正在对照 PRD 审查代码… 已接收 {chars:,} 字符", "David", chars)

    try:
        raw = _call_llm_json(
            settings, messages, on_delta=on_delta, cancel_event=cancel_event,
            max_tokens=max(1024, min(int(settings.get("max_tokens") or 8192), 2048)), temperature=0.1,
        )
    except RunCancelled:
        raise
    except AppError as exc:
        return None, f"第 {round_no} 轮 AI 审查已跳过：{exc.message}"
    if not isinstance(raw, dict):
        return None, f"第 {round_no} 轮 AI 审查返回格式异常，已跳过"
    issues: list[dict] = []
    raw_issues = raw.get("issues") if isinstance(raw.get("issues"), list) else []
    for item in raw_issues[:10]:
        if not isinstance(item, dict):
            continue
        severity = str(item.get("severity") or "medium").lower()
        if severity not in ("high", "medium", "low"):
            severity = "medium"
        title = team._str(item.get("title") or item.get("issue") or "", "", 110)
        detail = team._str(item.get("detail") or item.get("description") or "", "", 420)
        if not title and not detail:
            continue
        issues.append({
            "id": f"qa_{round_no}_{len(issues) + 1}", "severity": severity, "title": title or "验收问题",
            "detail": detail, "file": team._str(item.get("file"), "", 80), "fix": team._str(item.get("fix") or item.get("suggestion"), "", 320),
            "acceptance": team._str(item.get("acceptance") or item.get("criterion"), "", 20), "source": "ai_qa",
        })
    raw_verdict = str(raw.get("verdict") or "").lower()
    has_blocking = any(i["severity"] in ("high", "medium") for i in issues)
    verdict = "needs_fix" if (raw_verdict == "needs_fix" and has_blocking) or has_blocking else "pass"
    try:
        score = int(float(raw.get("score", 85 if verdict == "pass" else 65)))
    except (TypeError, ValueError):
        score = 85 if verdict == "pass" else 65
    score = max(0, min(100, score))
    return {
        "verdict": verdict, "score": score, "summary": team._str(raw.get("summary"), "AI 审查完成", 240),
        "issues": issues, "round": round_no,
    }, None


def _combine_qa(verification: dict, qa_llm: dict | None, rounds: int = 0) -> dict:
    issues = list(verification.get("issues") or [])
    if qa_llm:
        issues.extend(qa_llm.get("issues") or [])
    ai_blocking = bool(qa_llm and any(i.get("severity") in ("high", "medium") for i in qa_llm.get("issues") or []))
    passed = bool(verification.get("passed")) and not ai_blocking
    score = int(verification.get("score", 0))
    if qa_llm:
        score = round(score * 0.5 + int(qa_llm.get("score", 80)) * 0.5)
    summary = verification.get("summary", "")
    if qa_llm:
        summary = f"{summary}；AI 审查：{qa_llm.get('summary', '')}"
    return {
        "passed": passed, "score": score, "verdict": "pass" if passed else "needs_fix",
        "checks": verification.get("checks", []), "acceptance": verification.get("acceptance", []),
        "issues": issues, "rounds": rounds, "ai_review": qa_llm, "summary": summary[:320],
    }


def _qa_brief(qa: dict) -> str:
    blocking = [i for i in qa.get("issues", []) if i.get("severity") in ("high", "medium")]
    if blocking:
        return "待处理：" + "；".join(f"[{i.get('severity')}] {i.get('title', '')}" for i in blocking[:3])
    return "所有阻塞性问题已清零" if qa.get("passed") else "存在未通过的验证项"


def _replace_text_deep(value, old: str, new: str):
    """Recursively replace an old brand string inside JSON-like artifacts."""
    if not old or old == new:
        return value
    if isinstance(value, str):
        return value.replace(old, new)
    if isinstance(value, list):
        return [_replace_text_deep(item, old, new) for item in value]
    if isinstance(value, dict):
        return {key: _replace_text_deep(item, old, new) for key, item in value.items()}
    return value


def _build_readme(title: str, artifacts: dict, cloud_schema: dict | None, engine_mode: str) -> str:
    tb = artifacts.get("task_brief") or {}
    prd = artifacts.get("prd") or {}
    arch = artifacts.get("architecture") or {}
    lines = [
        f"# {title}", "",
        tb.get("summary") or "由 Atoms AI 团队规划、构建并验证的项目。", "",
        "## 功能范围", "",
        *[f"- {item}" for item in (prd.get("in_scope") or [])[:8]], "",
        "## 运行方式", "",
        "直接用浏览器打开 `index.html` 即可，无需安装依赖或执行构建命令。也可以在当前 Demo 工作台中预览、继续对话修改、发布或导出 ZIP。", "",
        "## 技术栈", "",
        *[f"- {item}" for item in (arch.get("stack") or ["HTML5", "CSS3", "原生 JavaScript"])[:8]], "",
    ]
    if cloud_schema and cloud_schema.get("enabled"):
        lines += [
            "## Atoms Cloud 本地后端", "",
            "这个项目使用 Atoms Cloud 本地运行时，前端通过运行时自动注入的 `window.Atoms` SDK 访问后端：",
            "",
            f"- 身份验证：{'开启（注册 / 登录 / 会话 / 退出）' if cloud_schema.get('auth') else '关闭'}",
            "- 数据存储：项目目录下的 `cloud.sqlite3`，登录用户只能访问自己有权限的记录",
            "",
            "### 数据集合", "",
        ]
        for col in cloud_schema.get("collections", []):
            fields = "、".join(f"{f['name']}({f['type']})" for f in col.get("fields", []))
            lines.append(f"- `{col['name']}`（{col.get('label', '')}）：{fields}")
        lines += [
            "", "### 运行时 API", "",
            "- `POST /runtime/:project/api/auth/register` · `login` · `GET /auth/me` · `POST /auth/logout`",
            *[f"- `/runtime/:project/api/collections/{col['name']}`（GET / POST）与 `/{col['name']}/:id`（PATCH / DELETE）" for col in cloud_schema.get("collections", [])],
            "", "> 预览与发布站点会自动注入 SDK 和项目上下文；如果只导出 ZIP 脱离 Demo 运行，需要提供等价的 Atoms Cloud 后端或改写为其他后端。", "",
        ]
    else:
        lines += ["## 数据与持久化", "", "项目状态保存在浏览器 `localStorage` 中，刷新后会自动恢复；清除浏览器数据会重置本地状态。", ""]
    lines += [
        "## 团队工件与验证", "",
        f"- 生成方式：{'真实 LLM 多智能体流水线' if engine_mode == 'llm' else '内置演示引擎（无需 API Key）'}",
        "- 团队成员：Mike（负责人）、Iris（研究）、Emma（产品）、Bob（架构）、Alex（工程）、David（QA）、Sarah（SEO）、Adrian（增长）",
        "- 在 Demo 工作台的「团队」标签可以查看完整任务简报、研究假设、PRD、架构决策、QA 报告、SEO 与增长方案。",
        "- 发布前会执行安全扫描，发现高风险问题时会阻止发布（可修复后重新扫描）。", "",
        "---", "由 Atoms Demo · AI Team 生成。", "",
    ]
    return "\n".join(lines)


def _fence_lang(path: str) -> str:
    ext = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    return {"js": "javascript", "htm": "html"}.get(ext, ext or "text")


# ---------------------------------------------------------------------------
# Offline demo engine
# ---------------------------------------------------------------------------
def _team_result(*, name, reply, summary, files, delete, artifacts, cloud, workflow, engine, mode, cancelled, agents, verification, stage, plan_ready, no_version, warnings, run_id, start_time) -> dict:
    summary = team._str(summary or "更新项目", "更新项目", 80)
    extra = {
        "agents": agents or [],
        "stage": stage,
        "plan_ready": bool(plan_ready),
        "no_version": bool(no_version),
        "version_label": None if no_version else summary,
        "engine_mode": mode,
    }
    if verification:
        extra["verification"] = verification
    if warnings:
        extra["warnings"] = [str(w)[:220] for w in warnings[:5]]
    return {
        "name": name or None, "reply": reply or "已完成。", "summary": summary,
        "files": files or {}, "delete": delete or [],
        "artifacts": artifacts or {}, "cloud": cloud, "workflow": workflow or {"stage": "idle", "plan_approved": False, "last_mode": None},
        "engine": engine, "mode": mode, "cancelled": bool(cancelled),
        "plan_ready": bool(plan_ready), "stage": stage, "no_version": bool(no_version),
        "extra_message": extra, "run_id": run_id, "duration_ms": int((time.time() - start_time) * 1000),
    }


def _cancelled_pipeline_result(*, state, prev_artifacts, prev_workflow, prev_cloud, existing_engine, engine_mode, run_id, start_time, agents, prompt, message=None) -> dict:
    artifacts = copy.deepcopy(state.get("artifacts")) if state and state.get("artifacts") else copy.deepcopy(prev_artifacts or {})
    plan_done = bool(state and state.get("plan_done") and artifacts.get("prd") and artifacts.get("architecture") and not (state.get("phase") == "ask"))
    if plan_done:
        workflow = {"stage": "planned", "plan_approved": False, "last_mode": "build", "cancelled": True, "original_prompt": artifacts.get("task_brief", {}).get("original_prompt") or prompt}
        artifacts["last_run"] = {"run_id": run_id, "mode": "build", "engine": engine_mode, "status": "cancelled", "duration_ms": int((time.time() - start_time) * 1000), "agents": agents, "finished_at": team.now_iso()}
        reply = "已停止生成。团队已经完成计划（任务简报、研究假设、PRD 与架构）并保存为待确认状态；点击「批准计划并开始构建」或继续发送消息即可从当前计划继续。"
        summary = "已停止：已保留团队计划"
        stage, plan_ready = "planned", True
    else:
        workflow = copy.deepcopy(prev_workflow) if prev_workflow else {"stage": "idle", "plan_approved": False, "last_mode": None}
        reply = message or "已停止生成。当前项目内容保持不变。"
        summary = "已停止"
        stage = workflow.get("stage") or "idle"
        plan_ready = False
    cloud = state.get("cloud") if state and state.get("cloud") is not None else prev_cloud
    return _team_result(
        name=None, reply=reply, summary=summary, files={}, delete=[], artifacts=artifacts, cloud=cloud,
        workflow=workflow, engine=existing_engine, mode=engine_mode, cancelled=True, agents=agents,
        verification=None, stage=stage, plan_ready=plan_ready, no_version=True,
        warnings=["用户停止了本次生成"], run_id=run_id, start_time=start_time,
    )


def _demo_ask_answer(prompt: str, files: dict, artifacts: dict, cloud_schema: dict | None, workflow: dict) -> str:
    q = (prompt or "").lower()
    arts = artifacts or {}
    if not arts and not files:
        return "当前项目还没有生成任何内容。请切换到「构建」模式描述你想做的产品，团队会先给出计划与实现；也可以先用「仅规划」模式查看任务简报、PRD 与架构。"
    tb = arts.get("task_brief") or {}
    arch = arts.get("architecture") or {}
    qa = arts.get("qa") or {}
    parts = []
    if any(k in q for k in ("技术栈", "技术", "架构", "怎么实现", "如何实现", "stack")):
        parts.append("这个项目由 Bob 设计、Alex 实现，当前技术栈是：" + "、".join(arch.get("stack", ["HTML5/CSS3/原生 JavaScript"])) + "。")
        parts.append("架构摘要：" + team._str(arch.get("summary"), "零构建原生前端架构", 180))
        if arch.get("decisions"):
            d = arch["decisions"][0]
            parts.append(f"关键决策：{d.get('decision', '')}（原因：{d.get('reason', '')}；代价：{d.get('tradeoff', '')}）。")
    elif any(k in q for k in ("发布", "上线", "publish", "部署")):
        pub = None
        parts.append("点击工作台右上角的「发布」按钮即可把当前版本发布为独立的线上快照（本地地址 /p/<站点名>/）。发布前会运行安全扫描；如果之后继续修改了代码，需要再次点击发布面板里的「更新线上站点」才会同步，预览与线上是分开的。")
    elif any(k in q for k in ("云", "数据库", "登录", "注册", "auth", "cloud", "sqlite", "后端")):
        if cloud_schema and cloud_schema.get("enabled"):
            cols = "、".join(f"{c.get('label', c['name'])}({c['name']})" for c in cloud_schema.get("collections", []))
            parts.append(f"已启用 Atoms Cloud 本地后端：{'邮箱注册/登录' if cloud_schema.get('auth') else '无认证'}，数据集合：{cols}。数据保存在项目目录的 cloud.sqlite3 中，由运行时校验字段与归属权限；预览与线上共享同一份本地数据库，恢复代码版本不会回滚数据库。")
        else:
            parts.append("当前项目是纯前端应用，没有启用云后端；数据保存在浏览器 localStorage。如果你需要登录、服务端数据库和多用户数据隔离，可以在「构建」模式下告诉我，例如：为这个项目增加用户登录和云数据库。")
    elif any(k in q for k in ("测试", "验证", "qa", "质量", "检查", "验收")):
        if qa:
            parts.append(f"David 的 QA 结果：{'通过' if qa.get('passed') else '仍有待处理项'}，得分 {qa.get('score', 0)}，共 {len(qa.get('checks', []))} 项确定性检查，AI 审查与自动修复共 {qa.get('rounds', 0)} 轮。")
            if qa.get("summary"):
                parts.append("摘要：" + team._str(qa.get("summary"), "", 220))
        else:
            parts.append("当前计划阶段还没有执行 QA；批准构建后 David 会运行确定性检查、对照 PRD 验收标准，并在真实 LLM 模式下进行 AI 代码审查与自动修复。")
    elif any(k in q for k in ("文件", "代码", "源码", "file")):
        names = [p for p in files.keys() if p.lower() != "readme.md"]
        parts.append("当前项目包含这些文件：" + ("、".join(names) if names else "还没有代码文件") + "。可以在右侧「代码」标签逐个查看、复制或下载；" + ("其中 robots.txt 与 sitemap.xml 由 Sarah 的 SEO 步骤自动生成。" if "robots.txt" in files else ""))
    elif any(k in q for k in ("计划", "prd", "架构", "范围", "做了什么", "做了什么", "进度")):
        stories = (arts.get("prd") or {}).get("stories", [])
        parts.append(f"团队当前阶段：{workflow.get('stage', 'idle')}。任务：{tb.get('summary', '—')}")
        parts.append(f"PRD 包含 {len(stories)} 条用户故事、{sum(len(s.get('acceptance', [])) for s in stories)} 条验收标准；架构：{'、'.join(arch.get('stack', [])[:3])}。完整内容在「团队」标签中。")
    else:
        parts.append(f"这个项目是「{tb.get('brand', '')} {tb.get('title', '')}」：{team._str(tb.get('summary'), '', 160)}")
        if qa:
            parts.append(f"当前 QA 得分 {qa.get('score', 0)}（{'通过' if qa.get('passed') else '有待处理项'}）。")
        parts.append("你可以继续在「构建」模式下提出具体修改；如果是关于技术栈、发布、云数据库、QA 或文件的问题，也可以直接问我。")
    return "\n\n".join(parts)


def _run_ask(settings: dict, prompt: str, *, existing_files: dict, existing_artifacts: dict, existing_cloud: dict | None, existing_workflow: dict, existing_engine, emit, cancel_event, run_id: str, start_time: float) -> dict:
    is_llm = settings.get("mode") == "llm"
    engine_mode = "llm" if is_llm else "demo"
    agents = [{"name": "Mike", "role": team.AGENTS["Mike"]["role"], "summary": "结合项目工件回答问题"}]
    prev_workflow = copy.deepcopy(existing_workflow) if isinstance(existing_workflow, dict) else {"stage": "idle", "plan_approved": False, "last_mode": None}
    state = {"artifacts": copy.deepcopy(existing_artifacts or {}), "cloud": copy.deepcopy(existing_cloud) if existing_cloud else None, "plan_done": False, "phase": "ask"}
    try:
        _agent_event(emit, "mike-ask", "Mike", "working", "理解问题并检索项目上下文", tools=["读取团队工件", "检查文件与云配置"])
        if cancel_event and cancel_event.is_set():
            raise RunCancelled()
        files = existing_files or {}
        artifacts = state["artifacts"]
        if is_llm:
            budgets = input_budgets(settings)
            context = _plan_context_json(artifacts, state["cloud"], max_chars=budgets["ask_context"])
            file_notes = []
            budget = budgets["ask_files"]
            for path, content in files.items():
                if path.lower() in ("readme.md", "robots.txt", "sitemap.xml"):
                    continue
                snippet = content[: min(budgets["ask_file_snippet"], max(0, budget))]
                if not snippet:
                    break
                file_notes.append(f"=== {path} ===\n{snippet}")
                budget -= len(snippet)
                if budget <= 0:
                    break
            user_content = (
                f"【团队工件摘要】\n{context}\n\n【项目文件】\n" + "\n\n".join(file_notes or ["（当前还没有代码文件）"]) +
                f"\n\n【用户问题】\n{prompt}"
            )
            progress = {"last": 0.0}

            def on_delta(chars: int) -> None:
                now = time.time()
                if now - progress["last"] >= 0.35:
                    progress["last"] = now
                    _status_event(emit, "answering", f"Mike 正在结合项目上下文回答… 已接收 {chars:,} 字符", "Mike", chars)

            try:
                reply, finish = stream_chat(
                    settings, [{"role": "system", "content": SYSTEM_ASK}, {"role": "user", "content": user_content}],
                    json_mode=False, on_delta=on_delta, should_cancel=(lambda: bool(cancel_event and cancel_event.is_set())),
                )
            except RunCancelled:
                raise
            if finish == "length":
                raise AppError("回答达到长度上限被截断，请精简问题后重试。", code="llm_truncated", status=502)
            reply = reply.strip()
        else:
            reply = _demo_ask_answer(prompt, files, artifacts, state["cloud"], prev_workflow)
        _agent_event(emit, "mike-ask", "Mike", "done", "已回答", reply[:110], tools=["引用团队工件与文件"])
        return _team_result(
            name=None, reply=reply, summary="问答", files={}, delete=[], artifacts=state["artifacts"], cloud=state["cloud"],
            workflow=prev_workflow, engine=existing_engine, mode=engine_mode, cancelled=False, agents=agents,
            verification=None, stage="ask", plan_ready=False, no_version=True, warnings=[], run_id=run_id, start_time=start_time,
        )
    except RunCancelled:
        return _cancelled_pipeline_result(state=state, prev_artifacts=existing_artifacts or {}, prev_workflow=prev_workflow, prev_cloud=existing_cloud, existing_engine=existing_engine, engine_mode=engine_mode, run_id=run_id, start_time=start_time, agents=agents, prompt=prompt, message="已停止回答，当前项目内容保持不变。")


def run_team_pipeline(
    settings: dict,
    prompt: str,
    *,
    mode: str = "build",
    approve_plan: bool = False,
    existing_files: dict | None = None,
    history: list | None = None,
    existing_artifacts: dict | None = None,
    existing_workflow: dict | None = None,
    existing_cloud: dict | None = None,
    existing_engine: dict | None = None,
    current_title: str = "",
    emit=None,
    run_id: str = "",
    cancel_event=None,
) -> dict:
    """Run the Atoms-style multi-agent pipeline (planning -> build -> QA -> SEO -> growth)."""
    start_time = time.time()
    mode = mode if mode in ("build", "plan", "ask") else "build"
    prompt = (prompt or "").strip()
    is_llm = settings.get("mode") == "llm"
    engine_mode = "llm" if is_llm else "demo"
    existing_files = dict(existing_files or {})
    has_code = bool(existing_files)
    prev_artifacts = copy.deepcopy(existing_artifacts) if isinstance(existing_artifacts, dict) else {}
    prev_cloud = copy.deepcopy(existing_cloud) if isinstance(existing_cloud, dict) else None
    prev_workflow = copy.deepcopy(existing_workflow) if isinstance(existing_workflow, dict) else {"stage": "idle", "plan_approved": False, "last_mode": None}

    if mode == "ask":
        return _run_ask(settings, prompt, existing_files=existing_files, existing_artifacts=prev_artifacts, existing_cloud=prev_cloud, existing_workflow=prev_workflow, existing_engine=existing_engine, emit=emit, cancel_event=cancel_event, run_id=run_id, start_time=start_time)

    agents_used: list[dict] = []
    warnings: list[str] = []
    state = {"artifacts": copy.deepcopy(prev_artifacts), "cloud": prev_cloud, "workflow": copy.deepcopy(prev_workflow), "plan_done": False, "phase": "planning"}

    def record(agent: str, summary: str) -> None:
        entry = {"name": agent, "role": team.AGENTS.get(agent, {}).get("role", "AI 团队成员"), "summary": team._str(summary, "", 150)}
        for index, existing in enumerate(agents_used):
            if existing.get("name") == agent:
                agents_used[index] = entry
                return
        agents_used.append(entry)

    def ensure_not_cancelled() -> None:
        if cancel_event and cancel_event.is_set():
            raise RunCancelled()

    try:
        # ------------------------------------------------------------------ planning
        reuse_plan = bool(prev_artifacts.get("prd") and prev_artifacts.get("architecture") and prev_workflow.get("stage") == "planned")
        spec = None
        effective_prompt = prompt
        cloud_schema = None
        if reuse_plan:
            _agent_event(emit, "mike-plan", "Mike", "working", "确认已批准计划并同步最新要求", tools=["读取已批准计划"])
            ensure_not_cancelled()
            state["artifacts"] = team.merge_prompt_into_plan(prev_artifacts, prompt)
            stored_prompt = (prev_artifacts.get("task_brief") or {}).get("original_prompt") or prompt
            approval = _is_approval_prompt(prompt)
            if is_llm:
                effective_prompt = stored_prompt if approval else f"{stored_prompt}；追加要求：{prompt}"
            else:
                effective_prompt = stored_prompt if approval else prompt
            cloud_schema = prev_cloud
            _agent_event(emit, "mike-plan", "Mike", "done", "复用已批准计划", f"按已批准的 PRD 与架构开始构建；范围：{team._str(effective_prompt, '', 90)}")
            record("Mike", "复用已批准计划并同步要求")
        else:
            _agent_event(emit, "mike-plan", "Mike", "working", "拆解需求，制定任务简报", tools=["解析用户目标与约束", "确定需要的专家与质量门槛"])
            ensure_not_cancelled()
            if is_llm:
                plan_artifacts, cloud_schema, plan_warn = _call_plan_llm(
                    settings, prompt, existing_files=existing_files, existing_artifacts=prev_artifacts,
                    existing_cloud=prev_cloud, mode=mode, cancel_event=cancel_event, emit=emit,
                )
                if plan_warn:
                    warnings.append(plan_warn)
                _agent_event(emit, "mike-plan", "Mike", "done", "任务简报已生成", team._str(plan_artifacts["task_brief"]["summary"], "", 100), tools=["分发任务给 Iris / Emma / Bob"])
                record("Mike", "拆解需求：" + plan_artifacts["task_brief"]["summary"])
                _agent_event(emit, "iris-research", "Iris", "working", "研究目标用户、替代方案与关键词")
                ensure_not_cancelled()
                _agent_event(emit, "iris-research", "Iris", "done", "研究假设已产出", team._str(plan_artifacts["research"]["summary"], "", 110), tools=["整理市场与人群假设（未联网）", "提炼 SEO 关键词"])
                record("Iris", plan_artifacts["research"]["summary"])
                _agent_event(emit, "emma-prd", "Emma", "working", "编写 PRD、用户故事与验收标准")
                ensure_not_cancelled()
                stories = plan_artifacts["prd"]["stories"]
                _agent_event(emit, "emma-prd", "Emma", "done", f"PRD 已就绪（{len(stories)} 条用户故事）", f"范围：{'、'.join(plan_artifacts['prd']['in_scope'][:3])}", tools=[f"验收标准 {sum(len(s.get('acceptance', [])) for s in stories)} 条", "明确范围外事项与风险"])
                record("Emma", f"PRD：{len(stories)} 条用户故事，{sum(len(s.get('acceptance', [])) for s in stories)} 条验收标准")
                _agent_event(emit, "bob-arch", "Bob", "working", "设计技术栈、数据模型与模块边界")
                ensure_not_cancelled()
                stack = plan_artifacts["architecture"]["stack"]
                _agent_event(emit, "bob-arch", "Bob", "done", "架构方案已确定", f"{' / '.join(stack[:3])} · {'Atoms Cloud SQLite' if cloud_schema else 'localStorage 持久化'}", tools=["记录技术决策与权衡", "设计数据模型与 API 边界"])
                record("Bob", f"架构：{' / '.join(stack[:3])}；{'Atoms Cloud' if cloud_schema else 'localStorage'}")
            else:
                if has_code and isinstance(existing_engine, dict) and existing_engine.get("slug") in catalog.TEMPLATE_BY_SLUG:
                    slug = existing_engine["slug"]
                    meta = catalog.TEMPLATE_BY_SLUG[slug]
                    spec = {"slug": slug, "pack": existing_engine.get("pack"), "brand": existing_engine.get("brand") or meta["brand"], "accent": existing_engine.get("accent") or meta["accent"]}
                else:
                    spec = catalog.pick_demo_spec(prompt)
                cloud_schema = prev_cloud if prev_cloud else (cloud_mod.crm_schema(spec.get("brand") or "Atlas CRM") if spec["slug"] == "atlas-crm" else None)
                plan_artifacts = team.build_demo_plan(prompt, spec, cloud_schema, mode=mode)
                _agent_event(emit, "mike-plan", "Mike", "done", "任务简报已生成", team._str(plan_artifacts["task_brief"]["summary"], "", 100), tools=["匹配交付模板与专家", "确定质量门槛"])
                record("Mike", "拆解需求：" + plan_artifacts["task_brief"]["summary"])
                _agent_event(emit, "iris-research", "Iris", "working", "整理目标人群、替代方案与关键词")
                ensure_not_cancelled()
                _agent_event(emit, "iris-research", "Iris", "done", "研究假设已产出", team._str(plan_artifacts["research"]["summary"], "", 110), tools=["基于提示词与模板库（未联网）", "提炼 SEO 关键词"])
                record("Iris", plan_artifacts["research"]["summary"])
                _agent_event(emit, "emma-prd", "Emma", "working", "编写 PRD 与验收标准")
                ensure_not_cancelled()
                stories = plan_artifacts["prd"]["stories"]
                _agent_event(emit, "emma-prd", "Emma", "done", f"PRD 已就绪（{len(stories)} 条用户故事）", f"范围：{'、'.join(plan_artifacts['prd']['in_scope'][:3])}", tools=[f"验收标准 {sum(len(s.get('acceptance', [])) for s in stories)} 条", "明确范围外事项"])
                record("Emma", f"PRD：{len(stories)} 条用户故事")
                _agent_event(emit, "bob-arch", "Bob", "working", "设计技术栈与数据模型")
                ensure_not_cancelled()
                stack = plan_artifacts["architecture"]["stack"]
                _agent_event(emit, "bob-arch", "Bob", "done", "架构方案已确定", f"{' / '.join(stack[:3])} · {'Atoms Cloud SQLite' if cloud_schema else 'localStorage'}", tools=["选择技术栈并记录权衡", "设计数据模型与 API 边界"])
                record("Bob", f"架构：{' / '.join(stack[:3])}")
            merged = copy.deepcopy(prev_artifacts)
            merged.update(plan_artifacts)
            state["artifacts"] = merged
            state["cloud"] = cloud_schema if cloud_schema is not None else prev_cloud
            cloud_schema = state["cloud"]
            if cloud_schema:
                brief = state["artifacts"]["task_brief"]
                brief["needs_backend"] = True
                brief["needs_auth"] = bool(cloud_schema.get("auth"))
                brief["needs_data"] = True
            state["workflow"] = {"stage": "planned", "plan_approved": False, "last_mode": "plan" if mode == "plan" else "build", "planned_at": team.now_iso(), "original_prompt": state["artifacts"]["task_brief"].get("original_prompt") or prompt}

        artifacts = state["artifacts"]
        cloud_schema = state["cloud"]
        state["plan_done"] = True

        if mode == "plan":
            _agent_event(emit, "mike-plan-ready", "Mike", "done", "计划已就绪，等待你的批准", "任务简报、研究假设、PRD 与架构已保存；批准后 Alex 才会开始写代码。")
            record("Mike", "计划已就绪，等待用户批准")
            state["workflow"] = {"stage": "planned", "plan_approved": False, "last_mode": "plan", "planned_at": team.now_iso(), "original_prompt": artifacts["task_brief"].get("original_prompt") or prompt}
            artifacts["last_run"] = {"run_id": run_id, "mode": "plan", "engine": engine_mode, "status": "completed", "duration_ms": int((time.time() - start_time) * 1000), "agents": agents_used, "warnings": warnings, "finished_at": team.now_iso()}
            story_count = len(artifacts["prd"].get("stories", []))
            criteria_count = sum(len(s.get("acceptance", [])) for s in artifacts["prd"].get("stories", []))
            reply = (
                "团队计划已经完成并保存：\n\n"
                f"• **任务简报**：{team._str(artifacts['task_brief'].get('summary'), '', 120)}\n"
                f"• **PRD**：{story_count} 条用户故事，{criteria_count} 条验收标准\n"
                f"• **架构**：{' / '.join(artifacts['architecture'].get('stack', [])[:3])}\n"
                + ("• **云后端**：已设计 Atoms Cloud 认证与数据集合\n" if cloud_schema else "• **数据持久化**：localStorage（未启用云后端）\n")
                + "\n请打开右侧「团队」标签查看完整计划。确认无误后点击「批准计划并开始构建」，Alex 才会开始实现；也可以在下方追加修改意见。"
            )
            return _team_result(name=None, reply=reply, summary="团队计划已就绪", files={}, delete=[], artifacts=artifacts, cloud=cloud_schema, workflow=state["workflow"], engine=existing_engine, mode=engine_mode, cancelled=False, agents=agents_used, verification=None, stage="planned", plan_ready=True, no_version=True, warnings=warnings, run_id=run_id, start_time=start_time)

        # ------------------------------------------------------------------ Alex: build
        ensure_not_cancelled()
        state["phase"] = "build"
        _agent_event(emit, "alex-build", "Alex", "working", "读取 PRD 与架构，编写完整代码", tools=["读取团队计划", "实现页面 / 样式 / 交互", "接入 Atoms Cloud（如启用）"])
        engine_out = None
        if is_llm:
            if has_code:
                engine_res = _call_engineer_refine(settings, effective_prompt, artifacts, cloud_schema, existing_files, history, cancel_event=cancel_event, emit=emit)
                engine_out = None
            else:
                engine_res = _call_engineer_initial(settings, effective_prompt, artifacts, cloud_schema, cancel_event=cancel_event, emit=emit)
                engine_out = {"type": "llm", "slug": None}
        else:
            if spec is None:
                if has_code and isinstance(existing_engine, dict) and existing_engine.get("slug") in catalog.TEMPLATE_BY_SLUG:
                    slug = existing_engine["slug"]
                    meta = catalog.TEMPLATE_BY_SLUG[slug]
                    spec = {"slug": slug, "pack": existing_engine.get("pack"), "brand": existing_engine.get("brand") or meta["brand"], "accent": existing_engine.get("accent") or meta["accent"]}
                else:
                    spec = catalog.pick_demo_spec(effective_prompt)
            if not has_code:
                files_new, engine_spec = catalog.template_files(spec["slug"], pack=spec.get("pack"), brand=spec.get("brand"), accent=spec.get("accent"))
                engine_spec = {**engine_spec, "type": "demo"}
                if spec["slug"] == "atlas-crm":
                    engine_spec["brand"] = spec.get("brand") or "Atlas CRM"
                demo_name = _derive_name(spec)
                demo_reply = DEMO_REPLIES.get(spec["slug"], "已生成项目。").format(brand=spec.get("brand") or "") + "\n\n团队已完成任务规划、PRD、架构、实现、QA 验证、SEO 资产与增长方案；详情见「团队」标签。演示引擎不需要 API Key，配置真实 LLM 后可按任意想法生成。"
                engine_res = {"name": demo_name, "reply": demo_reply, "summary": f"生成{demo_name}", "files": files_new, "delete": []}
                engine_out = engine_spec
            else:
                demo_engine = dict(existing_engine) if isinstance(existing_engine, dict) else {"type": "template", "slug": "nova"}
                if demo_engine.get("slug") not in catalog.TEMPLATE_BY_SLUG and spec.get("slug") in catalog.TEMPLATE_BY_SLUG:
                    demo_engine = {"type": "template", "slug": spec["slug"], "pack": spec.get("pack"), "brand": spec.get("brand"), "accent": spec.get("accent")}
                ref = _run_demo_refine(effective_prompt, demo_engine, existing_files, current_title)
                engine_res = {"name": ref.get("name"), "reply": ref.get("reply") or "演示引擎已处理完成。", "summary": ref.get("summary") or "更新项目", "files": ref.get("files") or {}, "delete": ref.get("delete") or []}
                engine_out = ref.get("engine") or demo_engine
        ensure_not_cancelled()
        # Keep the shared team artifacts in sync when the offline demo engine
        # renames a brand/theme (so SEO JSON-LD, PRD and growth plan use the new brand).
        if engine_mode == "demo" and isinstance(engine_out, dict) and engine_out.get("brand"):
            old_brand = artifacts.get("task_brief", {}).get("brand")
            new_brand = engine_out.get("brand")
            if old_brand and new_brand and old_brand != new_brand:
                artifacts = _replace_text_deep(artifacts, old_brand, new_brand)
                state["artifacts"] = artifacts
                if isinstance(cloud_schema, dict):
                    cloud_schema = _replace_text_deep(cloud_schema, old_brand, new_brand)
                    state["cloud"] = cloud_schema
        changed_now = dict(engine_res.get("files") or {})
        delete_now = list(engine_res.get("delete") or [])
        full_files = dict(existing_files)
        full_files.update(changed_now)
        for p in delete_now:
            full_files.pop(p, None)

        if has_code and not changed_now and not delete_now:
            _agent_event(emit, "alex-build", "Alex", "done", "本次没有需要修改的代码", team._str(engine_res.get("summary"), "", 110))
            record("Alex", "本次没有需要修改的代码")
            _agent_event(emit, "mike-final", "Mike", "done", "已回复，无需改动代码", "保留现有文件与版本；本次请求已记录到对话与团队工件。")
            record("Mike", "已回复，无需改动代码")
            # The offline demo engine cannot apply arbitrary requests; keep the
            # previous verified artifacts instead of overwriting them with a
            # generic plan generated for the unrecognized instruction.
            keep_artifacts = copy.deepcopy(prev_artifacts) if (engine_mode == "demo" and prev_artifacts) else state["artifacts"]
            keep_artifacts["last_run"] = {"run_id": run_id, "mode": "build", "engine": engine_mode, "status": "no_changes", "duration_ms": int((time.time() - start_time) * 1000), "agents": agents_used, "warnings": warnings, "finished_at": team.now_iso()}
            workflow = copy.deepcopy(prev_workflow) if prev_workflow.get("stage") == "built" else {"stage": "built", "plan_approved": True, "last_mode": "build", "built_at": team.now_iso()}
            return _team_result(name=None, reply=engine_res.get("reply") or "本次没有修改代码。", summary=engine_res.get("summary") or "未改动文件", files={}, delete=[], artifacts=keep_artifacts, cloud=cloud_schema, workflow=workflow, engine=None, mode=engine_mode, cancelled=False, agents=agents_used, verification=None, stage="built", plan_ready=False, no_version=True, warnings=warnings, run_id=run_id, start_time=start_time)

        _agent_event(emit, "alex-build", "Alex", "done", f"已写入 {len(changed_now)} 个文件", team._str(engine_res.get("summary"), "", 110), tools=[f"{p}（{len(c):,} 字符）" for p, c in list(changed_now.items())[:4]])
        record("Alex", f"实现 {len(changed_now)} 个文件：{team._str(engine_res.get('summary'), '', 100)}")
        if not has_code:
            full_files["README.md"] = _build_readme(engine_res.get("name") or artifacts["task_brief"]["title"], artifacts, cloud_schema, engine_mode)

        # ------------------------------------------------------------------ David: deterministic verify + AI QA + repair loop
        ensure_not_cancelled()
        state["phase"] = "qa"
        _agent_event(emit, "david-verify-1", "David", "working", "运行确定性验证并映射 PRD 验收标准", tools=["资源 / 锚点 / 响应式检查", "JS 结构检查", "验收标准映射"])
        verification = verify.verify_project(full_files, artifacts, cloud_schema)
        qa_llm, qa_warn = None, None
        if is_llm:
            _agent_event(emit, "david-qa-1", "David", "working", "AI 审查代码是否符合 PRD 与验收标准", tools=["对照 PRD 用户故事", "检查真实交互与云后端接入"])
        qa_llm, qa_warn = _call_qa_llm(settings, prompt=effective_prompt, artifacts=artifacts, files=full_files, cloud_schema=cloud_schema, verification=verification, cancel_event=cancel_event, emit=emit, round_no=1) if is_llm else (None, None)
        if qa_warn:
            warnings.append(qa_warn)
        qa = _combine_qa(verification, qa_llm, rounds=0)
        _agent_event(emit, "david-verify-1", "David", "done", "确定性验证：" + verification["summary"], _qa_brief(qa), tools=[f"{c['label']}：{c['status']}" for c in verification["checks"][:6]])
        record("David", "验证：" + verification["summary"] + (f"；AI 审查：{qa_llm.get('summary', '')}" if qa_llm else ""))
        if is_llm and qa_llm:
            _agent_event(emit, "david-qa-1", "David", "done", f"AI 代码审查：{'通过' if qa_llm['verdict'] == 'pass' else '发现需修复问题'}", team._str(qa_llm.get("summary"), "", 110), tools=[f"得分 {qa_llm['score']}", f"问题 {len(qa_llm['issues'])} 项"])
        rounds = 0
        while is_llm and not qa["passed"] and rounds < MAX_QA_ROUNDS:
            ensure_not_cancelled()
            blocking = [i for i in qa.get("issues", []) if i.get("severity") in ("high", "medium")]
            if not blocking:
                break
            rounds += 1
            _agent_event(emit, f"alex-repair-{rounds}", "Alex", "working", f"根据 QA 报告修复问题（第 {rounds} 轮）", tools=[i.get("title", "") for i in blocking[:5]])
            fix_lines = "\n".join(
                f"- [{i.get('severity', 'medium')}] {i.get('title', '')}：{i.get('detail', '')}（修复建议：{i.get('fix', '')}；验收项：{i.get('acceptance', '') or '通用'}）"
                for i in blocking[:6]
            )
            fix_prompt = f"QA 修复指令：请修复以下验收问题，保持其他功能不变，并返回修改后的完整文件与 delete 列表：\n{fix_lines}\n原始用户需求：{effective_prompt}"
            try:
                fix_res = _call_engineer_refine(settings, fix_prompt, artifacts, cloud_schema, full_files, [], cancel_event=cancel_event, emit=emit)
            except RunCancelled:
                raise
            except AppError as exc:
                warnings.append(f"第 {rounds} 轮自动修复失败：{exc.message}")
                _agent_event(emit, f"alex-repair-{rounds}", "Alex", "done", "自动修复未完成，保留当前版本", exc.message[:120])
                break
            fix_files = dict(fix_res.get("files") or {})
            fix_delete = list(fix_res.get("delete") or [])
            if not fix_files and not fix_delete:
                warnings.append(f"第 {rounds} 轮自动修复未返回有效文件")
                _agent_event(emit, f"alex-repair-{rounds}", "Alex", "done", "模型未返回有效修复", "保留当前版本并记录未解决问题")
                break
            full_files.update(fix_files)
            for p in fix_delete:
                if p != "index.html":
                    full_files.pop(p, None)
            if engine_res.get("reply"):
                engine_res["reply"] = engine_res["reply"].rstrip() + f"\n\n已根据 QA 报告完成第 {rounds} 轮修复。"
            _agent_event(emit, f"alex-repair-{rounds}", "Alex", "done", f"已应用第 {rounds} 轮修复", f"修改 {len(fix_files)} 个文件、删除 {len(fix_delete)} 个文件", tools=list(fix_files.keys())[:4])
            record("Alex", f"根据 QA 报告完成第 {rounds} 轮修复（{len(fix_files)} 个文件）")
            _agent_event(emit, f"david-verify-{rounds + 1}", "David", "working", "重新运行验证与验收映射")
            verification = verify.verify_project(full_files, artifacts, cloud_schema)
            qa_llm, qa_warn = _call_qa_llm(settings, prompt=effective_prompt, artifacts=artifacts, files=full_files, cloud_schema=cloud_schema, verification=verification, cancel_event=cancel_event, emit=emit, round_no=rounds + 1)
            if qa_warn:
                warnings.append(qa_warn)
            qa = _combine_qa(verification, qa_llm, rounds=rounds)
            _agent_event(emit, f"david-verify-{rounds + 1}", "David", "done", "确定性验证：" + verification["summary"], _qa_brief(qa), tools=[f"{c['label']}：{c['status']}" for c in verification["checks"][:6]])
            if qa_llm:
                _agent_event(emit, f"david-qa-{rounds + 1}", "David", "done", f"复审：{'通过' if qa_llm['verdict'] == 'pass' else '仍有待修复问题'}", team._str(qa_llm.get("summary"), "", 110), tools=[f"得分 {qa_llm['score']}"])
            record("David", f"第 {rounds} 轮复审：{qa.get('summary', '')[:110]}")
        qa["rounds"] = rounds
        qa["warnings"] = warnings
        artifacts["qa"] = qa

        # ------------------------------------------------------------------ Sarah: SEO
        ensure_not_cancelled()
        state["phase"] = "seo"
        _agent_event(emit, "sarah-seo", "Sarah", "working", "注入 SEO 元数据并生成 robots.txt / sitemap.xml", tools=["补充 Open Graph / Twitter Card", "注入 JSON-LD 结构化数据", "生成 robots.txt 与 sitemap.xml"])
        brand_name = artifacts["task_brief"].get("brand") or engine_res.get("name") or artifacts["task_brief"]["title"]
        title_hint = engine_res.get("name") or artifacts["task_brief"]["title"]
        seo_meta_before = artifacts.get("seo") or {}
        full_files, seo_changed, seo_result = verify.apply_seo_assets(full_files, artifacts, title=title_hint, brand=brand_name, cloud=cloud_schema)
        artifacts["seo"] = {**seo_meta_before, **seo_result}
        _agent_event(emit, "sarah-seo", "Sarah", "done", "SEO 资产已就绪", team._str(seo_result.get("summary"), "", 110), tools=[f"关键词：{'、'.join(seo_result.get('keywords', [])[:4])}", f"新增文件：{'、'.join(seo_result.get('files_added', [])) or '无'}"])
        record("Sarah", seo_result.get("summary") or "SEO 资产已生成")

        # ------------------------------------------------------------------ Adrian: growth
        ensure_not_cancelled()
        state["phase"] = "growth"
        _agent_event(emit, "adrian-growth", "Adrian", "working", "制定定位、渠道组合、广告文案与 UTM 方案", tools=["定位与 ICP", "渠道与 3 条广告文案", "UTM 链接与转化事件"])
        growth = team.build_growth_plan(artifacts, title=title_hint, brand=brand_name)
        artifacts["growth"] = growth
        _agent_event(emit, "adrian-growth", "Adrian", "done", "增长方案已生成", growth["summary"], tools=["渠道组合与广告文案", "UTM 链接与转化事件", "发布检查清单"])
        record("Adrian", growth["summary"])

        # ------------------------------------------------------------------ Mike: finalize
        if has_code:
            final_changed = {p: c for p, c in full_files.items() if existing_files.get(p) != c}
            final_deleted = [p for p in existing_files if p not in full_files]
        else:
            final_changed = dict(full_files)
            final_deleted = []
        summary_text = team._str(engine_res.get("summary") or ("生成 " + title_hint), "更新项目", 80)
        artifacts["last_run"] = {"run_id": run_id, "mode": "build", "engine": engine_mode, "status": "completed", "duration_ms": int((time.time() - start_time) * 1000), "agents": agents_used, "warnings": warnings, "finished_at": team.now_iso()}
        state["workflow"] = {"stage": "built", "plan_approved": True, "last_mode": "build", "built_at": team.now_iso(), "original_prompt": artifacts["task_brief"].get("original_prompt") or prompt}
        verification_payload = {
            "passed": qa["passed"], "score": qa["score"], "summary": qa.get("summary", ""), "rounds": rounds,
            "checks_total": len(verification["checks"]),
            "checks_passed": sum(1 for c in verification["checks"] if c["status"] == "pass"),
            "issues_open": len([i for i in qa.get("issues", []) if i.get("severity") in ("high", "medium")]),
        }
        reply = (engine_res.get("reply") or "已完成。").rstrip()
        reply += f"\n\n**团队验证**：{qa.get('summary', '')}。Sarah 已注入 SEO 元数据、robots.txt 与 sitemap.xml，Adrian 已生成增长方案，完整工件见右侧「团队」标签。"
        if not qa.get("passed"):
            open_titles = [i.get("title", "") for i in qa.get("issues", []) if i.get("severity") in ("high", "medium")]
            if open_titles:
                reply += " 仍有待处理项：" + "；".join(open_titles[:3]) + "。可在发布面板查看，或继续发送消息让团队修复。"
        _agent_event(emit, "mike-final", "Mike", "working", "汇总变更、验证结果与版本卡片")
        _agent_event(emit, "mike-final", "Mike", "done", f"交付完成 · {summary_text}", f"QA {'通过' if qa.get('passed') else '仍有待处理项'}（{qa.get('score')} 分，修复 {rounds} 轮）· 修改 {len(final_changed)} 个文件")
        record("Mike", "汇总交付结果并生成版本卡片")
        new_name = engine_res.get("name") or (None if has_code else artifacts["task_brief"].get("title"))
        return _team_result(
            name=new_name, reply=reply, summary=summary_text, files=final_changed, delete=final_deleted,
            artifacts=artifacts, cloud=cloud_schema, workflow=state["workflow"], engine=engine_out,
            mode=engine_mode, cancelled=False, agents=agents_used, verification=verification_payload,
            stage="built", plan_ready=False, no_version=not bool(final_changed or final_deleted),
            warnings=warnings, run_id=run_id, start_time=start_time,
        )
    except RunCancelled:
        return _cancelled_pipeline_result(
            state=state, prev_artifacts=prev_artifacts, prev_workflow=prev_workflow, prev_cloud=prev_cloud,
            existing_engine=existing_engine, engine_mode=engine_mode, run_id=run_id, start_time=start_time,
            agents=agents_used, prompt=prompt,
        )


def _derive_name(spec: dict) -> str:
    slug = spec["slug"]
    meta = catalog.TEMPLATE_BY_SLUG[slug]
    brand = spec["brand"]
    if slug == "nova":
        pack = spec.get("pack") or "brand"
        if pack == "brand" and brand == meta["brand"]:
            return meta["name"]
        label = PACK_NAMES.get(pack, "品牌官网")
        return f"{brand} · {label}"[:30]
    if brand == meta["brand"]:
        return meta["name"]
    return f"{brand} · {DEMO_KIND_LABELS.get(slug, meta['category'])}"[:30]


def run_demo_generation(
    prompt: str,
    *,
    engine: dict | None = None,
    existing_files: dict[str, str] | None = None,
    current_title: str | None = None,
) -> dict:
    """Create or refine code without any API key using built-in templates."""
    if existing_files is None:
        spec = catalog.pick_demo_spec(prompt)
        files, engine_spec = catalog.template_files(
            spec["slug"], pack=spec["pack"], brand=spec["brand"], accent=spec["accent"]
        )
        engine_spec = {**engine_spec, "type": "demo"}
        slug = spec["slug"]
        meta = catalog.TEMPLATE_BY_SLUG[slug]
        name = _derive_name(spec)
        files["README.md"] = catalog.make_readme(
            name, f"{meta['description']}（由内置演示引擎生成，可直接在浏览器打开运行）"
        )
        reply = DEMO_REPLIES[slug].format(brand=spec["brand"]) + DEMO_NOTE
        if slug == "memory" and not any(k in prompt.lower() for k in ("记忆", "翻牌", "配对", "memory")):
            reply = (
                "演示引擎目前内置的小游戏是「记忆翻牌」，已为你生成这个可直接游玩的版本："
                "包含三种难度、计时与步数统计、最佳纪录和胜利彩带。"
                + DEMO_NOTE
            )
        return {
            "name": name,
            "reply": reply,
            "summary": f"生成{name}",
            "files": files,
            "delete": [],
            "engine": engine_spec,
            "mode": "demo",
        }

    return _run_demo_refine(prompt, engine or {}, existing_files, current_title or "")


REFINE_BRAND_RES = [
    re.compile(
        r"(?:品牌名?|网站名?|店名|名称|名字|游戏名|看板名|标题)\s*(?:改为|改成|换成|替换为|设为|设置成|设为|变为|叫)\s*"
        r"[「“\"'《『]?([^」”\"'》』，,。；;\s]{1,24})"
    ),
    re.compile(r"(?:改名为|重命名为|更名为)\s*[「“\"'《『]?([^」”\"'》』，,。；;\s]{1,24})"),
]


def _extract_refine_brand(prompt: str) -> str | None:
    text = prompt or ""
    for pattern in REFINE_BRAND_RES:
        match = pattern.search(text)
        if match:
            brand = match.group(1).strip("「」“”\"'《》『』").strip()
            brand = re.sub(r"(?:并|且|然后)$", "", brand).strip()
            if brand and brand not in ("这个", "那个", "它", "什么"):
                return brand[:24]
    return None


def _run_demo_refine(prompt: str, engine: dict, existing_files: dict[str, str], current_title: str) -> dict:
    spec = dict(engine or {})
    slug = spec.get("slug")
    if slug not in catalog.TEMPLATE_BY_SLUG:
        slug = "nova"
    old_brand = str(spec.get("brand") or catalog.TEMPLATE_BY_SLUG[slug]["brand"])
    old_accent = catalog.normalize_accent(str(spec.get("accent") or catalog.TEMPLATE_BY_SLUG[slug]["accent"]))
    meta = catalog.TEMPLATE_BY_SLUG[slug]

    new_brand = _extract_refine_brand(prompt)
    requested_accent = catalog.find_accent(prompt)

    new_files: dict[str, str] = {}
    notes: list[str] = []
    brand_changed = bool(new_brand and new_brand != old_brand)
    accent_changed = bool(requested_accent and requested_accent.upper() != old_accent.upper())

    if brand_changed:
        new_brand = str(new_brand)
        candidates = [old_brand, html.escape(old_brand)]
        replacements = [new_brand, html.escape(new_brand)]
        seen_brand = False
        for path, content in existing_files.items():
            if path.lower() == "readme.md":
                continue
            updated = content
            for source, target in zip(candidates, replacements):
                if source and source in updated:
                    updated = updated.replace(source, target)
            if updated != content:
                new_files[path] = updated
                seen_brand = True
        if seen_brand:
            notes.append(f"品牌名已从「{old_brand}」更新为「{new_brand}」，页面中的相关文案已同步替换")
        else:
            notes.append(f"品牌名已更新为「{new_brand}」")
    else:
        new_brand = old_brand

    final_accent = requested_accent or old_accent
    if accent_changed and "styles.css" in existing_files:
        updated_css = catalog.apply_theme_css(existing_files["styles.css"], final_accent)
        if updated_css != existing_files["styles.css"]:
            new_files["styles.css"] = updated_css
            color_name = catalog.ACCENT_NAMES.get(final_accent.upper(), final_accent.upper())
            notes.append(f"主题色已切换为{color_name}（{final_accent.upper()}），按钮、标签与高亮区域已同步更新")
    if requested_accent is None:
        final_accent = old_accent

    new_engine = {
        **spec,
        "type": spec.get("type") or "template",
        "slug": slug,
        "pack": spec.get("pack") if slug == "nova" else None,
        "brand": new_brand,
        "accent": final_accent,
    }

    if not new_files:
        reply = (
            "本次没有改动任何文件。内置演示引擎目前支持两类离线修改：\n\n"
            "• **更换品牌名**：例如「把品牌名改为『山雾咖啡』」\n"
            "• **更换主题色**：例如「主色换成森林绿 / 日落橙 / 莓果粉 / 极光青」\n\n"
            "更自由的结构、功能与文案修改，请点击左下角的引擎状态，在「LLM 配置」中接入真实模型后再试。"
        )
        return {
            "name": None,
            "reply": reply,
            "summary": "未改动文件",
            "files": {},
            "delete": [],
            "engine": new_engine,
            "mode": "demo",
        }

    new_title = None
    if brand_changed:
        if current_title and old_brand in current_title:
            new_title = current_title.replace(old_brand, new_brand)[:60]
        elif not current_title or current_title in (meta["name"], "未命名项目"):
            new_title = _derive_name({"slug": slug, "pack": spec.get("pack"), "brand": new_brand})
    reply = "演示引擎已完成修改：" + "；".join(notes) + "。\n\n预览已刷新，改动已保存为新版本。"
    return {
        "name": new_title,
        "reply": reply,
        "summary": "；".join(notes)[:80],
        "files": new_files,
        "delete": [],
        "engine": new_engine,
        "mode": "demo",
    }
