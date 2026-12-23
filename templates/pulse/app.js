/* Pulse — analytics dashboard interactions (Canvas/SVG charts, no dependencies) */
(function () {
  "use strict";

  const RANGE_CONFIG = {
    7: { label: "近 7 天", days: 7, seed: 7, baseRev: 14200, baseOrd: 138, users: 5640, conv: 4.02, visits: 32800, revDelta: 8.6, usersDelta: 5.2, convDelta: 0.18, aovDelta: -0.8 },
    30: { label: "近 30 天", days: 30, seed: 30, baseRev: 15600, baseOrd: 152, users: 24860, conv: 4.12, visits: 128400, revDelta: 12.4, usersDelta: 8.1, convDelta: 0.32, aovDelta: -1.2 },
    90: { label: "近 90 天", days: 90, seed: 90, baseRev: 13200, baseOrd: 128, users: 68200, conv: 3.86, visits: 364200, revDelta: 21.7, usersDelta: 15.4, convDelta: 0.27, aovDelta: 1.6 }
  };
  const CHANNEL_SHARES = [
    { name: "自然搜索", share: 42 },
    { name: "社交媒体", share: 26 },
    { name: "直接访问", share: 20 },
    { name: "付费推广", share: 12 }
  ];
  const STATUS_LABELS = { paid: "已支付", pending: "处理中", refunded: "已退款" };
  const AVATAR_COLORS = ["#7cffb2", "#8fa8ff", "#ffd166", "#ff8fb1", "#c4a7ff", "#7ce0ff"];

  const ICONS = {
    revenue: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l6 7 6-7M12 11v9M8 13h8M8 17h8"/></svg>',
    users: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.2a3 3 0 010 5.6M17.5 14.3c2.1.8 3.5 2.9 3.5 5.7"/></svg>',
    conversion: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16l-6 7v6l-4 2v-8L4 5z"/></svg>',
    aov: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z"/><path d="M9 8h6M9 12h4"/></svg>'
  };

  const els = {
    greeting: document.getElementById("greeting"),
    headSub: document.getElementById("headSub"),
    rangeTabs: document.querySelectorAll(".range-tab"),
    kpiGrid: document.getElementById("kpiGrid"),
    trendWrap: document.getElementById("trendWrap"),
    trendChart: document.getElementById("trendChart"),
    chartTip: document.getElementById("chartTip"),
    channelDonut: document.getElementById("channelDonut"),
    channelList: document.getElementById("channelList"),
    totalVisits: document.getElementById("totalVisits"),
    ordersBody: document.getElementById("ordersBody"),
    goalsList: document.getElementById("goalsList"),
    exportBtn: document.getElementById("exportBtn"),
    toast: document.getElementById("toast")
  };

  let activeRange = 30;
  let activeData = null;
  let chartGeom = null;
  let hoverIndex = null;
  let toastTimer = null;
  const datasetCache = {};

  /* ------------------------------ helpers ------------------------------ */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hexToRgba(hex, alpha) {
    let value = String(hex || "#7cffb2").trim().replace("#", "");
    if (value.length === 3) value = value.split("").map(function (c) { return c + c; }).join("");
    if (!/^[0-9a-fA-F]{6}$/.test(value)) value = "7cffb2";
    const num = parseInt(value, 16);
    return "rgba(" + ((num >> 16) & 255) + "," + ((num >> 8) & 255) + "," + (num & 255) + "," + alpha + ")";
  }

  function accentColor() {
    const value = (window.getComputedStyle(document.documentElement).getPropertyValue("--accent") || "").trim();
    return /^#[0-9a-fA-F]{6}$/.test(value) ? value : "#7cffb2";
  }

  function fmtMoney(value) {
    return "¥" + Math.round(Number(value) || 0).toLocaleString("zh-CN");
  }

  function formatAxis(value) {
    if (value >= 10000) {
      const text = (value / 10000).toFixed(1);
      return text.replace(/\.0$/, "") + "万";
    }
    if (value >= 1000) {
      const text = (value / 1000).toFixed(1);
      return text.replace(/\.0$/, "") + "k";
    }
    return String(Math.round(value));
  }

  function sum(arr) { return arr.reduce(function (a, b) { return a + b; }, 0); }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { els.toast.classList.remove("is-visible"); }, 2400);
  }

  function shuffled(list, rng) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function sample(arr, count) {
    if (arr.length <= count) return arr.slice();
    const out = [];
    for (let i = 0; i < count; i += 1) {
      out.push(arr[Math.round((i * (arr.length - 1)) / (count - 1))]);
    }
    return out;
  }

  /* ------------------------------ datasets ------------------------------ */
  function buildDataset(range) {
    const cfg = RANGE_CONFIG[range];
    const rng = mulberry32(cfg.seed * 7919 + range * 131);
    const n = cfg.days;
    const today = new Date();
    const revenue = [];
    const orders = [];
    const fullLabels = [];
    const shortLabels = [];
    const convSeries = [];
    const aovSeries = [];
    const userSeries = [];

    for (let i = 0; i < n; i += 1) {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (n - 1 - i));
      fullLabels.push((date.getMonth() + 1) + " 月 " + date.getDate() + " 日");
      shortLabels.push((date.getMonth() + 1) + "/" + date.getDate());
      const progress = n > 1 ? i / (n - 1) : 0;
      const trend = 1 + 0.24 * progress;
      const wave = 1 + 0.1 * Math.sin((i + cfg.seed) / (n > 30 ? 5.2 : n > 7 ? 2.1 : 1.2));
      const rev = Math.max(900, Math.round(cfg.baseRev * trend * wave * (0.88 + rng() * 0.24)));
      const ord = Math.max(12, Math.round(cfg.baseOrd * trend * (1 + 0.08 * Math.sin((i + cfg.seed) / 2.6)) * (0.9 + rng() * 0.2)));
      revenue.push(rev);
      orders.push(ord);
      convSeries.push(Number((cfg.conv + Math.sin(i / 2.3) * 0.22 + (rng() - 0.5) * 0.18).toFixed(2)));
      aovSeries.push(Math.round((rev / ord) * 100) / 100);
      userSeries.push(Math.round(ord * (2.2 + 0.4 * Math.sin(i / 3.1)) + rng() * 30));
    }

    const totalRevenue = sum(revenue);
    const totalOrders = sum(orders);
    const activeUsers = Math.round(cfg.users * (0.97 + rng() * 0.06));
    const conversion = Number((cfg.conv + (rng() - 0.5) * 0.16).toFixed(2));
    const aov = totalRevenue / totalOrders;
    const totalVisits = Math.round((cfg.visits * (0.96 + rng() * 0.08)) / 10) * 10;

    const customers = shuffled(["星图科技", "山野民宿", "白昼咖啡", "好食记", "极光实验室", "青禾设计"], rng);
    const plans = shuffled([
      { plan: "团队版", amount: 1770 },
      { plan: "企业版", amount: 5900 },
      { plan: "起步版", amount: 590 },
      { plan: "团队版", amount: 1770 },
      { plan: "企业版", amount: 11800 },
      { plan: "团队版", amount: 3540 }
    ], rng);
    const statuses = shuffled(["paid", "paid", "pending", "paid", "paid", "refunded"], rng);
    const times = ["刚刚", "2 分钟前", "8 分钟前", "15 分钟前", "26 分钟前", "41 分钟前"];
    const idBase = 8241 + (range === 30 ? 0 : range === 7 ? 37 : 113);
    const orderRows = customers.map(function (name, index) {
      return {
        id: "ORD-" + (idBase - index),
        customer: name,
        plan: plans[index].plan,
        amount: plans[index].amount,
        status: statuses[index],
        time: times[index],
        color: AVATAR_COLORS[(index + range) % AVATAR_COLORS.length]
      };
    });

    return {
      range: range,
      cfg: cfg,
      revenue: revenue,
      orders: orders,
      fullLabels: fullLabels,
      shortLabels: shortLabels,
      convSeries: convSeries,
      aovSeries: aovSeries,
      userSeries: userSeries,
      totalRevenue: totalRevenue,
      totalOrders: totalOrders,
      activeUsers: activeUsers,
      conversion: conversion,
      aov: aov,
      totalVisits: totalVisits,
      orderRows: orderRows
    };
  }

  function getDataset(range) {
    if (!datasetCache[range]) datasetCache[range] = buildDataset(range);
    return datasetCache[range];
  }

  /* ------------------------------ KPI cards ------------------------------ */
  function sparklineSvg(values, color) {
    if (!values.length) return "";
    const min = Math.min.apply(null, values);
    const max = Math.max.apply(null, values);
    const span = max - min || 1;
    const w = 100;
    const h = 34;
    const points = values.map(function (v, i) {
      const x = values.length === 1 ? w / 2 : (i / (values.length - 1)) * w;
      const y = h - 4 - ((v - min) / span) * (h - 8);
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    return '<svg class="spark" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true"><polyline points="' + points + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" opacity="0.92"/></svg>';
  }

  function renderKpis(data) {
    const accent = accentColor();
    const cfg = data.cfg;
    const items = [
      { label: "总营收", value: fmtMoney(data.totalRevenue), delta: cfg.revDelta, up: cfg.revDelta >= 0, icon: ICONS.revenue, color: accent, spark: sample(data.revenue, 14) },
      { label: "活跃用户", value: data.activeUsers.toLocaleString("zh-CN"), delta: cfg.usersDelta, up: cfg.usersDelta >= 0, icon: ICONS.users, color: "#8FA8FF", spark: sample(data.userSeries, 14) },
      { label: "转化率", value: data.conversion.toFixed(2) + "%", delta: cfg.convDelta, up: cfg.convDelta >= 0, icon: ICONS.conversion, color: "#FFD166", spark: sample(data.convSeries, 14) },
      { label: "客单价", value: "¥" + data.aov.toFixed(2), delta: cfg.aovDelta, up: cfg.aovDelta >= 0, icon: ICONS.aov, color: "#FF8FB1", spark: sample(data.aovSeries, 14) }
    ];
    els.kpiGrid.innerHTML = items.map(function (item, index) {
      const decimals = Math.abs(item.delta) < 1 ? 2 : 1;
      const deltaText = (item.up ? "▲ " : "▼ ") + Math.abs(item.delta).toFixed(decimals) + "%";
      return '<article class="kpi-card" style="animation-delay:' + index * 45 + 'ms">' +
        '<div class="kpi-top">' +
          '<span class="kpi-icon" style="background:' + hexToRgba(item.color, 0.14) + ';color:' + item.color + '">' + item.icon + "</span>" +
          '<span class="kpi-delta ' + (item.up ? "up" : "down") + '">' + deltaText + "<small>较上期</small></span>" +
        "</div>" +
        '<p class="kpi-label">' + item.label + "</p>" +
        '<div class="kpi-bottom"><strong class="kpi-value">' + item.value + "</strong>" + sparklineSvg(item.spark, item.color) + "</div>" +
        "</article>";
    }).join("");
  }

  /* ------------------------------ channels ------------------------------ */
  function renderChannels(data) {
    const accent = accentColor();
    const colors = [accent, "#8FA8FF", "#FFD166", "#FF8FB1"];
    const total = data.totalVisits;
    const radius = 44;
    const circumference = 2 * Math.PI * radius;
    const gap = 3;
    let offset = 0;
    let circles = '<circle cx="60" cy="60" r="' + radius + '" stroke="rgba(255,255,255,0.055)"></circle>';
    const items = CHANNEL_SHARES.map(function (channel, index) {
      const length = (channel.share / 100) * circumference;
      const dash = Math.max(1, length - gap);
      const seg = '<circle cx="60" cy="60" r="' + radius + '" stroke="' + colors[index] + '" stroke-dasharray="' + dash.toFixed(2) + " " + (circumference - dash).toFixed(2) + '" stroke-dashoffset="' + (-(offset + gap / 2)).toFixed(2) + '" stroke-linecap="butt"><title>' + channel.name + " " + channel.share + "%</title></circle>";
      offset += length;
      const visits = Math.round((total * channel.share) / 100 / 10) * 10;
      return { channel: channel, color: colors[index], seg: seg, visits: visits };
    });
    els.channelDonut.innerHTML = circles + items.map(function (it) { return it.seg; }).join("");
    els.totalVisits.textContent = (Math.round(total / 100) / 10).toFixed(1).replace(/\.0$/, "") + "k";
    els.channelList.innerHTML = items.map(function (it) {
      return '<li class="channel-item">' +
        '<span class="channel-dot" style="background:' + it.color + '"></span>' +
        '<span class="channel-name">' + it.channel.name + "</span>" +
        '<span class="channel-value">' + it.visits.toLocaleString("zh-CN") + "<small>" + it.channel.share + "%</small></span>" +
        "</li>";
    }).join("");
  }

  /* ------------------------------ orders table ------------------------------ */
  function renderOrders(data) {
    els.ordersBody.innerHTML = data.orderRows.map(function (order) {
      const initial = order.customer.slice(0, 1);
      return "<tr>" +
        '<td class="order-id">#' + order.id + "</td>" +
        '<td><span class="customer-cell"><span class="customer-avatar" style="background:' + hexToRgba(order.color, 0.16) + ";color:" + order.color + '">' + initial + "</span>" + order.customer + "</span></td>" +
        "<td>" + order.plan + "</td>" +
        '<td class="order-amount">' + fmtMoney(order.amount) + "</td>" +
        '<td><span class="status-pill status-' + order.status + '">' + STATUS_LABELS[order.status] + "</span></td>" +
        '<td class="order-time">' + order.time + "</td>" +
        "</tr>";
    }).join("");
  }

  /* ------------------------------ goals ------------------------------ */
  function renderGoals() {
    const accent = accentColor();
    const month = getDataset(30);
    const goals = [
      { label: "月度营收目标", current: fmtMoney(month.totalRevenue), target: fmtMoney(500000), actual: month.totalRevenue, targetValue: 500000, color: accent },
      { label: "新增付费团队", current: "86 个", target: "120 个", actual: 86, targetValue: 120, color: "#8FA8FF" },
      { label: "客户净推荐值 NPS", current: "54", target: "60", actual: 54, targetValue: 60, color: "#FFD166" }
    ];
    els.goalsList.innerHTML = goals.map(function (goal) {
      const rawPct = (goal.actual / goal.targetValue) * 100;
      const pct = Math.min(100, Math.round(rawPct));
      return '<div class="goal-item">' +
        '<div class="goal-top"><span class="goal-name">' + goal.label + '</span><span class="goal-pct" style="color:' + goal.color + '">' + Math.round(rawPct) + "%</span></div>" +
        '<div class="goal-meta"><span>' + goal.current + " / " + goal.target + "</span><span>本月</span></div>" +
        '<div class="goal-bar"><div class="goal-fill" style="width:' + pct + "%;background:" + goal.color + '"></div></div>' +
        "</div>";
    }).join("");
  }

  /* ------------------------------ trend chart ------------------------------ */
  function traceSmooth(ctx, pts) {
    if (!pts.length) return;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const midX = (p0.x + p1.x) / 2;
      ctx.bezierCurveTo(midX, p0.y, midX, p1.y, p1.x, p1.y);
    }
  }

  function drawTrendChart() {
    const data = activeData;
    if (!data) return;
    const canvas = els.trendChart;
    const wrap = els.trendWrap;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w < 20 || h < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const accent = accentColor();
    const n = data.revenue.length;
    const compact = w < 480;
    const padL = compact ? 38 : 50;
    const padR = compact ? 32 : 42;
    const padT = 14;
    const padB = 28;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const maxRev = Math.max.apply(null, data.revenue) * 1.12;
    const maxOrd = Math.max.apply(null, data.orders) * 1.18;
    const xs = [];
    const ysRev = [];
    const ysOrd = [];
    for (let i = 0; i < n; i += 1) {
      xs.push(padL + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1)));
      ysRev.push(padT + plotH * (1 - data.revenue[i] / maxRev));
      ysOrd.push(padT + plotH * (1 - data.orders[i] / maxOrd));
    }
    chartGeom = { padL: padL, padT: padT, plotW: plotW, plotH: plotH, n: n, xs: xs, ysRev: ysRev, ysOrd: ysOrd };

    const font = '"Inter","PingFang SC","Microsoft YaHei",system-ui,sans-serif';
    ctx.font = "11px " + font;
    ctx.lineWidth = 1;

    /* horizontal grid + y axes */
    for (let g = 0; g <= 4; g += 1) {
      const ratio = 1 - g / 4;
      const y = padT + (plotH * g) / 4;
      ctx.strokeStyle = "rgba(255,255,255,0.065)";
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillStyle = "#7689a3";
      ctx.textBaseline = "middle";
      ctx.textAlign = "right";
      ctx.fillText("¥" + formatAxis(maxRev * ratio), padL - 9, y);
      ctx.textAlign = "left";
      ctx.fillText(formatAxis(maxOrd * ratio), w - padR + 8, y);
    }

    /* x labels */
    let step = Math.max(1, Math.ceil((n - 1) / ((compact ? 4 : 6) - 1)));
    if (n <= 7 && w >= 440) step = 1;
    const labelIndices = [];
    for (let i = 0; i < n; i += step) labelIndices.push(i);
    if (labelIndices[labelIndices.length - 1] !== n - 1) labelIndices.push(n - 1);
    ctx.fillStyle = "#7689a3";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    labelIndices.forEach(function (index) {
      ctx.fillText(data.shortLabels[index], xs[index], h - 8);
    });

    /* revenue area */
    const revPts = data.revenue.map(function (_, i) { return { x: xs[i], y: ysRev[i] }; });
    ctx.beginPath();
    traceSmooth(ctx, revPts);
    ctx.lineTo(xs[n - 1], padT + plotH);
    ctx.lineTo(xs[0], padT + plotH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, hexToRgba(accent, 0.3));
    grad.addColorStop(1, hexToRgba(accent, 0));
    ctx.fillStyle = grad;
    ctx.fill();

    /* orders line */
    const ordPts = data.orders.map(function (_, i) { return { x: xs[i], y: ysOrd[i] }; });
    ctx.beginPath();
    traceSmooth(ctx, ordPts);
    ctx.strokeStyle = "#8FA8FF";
    ctx.lineWidth = 1.8;
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    ctx.stroke();

    /* revenue line */
    ctx.beginPath();
    traceSmooth(ctx, revPts);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();

    /* hover crosshair */
    if (hoverIndex !== null && hoverIndex >= 0 && hoverIndex < n) {
      const hx = xs[hoverIndex];
      ctx.strokeStyle = "rgba(255,255,255,0.2)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      [
        { y: ysOrd[hoverIndex], color: "#8FA8FF", radius: 4 },
        { y: ysRev[hoverIndex], color: accent, radius: 5 }
      ].forEach(function (dot) {
        ctx.beginPath();
        ctx.arc(hx, dot.y, dot.radius + 3, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(dot.color, 0.22);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(hx, dot.y, dot.radius, 0, Math.PI * 2);
        ctx.fillStyle = "#0b1322";
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = dot.color;
        ctx.stroke();
      });
    }
  }

  function onChartMove(event) {
    if (!activeData || !chartGeom) return;
    const rect = els.trendChart.getBoundingClientRect();
    const mouseX = event.clientX - rect.left;
    const { xs, padL, plotW, n, ysRev, ysOrd, padT, plotH } = chartGeom;
    let nearest = 0;
    let bestDist = Infinity;
    for (let i = 0; i < n; i += 1) {
      const dist = Math.abs(xs[i] - mouseX);
      if (dist < bestDist) { bestDist = dist; nearest = i; }
    }
    hoverIndex = nearest;
    drawTrendChart();

    const accent = accentColor();
    const data = activeData;
    const tip = els.chartTip;
    tip.innerHTML = "<strong>" + data.fullLabels[nearest] + "</strong>" +
      '<span><i style="background:' + accent + '"></i>营收<b>' + fmtMoney(data.revenue[nearest]) + "</b></span>" +
      '<span><i style="background:#8FA8FF"></i>订单<b>' + data.orders[nearest] + " 笔</b></span>";
    tip.hidden = false;
    const wrapW = els.trendWrap.clientWidth;
    const wrapH = els.trendWrap.clientHeight;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = xs[nearest] + 14;
    if (left + tw > wrapW - 6) left = xs[nearest] - tw - 14;
    left = Math.max(6, left);
    const top = Math.min(Math.max(ysRev[nearest] - th - 10, 6), Math.max(6, wrapH - th - 6));
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }

  function hideChartTip() {
    hoverIndex = null;
    els.chartTip.hidden = true;
    drawTrendChart();
  }

  /* ------------------------------ range switching & export ------------------------------ */
  function setRange(range) {
    if (!RANGE_CONFIG[range]) return;
    activeRange = range;
    activeData = getDataset(range);
    hoverIndex = null;
    els.chartTip.hidden = true;
    els.rangeTabs.forEach(function (tab) {
      const active = Number(tab.getAttribute("data-range")) === range;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    els.headSub.textContent = "正在查看" + activeData.cfg.label + "的业务表现 · 更新于刚刚";
    renderKpis(activeData);
    renderChannels(activeData);
    renderOrders(activeData);
    drawTrendChart();
  }

  function exportCsv() {
    if (!activeData) return;
    const header = ["订单号", "客户", "方案", "金额", "状态", "时间", "数据周期"];
    const rows = activeData.orderRows.map(function (order) {
      return ["#" + order.id, order.customer, order.plan, order.amount, STATUS_LABELS[order.status], order.time, activeData.cfg.label];
    });
    const csv = "\ufeff" + [header].concat(rows).map(function (row) {
      return row.map(function (cell) { return '"' + String(cell).replace(/"/g, '""') + '"'; }).join(",");
    }).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "pulse-orders-" + activeRange + "d.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    showToast("已导出" + activeData.cfg.label + "的 " + rows.length + " 条订单数据");
  }

  /* ------------------------------ events & init ------------------------------ */
  els.rangeTabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      const range = Number(tab.getAttribute("data-range"));
      if (range !== activeRange) setRange(range);
    });
  });

  els.trendChart.addEventListener("mousemove", onChartMove);
  els.trendChart.addEventListener("mouseleave", hideChartTip);
  els.exportBtn.addEventListener("click", exportCsv);

  document.querySelectorAll(".nav-item").forEach(function (button) {
    button.addEventListener("click", function () {
      document.querySelectorAll(".nav-item").forEach(function (other) { other.classList.toggle("is-active", other === button); });
      const target = document.getElementById(button.getAttribute("data-target"));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  const brandLink = document.getElementById("brandLink");
  if (brandLink) {
    brandLink.addEventListener("click", function (event) {
      event.preventDefault();
      window.scrollTo({ top: 0, behavior: "smooth" });
      document.querySelectorAll(".nav-item").forEach(function (other) { other.classList.toggle("is-active", other.getAttribute("data-target") === "top"); });
    });
  }

  if ("ResizeObserver" in window) {
    let rafId = null;
    const observer = new ResizeObserver(function () {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(function () {
        rafId = null;
        drawTrendChart();
      });
    });
    observer.observe(els.trendWrap);
  } else {
    window.addEventListener("resize", function () { drawTrendChart(); });
  }

  const hour = new Date().getHours();
  const greet = hour < 5 ? "夜深了" : hour < 12 ? "早上好" : hour < 18 ? "下午好" : "晚上好";
  els.greeting.textContent = greet + "，今天的数据很健康。";

  renderGoals();
  setRange(30);
})();
