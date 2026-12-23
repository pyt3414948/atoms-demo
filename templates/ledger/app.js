/* Ledger — personal finance tracker interactions */
(function () {
  "use strict";

  const TX_KEY = "ledger.transactions.v1";
  const BUDGET_KEY = "ledger.budget.v1";
  const CATEGORY_META = {
    expense: [
      { name: "餐饮", color: "#1f8a70", emoji: "🍜" },
      { name: "交通", color: "#2563eb", emoji: "🚇" },
      { name: "购物", color: "#c2820a", emoji: "🛍️" },
      { name: "居住", color: "#7c3aed", emoji: "🏠" },
      { name: "娱乐", color: "#db2777", emoji: "🎬" },
      { name: "其他", color: "#64748b", emoji: "✨" }
    ],
    income: [
      { name: "工资", color: "#1f8a70", emoji: "💼" },
      { name: "奖金", color: "#c2820a", emoji: "🏆" },
      { name: "理财", color: "#2563eb", emoji: "📈" },
      { name: "其他", color: "#64748b", emoji: "✨" }
    ]
  };
  const TRASH_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/></svg>';

  const els = {
    monthPicker: document.getElementById("monthPicker"),
    balanceMonth: document.getElementById("balanceMonth"),
    balanceValue: document.getElementById("balanceValue"),
    balanceFoot: document.getElementById("balanceFoot"),
    incomeValue: document.getElementById("incomeValue"),
    incomeNote: document.getElementById("incomeNote"),
    expenseValue: document.getElementById("expenseValue"),
    expenseNote: document.getElementById("expenseNote"),
    listCount: document.getElementById("listCount"),
    categoryFilter: document.getElementById("categoryFilter"),
    txList: document.getElementById("txList"),
    budgetNumbers: document.querySelector(".budget-numbers"),
    budgetRemaining: document.getElementById("budgetRemaining"),
    budgetCaption: document.getElementById("budgetCaption"),
    budgetBar: document.getElementById("budgetBar"),
    budgetFill: document.getElementById("budgetFill"),
    budgetUsed: document.getElementById("budgetUsed"),
    budgetTotal: document.getElementById("budgetTotal"),
    budgetTip: document.getElementById("budgetTip"),
    donut: document.getElementById("donut"),
    donutTotal: document.getElementById("donutTotal"),
    legend: document.getElementById("legend"),
    txModal: document.getElementById("txModal"),
    txForm: document.getElementById("txForm"),
    txAmount: document.getElementById("txAmount"),
    amountError: document.getElementById("amountError"),
    txCategory: document.getElementById("txCategory"),
    txDate: document.getElementById("txDate"),
    txNote: document.getElementById("txNote"),
    budgetModal: document.getElementById("budgetModal"),
    budgetForm: document.getElementById("budgetForm"),
    budgetInput: document.getElementById("budgetInput"),
    budgetError: document.getElementById("budgetError"),
    toast: document.getElementById("toast")
  };

  const now = new Date();
  let selectedMonth = monthKey(now);
  let filterType = "all";
  let filterCategory = "all";
  let formType = "expense";
  let lastFocused = null;
  let toastTimer = null;

  function pad(n) { return String(n).padStart(2, "0"); }
  function monthKey(date) { return date.getFullYear() + "-" + pad(date.getMonth() + 1); }
  function dateStr(date) { return monthKey(date) + "-" + pad(date.getDate()); }
  function clampDay(daysAgo) {
    const base = new Date();
    const day = Math.max(1, base.getDate() - daysAgo);
    return base.getFullYear() + "-" + pad(base.getMonth() + 1) + "-" + pad(day);
  }

  function seedTransactions() {
    return [
      { id: "seed-l1", type: "income", amount: 12000, category: "工资", note: "本月工资", date: clampDay(5) },
      { id: "seed-l2", type: "expense", amount: 32, category: "餐饮", note: "午餐 · 轻食沙拉", date: clampDay(0) },
      { id: "seed-l3", type: "expense", amount: 12, category: "交通", note: "地铁通勤", date: clampDay(0) },
      { id: "seed-l4", type: "expense", amount: 259, category: "购物", note: "运动鞋（折扣入手）", date: clampDay(1) },
      { id: "seed-l5", type: "expense", amount: 2800, category: "居住", note: "本月房租", date: clampDay(4) },
      { id: "seed-l6", type: "expense", amount: 45, category: "娱乐", note: "电影票 · 周末场", date: clampDay(2) },
      { id: "seed-l7", type: "expense", amount: 86, category: "餐饮", note: "周末早午餐", date: clampDay(3) },
      { id: "seed-l8", type: "income", amount: 300, category: "其他", note: "二手书转卖", date: clampDay(6) },
      { id: "seed-l9", type: "expense", amount: 128, category: "购物", note: "超市采购", date: clampDay(5) }
    ];
  }

  function loadTransactions() {
    try {
      const raw = window.localStorage.getItem(TX_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter(function (t) {
            return t && (t.type === "expense" || t.type === "income") && Number(t.amount) > 0 && typeof t.date === "string";
          }).map(function (t) {
            return {
              id: String(t.id || "t_" + Math.random().toString(36).slice(2, 8)),
              type: t.type,
              amount: Number(t.amount),
              category: String(t.category || "其他"),
              note: String(t.note || "").slice(0, 60),
              date: /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : dateStr(new Date())
            };
          });
        }
      }
    } catch (error) { /* ignore */ }
    return seedTransactions();
  }

  function loadBudget() {
    try {
      const raw = window.localStorage.getItem(BUDGET_KEY);
      const value = raw === null ? NaN : Number(raw);
      if (Number.isFinite(value) && value > 0) return value;
    } catch (error) { /* ignore */ }
    return 5000;
  }

  let txs = loadTransactions();
  let budget = loadBudget();

  function saveTxs() {
    try { window.localStorage.setItem(TX_KEY, JSON.stringify(txs)); } catch (error) { showToast("浏览器存储不可用，本次改动仅在当前页面生效"); }
  }
  function saveBudget() {
    try { window.localStorage.setItem(BUDGET_KEY, String(budget)); } catch (error) { /* ignore */ }
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { els.toast.classList.remove("is-visible"); }, 2500);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function fmt(value) {
    const num = Number(value) || 0;
    const abs = Math.abs(num);
    const text = abs.toLocaleString("zh-CN", { minimumFractionDigits: Number.isInteger(abs) ? 0 : 2, maximumFractionDigits: 2 });
    return (num < 0 ? "-" : "") + "¥" + text;
  }

  function metaFor(type, category) {
    const list = CATEGORY_META[type] || CATEGORY_META.expense;
    return list.find(function (item) { return item.name === category; }) || list[list.length - 1];
  }

  function hexToRgba(hex, alpha) {
    const value = String(hex || "#64748b").replace("#", "");
    const full = value.length === 3 ? value.split("").map(function (c) { return c + c; }).join("") : value;
    const num = parseInt(full, 16);
    return "rgba(" + ((num >> 16) & 255) + "," + ((num >> 8) & 255) + "," + (num & 255) + "," + alpha + ")";
  }

  function monthLabel(key) {
    const parts = key.split("-");
    return Number(parts[0]) + " 年 " + Number(parts[1]) + " 月";
  }

  function monthTransactions() {
    return txs.filter(function (tx) { return tx.date.slice(0, 7) === selectedMonth; })
      .slice()
      .sort(function (a, b) { return b.date.localeCompare(a.date); });
  }

  /* ------------------------------ render ------------------------------ */
  function renderSummary(monthTxs) {
    let income = 0;
    let expense = 0;
    let incomeCount = 0;
    let expenseCount = 0;
    monthTxs.forEach(function (tx) {
      if (tx.type === "income") { income += tx.amount; incomeCount += 1; }
      else { expense += tx.amount; expenseCount += 1; }
    });
    const balance = income - expense;
    els.balanceMonth.textContent = monthLabel(selectedMonth);
    els.balanceValue.textContent = fmt(balance);
    els.balanceFoot.textContent = "收入 " + fmt(income) + " − 支出 " + fmt(expense);
    els.incomeValue.textContent = fmt(income);
    els.incomeNote.textContent = "共 " + incomeCount + " 笔收入";
    els.expenseValue.textContent = fmt(expense);
    els.expenseNote.textContent = "共 " + expenseCount + " 笔支出";
    return { income: income, expense: expense };
  }

  function renderBudget(expense) {
    const remaining = budget - expense;
    const pct = budget > 0 ? (expense / budget) * 100 : 0;
    els.budgetNumbers.classList.toggle("over", remaining < 0);
    els.budgetRemaining.textContent = fmt(remaining);
    els.budgetCaption.textContent = remaining >= 0 ? "还可以花" : "已超出预算";
    els.budgetUsed.textContent = fmt(expense);
    els.budgetTotal.textContent = fmt(budget);
    els.budgetFill.style.width = Math.min(100, Math.max(0, pct)) + "%";
    els.budgetFill.classList.toggle("is-warning", remaining >= 0 && pct >= 75);
    els.budgetFill.classList.toggle("is-over", remaining < 0);
    els.budgetBar.setAttribute("aria-valuenow", String(Math.round(Math.min(100, pct))));

    let tip;
    if (expense <= 0) tip = "这个月还没有支出记录，开个好头。";
    else if (pct < 50) tip = "节奏很稳，已使用预算的 " + Math.round(pct) + "%，继续保持。";
    else if (pct < 85) tip = "已经用掉 " + Math.round(pct) + "% 的预算，留意一下接下来的大额支出。";
    else if (pct < 100) tip = "接近预算上限了，后面几天稍微克制一点。";
    else tip = "预算已经用完啦，再花钱要三思。";
    els.budgetTip.textContent = tip;
  }

  function renderBreakdown(monthTxs) {
    const expenses = monthTxs.filter(function (tx) { return tx.type === "expense"; });
    const total = expenses.reduce(function (sum, tx) { return sum + tx.amount; }, 0);
    els.donutTotal.textContent = fmt(total);
    if (total <= 0) {
      els.donut.style.background = "#e7ede9";
      els.legend.innerHTML = '<li class="legend-empty">这个月还没有支出记录，<br>记一笔之后这里会出现分类占比。</li>';
      return;
    }
    const groups = {};
    expenses.forEach(function (tx) {
      if (!groups[tx.category]) groups[tx.category] = 0;
      groups[tx.category] += tx.amount;
    });
    const rows = Object.keys(groups).map(function (name) {
      const meta = metaFor("expense", name);
      return { name: name, amount: groups[name], color: meta.color };
    }).sort(function (a, b) { return b.amount - a.amount; });

    let acc = 0;
    const segments = rows.map(function (row) {
      const start = (acc / total) * 100;
      acc += row.amount;
      const end = (acc / total) * 100;
      return row.color + " " + start.toFixed(2) + "% " + end.toFixed(2) + "%";
    });
    els.donut.style.background = "conic-gradient(" + segments.join(", ") + ")";
    els.legend.innerHTML = rows.map(function (row) {
      const pct = (row.amount / total) * 100;
      return '<li class="legend-item">' +
        '<span class="legend-dot" style="background:' + row.color + '"></span>' +
        '<span class="legend-name">' + escapeHtml(row.name) + "</span>" +
        '<span class="legend-value">' + fmt(row.amount) + "<small>" + (pct < 1 ? "<1" : Math.round(pct)) + "%</small></span>" +
        "</li>";
    }).join("");
  }

  function renderTxList(monthTxs) {
    const base = monthTxs.filter(function (tx) { return filterType === "all" || tx.type === filterType; });
    const categories = [];
    base.forEach(function (tx) { if (categories.indexOf(tx.category) === -1) categories.push(tx.category); });
    if (filterCategory !== "all" && categories.indexOf(filterCategory) === -1) filterCategory = "all";
    els.categoryFilter.innerHTML = '<option value="all">全部分类</option>' + categories.map(function (cat) {
      return '<option value="' + escapeHtml(cat) + '">' + escapeHtml(cat) + "</option>";
    }).join("");
    els.categoryFilter.value = filterCategory;

    const filtered = base.filter(function (tx) { return filterCategory === "all" || tx.category === filterCategory; });
    els.listCount.textContent = "共 " + filtered.length + " 笔记录";
    if (!filtered.length) {
      const hasAny = monthTxs.length > 0;
      els.txList.innerHTML = '<li class="tx-empty"><div class="empty-emoji" aria-hidden="true">🧾</div>' +
        "<strong>" + (hasAny ? "没有符合条件的记录" : "这个月还没有记账") + "</strong>" +
        "<span>" + (hasAny ? "换个筛选条件，或点击右上角再记一笔。" : "点击右上角「记一笔」，开始记录第一笔收支。") + "</span></li>";
      return;
    }
    const todayKey = dateStr(new Date());
    els.txList.innerHTML = filtered.map(function (tx) {
      const meta = metaFor(tx.type, tx.category);
      const dateObj = new Date(tx.date + "T12:00:00");
      const dayLabel = tx.date === todayKey ? "今天" : (dateObj.getMonth() + 1) + " 月 " + dateObj.getDate() + " 日";
      const title = tx.note || tx.category;
      const amountText = (tx.type === "income" ? "+" : "−") + fmt(tx.amount);
      return '<li class="tx-item" data-id="' + escapeHtml(tx.id) + '">' +
        '<span class="tx-icon" style="background:' + hexToRgba(meta.color, 0.12) + '" aria-hidden="true">' + meta.emoji + "</span>" +
        '<div class="tx-info"><p class="tx-title">' + escapeHtml(title) + "</p>" +
        '<p class="tx-meta"><span class="tx-cat" style="color:' + meta.color + '">' + escapeHtml(tx.category) + "</span><span>" + dayLabel + "</span></p></div>" +
        '<span class="tx-amount' + (tx.type === "income" ? " income" : "") + '">' + amountText + "</span>" +
        '<button class="tx-del" type="button" data-del aria-label="删除这笔记录" title="删除这笔记录">' + TRASH_ICON + "</button>" +
        "</li>";
    }).join("");
  }

  function renderAll() {
    const monthTxs = monthTransactions();
    const totals = renderSummary(monthTxs);
    renderBudget(totals.expense);
    renderBreakdown(monthTxs);
    renderTxList(monthTxs);
  }

  /* ------------------------------ modal helpers ------------------------------ */
  function openTxModal() {
    lastFocused = document.activeElement;
    setFormType("expense");
    els.txAmount.value = "";
    els.txNote.value = "";
    els.txDate.value = selectedMonth === monthKey(new Date()) ? dateStr(new Date()) : selectedMonth + "-01";
    hideAmountError();
    els.txModal.hidden = false;
    document.body.style.overflow = "hidden";
    window.setTimeout(function () { els.txAmount.focus(); }, 30);
  }

  function closeTxModal() {
    els.txModal.hidden = true;
    document.body.style.overflow = "";
    if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus();
  }

  function setFormType(type) {
    formType = type === "income" ? "income" : "expense";
    document.querySelectorAll(".type-option").forEach(function (btn) {
      const active = btn.getAttribute("data-type") === formType;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    els.txCategory.innerHTML = CATEGORY_META[formType].map(function (item) {
      return '<option value="' + item.name + '">' + item.emoji + " " + item.name + "</option>";
    }).join("");
  }

  function hideAmountError() {
    els.amountError.hidden = true;
    els.txAmount.closest(".amount-input-wrap").classList.remove("invalid");
  }

  function submitTx(event) {
    event.preventDefault();
    const amount = Math.round(parseFloat(String(els.txAmount.value).replace(",", ".")) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
      els.amountError.hidden = false;
      els.txAmount.closest(".amount-input-wrap").classList.add("invalid");
      els.txAmount.focus();
      return;
    }
    const category = els.txCategory.value || CATEGORY_META[formType][0].name;
    const date = els.txDate.value || dateStr(new Date());
    const tx = {
      id: "t_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      type: formType,
      amount: amount,
      category: category,
      note: els.txNote.value.trim().slice(0, 40),
      date: date
    };
    txs.push(tx);
    saveTxs();
    selectedMonth = date.slice(0, 7);
    els.monthPicker.value = selectedMonth;
    filterType = "all";
    filterCategory = "all";
    document.querySelectorAll(".type-tab").forEach(function (tab) {
      const active = tab.getAttribute("data-filter") === "all";
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    closeTxModal();
    renderAll();
    showToast((tx.type === "expense" ? "已记一笔支出 " : "已记一笔收入 ") + fmt(amount));
  }

  function openBudgetModal() {
    lastFocused = document.activeElement;
    els.budgetInput.value = String(Math.round(budget));
    els.budgetError.hidden = true;
    els.budgetModal.hidden = false;
    document.body.style.overflow = "hidden";
    window.setTimeout(function () { els.budgetInput.focus(); els.budgetInput.select(); }, 30);
  }

  function closeBudgetModal() {
    els.budgetModal.hidden = true;
    document.body.style.overflow = "";
    if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus();
  }

  function submitBudget(event) {
    event.preventDefault();
    const value = Math.round(parseFloat(String(els.budgetInput.value).replace(",", ".")) * 100) / 100;
    if (!Number.isFinite(value) || value <= 0 || value > 100000000) {
      els.budgetError.hidden = false;
      els.budgetInput.focus();
      return;
    }
    budget = value;
    saveBudget();
    closeBudgetModal();
    renderAll();
    showToast("预算已更新为 " + fmt(budget));
  }

  /* ------------------------------ events ------------------------------ */
  els.monthPicker.value = selectedMonth;
  els.monthPicker.addEventListener("change", function () {
    selectedMonth = els.monthPicker.value || monthKey(new Date());
    els.monthPicker.value = selectedMonth;
    filterCategory = "all";
    renderAll();
  });

  document.getElementById("addTxTop").addEventListener("click", openTxModal);
  document.getElementById("txModalClose").addEventListener("click", closeTxModal);
  document.getElementById("txCancel").addEventListener("click", closeTxModal);
  els.txForm.addEventListener("submit", submitTx);
  els.txAmount.addEventListener("input", hideAmountError);
  els.txModal.addEventListener("mousedown", function (event) { if (event.target === els.txModal) closeTxModal(); });

  document.querySelectorAll(".type-option").forEach(function (btn) {
    btn.addEventListener("click", function () { setFormType(btn.getAttribute("data-type")); });
  });

  document.querySelectorAll(".type-tab").forEach(function (tab) {
    tab.addEventListener("click", function () {
      filterType = tab.getAttribute("data-filter");
      filterCategory = "all";
      document.querySelectorAll(".type-tab").forEach(function (other) {
        const active = other === tab;
        other.classList.toggle("is-active", active);
        other.setAttribute("aria-selected", active ? "true" : "false");
      });
      renderAll();
    });
  });

  els.categoryFilter.addEventListener("change", function () {
    filterCategory = els.categoryFilter.value;
    renderTxList(monthTransactions());
  });

  els.txList.addEventListener("click", function (event) {
    const del = event.target.closest("[data-del]");
    if (!del) return;
    const item = del.closest(".tx-item");
    if (!item) return;
    const id = item.getAttribute("data-id");
    txs = txs.filter(function (tx) { return tx.id !== id; });
    saveTxs();
    renderAll();
    showToast("已删除这笔记录");
  });

  document.getElementById("editBudget").addEventListener("click", openBudgetModal);
  document.getElementById("budgetModalClose").addEventListener("click", closeBudgetModal);
  document.getElementById("budgetCancel").addEventListener("click", closeBudgetModal);
  els.budgetForm.addEventListener("submit", submitBudget);
  els.budgetInput.addEventListener("input", function () { els.budgetError.hidden = true; });
  els.budgetModal.addEventListener("mousedown", function (event) { if (event.target === els.budgetModal) closeBudgetModal(); });

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    if (!els.txModal.hidden) closeTxModal();
    if (!els.budgetModal.hidden) closeBudgetModal();
  });

  document.getElementById("resetLedger").addEventListener("click", function () {
    if (!window.confirm("恢复示例数据会覆盖你现在的账目和预算，确定继续吗？")) return;
    txs = seedTransactions();
    budget = 5000;
    filterType = "all";
    filterCategory = "all";
    selectedMonth = monthKey(new Date());
    els.monthPicker.value = selectedMonth;
    document.querySelectorAll(".type-tab").forEach(function (tab) {
      const active = tab.getAttribute("data-filter") === "all";
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    saveTxs();
    saveBudget();
    renderAll();
    showToast("已恢复示例数据");
  });

  renderAll();
})();
