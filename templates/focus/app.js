/* Focus — pomodoro timer interactions */
(function () {
  "use strict";

  const TASK_KEY = "focus.tasks.v1";
  const STATS_KEY = "focus.stats.v1";
  const CIRCUMFERENCE = 2 * Math.PI * 140;
  const DURATIONS = { focus: 25 * 60, short: 5 * 60, long: 15 * 60 };
  const MODE_META = {
    focus: { name: "专注", action: "开始专注", running: "保持专注" },
    short: { name: "短休", action: "开始休息", running: "放松一下" },
    long: { name: "长休", action: "开始长休", running: "好好充电" }
  };

  const els = {
    todayLabel: document.getElementById("todayLabel"),
    timerWrap: document.getElementById("timerWrap"),
    ring: document.getElementById("ringProgress"),
    timerState: document.getElementById("timerState"),
    timerDisplay: document.getElementById("timerDisplay"),
    timerSub: document.getElementById("timerSub"),
    startBtn: document.getElementById("startBtn"),
    startLabel: document.getElementById("startLabel"),
    resetBtn: document.getElementById("resetBtn"),
    skipBtn: document.getElementById("skipBtn"),
    soundToggle: document.getElementById("soundToggle"),
    soundLabel: document.getElementById("soundLabel"),
    taskForm: document.getElementById("taskForm"),
    taskInput: document.getElementById("taskInput"),
    taskList: document.getElementById("taskList"),
    taskCount: document.getElementById("taskCount"),
    statSessions: document.getElementById("statSessions"),
    statMinutes: document.getElementById("statMinutes"),
    statTasks: document.getElementById("statTasks"),
    weekChart: document.getElementById("weekChart"),
    weekTotal: document.getElementById("weekTotal"),
    clearStats: document.getElementById("clearStats"),
    toast: document.getElementById("toast")
  };

  const brandName = (document.querySelector(".brand-text strong") || { textContent: "Focus" }).textContent.trim();

  let mode = "focus";
  let remaining = DURATIONS.focus;
  let running = false;
  let endAt = 0;
  let tickId = null;
  let toastTimer = null;

  /* ------------------------------ storage ------------------------------ */
  function pad(num) { return String(num).padStart(2, "0"); }
  function dateKey(date) {
    const d = date || new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function loadTasks() {
    try {
      const raw = window.localStorage.getItem(TASK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter(function (t) { return t && typeof t.id === "string" && typeof t.text === "string"; })
            .map(function (t) { return { id: t.id, text: t.text.slice(0, 100), done: !!t.done }; });
        }
      }
    } catch (error) { /* ignore */ }
    return [
      { id: "seed-f1", text: "完成今天最重要的一件事", done: false },
      { id: "seed-f2", text: "整理 10 分钟，清空收件箱", done: false },
      { id: "seed-f3", text: "复盘今天的三个小进步", done: false }
    ];
  }

  function saveTasks() {
    try { window.localStorage.setItem(TASK_KEY, JSON.stringify(tasks)); } catch (error) { showToast("浏览器存储不可用，本次改动仅在当前页面生效"); }
  }

  function buildInitialStats() {
    const stats = {};
    const samples = [50, 75, 25, 100, 75, 50];
    for (let i = samples.length; i >= 1; i -= 1) {
      const d = new Date();
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - i);
      stats[dateKey(d)] = { sessions: Math.round(samples[samples.length - i] / 25), minutes: samples[samples.length - i] };
    }
    return stats;
  }

  function loadStats() {
    try {
      const raw = window.localStorage.getItem(STATS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    } catch (error) { /* ignore */ }
    return buildInitialStats();
  }

  function saveStats() {
    try { window.localStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch (error) { /* ignore */ }
  }

  function todayStats() {
    const entry = stats[dateKey()];
    if (!entry) return { sessions: 0, minutes: 0 };
    return { sessions: Number(entry.sessions) || 0, minutes: Number(entry.minutes) || 0 };
  }

  let tasks = loadTasks();
  let stats = loadStats();

  /* ------------------------------ helpers ------------------------------ */
  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { els.toast.classList.remove("is-visible"); }, 2600);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function formatTime(seconds) {
    const safe = Math.max(0, Math.round(seconds));
    return pad(Math.floor(safe / 60)) + ":" + pad(safe % 60);
  }

  function cycleNumber() {
    return (todayStats().sessions % 4) + 1;
  }

  function subText() {
    if (mode === "focus") return "第 " + cycleNumber() + " 个专注时段";
    return mode === "short" ? "短暂休息，离开屏幕" : "好好休息，补充一点能量";
  }

  /* ------------------------------ timer ------------------------------ */
  function stopTicking() {
    if (tickId !== null) {
      window.clearInterval(tickId);
      tickId = null;
    }
  }

  function renderTimer() {
    const total = DURATIONS[mode];
    const ratio = Math.max(0, Math.min(1, remaining / total));
    els.timerDisplay.textContent = formatTime(remaining);
    els.ring.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - ratio));
    els.timerSub.textContent = subText();
    els.timerWrap.classList.toggle("is-running", running);
    els.timerWrap.classList.toggle("is-break", mode !== "focus");

    const meta = MODE_META[mode];
    if (running) {
      els.timerState.textContent = meta.running;
      els.startLabel.textContent = "暂停";
    } else if (remaining < total) {
      els.timerState.textContent = "已暂停";
      els.startLabel.textContent = "继续";
    } else {
      els.timerState.textContent = mode === "focus" ? "准备开始" : "准备休息";
      els.startLabel.textContent = meta.action;
    }

    els.startBtn.setAttribute("aria-label", running ? "暂停计时" : els.startLabel.textContent);
    document.title = (running || remaining < total)
      ? formatTime(remaining) + " · " + meta.name + " · " + brandName
      : brandName + " — 番茄专注钟";

    document.querySelectorAll(".mode-btn").forEach(function (btn) {
      const active = btn.getAttribute("data-mode") === mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function tick() {
    const rem = Math.ceil((endAt - Date.now()) / 1000);
    if (rem <= 0) {
      remaining = 0;
      renderTimer();
      finishInterval();
      return;
    }
    if (rem !== remaining) {
      remaining = rem;
      renderTimer();
    }
  }

  function startTimer() {
    warmAudio();
    running = true;
    endAt = Date.now() + remaining * 1000;
    stopTicking();
    tickId = window.setInterval(tick, 250);
    renderTimer();
  }

  function pauseTimer() {
    remaining = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
    running = false;
    stopTicking();
    renderTimer();
  }

  function toggleTimer() {
    if (running) pauseTimer(); else startTimer();
  }

  function resetTimer(showFeedback) {
    running = false;
    stopTicking();
    remaining = DURATIONS[mode];
    renderTimer();
    if (showFeedback) showToast("计时已重置");
  }

  function switchMode(nextMode, options) {
    if (!DURATIONS[nextMode]) return;
    mode = nextMode;
    running = false;
    stopTicking();
    remaining = DURATIONS[mode];
    renderTimer();
    if (options && options.toast) showToast(options.toast);
  }

  function finishInterval() {
    running = false;
    stopTicking();
    playChime();
    if (mode === "focus") {
      const today = todayStats();
      const key = dateKey();
      stats[key] = { sessions: today.sessions + 1, minutes: today.minutes + 25 };
      saveStats();
      renderStats();
      const done = stats[key].sessions;
      const isLong = done % 4 === 0;
      switchMode(isLong ? "long" : "short");
      renderTimer();
      showToast(isLong ? "太棒了！完成 4 个专注时段，去长休息一下吧" : "专注完成！休息 5 分钟，奖励一下自己");
    } else {
      switchMode("focus");
      renderTimer();
      showToast("休息结束，准备好开始下一轮专注了吗？");
    }
  }

  function skipStage() {
    if (mode === "focus") {
      const next = cycleNumber() === 4 ? "long" : "short";
      switchMode(next, { toast: next === "long" ? "已跳到长休息" : "已跳到短休息" });
    } else {
      switchMode("focus", { toast: "已跳到专注时段" });
    }
  }

  /* ------------------------------ tasks & stats ------------------------------ */
  function renderTasks() {
    const done = tasks.filter(function (t) { return t.done; }).length;
    els.taskCount.textContent = done + "/" + tasks.length;
    if (!tasks.length) {
      els.taskList.innerHTML = '<li class="task-empty">还没有任务，写下今天最想完成的一件事吧。</li>';
      return;
    }
    els.taskList.innerHTML = tasks.map(function (task) {
      return '<li class="task-item' + (task.done ? " is-done" : "") + '" data-id="' + escapeHtml(task.id) + '">' +
        '<button class="task-check" type="button" data-check aria-label="' + (task.done ? "标记为未完成" : "标记为已完成") + '" aria-pressed="' + (task.done ? "true" : "false") + '"></button>' +
        '<span class="task-text">' + escapeHtml(task.text) + "</span>" +
        '<button class="task-del" type="button" data-del aria-label="删除任务" title="删除任务"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
        "</li>";
    }).join("");
  }

  function renderStats() {
    const today = todayStats();
    els.statSessions.textContent = String(today.sessions);
    els.statMinutes.textContent = String(today.minutes);
    els.statTasks.textContent = String(tasks.filter(function (t) { return t.done; }).length);

    const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
    const days = [];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date();
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() - i);
      const key = dateKey(d);
      const entry = stats[key] || {};
      days.push({ key: key, label: weekdays[d.getDay()], minutes: Number(entry.minutes) || 0, isToday: i === 0 });
    }
    const max = Math.max(25, Math.max.apply(null, days.map(function (d) { return d.minutes; })));
    let weekSum = 0;
    els.weekChart.innerHTML = days.map(function (day) {
      weekSum += day.minutes;
      const height = day.minutes > 0 ? Math.max(8, Math.round((day.minutes / max) * 100)) : 0;
      return '<div class="bar-col' + (day.isToday ? " is-today" : "") + '" title="' + day.key + " · " + day.minutes + ' 分钟">' +
        '<span class="bar-value">' + (day.minutes > 0 ? day.minutes : "·") + "</span>" +
        '<div class="bar-track"><div class="bar-fill" style="height:' + height + '%"></div></div>' +
        '<span class="bar-label">' + (day.isToday ? "今天" : day.label) + "</span>" +
        "</div>";
    }).join("");
    els.weekTotal.textContent = "近 7 天 " + weekSum + " 分钟";
  }

  /* ------------------------------ ambient audio ------------------------------ */
  let audioCtx = null;
  let noiseSource = null;
  let noiseGain = null;
  let noiseOn = false;

  function getAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function warmAudio() {
    try { getAudio(); } catch (error) { /* audio is optional */ }
  }

  function ensureNoise(ctx) {
    if (noiseSource) return;
    const length = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.2;
    }
    noiseSource = ctx.createBufferSource();
    noiseSource.buffer = buffer;
    noiseSource.loop = true;
    noiseGain = ctx.createGain();
    noiseGain.gain.value = 0.0001;
    noiseSource.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noiseSource.start();
  }

  function toggleNoise() {
    let ctx = null;
    try { ctx = getAudio(); } catch (error) { ctx = null; }
    if (!ctx) {
      showToast("当前浏览器不支持白噪音");
      return;
    }
    ensureNoise(ctx);
    const now = ctx.currentTime;
    noiseGain.gain.cancelScheduledValues(now);
    noiseGain.gain.setValueAtTime(Math.max(noiseGain.gain.value, 0.0001), now);
    if (noiseOn) {
      noiseGain.gain.linearRampToValueAtTime(0.0001, now + 0.3);
      noiseOn = false;
      showToast("白噪音已关闭");
    } else {
      noiseGain.gain.linearRampToValueAtTime(0.17, now + 0.6);
      noiseOn = true;
      showToast("白噪音已开启，享受专注时光");
    }
    els.soundToggle.setAttribute("aria-pressed", noiseOn ? "true" : "false");
    els.soundLabel.textContent = noiseOn ? "白噪音：开" : "白噪音：关";
  }

  function playChime() {
    let ctx = null;
    try { ctx = getAudio(); } catch (error) { ctx = null; }
    if (!ctx) return;
    const now = ctx.currentTime;
    [659.25, 783.99, 987.77].forEach(function (freq, index) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const at = now + index * 0.17;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.11, at + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.6);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.65);
    });
  }

  /* ------------------------------ events ------------------------------ */
  els.startBtn.addEventListener("click", toggleTimer);
  els.resetBtn.addEventListener("click", function () { resetTimer(true); });
  els.skipBtn.addEventListener("click", skipStage);
  els.soundToggle.addEventListener("click", toggleNoise);

  document.querySelectorAll(".mode-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const next = btn.getAttribute("data-mode");
      if (next === mode) return;
      switchMode(next);
    });
  });

  document.addEventListener("keydown", function (event) {
    if (event.code !== "Space" && event.key !== " ") return;
    const target = event.target;
    const tag = target && target.tagName ? target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button" || tag === "a" || (target && target.isContentEditable)) return;
    event.preventDefault();
    toggleTimer();
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && running) tick();
  });

  els.taskForm.addEventListener("submit", function (event) {
    event.preventDefault();
    const text = els.taskInput.value.trim();
    if (!text) {
      els.taskInput.focus();
      return;
    }
    tasks.unshift({ id: "t_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text: text.slice(0, 100), done: false });
    els.taskInput.value = "";
    saveTasks();
    renderTasks();
    renderStats();
    showToast("已添加任务，专注时记得只做这一件事");
  });

  els.taskList.addEventListener("click", function (event) {
    const item = event.target.closest(".task-item");
    if (!item) return;
    const id = item.getAttribute("data-id");
    const task = tasks.find(function (t) { return t.id === id; });
    if (!task) return;
    if (event.target.closest("[data-check]")) {
      task.done = !task.done;
      saveTasks();
      renderTasks();
      renderStats();
      if (task.done && tasks.every(function (t) { return t.done; })) {
        showToast("太棒了，今天的任务全部完成！");
      }
    } else if (event.target.closest("[data-del]")) {
      tasks = tasks.filter(function (t) { return t.id !== id; });
      saveTasks();
      renderTasks();
      renderStats();
      showToast("任务已删除");
    }
  });

  els.clearStats.addEventListener("click", function () {
    if (!window.confirm("确定要清空所有专注记录吗？此操作无法撤销。")) return;
    stats = {};
    saveStats();
    renderStats();
    renderTimer();
    showToast("专注记录已重置");
  });

  /* ------------------------------ init ------------------------------ */
  const now = new Date();
  const weekNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  els.todayLabel.textContent = (now.getMonth() + 1) + " 月 " + now.getDate() + " 日 · " + weekNames[now.getDay()];
  els.ring.style.strokeDasharray = String(CIRCUMFERENCE);
  renderTasks();
  renderStats();
  renderTimer();
})();
