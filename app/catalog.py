"""Template catalog, landing-page content packs and demo-engine helpers."""

from __future__ import annotations

import html
import re
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
TEMPLATES_DIR = BASE_DIR / "templates"

TEMPLATES: list[dict] = [
    {
        "slug": "nova",
        "name": "Nova 品牌落地页",
        "short": "Nova",
        "category": "落地页",
        "tagline": "有质感的品牌故事与产品展示页",
        "description": "大字号首屏、品牌理念、精选产品、口碑与常见问题，适合品牌官网、新品发布与个人工作室。",
        "tags": ["品牌官网", "响应式", "高转化"],
        "accent": "#4267FF",
        "brand": "Nova",
        "prompt": "把品牌名改为「山雾咖啡」，主色换成咖啡棕，让它更有精品咖啡馆的气质。",
        "starter": "可以试试：帮我把品牌名换成「山雾咖啡」，主色换成咖啡棕。",
    },
    {
        "slug": "flowboard",
        "name": "FlowBoard 任务看板",
        "short": "FlowBoard",
        "category": "效率工具",
        "tagline": "拖拽式看板，把待办安排得明明白白",
        "description": "支持新建任务、拖拽流转、优先级、搜索与本地持久化，打开就能用来管理项目。",
        "tags": ["看板", "拖拽", "localStorage"],
        "accent": "#4F6BFF",
        "brand": "FlowBoard",
        "prompt": "把看板名称改为「小满的工作台」，主色换成森林绿，并保留全部功能。",
        "starter": "可以试试：把品牌名改成「小满的工作台」，主色换成森林绿。",
    },
    {
        "slug": "focus",
        "name": "Focus 番茄专注钟",
        "short": "Focus",
        "category": "效率工具",
        "tagline": "番茄工作法 + 专注统计，一次只做好一件事",
        "description": "三种计时模式、环形进度、今日任务清单、白噪音与专注记录，帮助你进入心流。",
        "tags": ["番茄钟", "专注", "统计"],
        "accent": "#E76F51",
        "brand": "Focus",
        "prompt": "把品牌名改为「小晴专注」，主色换成日落橙，保留所有番茄钟功能。",
        "starter": "可以试试：把品牌名改成「小晴专注」，主色换成日落橙。",
    },
    {
        "slug": "ledger",
        "name": "Ledger 轻记账",
        "short": "Ledger",
        "category": "效率工具",
        "tagline": "清爽的个人收支与预算管理",
        "description": "快速记一笔、分类筛选、月度预算进度与分类占比图，数据保存在本地浏览器。",
        "tags": ["记账", "预算", "可视化"],
        "accent": "#1F8A70",
        "brand": "Ledger",
        "prompt": "把品牌名改为「小鹿账本」，主色换成薄荷绿，保留全部记账功能。",
        "starter": "可以试试：把品牌名改成「小鹿账本」，主色换成薄荷绿。",
    },
    {
        "slug": "memory",
        "name": "Flips 记忆翻牌",
        "short": "Flips",
        "category": "小游戏",
        "tagline": "带计时、步数与最佳纪录的翻牌配对游戏",
        "description": "三种难度、流畅翻牌动画、连击反馈与胜利彩带，完整的小游戏体验。",
        "tags": ["小游戏", "动画", "最佳纪录"],
        "accent": "#6C4CF5",
        "brand": "Flips",
        "prompt": "把游戏名改为「记忆实验室」，主色换成莓果紫，保留所有玩法。",
        "starter": "可以试试：把游戏名改成「记忆实验室」，主色换成莓果紫。",
    },
    {
        "slug": "pulse",
        "name": "Pulse 数据面板",
        "short": "Pulse",
        "category": "数据",
        "tagline": "深色系增长分析仪表盘",
        "description": "核心指标、趋势折线图、渠道占比、实时订单表与时间范围切换，全部用原生 Canvas/SVG 绘制。",
        "tags": ["仪表盘", "图表", "深色"],
        "accent": "#7CFFB2",
        "brand": "Pulse",
        "prompt": "把品牌名改为「北极星数据」，主色换成极光青，保留所有图表功能。",
        "starter": "可以试试：把品牌名改成「北极星数据」，主色换成极光青。",
    },
    {
        "slug": "atlas-crm",
        "name": "Atlas CRM 客户管理",
        "short": "Atlas CRM",
        "category": "全栈",
        "tagline": "带登录与云数据库的销售线索 CRM",
        "description": "邮箱注册登录、客户线索增删改查、销售统计与用户数据隔离；后端由本地 Atoms Cloud 运行时（SQLite + 认证 + 集合 API）提供。",
        "tags": ["全栈", "登录", "SQLite 云数据库"],
        "accent": "#3B5BDB",
        "brand": "Atlas CRM",
        "prompt": "把品牌名改为「小满 CRM」，主色换成森林绿，保留登录与云数据库功能。",
        "starter": "可以试试：把品牌名改成「小满 CRM」，主色换成森林绿。",
    },
]

TEMPLATE_BY_SLUG = {item["slug"]: item for item in TEMPLATES}

# ---------------------------------------------------------------------------
# Icons used by the Nova landing page pack (inline SVG keeps previews offline)
# ---------------------------------------------------------------------------
_ICON_ATTRS = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'
ICONS = {
    "spark": f'<svg {_ICON_ATTRS}><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"/></svg>',
    "heart": f'<svg {_ICON_ATTRS}><path d="M20.8 5.6a5.2 5.2 0 00-7.4 0L12 7l-1.4-1.4a5.2 5.2 0 10-7.4 7.4L12 21l8.8-8a5.2 5.2 0 000-7.4z"/></svg>',
    "leaf": f'<svg {_ICON_ATTRS}><path d="M4 20c0-8 5-14 16-15 0 11-5 15-11 15-2 0-5 0-5 0z"/><path d="M4 20c3-5 7-8 12-10"/></svg>',
    "shield": f'<svg {_ICON_ATTRS}><path d="M12 3l7 3v5c0 4.5-2.8 8.3-7 10-4.2-1.7-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>',
    "clock": f'<svg {_ICON_ATTRS}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    "layers": f'<svg {_ICON_ATTRS}><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg>',
    "compass": f'<svg {_ICON_ATTRS}><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5 5-2z"/></svg>',
    "star": f'<svg {_ICON_ATTRS}><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3z"/></svg>',
}

# ---------------------------------------------------------------------------
# Landing page content packs for the "nova" template
# ---------------------------------------------------------------------------
LANDING_PACKS: dict[str, dict] = {
    "brand": {
        "brand": "Nova",
        "tagline": "为日常而设计",
        "accent": "#4267FF",
        "hero_badge": "全新系列 · 2026 春夏",
        "hero_title": "把日常，过成<em>值得收藏的作品。</em>",
        "hero_desc": "Nova 是一间专注生活美学的独立品牌工作室。我们用克制的设计、耐用的材质与刚刚好的细节，为每一个普通日子增加一点仪式感。",
        "cta_primary": "探索系列",
        "cta_secondary": "了解品牌故事",
        "stats": [("12k+", "满意的用户"), ("4.9/5", "平均好评"), ("48h", "闪电发货")],
        "features_badge": "为什么选择我们",
        "features_title": "好设计，是藏在细节里的分寸感。",
        "features_desc": "我们不追求更多，只追求每一处都恰到好处。",
        "features": [
            ("spark", "克制而有温度的设计", "不追逐短暂的潮流，只做经得起时间审视的日常之物。"),
            ("leaf", "对材质保持诚实", "从源头挑选耐用、可追溯的材料，让每一件产品都对得起它的价格。"),
            ("heart", "细节里的长期主义", "从包装到售后，把每一次接触都当作品牌的一部分来认真对待。"),
        ],
        "showcase_badge": "本季精选",
        "showcase_title": "少而好，刚刚好的三件。",
        "showcase_desc": "每一季只推出少数几件作品，把更多时间花在打磨而不是上新。",
        "items": [
            ("序章 · 日常随行套装", "轻量、耐用的日常组合，适合第一次认识 Nova。", "¥129", "入门之选", "人气", False, "立即选购", "已把「日常随行套装」加入清单"),
            ("主线 · 设计师联名系列", "与独立设计师共同创作的本季限定，细节拉满。", "¥399", "限量发售", "本季主推", True, "立即选购", "已把「设计师联名系列」加入清单"),
            ("典藏 · 礼赠套装", "精致礼盒与手写卡片，把心意完整地送到。", "¥699", "含定制礼盒", "礼赠", False, "立即选购", "已把「礼赠套装」加入清单"),
        ],
        "quote": "收到的时候愣了一下——原来日常用品也可以被做得这么认真。现在它已经成了我每天都会用到的物件。",
        "quote_author": "林小满",
        "quote_role": "Nova 用户 · 上海",
        "cta_title": "准备好，把日常升级一点点了吗？",
        "cta_desc": "现在下单享受新客礼遇，48 小时内从工作室直发。",
        "cta_button": "立即探索系列",
        "footer_desc": "一间相信「日常值得被认真对待」的独立品牌工作室。",
        "visual_emoji": "✦",
        "visual_title": "Nova Studio",
        "visual_note": "Collection 04 / 2026",
    },
    "coffee": {
        "brand": "山雾咖啡",
        "tagline": "城市里的慢时光",
        "accent": "#9A5B32",
        "hero_badge": "山雾咖啡 · 今日新鲜烘焙",
        "hero_title": "一杯好咖啡，<em>值得慢慢喝。</em>",
        "hero_desc": "我们把云南与埃塞俄比亚的当季咖啡豆，烘焙成日常里的一段慢时光。没有复杂的术语，只有一杯干净、稳定、让人安心的好咖啡。",
        "cta_primary": "查看今日菜单",
        "cta_secondary": "预约到店",
        "stats": [("3 支", "当季单一产地豆"), ("48h", "烘焙后最佳赏味"), ("4.9", "门店大众评分")],
        "features_badge": "我们的坚持",
        "features_title": "一杯好咖啡，从认真对待豆子开始。",
        "features_desc": "把复杂留给自己，把简单和好喝留给每一位客人。",
        "features": [
            ("leaf", "当季直采咖啡豆", "每季只选 3 支风味清晰的豆子，小批量烘焙，保留产地最真实的味道。"),
            ("clock", "新鲜，是唯一标准", "所有咖啡豆在烘焙后 48 小时内送到你手中，袋上印着烘焙日期。"),
            ("heart", "像邻居一样的咖啡馆", "记住你的口味，也欢迎你带着电脑来坐一下午。"),
        ],
        "showcase_badge": "今日菜单",
        "showcase_title": "从第一口，到最后一滴。",
        "showcase_desc": "手冲、冷萃与特调，每一杯都现点现做。到店报暗号「慢慢喝」，手冲立减 5 元。",
        "items": [
            ("山雾手冲 · 云南日晒", "柑橘、红糖与可可尾韵，干净明亮。", "¥32", "/ 杯", "店长推荐", False, "加入点单", "已加入点单：山雾手冲"),
            ("晨雾冷萃", "低温慢萃 16 小时，柔和的坚果与焦糖甜感。", "¥34", "/ 杯", "人气 No.1", True, "加入点单", "已加入点单：晨雾冷萃"),
            ("桂花燕麦拿铁", "燕麦奶的顺滑，配上一点桂花的清甜。", "¥36", "/ 杯", "季节限定", False, "加入点单", "已加入点单：桂花燕麦拿铁"),
        ],
        "quote": "第一次来是因为路过，后来变成每周都来。手冲很干净，店里的阳光和音乐也刚刚好。",
        "quote_author": "周然",
        "quote_role": "山雾咖啡常客",
        "cta_title": "明天早上，来喝一杯新鲜的。",
        "cta_desc": "到店报暗号「慢慢喝」，任意手冲立减 5 元。",
        "cta_button": "预约到店",
        "footer_desc": "山雾咖啡 · 把一杯好咖啡，做成日常。",
        "visual_emoji": "☕",
        "visual_title": "Slow Brew",
        "visual_note": "Roasted in small batches",
    },
    "restaurant": {
        "brand": "灶间小馆",
        "tagline": "认真做饭的老街小馆",
        "accent": "#B4492F",
        "hero_badge": "灶间小馆 · 时令家常菜",
        "hero_title": "好好吃饭，<em>是最重要的小事。</em>",
        "hero_desc": "一间藏在老街里的小馆，只做当季食材与记忆里的家常味道。菜单不长，但每一道都值得专程来吃。",
        "cta_primary": "查看今日菜牌",
        "cta_secondary": "预订座位",
        "stats": [("8 年", "老街口碑"), ("30+", "道时令家常菜"), ("4.8", "食客评分")],
        "features_badge": "灶间的规矩",
        "features_title": "没有秘方，只有不偷懒。",
        "features_desc": "把每一道家常菜，当成做给家人吃的那样认真。",
        "features": [
            ("leaf", "每天清晨去菜场", "什么新鲜就做什么，菜牌随季节小步更新。"),
            ("heart", "像回家吃饭一样", "少油少盐，不放多余调味，吃完身体是舒服的。"),
            ("clock", "慢火出好味", "招牌红烧肉每天只做两锅，卖完就等明天。"),
        ],
        "showcase_badge": "今日菜牌",
        "showcase_title": "菜单不长，道道都是招牌。",
        "showcase_desc": "以下为两人份推荐，到店可按口味调整辣度与咸淡。",
        "items": [
            ("灶间红烧肉", "五花三层慢炖两小时，酱香浓郁，配一碗白饭刚好。", "¥68", "/ 份", "必点招牌", True, "点这道菜", "已加入菜单：灶间红烧肉"),
            ("时令山野菜", "当天清晨采购，蒜蓉清炒，脆嫩爽口。", "¥32", "/ 份", "每日限量", False, "点这道菜", "已加入菜单：时令山野菜"),
            ("砂锅菌菇汤", "六种山珍菌菇小火慢煨，鲜味全部来自食材。", "¥48", "/ 煲", "暖胃推荐", False, "点这道菜", "已加入菜单：砂锅菌菇汤"),
        ],
        "quote": "带爸妈来吃过一次，之后他们每周都念叨。菜不花哨，就是那种让人安心的好吃。",
        "quote_author": "陈先生",
        "quote_role": "老顾客 · 每周必来",
        "cta_title": "今晚，回家吃饭。",
        "cta_desc": "晚市座位有限，建议提前一天电话或到店预约。",
        "cta_button": "预订座位",
        "footer_desc": "灶间小馆 · 一间认真做饭的老街小馆。",
        "visual_emoji": "🍲",
        "visual_title": "Home Style",
        "visual_note": "Since 2018 · 老街 17 号",
    },
    "flower": {
        "brand": "花间集",
        "tagline": "把春天包进一束花里",
        "accent": "#C95578",
        "hero_badge": "花间集 · 今日花市",
        "hero_title": "把春天，<em>包进一束花里。</em>",
        "hero_desc": "花间集是一间社区花艺工作室。我们每天清晨挑选当季花材，用自然、松弛的手法，为每个平凡日子做一束刚刚好的花。",
        "cta_primary": "挑选今日花束",
        "cta_secondary": "预约定制花礼",
        "stats": [("每日", "清晨新鲜到店"), ("30+", "当季花材"), ("2h", "同城闪送")],
        "features_badge": "花间集的不同",
        "features_title": "花有花期，我们只做当季的花。",
        "features_desc": "不追求标准答案，只希望每一束花都像它自己。",
        "features": [
            ("leaf", "只选当季花材", "跟着节气做花，不用反季花，让每一束花都带着当下的气息。"),
            ("spark", "自然系花艺", "不追求规整对称，保留花材本来的姿态和呼吸感。"),
            ("heart", "把心意写进卡片", "每束花都附手写卡片，把没说出口的话认真送到。"),
        ],
        "showcase_badge": "本周花单",
        "showcase_title": "今天的花，今天最美。",
        "showcase_desc": "当日花材有限，看到喜欢的花单欢迎提前预订，市区 2 小时闪送。",
        "items": [
            ("「小春日和」手提花束", "洋牡丹、郁金香与雪柳，温柔明亮的春日配色。", "¥168", "/ 束", "本周人气", True, "预订花束", "已预订：小春日和手提花束"),
            ("「山野来信」自然风桌花", "应季枝叶与野花，适合餐桌与玄关。", "¥228", "/ 组", "设计师款", False, "预订花束", "已预订：山野来信桌花"),
            ("「一周一花」订阅", "每周三送达一束当季花，把期待变成习惯。", "¥128", "/ 周起", "长期主义", False, "开始订阅", "已登记「一周一花」订阅意向"),
        ],
        "quote": "每周三收到花，已经成了我最期待的小仪式。配色每次都不一样，但都很治愈。",
        "quote_author": "苏苏",
        "quote_role": "「一周一花」订阅用户",
        "cta_title": "今天，送自己一束花吧。",
        "cta_desc": "市区 2 小时闪送，附赠手写卡片与养护指南。",
        "cta_button": "挑选今日花束",
        "footer_desc": "花间集 · 用一束花，记住每个平常日子。",
        "visual_emoji": "💐",
        "visual_title": "Seasonal",
        "visual_note": "Fresh flowers every morning",
    },
    "saas": {
        "brand": "Nexa",
        "tagline": "让团队专注真正重要的事",
        "accent": "#4F46E5",
        "hero_badge": "Nexa 2.0 · 全新 AI 工作台",
        "hero_title": "把重复工作，<em>交给 Nexa。</em>",
        "hero_desc": "Nexa 把项目、文档和自动化流程放进同一个工作台。AI 自动整理会议纪要、同步进度、跟进任务，让团队把时间花在真正重要的决策上。",
        "cta_primary": "免费开始使用",
        "cta_secondary": "预约产品演示",
        "stats": [("40%", "平均节省的会议时间"), ("12,000+", "团队正在使用"), ("99.9%", "服务可用性")],
        "features_badge": "为什么是 Nexa",
        "features_title": "一个工作台，装下团队的全部协作。",
        "features_desc": "告别在五个工具之间来回切换，让信息自然流动。",
        "features": [
            ("spark", "AI 会议纪要", "自动提炼结论、待办与负责人，会后 30 秒同步给所有成员。"),
            ("layers", "项目一目了然", "任务、文档与目标互相关联，再也不用在五个工具间来回切换。"),
            ("shield", "企业级安全", "细粒度权限、审计日志与数据加密，安心承载团队知识资产。"),
        ],
        "showcase_badge": "简单透明的定价",
        "showcase_title": "从 5 人小队到 500 人团队，都刚刚好。",
        "showcase_desc": "按年付费更优惠，所有方案均包含 14 天免费试用，无需绑定信用卡。",
        "items": [
            ("Starter · 起步版", "适合刚组建的小团队，包含核心项目与文档协作。", "¥0", "/ 人 / 月", "免费试用", False, "免费开始", "已为你开通 Starter 体验"),
            ("Team · 团队版", "加入 AI 纪要、自动化流程与无限项目空间。", "¥59", "/ 人 / 月", "最受欢迎", True, "开始试用", "已为你开通 Team 14 天试用"),
            ("Enterprise · 企业版", "专属部署、SSO、审计日志与 1 对 1 客户成功。", "定制", "联系销售", "安全保障", False, "联系顾问", "已记录需求，顾问将尽快联系你"),
        ],
        "quote": "以前每周一上午都在同步进度，现在打开 Nexa 就能看到所有项目的真实状态，例会时间直接减半。",
        "quote_author": "王思远",
        "quote_role": "产品负责人 · 星图科技",
        "cta_title": "准备好，让团队快一步了吗？",
        "cta_desc": "2 分钟完成注册，14 天免费体验全部团队功能。",
        "cta_button": "免费开始使用",
        "footer_desc": "Nexa · 为现代团队打造的 AI 协作工作台。",
        "visual_emoji": "⚡",
        "visual_title": "Nexa 2.0",
        "visual_note": "AI workspace for modern teams",
    },
    "portfolio": {
        "brand": "林间",
        "tagline": "独立设计师 · 品牌与数字体验",
        "accent": "#E0612F",
        "hero_badge": "独立设计师 · 现正接受 2026 Q1 项目",
        "hero_title": "用设计，<em>把好想法讲清楚。</em>",
        "hero_desc": "你好，我是林间，一名专注品牌与数字体验的独立设计师。过去 6 年，我和创业团队、文化机构一起，把模糊的想法变成清晰、好用、让人记住的设计。",
        "cta_primary": "查看精选项目",
        "cta_secondary": "聊聊你的想法",
        "stats": [("6 年", "独立设计经验"), ("40+", "已交付项目"), ("12", "国际设计奖项")],
        "features_badge": "我的工作方式",
        "features_title": "好设计，从想清楚开始。",
        "features_desc": "策略、视觉与落地，由一个人完整负责到底。",
        "features": [
            ("compass", "先想清楚，再动手", "每个项目都从策略与问题定义开始，确保设计解决的是真问题。"),
            ("spark", "有观点的视觉表达", "不套模板，为每个品牌找到只属于它的语气、色彩与节奏。"),
            ("layers", "从策略到落地", "品牌、界面、动态与开发交付，一个人跟到底，减少沟通损耗。"),
        ],
        "showcase_badge": "精选案例",
        "showcase_title": "一些我认真做过的事。",
        "showcase_desc": "每个案例都记录了从问题到结果的完整思考，欢迎点开聊聊。",
        "items": [
            ("「山野」精品民宿品牌升级", "从命名、视觉到预订页面的一体化品牌体验。", "品牌 / 空间", "2026", "查看案例", True, "查看案例", "已打开案例：山野精品民宿（演示）"),
            ("好食记 · 社区餐饮小程序", "让街坊们愿意每天打开的温暖点餐体验。", "产品 / 界面", "2025", "查看案例", False, "查看案例", "已打开案例：好食记（演示）"),
            ("白昼咖啡 · 包装与插画系统", "用一组会讲故事的插画，让货架上的它被看见。", "包装 / 插画", "2025", "查看案例", False, "查看案例", "已打开案例：白昼咖啡（演示）"),
        ],
        "quote": "林间不只交付了一套好看的视觉，更帮我们理清了品牌到底要对谁说什么。合作过程非常安心。",
        "quote_author": "阿哲",
        "quote_role": "「山野」民宿联合创始人",
        "cta_title": "有一个想法，想把它做好？",
        "cta_desc": "目前可预约 2026 年第一季度项目，通常会在 24 小时内回复。",
        "cta_button": "聊聊你的想法",
        "footer_desc": "林间设计 · 独立设计师，专注品牌与数字体验。",
        "visual_emoji": "🎨",
        "visual_title": "Selected Works",
        "visual_note": "Brand · Digital · 2020—2026",
    },
}

PACK_BY_KEYWORD: list[tuple[str, list[str]]] = [
    ("coffee", ["咖啡", "coffee", "cafe", "咖啡馆", "茶饮", "奶茶"]),
    ("restaurant", ["餐厅", "饭店", "餐饮", "美食", "火锅", "烧烤", "bistro", "餐吧", "小馆", "酒馆"]),
    ("flower", ["花店", "花艺", "鲜花", "花坊", "花束"]),
    ("portfolio", ["作品集", "简历", "个人主页", "摄影师", "设计师", "插画师", "艺术家", "博客"]),
    ("saas", ["saas", "b2b", "平台", "软件", "效率工具", "ai 产品", "ai产品", "科技", "智能", "协作工具"]),
    ("brand", ["品牌", "电商", "商城", "商店", "买手", "服饰", "家居", "产品发布", "新品"]),
]

# Keywords used to choose a built-in template for the offline demo engine.
# More specific intents come first.
DEMO_TEMPLATE_KEYWORDS: list[tuple[str, list[str]]] = [
    ("atlas-crm", ["crm", "客户管理", "客户关系", "线索管理", "销售线索", "全栈", "云数据库", "登录系统", "注册登录", "会员管理", "后台管理系统", "内部工具", "数据库"]),
    ("pulse", ["仪表盘", "数据面板", "数据分析", "数据看板", "dashboard", "图表", "可视化", "报表", "指标"]),
    ("focus", ["番茄", "专注", "pomodoro", "计时器", "倒计时"]),
    ("ledger", ["记账", "账本", "支出", "预算", "财务", "消费", "理财", "收支"]),
    ("flowboard", ["看板", "待办", "任务", "todo", "kanban", "清单", "项目管理", "日程"]),
    ("memory", ["记忆", "翻牌", "配对", "memory", "卡牌", "小游戏", "游戏"]),
    ("nova", ["官网", "落地页", "主页", "landing", "品牌", "网站", "咖啡", "餐厅", "花店", "工作室", "作品集", "博客", "简历", "saas", "平台", "电商", "商城", "预约"]),
]

COLOR_MAP: list[tuple[str, str]] = [
    ("森林|绿色|绿|清新|自然|薄荷|抹茶", "#1E8E5A"),
    ("日落|暖橙|橙色|橙|橘", "#E8752A"),
    ("莓果|玫瑰|粉色|粉|樱花|浪漫", "#D9537A"),
    ("薰衣草|紫色|紫|莓果紫", "#7C5CFF"),
    ("酒红|红色|红|热烈|中式", "#C44536"),
    ("极光青|蒂芙尼|青色|蓝绿|湖蓝|湖", "#0E9A9A"),
    ("黑金|金色|金|奢华", "#B8892D"),
    ("暗色|深色|黑色|黑|极简", "#18181B"),
    ("柠檬|阳光|黄色|黄", "#E0A51A"),
    ("科技蓝|经典蓝|蓝色|蓝|商务|科技|冷色", "#4267FF"),
    ("咖啡棕|暖棕|大地|焦糖|棕色|棕", "#9A5B32"),
]

ACCENT_NAMES = {
    "#4267FF": "科技蓝",
    "#1E8E5A": "森林绿",
    "#E8752A": "日落橙",
    "#D9537A": "莓果粉",
    "#7C5CFF": "薰衣草紫",
    "#C44536": "酒红",
    "#0E9A9A": "极光青",
    "#B8892D": "黑金",
    "#18181B": "极简黑",
    "#E0A51A": "柠檬黄",
    "#9A5B32": "咖啡棕",
}


# ---------------------------------------------------------------------------
# Color helpers
# ---------------------------------------------------------------------------
def _hex_to_rgb(value: str) -> tuple[int, int, int]:
    value = (value or "").strip().lstrip("#")
    if len(value) == 3:
        value = "".join(ch * 2 for ch in value)
    if len(value) != 6 or not re.fullmatch(r"[0-9a-fA-F]{6}", value):
        return (66, 103, 255)
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def _rgb_to_hex(rgb: tuple[int, int, int]) -> str:
    return "#" + "".join(f"{max(0, min(255, int(round(c)))):02X}" for c in rgb)


def _mix(color: str, other: tuple[int, int, int], ratio: float) -> str:
    r, g, b = _hex_to_rgb(color)
    return _rgb_to_hex((r + (other[0] - r) * ratio, g + (other[1] - g) * ratio, b + (other[2] - b) * ratio))


def _luminance(color: str) -> float:
    r, g, b = (c / 255 for c in _hex_to_rgb(color))

    def channel(v: float) -> float:
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4

    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)


def normalize_accent(value: str, fallback: str = "#4267FF") -> str:
    value = (value or "").strip()
    if re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        return value.upper()
    if re.fullmatch(r"#[0-9a-fA-F]{3}", value):
        return "#" + "".join(ch * 2 for ch in value[1:]).upper()
    return fallback


def theme_css(accent: str) -> str:
    accent = normalize_accent(accent)
    r, g, b = _hex_to_rgb(accent)
    strong = _mix(accent, (0, 0, 0), 0.18)
    on_accent = "#101010" if _luminance(accent) > 0.52 else "#FFFFFF"
    return (
        "/* atoms-theme:start */"
        f":root{{--accent:{accent};--accent-strong:{strong};--accent-soft:rgba({r},{g},{b},.10);"
        f"--accent-soft-2:rgba({r},{g},{b},.20);--accent-rgb:{r},{g},{b};--on-accent:{on_accent};}}"
        "/* atoms-theme:end */"
    )


THEME_BLOCK_RE = re.compile(r"/\* atoms-theme:start \*/.*?/\* atoms-theme:end \*/", re.S)


def apply_theme_css(styles: str, accent: str) -> str:
    block = theme_css(accent)
    if THEME_BLOCK_RE.search(styles):
        return THEME_BLOCK_RE.sub(lambda _: block, styles, count=1)
    return styles.rstrip() + "\n\n" + block + "\n"


# ---------------------------------------------------------------------------
# Demo engine: brand / color extraction and template selection
# ---------------------------------------------------------------------------
def extract_brand(prompt: str) -> str | None:
    text = prompt or ""
    quoted = re.search(
        r"(?:品牌名?|网站名?|店名|名称|名字|叫做?|名叫|名为|游戏名|看板名)\s*(?:是|为|叫|：|:)?\s*"
        r"[「“\"'《『]([^」”\"'》』]{1,24})[」”\"'》』]",
        text,
    )
    if quoted:
        return _clean_brand(quoted.group(1))
    plain = re.search(
        r"(?:品牌名?|网站名?|店名|名称|名字|叫做|名叫|名为|游戏名|看板名)\s*(?:是|为|叫|：|:)?\s*"
        r"([A-Za-z0-9\u4e00-\u9fa5·&]{1,20}?)(?=的|[，,。；;、\s]|$)",
        text,
    )
    if plain:
        return _clean_brand(plain.group(1))
    simple = re.search(
        r"叫\s*[「“\"'《『]?([A-Za-z0-9\u4e00-\u9fa5·&]{1,16}?)[」”\"'》』]?(?=的|[，,。；;、\s]|$)",
        text,
    )
    if simple:
        return _clean_brand(simple.group(1))
    for_brand = re.search(
        r"(?:为|给)\s*[「“\"'《『]?([A-Za-z0-9\u4e00-\u9fa5·&]{1,12}?)[」”\"'》』]?\s*(?:做|打造|设计|创建|建)",
        text,
    )
    if for_brand:
        return _clean_brand(for_brand.group(1))
    return None


def _clean_brand(raw: str) -> str | None:
    brand = raw.strip().strip("「」“”\"'《》『』").strip()
    stop_words = {"一个", "一款", "一个网站", "官网", "网站", "落地页", "应用", "app", "项目", "它", "这个", "那个"}
    if not brand or brand.lower() in stop_words:
        return None
    if len(brand) > 24:
        brand = brand[:24]
    return brand


def find_accent(prompt: str) -> str | None:
    text = (prompt or "").lower()
    for pattern, color in COLOR_MAP:
        if re.search(pattern, text):
            return color
    return None


def extract_accent(prompt: str, fallback: str) -> str:
    return find_accent(prompt) or normalize_accent(fallback)


def pick_demo_spec(prompt: str) -> dict:
    text = (prompt or "").lower()
    slug = "nova"
    for candidate, keywords in DEMO_TEMPLATE_KEYWORDS:
        if any(keyword in text for keyword in keywords):
            slug = candidate
            break
    meta = TEMPLATE_BY_SLUG[slug]
    brand = extract_brand(prompt)
    if slug == "nova":
        pack_key = "brand"
        for candidate, keywords in PACK_BY_KEYWORD:
            if any(keyword in text for keyword in keywords):
                pack_key = candidate
                break
        pack = LANDING_PACKS[pack_key]
        final_brand = brand or pack["brand"]
        # If the user supplied a brand, the pack's default color only applies
        # when no explicit color was requested. For an unknown brand keep the
        # pack color; for a generic prompt (no keywords) use the brand pack.
        default_accent = pack["accent"] if pack_key != "brand" else meta["accent"]
        accent = extract_accent(prompt, default_accent)
        return {"slug": "nova", "pack": pack_key, "brand": final_brand, "accent": accent}
    accent = extract_accent(prompt, meta["accent"])
    return {"slug": slug, "pack": None, "brand": brand or meta["brand"], "accent": accent}


# ---------------------------------------------------------------------------
# Template rendering
# ---------------------------------------------------------------------------
def _icon(name: str) -> str:
    return ICONS.get(name, ICONS["spark"])


def _nova_context(pack_key: str, brand: str | None, accent: str | None) -> tuple[dict[str, str], str]:
    pack = LANDING_PACKS.get(pack_key) or LANDING_PACKS["brand"]
    final_brand = (brand or pack["brand"]).strip() or pack["brand"]
    final_accent = normalize_accent(accent or pack["accent"], pack["accent"])
    brand_html = html.escape(final_brand)

    features_html = "\n".join(
        f'<article class="feature-card reveal"><div class="feature-icon">{_icon(icon)}</div>'
        f"<h3>{html.escape(title)}</h3><p>{html.escape(desc)}</p></article>"
        for icon, title, desc in pack["features"]
    )
    stats_html = "\n".join(
        f'<div class="stat"><strong>{html.escape(value)}</strong><span>{html.escape(label)}</span></div>'
        for value, label in pack["stats"]
    )
    items_html_parts = []
    for index, item in enumerate(pack["items"]):
        name, desc, price, price_note, badge, featured, cta, toast = item
        cls = "offer-card is-featured" if featured else "offer-card"
        items_html_parts.append(
            f'<article class="{cls} reveal">'
            f'<div class="offer-top"><span class="offer-badge">{html.escape(badge)}</span>'
            f'<span class="offer-index">0{index + 1}</span></div>'
            f"<h3>{html.escape(name)}</h3><p>{html.escape(desc)}</p>"
            f'<div class="offer-foot"><div class="offer-price">{html.escape(price)}<small>{html.escape(price_note)}</small></div>'
            f'<button type="button" class="offer-btn" data-toast="{html.escape(toast)}">{html.escape(cta)} <span aria-hidden="true">→</span></button></div>'
            f"</article>"
        )
    items_html = "\n".join(items_html_parts)

    ctx = {
        "BRAND": brand_html,
        "PAGE_TITLE": f"{brand_html} — {html.escape(pack['tagline'])}",
        "TAGLINE": html.escape(pack["tagline"]),
        "HERO_BADGE": html.escape(pack["hero_badge"]),
        "HERO_TITLE": pack["hero_title"],
        "HERO_DESC": html.escape(pack["hero_desc"]),
        "CTA_PRIMARY": html.escape(pack["cta_primary"]),
        "CTA_SECONDARY": html.escape(pack["cta_secondary"]),
        "STATS_HTML": stats_html,
        "FEATURES_BADGE": html.escape(pack["features_badge"]),
        "FEATURES_TITLE": html.escape(pack["features_title"]),
        "FEATURES_DESC": html.escape(pack["features_desc"]),
        "FEATURES_HTML": features_html,
        "SHOWCASE_BADGE": html.escape(pack["showcase_badge"]),
        "SHOWCASE_TITLE": html.escape(pack["showcase_title"]),
        "SHOWCASE_DESC": html.escape(pack["showcase_desc"]),
        "ITEMS_HTML": items_html,
        "QUOTE": html.escape(pack["quote"]),
        "QUOTE_AUTHOR": html.escape(pack["quote_author"]),
        "QUOTE_ROLE": html.escape(pack["quote_role"]),
        "CTA_TITLE": html.escape(pack["cta_title"]),
        "CTA_DESC": html.escape(pack["cta_desc"]),
        "CTA_BUTTON": html.escape(pack["cta_button"]),
        "FOOTER_DESC": html.escape(pack["footer_desc"]),
        "VISUAL_EMOJI": pack["visual_emoji"],
        "VISUAL_TITLE": html.escape(pack["visual_title"]),
        "VISUAL_NOTE": html.escape(pack["visual_note"]),
        "YEAR": "2026",
    }
    return ctx, final_accent


PLACEHOLDER_RE = re.compile(r"\{\{([A-Z0-9_]+)\}\}")


def _render_text(text: str, ctx: dict[str, str]) -> str:
    return PLACEHOLDER_RE.sub(lambda m: str(ctx.get(m.group(1), "")), text)


def template_files(
    slug: str,
    *,
    pack: str | None = None,
    brand: str | None = None,
    accent: str | None = None,
) -> tuple[dict[str, str], dict]:
    """Render a built-in template to concrete files.

    Returns ``(files, engine_spec)``. ``engine_spec`` can be persisted in project
    metadata and later used by the offline demo engine for simple refinements.
    """
    meta = TEMPLATE_BY_SLUG.get(slug)
    if not meta:
        raise KeyError(f"Unknown template: {slug}")
    folder = TEMPLATES_DIR / slug
    if not folder.exists():
        raise FileNotFoundError(f"Template folder missing: {folder}")

    final_brand = (brand or meta["brand"]).strip() or meta["brand"]
    final_accent = normalize_accent(accent or meta["accent"], meta["accent"])

    if slug == "nova":
        pack_key = pack if pack in LANDING_PACKS else "brand"
        ctx, final_accent = _nova_context(pack_key, brand, accent)
        # The brand placeholder in the page title was already HTML-escaped.
        ctx["BRAND"] = html.escape(final_brand)
    else:
        pack_key = None
        ctx = {
            "BRAND": html.escape(final_brand),
            "TAGLINE": html.escape(meta["tagline"]),
            "PAGE_TITLE": f"{html.escape(final_brand)} — {html.escape(meta['tagline'])}",
            "YEAR": "2026",
        }

    files: dict[str, str] = {}
    for path in sorted(folder.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(folder).as_posix()
        if path.suffix.lower() == ".md":
            continue
        text = path.read_text(encoding="utf-8")
        text = _render_text(text, ctx)
        if rel == "styles.css":
            text = apply_theme_css(text, final_accent)
        files[rel] = text

    engine = {
        "type": "template",
        "slug": slug,
        "pack": pack_key,
        "brand": final_brand,
        "accent": final_accent,
    }
    return files, engine


def template_default_files(slug: str) -> dict[str, str]:
    files, _ = template_files(slug)
    return files


def public_templates() -> list[dict]:
    items = []
    for item in TEMPLATES:
        data = dict(item)
        data["preview_url"] = f"/templates/{item['slug']}/index.html"
        items.append(data)
    return items


def make_readme(title: str, description: str = "") -> str:
    lines = [
        f"# {title}",
        "",
        description or "由 Atoms Demo 生成的可直接运行的前端项目。",
        "",
        "## 运行方式",
        "",
        "直接用浏览器打开 `index.html` 即可，无需安装依赖或执行构建命令。",
        "也可以在本机启动任意静态文件服务器，例如：",
        "",
        "```bash",
        "python -m http.server 8080",
        "```",
        "",
        "## 文件说明",
        "",
        "- `index.html`：页面入口",
        "- `styles.css`：页面样式",
        "- `app.js`：交互逻辑",
        "",
        "---",
        "由 Atoms Demo 生成。",
        "",
    ]
    return "\n".join(lines)
