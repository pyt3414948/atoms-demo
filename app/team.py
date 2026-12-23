"""Atoms-style AI team: roles, shared artifacts, planner/QA prompts and demo plans.

The team mirrors the official Atoms workflow:
Mike (Team Leader) -> Iris (Research) -> Emma (PRD) -> Bob (Architecture)
-> Alex (Engineering) -> David (QA/Verification) -> Sarah (SEO) -> Adrian (Growth).
"""

from __future__ import annotations

import copy
import re
from datetime import datetime, timezone

from . import catalog

AGENTS = {
    "Mike": {"role": "团队负责人", "initial": "M", "color": "#4267ff"},
    "Iris": {"role": "深度研究员", "initial": "I", "color": "#0e9a9a"},
    "Emma": {"role": "产品经理", "initial": "E", "color": "#d9534f"},
    "Bob": {"role": "架构师", "initial": "B", "color": "#7c5cff"},
    "Alex": {"role": "工程师", "initial": "A", "color": "#1e9a6b"},
    "David": {"role": "数据分析 / QA", "initial": "D", "color": "#c98608"},
    "Sarah": {"role": "SEO 专家", "initial": "S", "color": "#d9537a"},
    "Adrian": {"role": "广告增长专家", "initial": "Ad", "color": "#8f5b2f"},
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _str(value, default: str = "", limit: int = 600) -> str:
    if isinstance(value, (list, tuple)):
        value = "；".join(str(v) for v in value if v is not None)
    if isinstance(value, dict):
        value = "；".join(f"{k}：{v}" for k, v in value.items())
    text = re.sub(r"\s+", " ", str(value if value is not None else default)).strip()
    return (text or default)[:limit]


def _list(value, limit: int = 10, item_limit: int = 240) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        parts = [p.strip(" -•\t") for p in re.split(r"[\n；;]+", value) if p.strip(" -•\t")]
        return [p[:item_limit] for p in parts][:limit] or [value.strip()[:item_limit]]
    if isinstance(value, dict):
        return [f"{k}：{_str(v, '', item_limit)}" for k, v in list(value.items())[:limit]]
    if isinstance(value, (list, tuple)):
        out = []
        for item in value:
            if isinstance(item, dict):
                text = item.get("title") or item.get("name") or item.get("decision") or item.get("text") or "；".join(f"{k}：{v}" for k, v in item.items())
                out.append(_str(text, "", item_limit))
            elif item is not None and str(item).strip():
                out.append(_str(item, "", item_limit))
        return out[:limit]
    return [_str(value, "", item_limit)]


def _first(raw: dict, keys: tuple[str, ...], default=""):
    for key in keys:
        if key in raw and raw[key] not in (None, "", []):
            return raw[key]
    return default


# ---------------------------------------------------------------------------
# Profiles used by the offline demo team (no LLM required)
# ---------------------------------------------------------------------------
BASE_PROFILES: dict[str, dict] = {
    "nova:coffee": {
        "app_type": "品牌官网", "title": "精品咖啡品牌官网", "brand": "山雾咖啡",
        "audience": "城市里喜欢精品咖啡、重视门店氛围与豆子品质的年轻上班族与咖啡爱好者",
        "problem": "独立咖啡馆缺少一个能同时讲清品牌气质、展示今日菜单并承接到店预约的线上门面。",
        "goals": ["用有质感的品牌故事建立信任", "清晰展示当季咖啡豆与今日菜单", "提供预约到店与订阅入口"],
        "features": ["品牌首屏与门店气质展示", "今日菜单与产品卡片", "品牌坚持与产地故事", "顾客口碑与常见问题", "预约到店 / 订阅表单"],
        "out_of_scope": ["真实在线支付与订单履约", "第三方外卖平台对接"],
        "keywords": ["精品咖啡", "手冲咖啡", "咖啡馆官网", "今日菜单", "到店预约"],
    },
    "nova:restaurant": {
        "app_type": "品牌官网", "title": "时令家常菜餐厅官网", "brand": "灶间小馆",
        "audience": "老城区周边家庭客群与喜欢时令家常菜的本地食客",
        "problem": "口碑不错的老街小馆缺少线上菜牌与订座入口，新客难以了解招牌菜和预订方式。",
        "goals": ["呈现每日新鲜采购与时令菜牌", "传递认真做饭的品牌温度", "让顾客快速完成订座意向登记"],
        "features": ["品牌首屏与到店信息", "今日菜牌与招牌菜", "食材与灶间故事", "食客评价与常见问题", "订座意向表单"],
        "out_of_scope": ["外卖配送与在线支付", "多门店加盟管理后台"],
        "keywords": ["家常菜", "时令餐厅", "餐厅官网", "订座", "今日菜牌"],
    },
    "nova:flower": {
        "app_type": "品牌官网", "title": "社区花艺工作室官网", "brand": "花间集",
        "audience": "注重生活仪式感的城市居民、礼赠人群与小型活动客户",
        "problem": "花艺工作室的每周花单与订阅服务缺少稳定展示窗口，顾客难以了解当季花材和预订方式。",
        "goals": ["展示每日新鲜花材与本周花单", "传达自然松弛的花艺风格", "承接花束预订与周期订阅"],
        "features": ["当季花材首屏", "本周花单与价格", "花艺理念与主理人故事", "订阅用户评价", "预订与订阅表单"],
        "out_of_scope": ["冷链物流跟踪", "大型活动报价系统"],
        "keywords": ["花艺工作室", "鲜花预订", "一周一花", "花束定制", "同城送花"],
    },
    "nova:saas": {
        "app_type": "SaaS 落地页", "title": "AI 团队协作 SaaS 官网", "brand": "Nexa",
        "audience": "5–500 人规模、希望减少会议和工具切换的产品与运营团队",
        "problem": "团队信息散落在多个工具里，进度同步依赖会议，缺少一个把项目、文档与自动化串起来的工作台。",
        "goals": ["清晰传达产品价值与核心场景", "展示透明的三档定价", "获取免费试用与演示预约线索"],
        "features": ["AI 会议纪要与待办提炼", "项目、文档与目标一体化", "企业级权限与审计日志", "三档定价与 FAQ"],
        "out_of_scope": ["真实计费与账号开通", "企业 SSO 对接"],
        "keywords": ["AI 协作", "团队工作台", "项目管理 SaaS", "会议纪要", "SaaS 官网"],
    },
    "nova:portfolio": {
        "app_type": "个人品牌站", "title": "独立设计师作品集", "brand": "林间",
        "audience": "寻找品牌与数字体验设计伙伴的创业团队、文化机构与消费品牌",
        "problem": "独立设计师需要用一个克制但有观点的作品集，在几秒内让潜在客户理解能力边界与合作方式。",
        "goals": ["展示精选案例与个人方法论", "建立专业可信的品牌形象", "引导潜在客户发起合作咨询"],
        "features": ["个人定位首屏", "精选案例卡片", "工作方式与能力范围", "客户评价", "合作咨询入口"],
        "out_of_scope": ["在线合同签署", "案例后台管理"],
        "keywords": ["独立设计师", "作品集", "品牌设计", "数字体验", "设计工作室"],
    },
    "nova:brand": {
        "app_type": "品牌官网", "title": "生活方式品牌官网", "brand": "Nova",
        "audience": "关注生活美学、愿意为设计与品质付费的城市消费者",
        "problem": "新消费品牌需要在一屏之内讲清楚自己是谁、为谁设计，以及为什么值得被选择。",
        "goals": ["建立有辨识度的品牌第一印象", "用产品系列承接浏览兴趣", "通过口碑与 FAQ 降低决策顾虑"],
        "features": ["品牌故事首屏", "本季精选系列", "设计理念与材质坚持", "用户口碑", "订阅与联系表单"],
        "out_of_scope": ["真实购物车与结算", "会员积分体系"],
        "keywords": ["生活方式品牌", "品牌官网", "新品发布", "产品展示", "品牌故事"],
    },
    "flowboard": {
        "app_type": "Web 应用", "title": "拖拽式任务看板", "brand": "FlowBoard",
        "audience": "需要管理个人待办或 3–10 人小团队任务的知识工作者与项目负责人",
        "problem": "任务散落在聊天与便签里，缺少一个打开即用、能直观看到进度并自动保存的轻量看板。",
        "goals": ["三列看板直观呈现待办、进行中与已完成", "支持新建、编辑、删除与拖拽流转", "按优先级与关键词快速筛选并统计完成率"],
        "features": ["三列拖拽看板", "任务新建 / 编辑 / 删除弹窗", "优先级、截止时间与搜索", "完成率统计与示例数据恢复", "localStorage 自动保存"],
        "out_of_scope": ["多人实时协作", "账号体系与云同步"],
        "keywords": ["任务看板", "待办事项", "看板工具", "项目管理", "拖拽看板"],
        "local_model": [{"name": "tasks", "fields": "id, title, desc, status, priority, due, createdAt", "storage": "localStorage"}],
    },
    "focus": {
        "app_type": "Web 应用", "title": "番茄专注钟", "brand": "Focus",
        "audience": "需要长时间深度工作的学生、设计师、开发者与远程办公人群",
        "problem": "容易在任务之间频繁切换，缺少把计时、任务清单、白噪音与专注记录合在一起的轻量工具。",
        "goals": ["提供专注 / 短休 / 长休三种番茄计时模式", "让用户维护今日专注任务并记录完成情况", "用白噪音、提示音与近 7 天统计帮助建立节奏"],
        "features": ["环形进度番茄计时器", "今日专注任务清单", "白噪音与完成提示音", "专注次数、时长与近 7 天柱状图"],
        "out_of_scope": ["跨设备同步", "团队专注排行"],
        "keywords": ["番茄钟", "专注计时器", "番茄工作法", "白噪音", "专注统计"],
        "local_model": [{"name": "focus.tasks", "fields": "id, text, done", "storage": "localStorage"}, {"name": "focus.stats", "fields": "date -> sessions, minutes", "storage": "localStorage"}],
    },
    "ledger": {
        "app_type": "Web 应用", "title": "个人轻记账", "brand": "Ledger",
        "audience": "希望掌控每月收支、但不想使用复杂财务软件的年轻职场人与自由职业者",
        "problem": "记账工具往往过重或需要注册，用户需要一个能在 30 秒内记一笔并直观看到预算与分类占比的工具。",
        "goals": ["快速记录收入与支出并选择分类", "按月查看收支流水、结余与预算进度", "用环形图展示支出构成并支持预算调整"],
        "features": ["本月结余 / 收入 / 支出概览", "记一笔弹窗与分类筛选", "预算进度与调整", "支出构成环形图", "月份切换与示例数据恢复"],
        "out_of_scope": ["银行卡自动导入", "多币种汇率换算"],
        "keywords": ["记账本", "个人记账", "预算管理", "收支统计", "月度账单"],
        "local_model": [{"name": "transactions", "fields": "id, type, amount, category, note, date", "storage": "localStorage"}, {"name": "budget", "fields": "monthly budget number", "storage": "localStorage"}],
    },
    "memory": {
        "app_type": "小游戏", "title": "记忆翻牌配对小游戏", "brand": "Flips",
        "audience": "想在碎片时间放松大脑、喜欢轻量益智游戏的各年龄段用户",
        "problem": "很多小游戏需要下载或注册，缺少一个打开即玩、有难度梯度和最佳纪录的翻牌配对游戏。",
        "goals": ["提供规则清晰的翻牌配对玩法", "用计时、步数与三种难度保持挑战性", "记录最佳成绩并用动画与彩带提供正反馈"],
        "features": ["简单 / 进阶 / 挑战三种难度", "3D 翻牌与配对动画", "步数、计时与最佳纪录", "胜利彩带与下一难度引导"],
        "out_of_scope": ["在线排行榜", "多人对战"],
        "keywords": ["记忆翻牌", "配对游戏", "翻牌小游戏", "益智游戏", "记忆训练"],
        "local_model": [{"name": "flips.best", "fields": "difficulty -> moves, time", "storage": "localStorage"}],
    },
    "pulse": {
        "app_type": "数据看板", "title": "增长分析仪表盘", "brand": "Pulse",
        "audience": "需要快速查看营收、用户、渠道与订单表现的增长负责人和创业团队",
        "problem": "关键业务指标散落在多个后台，缺少一个可在浏览器中直接查看趋势、渠道与订单的深色数据面板。",
        "goals": ["集中展示核心 KPI 与时间范围切换", "用折线图与环形图呈现营收趋势和渠道结构", "展示最近订单与本月目标进度并支持导出"],
        "features": ["4 个核心 KPI 与迷你趋势图", "Canvas 营收 / 订单趋势图与悬浮明细", "SVG 流量渠道环形图", "最近订单表与本月目标", "近 7 / 30 / 90 天切换与 CSV 导出"],
        "out_of_scope": ["真实数据仓库连接", "用户权限管理"],
        "keywords": ["数据分析", "增长仪表盘", "运营看板", "营收分析", "数据可视化"],
        "local_model": [{"name": "datasets", "fields": "range -> revenue[], orders[], channels, orders", "storage": "浏览器内确定性生成（不落盘）"}],
    },
    "atlas-crm": {
        "app_type": "全栈 Web 应用", "title": "云客户管理 CRM", "brand": "Atlas CRM",
        "audience": "需要管理销售线索、跟进节奏与成交金额的小型销售团队、独立顾问与创业公司",
        "problem": "客户信息散落在表格和聊天里，缺少带登录、团队数据隔离与服务端持久化的轻量 CRM。",
        "goals": ["提供邮箱注册 / 登录与数据归属隔离", "支持客户线索的新建、编辑、删除与阶段流转", "用仪表盘统计客户数、预计金额与成交金额"],
        "features": ["邮箱注册 / 登录 / 退出与会话保持", "客户线索列表、搜索与阶段筛选", "新增 / 编辑 / 删除客户弹窗", "销售统计卡片与负责人隔离", "Atoms Cloud 本地 SQLite 持久化"],
        "out_of_scope": ["邮件自动发送", "第三方日历同步"],
        "needs_backend": True, "needs_auth": True, "needs_data": True,
        "keywords": ["CRM", "客户管理", "销售线索", "全栈应用", "登录系统"],
    },
}

DEFAULT_PROFILE = {
    "app_type": "Web 应用", "title": "对话生成的应用", "brand": "Atoms App",
    "audience": "希望快速验证想法的产品创建者与业务团队",
    "problem": "用户需要一个可以直接使用、能真实交互并可持续迭代的网页应用。",
    "goals": ["围绕核心任务提供完整可用的主流程", "保证桌面与移动端体验一致", "保留清晰的代码边界以便后续继续修改"],
    "features": ["核心任务流程", "响应式界面", "本地状态保存与交互反馈"],
    "out_of_scope": ["需要额外付费账号才能使用的外部服务"],
    "keywords": ["网页应用", "在线工具", "效率工具", "产品原型"],
}


def profile_for(spec: dict | None) -> dict:
    if not spec:
        return dict(DEFAULT_PROFILE)
    slug = spec.get("slug") or "nova"
    if slug == "nova":
        key = f"nova:{spec.get('pack') or 'brand'}"
    else:
        key = slug
    profile = dict(DEFAULT_PROFILE)
    profile.update(BASE_PROFILES.get(key, BASE_PROFILES["nova:brand"]))
    if spec.get("brand"):
        profile["brand"] = spec["brand"]
    return profile


# ---------------------------------------------------------------------------
# Demo team planning (deterministic, still produces real structured artifacts)
# ---------------------------------------------------------------------------
def _stories_for(profile: dict, cloud_schema: dict | None) -> list[dict]:
    features = profile.get("features") or ["核心功能"]
    stories = [
        {
            "id": "US-1", "title": "访问首页并看到完整品牌 / 应用首屏",
            "as_a": profile["audience"], "want": "打开页面就能理解产品是什么、能做什么", "so_that": "我可以决定是否继续使用",
            "acceptance": ["核心页面正常渲染，样式与脚本资源无缺失", "在手机与桌面端都具备响应式布局"],
        },
        {
            "id": "US-2", "title": f"完成核心交互：{features[0]}",
            "as_a": "目标用户", "want": f"使用「{features[0]}」以及页面上的主要按钮和表单", "so_that": "核心任务可以顺利完成",
            "acceptance": ["页面上的主要按钮、表单和筛选控件在点击后都有真实反馈", "关键操作结果会立即反映在当前界面中"],
        },
    ]
    if cloud_schema and cloud_schema.get("enabled"):
        collection_labels = "、".join(c.get("label") or c.get("name") for c in cloud_schema.get("collections", [])) or "业务数据"
        stories.append(
            {
                "id": "US-3", "title": "注册登录并在云端持久化业务数据",
                "as_a": "团队使用者", "want": f"注册账号后创建和修改{collection_labels}", "so_that": "数据保存在服务端并在下次登录后仍然存在",
                "acceptance": [
                    "用户可以通过邮箱和密码完成注册、登录与退出",
                    "登录用户只能查看和修改自己拥有的记录，未登录访问会被拒绝",
                    "客户记录通过 Atoms.db 写入云数据库，刷新页面后数据仍然保留",
                ],
            }
        )
    else:
        stories.append(
            {
                "id": "US-3", "title": "数据在刷新后仍然保留",
                "as_a": "回访用户", "want": "关闭或刷新页面后仍能看到之前的操作结果", "so_that": "不需要每次重新开始",
                "acceptance": ["用户产生的状态与数据保存在 localStorage 中，刷新页面后保持同步"],
            }
        )
    stories.append(
        {
            "id": "US-4", "title": "页面具备发布就绪的 SEO 与分享信息",
            "as_a": "产品负责人", "want": "页面带上标题、描述、结构化数据与 robots / sitemap", "so_that": "上线后可以被搜索引擎和社交平台正确理解",
            "acceptance": ["生成 robots.txt 与 sitemap.xml，并注入了 Open Graph 等 SEO 元数据"],
        }
    )
    return stories


def build_demo_plan(prompt: str, spec: dict, cloud_schema: dict | None = None, *, mode: str = "build") -> dict:
    profile = profile_for(spec)
    brand = profile["brand"]
    title = f"{brand} · {profile['title']}" if brand.lower() not in profile["title"].lower() else profile["title"]
    cloud_enabled = bool(cloud_schema and cloud_schema.get("enabled"))
    local_stack = ["HTML5", "CSS3（Grid / Flex + CSS 变量）", "原生 JavaScript（无构建步骤）"]
    if cloud_enabled:
        local_stack += ["Atoms Cloud 本地运行时（SQLite）", "window.Atoms SDK（auth + db）"]
        persistence = "数据通过 window.Atoms.db 写入服务端 SQLite，登录会话通过 window.Atoms.auth 管理"
        persistence_reason = "客户数据需要跨会话保留并按用户隔离，因此选择真实服务端数据库而不是仅靠 localStorage"
        persistence_tradeoff = "需要依赖本地云运行时；导出为纯静态包时需自行提供同类后端或改回本地存储"
    else:
        local_stack.append("localStorage 本地持久化")
        persistence = "用户状态保存在浏览器 localStorage，刷新页面后自动恢复"
        persistence_reason = "无需账号和后端即可立即使用，适合单机工具与官网演示"
        persistence_tradeoff = "数据只存在于当前浏览器，无法跨设备同步"

    brief = {
        "title": profile["title"], "brand": brand, "summary": _str(prompt, profile["problem"], 260),
        "app_type": profile["app_type"], "audience": profile["audience"], "goals": profile["goals"],
        "constraints": ["桌面、平板与手机端响应式布局", "所有主要按钮与表单必须有真实交互反馈", "不依赖需要 API Key 的外部服务", "代码保持原生 HTML/CSS/JS，可直接预览与导出"],
        "quality_rules": ["核心流程可完整走通", "无未完成占位符", "用户输入渲染前进行 HTML 转义", "发布前通过静态验证与安全检查"],
        "required_specialists": ["Mike", "Iris", "Emma", "Bob", "Alex", "David", "Sarah", "Adrian"],
        "needs_backend": cloud_enabled, "needs_auth": bool(cloud_schema and cloud_schema.get("auth")), "needs_data": cloud_enabled,
        "original_prompt": prompt, "workflow_mode": mode,
    }
    research = {
        "summary": "基于提示词与模板库生成的本地研究假设（演示引擎未进行实时联网检索）",
        "market": f"{profile['app_type']}的核心用户更关注「{profile['goals'][0]}」以及能否立即体验完整流程。",
        "audience": profile["audience"],
        "competitors": ["通用建站模板：视觉尚可但缺少真实业务交互与数据持久化", "单点工具：只解决一个步骤，需要多个工具拼接", "传统定制开发：交付周期长、修改成本高"],
        "opportunity": f"用一个定位清晰、可交互并可继续迭代的{profile['app_type']}，在首屏就证明价值并承接核心转化动作。",
        "keywords": profile.get("keywords", []),
        "assumptions": ["未接入实时搜索与竞品数据库，以上为基于产品定位的研究假设，发布前建议结合真实用户访谈校验。"],
    }
    prd = {
        "problem": profile["problem"], "goals": profile["goals"], "users": [profile["audience"]],
        "in_scope": profile["features"],
        "out_of_scope": profile.get("out_of_scope", ["真实支付、第三方账号与外部服务集成"]),
        "stories": _stories_for(profile, cloud_schema),
        "metrics": ["核心任务完成率", "首屏到核心操作转化率", "回访用户比例"] + (["注册用户数", "客户线索创建数"] if cloud_enabled else []),
        "risks": ["首屏信息过载导致价值不清晰", "移动端小屏下核心操作被遮挡", "发布前未完成安全检查导致的合规风险"],
    }
    if cloud_enabled:
        collections = cloud_schema.get("collections", [])
        data_models = []
        for col in collections:
            data_models.append(
                {
                    "name": col["name"], "label": col.get("label", col["name"]), "storage": "Atoms Cloud（SQLite records 表）",
                    "owner_field": col.get("owner_field"),
                    "fields": [{"name": f["name"], "type": f["type"], "required": bool(f.get("required")), **({"options": f["options"]} if f.get("options") else {})} for f in col["fields"]],
                }
            )
        api_endpoints = [
            "POST /runtime/:project/api/auth/register", "POST /runtime/:project/api/auth/login",
            "GET /runtime/:project/api/auth/me", "POST /runtime/:project/api/auth/logout",
        ]
        for col in collections:
            api_endpoints += [
                f"GET /runtime/:project/api/collections/{col['name']}",
                f"POST /runtime/:project/api/collections/{col['name']}",
                f"PATCH /runtime/:project/api/collections/{col['name']}/:id",
                f"DELETE /runtime/:project/api/collections/{col['name']}/:id",
            ]
        pages = ["index.html — 登录 / 注册界面", "index.html — 登录后的主应用（仪表盘 + 数据列表 + 表单弹窗）"]
        modules = ["Atoms.auth：注册、登录、会话保持、退出", "Atoms.db：集合查询、创建、更新、删除", "Atoms Cloud Runtime：SQLite + PBKDF2 密码哈希 + 会话令牌 + 记录级权限", "Atoms Cloud SDK：自动注入的 window.Atoms 客户端"]
    else:
        data_models = profile.get("local_model", [])
        api_endpoints = ["无后端 API（纯前端静态应用，状态保存在浏览器）"]
        pages = [f"index.html — {profile['title']}单页应用", "styles.css — 设计系统与响应式样式", "app.js — 状态、交互与本地持久化"]
        modules = ["app.js：集中管理状态与事件委托", "localStorage：保存用户数据", "CSS 变量：统一主题色与圆角 / 阴影"]

    architecture = {
        "summary": f"采用零构建依赖的原生前端架构，{'并接入 Atoms Cloud 本地运行时提供登录与数据库。' if cloud_enabled else '数据保存在浏览器 localStorage，便于立即使用与导出。'}",
        "stack": local_stack,
        "pages": pages, "modules": modules, "data_models": data_models, "api_endpoints": api_endpoints,
        "decisions": [
            {"decision": "使用原生 HTML / CSS / JavaScript，而不是引入构建链", "reason": "模板可在浏览器中直接运行，预览、版本快照与 ZIP 导出零依赖", "tradeoff": "缺少组件框架的类型与生态支持，大型应用需要自行约束模块边界"},
            {"decision": "使用 Atoms Cloud 本地运行时（SQLite）" if cloud_enabled else "使用 localStorage 保存状态", "reason": persistence_reason, "tradeoff": persistence_tradeoff},
            *(
                [{"decision": "所有数据写入都经过运行时字段校验与归属权限检查", "reason": "防止前端绕过校验写入未知字段或访问他人记录，owner 可管理团队全部记录", "tradeoff": "数据结构变更需要同步更新 cloud schema"}]
                if cloud_enabled else []
            ),
            {"decision": "SEO 由 Sarah 在代码完成后确定性注入", "reason": "不依赖模型自由发挥，保证每次构建都有最小可用的 SEO 元数据与 robots / sitemap", "tradeoff": "Canonical 等绝对地址在本地阶段使用占位域名，正式上线后需替换"},
        ],
        "non_functional": ["移动端优先的响应式布局", "键盘可操作与可见焦点样式", "所有用户内容经转义后再渲染", "发布前进行静态验证与安全检查"],
        "file_structure": {p: "入口 / 样式 / 逻辑 / 文档" for p in ["index.html", "styles.css", "app.js", "README.md"]} if not cloud_enabled else {"index.html": "登录 + 主应用页面", "styles.css": "设计系统", "app.js": "Atoms.auth + Atoms.db 业务逻辑", "README.md": "运行与云后端说明"},
    }
    seo = {"title": f"{brand} — {profile['title']}", "description": _str(prd["problem"], "", 150), "keywords": profile.get("keywords", [])}
    return {
        "task_brief": brief, "research": research, "prd": prd, "architecture": architecture, "seo": seo,
    }


# ---------------------------------------------------------------------------
# Normalisation of LLM-generated plans
# ---------------------------------------------------------------------------
def normalize_plan(raw: dict, *, prompt: str, fallback: dict | None = None) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    fb = fallback or {}
    tb_raw = raw.get("task_brief") if isinstance(raw.get("task_brief"), dict) else raw
    tb_fb = fb.get("task_brief") or {}
    brief = {
        "title": _str(_first(tb_raw, ("title", "name", "project_name"), tb_fb.get("title", "")), "新项目", 80),
        "brand": _str(_first(tb_raw, ("brand",), tb_fb.get("brand", "")), "", 40),
        "summary": _str(_first(tb_raw, ("summary", "brief", "description"), tb_fb.get("summary", "")), _str(prompt, "", 240), 400),
        "app_type": _str(_first(tb_raw, ("app_type", "type"), tb_fb.get("app_type", "Web 应用")), "Web 应用", 40),
        "audience": _str(_first(tb_raw, ("audience", "target_users", "users"), tb_fb.get("audience", "")), "目标用户", 260),
        "goals": _list(_first(tb_raw, ("goals", "objectives"), tb_fb.get("goals", [])), 6) or [profile_for(None)["goals"][0]],
        "constraints": _list(_first(tb_raw, ("constraints",), tb_fb.get("constraints", [])), 8) or ["响应式布局", "完整的真实交互"],
        "quality_rules": _list(_first(tb_raw, ("quality_rules", "quality_gates"), tb_fb.get("quality_rules", [])), 8) or ["核心流程可走通", "无未完成占位符"],
        "required_specialists": _list(_first(tb_raw, ("required_specialists", "specialists"), tb_fb.get("required_specialists", [])), 8) or ["Mike", "Iris", "Emma", "Bob", "Alex", "David", "Sarah", "Adrian"],
        "needs_backend": bool(_first(tb_raw, ("needs_backend", "needs_cloud"), tb_fb.get("needs_backend", False))),
        "needs_auth": bool(_first(tb_raw, ("needs_auth", "needs_login"), tb_fb.get("needs_auth", False))),
        "needs_data": bool(_first(tb_raw, ("needs_data", "needs_database"), tb_fb.get("needs_data", False))),
        "original_prompt": prompt, "workflow_mode": tb_fb.get("workflow_mode", "build"),
    }
    if not brief["brand"]:
        brief["brand"] = brief["title"].split("·")[0].strip()[:20] or "Atoms App"

    r_raw = raw.get("research") if isinstance(raw.get("research"), dict) else {}
    r_fb = fb.get("research") or {}
    research = {
        "summary": _str(_first(r_raw, ("summary", "overview"), r_fb.get("summary", "")), "基于提示词与模型知识的研究摘要", 300),
        "market": _str(_first(r_raw, ("market", "market_context", "trend"), r_fb.get("market", "")), "", 360),
        "audience": _str(_first(r_raw, ("audience", "target_audience"), r_fb.get("audience", brief["audience"])), brief["audience"], 300),
        "competitors": _list(_first(r_raw, ("competitors", "alternatives"), r_fb.get("competitors", [])), 6, 180),
        "opportunity": _str(_first(r_raw, ("opportunity", "positioning"), r_fb.get("opportunity", "")), "", 320),
        "keywords": _list(_first(r_raw, ("keywords", "search_terms"), r_fb.get("keywords", [])), 10, 30),
        "assumptions": _list(_first(r_raw, ("assumptions", "caveats"), r_fb.get("assumptions", [])), 5, 200) or ["研究基于模型知识与用户提示词，未进行实时联网检索，请在发布前用真实用户访谈校验。"],
    }

    p_raw = raw.get("prd") if isinstance(raw.get("prd"), dict) else {}
    p_fb = fb.get("prd") or {}
    stories_raw = _first(p_raw, ("stories", "user_stories"), p_fb.get("stories", []))
    stories = []
    if isinstance(stories_raw, list):
        for index, item in enumerate(stories_raw[:6]):
            if isinstance(item, str):
                item = {"title": item, "acceptance": []}
            if not isinstance(item, dict):
                continue
            criteria = _first(item, ("acceptance", "acceptance_criteria", "criteria"), [])
            if isinstance(criteria, str):
                criteria = _list(criteria, 4)
            criteria = _list(criteria, 5, 200) if not isinstance(criteria, list) else [str(c).strip()[:200] for c in criteria if str(c).strip()][:5]
            stories.append(
                {
                    "id": _str(item.get("id") or f"US-{index + 1}", f"US-{index + 1}", 12),
                    "title": _str(_first(item, ("title", "name"), ""), f"用户故事 {index + 1}", 90),
                    "as_a": _str(_first(item, ("as_a", "asA", "role", "user"), "目标用户"), "目标用户", 120),
                    "want": _str(_first(item, ("want", "i_want", "action", "feature"), ""), "", 200),
                    "so_that": _str(_first(item, ("so_that", "soThat", "benefit", "value"), ""), "", 200),
                    "acceptance": criteria or ["对应功能可用并能通过页面交互完成"],
                }
            )
    if not stories:
        stories = p_fb.get("stories") or _stories_for({"audience": brief["audience"], "features": brief["goals"]}, None)
    prd = {
        "problem": _str(_first(p_raw, ("problem", "problem_statement", "summary"), p_fb.get("problem", "")), brief["summary"], 500),
        "goals": _list(_first(p_raw, ("goals", "objectives"), p_fb.get("goals", brief["goals"])), 6) or brief["goals"],
        "users": _list(_first(p_raw, ("users", "personas"), p_fb.get("users", [brief["audience"]])), 5) or [brief["audience"]],
        "in_scope": _list(_first(p_raw, ("in_scope", "scope", "features"), p_fb.get("in_scope", [])), 10) or _list(prompt, 6),
        "out_of_scope": _list(_first(p_raw, ("out_of_scope", "non_goals", "not_in_scope"), p_fb.get("out_of_scope", [])), 8) or ["不在本轮范围内的第三方服务与真实支付"],
        "stories": stories,
        "metrics": _list(_first(p_raw, ("metrics", "success_metrics"), p_fb.get("metrics", [])), 6) or ["核心任务完成率", "核心操作转化率"],
        "risks": _list(_first(p_raw, ("risks",), p_fb.get("risks", [])), 6) or ["需求范围蔓延", "移动端布局问题"],
    }

    a_raw = raw.get("architecture") if isinstance(raw.get("architecture"), dict) else {}
    a_fb = fb.get("architecture") or {}
    decisions_raw = _first(a_raw, ("decisions", "decision_log", "tradeoffs"), a_fb.get("decisions", []))
    decisions = []
    if isinstance(decisions_raw, list):
        for item in decisions_raw[:8]:
            if isinstance(item, str):
                decisions.append({"decision": item[:160], "reason": "", "tradeoff": ""})
            elif isinstance(item, dict):
                decisions.append(
                    {
                        "decision": _str(_first(item, ("decision", "title", "choice"), ""), "", 180),
                        "reason": _str(_first(item, ("reason", "rationale", "why"), ""), "", 260),
                        "tradeoff": _str(_first(item, ("tradeoff", "alternative", "risk", "cost"), ""), "", 260),
                    }
                )
    data_models_raw = _first(a_raw, ("data_models", "models", "schema"), a_fb.get("data_models", []))
    data_models = []
    if isinstance(data_models_raw, list):
        for item in data_models_raw[:8]:
            if isinstance(item, str):
                data_models.append({"name": item[:60], "fields": "", "storage": "", "owner_field": None})
            elif isinstance(item, dict):
                fields = item.get("fields", "")
                if isinstance(fields, list):
                    fields = [f if isinstance(f, str) else f"{f.get('name', '')}:{f.get('type', '')}" for f in fields if isinstance(f, (str, dict))]
                data_models.append(
                    {
                        "name": _str(_first(item, ("name", "entity", "table"), "entity"), "entity", 60),
                        "label": _str(_first(item, ("label", "description"), ""), "", 80),
                        "fields": fields if isinstance(fields, str) else "；".join(str(f) for f in fields)[:400],
                        "storage": _str(_first(item, ("storage", "store"), ""), "", 100),
                        "owner_field": item.get("owner_field"),
                    }
                )
    architecture = {
        "summary": _str(_first(a_raw, ("summary", "overview"), a_fb.get("summary", "")), "零构建原生前端架构", 420),
        "stack": _list(_first(a_raw, ("stack", "tech_stack", "technologies"), a_fb.get("stack", [])), 10, 90) or ["HTML5", "CSS3", "原生 JavaScript"],
        "pages": _list(_first(a_raw, ("pages", "routes", "screens"), a_fb.get("pages", [])), 12, 160),
        "modules": _list(_first(a_raw, ("modules", "components", "file_structure"), a_fb.get("modules", [])), 12, 160),
        "data_models": data_models or a_fb.get("data_models", []),
        "api_endpoints": _list(_first(a_raw, ("api_endpoints", "apis", "endpoints"), a_fb.get("api_endpoints", [])), 16, 180),
        "decisions": decisions or a_fb.get("decisions", []),
        "non_functional": _list(_first(a_raw, ("non_functional", "non_functional_requirements", "quality"), a_fb.get("non_functional", [])), 8, 160) or ["响应式布局", "安全渲染用户输入", "发布前进行静态验证"],
    }
    if not architecture["pages"]:
        architecture["pages"] = a_fb.get("pages", ["index.html — 单页应用"])
    if not architecture["modules"]:
        architecture["modules"] = a_fb.get("modules", ["index.html / styles.css / app.js"])

    seo_raw = raw.get("seo") if isinstance(raw.get("seo"), dict) else {}
    s_fb = fb.get("seo") or {}
    seo = {
        "title": _str(_first(seo_raw, ("title", "page_title"), s_fb.get("title", "")), f"{brief['brand']} — {brief['title']}", 80),
        "description": _str(_first(seo_raw, ("description", "meta_description"), s_fb.get("description", "")), prd["problem"], 160),
        "keywords": _list(_first(seo_raw, ("keywords",), research.get("keywords") or s_fb.get("keywords", [])), 8, 30) or [brief["brand"], brief["title"]],
    }
    return {"task_brief": brief, "research": research, "prd": prd, "architecture": architecture, "seo": seo}


def merge_prompt_into_plan(artifacts: dict, prompt: str) -> dict:
    """Reuse an approved plan while recording the follow-up instruction."""
    updated = copy.deepcopy(artifacts or {})
    clean = _str(prompt, "", 300)
    if not clean or clean in ("批准计划并开始构建", "批准并开始构建", "开始构建"):
        return updated
    tb = updated.setdefault("task_brief", {})
    goals = tb.get("goals") if isinstance(tb.get("goals"), list) else []
    note = f"追加要求：{clean}"
    if note not in goals:
        goals.append(note[:240])
    tb["goals"] = goals[:8]
    return updated


# ---------------------------------------------------------------------------
# Growth artifact (Adrian)
# ---------------------------------------------------------------------------
def build_growth_plan(artifacts: dict, *, title: str, brand: str) -> dict:
    tb = artifacts.get("task_brief") or {}
    research = artifacts.get("research") or {}
    keywords = (artifacts.get("seo") or {}).get("keywords") or research.get("keywords") or [brand]
    primary = str(keywords[0] if keywords else brand)
    base = "https://atoms.local/"
    return {
        "positioning": f"{brand}：{tb.get('summary') or title}",
        "icp": tb.get("audience") or (artifacts.get("prd") or {}).get("users", ["目标用户"])[0],
        "channels": ["搜索引擎自然流量（SEO 内容页）", "小红书 / 抖音等社媒图文与短视频", "行业社群与种子用户邀请", "Google Ads 搜索广告（品牌词 + 场景词）"],
        "ad_variants": [
            {"channel": "Google Search", "headline": f"{brand}｜{primary}在线体验", "body": (artifacts.get("seo") or {}).get("description", "")[:120], "cta": "立即体验"},
            {"channel": "社媒图文", "headline": f"把 {primary} 这件事，交给更聪明的工具", "body": "不用等排期、不用装一堆软件，打开浏览器就能完成核心任务。", "cta": "点击了解"},
            {"channel": "社群邀请", "headline": "我们在找一个更轻的替代方案", "body": f"如果你正在关注「{primary}」，欢迎成为第一批体验者并告诉我们你的反馈。", "cta": "申请体验"},
        ],
        "utm_links": [
            f"{base}?utm_source=google&utm_medium=cpc&utm_campaign=launch_search",
            f"{base}?utm_source=xiaohongshu&utm_medium=social&utm_campaign=launch_content",
            f"{base}?utm_source=community&utm_medium=referral&utm_campaign=seed_users",
        ],
        "events": ["page_view", "cta_click", "sign_up", "core_action_complete"],
        "launch_checklist": ["发布前在 Preview 中完整走通一次核心流程", "检查手机与桌面端布局", "确认安全扫描无高风险问题后发布", "发布后为三个渠道生成对应 UTM 链接", "第一周收集 10 位真实用户反馈并回到同一个项目中迭代"],
        "summary": "已生成定位、渠道组合、3 条广告文案、UTM 链接与发布检查清单（本地规划，不会自动投放广告）",
    }
