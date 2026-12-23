/* Flips — memory matching game interactions */
(function () {
  "use strict";

  const SYMBOLS = ["🍕", "🚀", "🌙", "🎧", "🦊", "🌵", "🍩", "🎈", "🧩", "🔮", "🍓", "🦋", "⚡", "🎸", "🐳", "🌈"];
  const LEVELS = {
    easy: { label: "简单", cols: 4, pairs: 8, next: "medium" },
    medium: { label: "进阶", cols: 6, pairs: 12, next: "hard" },
    hard: { label: "挑战", cols: 7, pairs: 14, next: null }
  };
  const BEST_KEY = "flips.best.v1";
  const LEVEL_KEYS = ["easy", "medium", "hard"];

  const brandName = (document.querySelector(".brand-text strong") || { textContent: "Flips" }).textContent.trim();

  const els = {
    board: document.getElementById("board"),
    moves: document.getElementById("movesCount"),
    timer: document.getElementById("timerCount"),
    matched: document.getElementById("pairsMatched"),
    total: document.getElementById("pairsTotal"),
    progressBar: document.getElementById("progressBar"),
    progressFill: document.getElementById("progressFill"),
    tip: document.getElementById("tipText"),
    bestList: document.getElementById("bestList"),
    restartTop: document.getElementById("restartTop"),
    winOverlay: document.getElementById("winOverlay"),
    winSummary: document.getElementById("winSummary"),
    recordBadge: document.getElementById("recordBadge"),
    winAgain: document.getElementById("winAgain"),
    winNext: document.getElementById("winNext"),
    confettiCanvas: document.getElementById("confettiCanvas"),
    toast: document.getElementById("toast")
  };

  let difficulty = "easy";
  let deck = [];
  let cardEls = [];
  let firstIndex = null;
  let secondIndex = null;
  let lock = false;
  let gameOver = false;
  let moves = 0;
  let matched = 0;
  let elapsed = 0;
  let timerStarted = false;
  let startTime = 0;
  let timerId = null;
  let compareTimer = null;
  let toastTimer = null;
  let confettiFrame = null;
  let bestRecords = loadBest();

  /* ------------------------------ storage ------------------------------ */
  function loadBest() {
    try {
      const raw = window.localStorage.getItem(BEST_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      const clean = {};
      if (parsed && typeof parsed === "object") {
        LEVEL_KEYS.forEach(function (key) {
          const entry = parsed[key];
          if (entry && Number(entry.moves) > 0 && Number(entry.time) >= 0) {
            clean[key] = { moves: Math.round(Number(entry.moves)), time: Math.round(Number(entry.time)) };
          }
        });
      }
      return clean;
    } catch (error) {
      return {};
    }
  }

  function saveBest() {
    try { window.localStorage.setItem(BEST_KEY, JSON.stringify(bestRecords)); } catch (error) { /* ignore */ }
  }

  /* ------------------------------ helpers ------------------------------ */
  function formatTime(seconds) {
    const safe = Math.max(0, Math.round(seconds));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { els.toast.classList.remove("is-visible"); }, 2200);
  }

  function setTip(message) {
    els.tip.textContent = message;
  }

  function updateHud() {
    const level = LEVELS[difficulty];
    els.moves.textContent = String(moves);
    els.timer.textContent = formatTime(elapsed);
    els.matched.textContent = String(matched);
    els.total.textContent = "/ " + level.pairs;
    const pct = level.pairs ? Math.round((matched / level.pairs) * 100) : 0;
    els.progressFill.style.width = pct + "%";
    els.progressBar.setAttribute("aria-valuenow", String(pct));
  }

  function renderBest() {
    els.bestList.innerHTML = LEVEL_KEYS.map(function (key) {
      const level = LEVELS[key];
      const record = bestRecords[key];
      const value = record
        ? record.moves + " 步 · " + formatTime(record.time)
        : "尚无纪录";
      return '<li class="best-item' + (key === difficulty ? " is-current" : "") + '">' +
        '<span class="best-name"><i aria-hidden="true"></i>' + level.label + "模式</span>" +
        '<span class="best-value' + (record ? "" : " is-empty") + '">' + value + "</span></li>";
    }).join("");
  }

  function updateLevelTabs() {
    document.querySelectorAll(".level-tab").forEach(function (tab) {
      const active = tab.getAttribute("data-level") === difficulty;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  /* ------------------------------ deck & timer ------------------------------ */
  function shuffledDeck(pairs) {
    const chosen = SYMBOLS.slice(0, pairs);
    const cards = chosen.concat(chosen).map(function (symbol, index) {
      return { index: index, symbol: symbol, flipped: false, matched: false };
    });
    for (let i = cards.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = cards[i];
      cards[i] = cards[j];
      cards[j] = tmp;
    }
    return cards;
  }

  function cardMarkup(card, order) {
    return '<button class="card" type="button" data-index="' + card.index + '" style="--i:' + order + '" aria-label="第 ' + (order + 1) + ' 张卡片，未翻开">' +
      '<span class="card-inner">' +
        '<span class="card-face card-back" aria-hidden="true"><span class="back-mark">?</span></span>' +
        '<span class="card-face card-front" aria-hidden="true"><span class="symbol">' + card.symbol + "</span></span>" +
      "</span></button>";
  }

  function stopTimer() {
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
  }

  function startTimer() {
    if (timerStarted) return;
    timerStarted = true;
    startTime = Date.now();
    timerId = window.setInterval(function () {
      if (gameOver) return;
      elapsed = Math.floor((Date.now() - startTime) / 1000);
      els.timer.textContent = formatTime(elapsed);
    }, 250);
  }

  function startGame() {
    window.clearTimeout(compareTimer);
    stopTimer();
    stopConfetti();
    const level = LEVELS[difficulty];
    deck = shuffledDeck(level.pairs);
    // data-index on each card must match its position in the shuffled deck.
    deck.forEach(function (card, position) { card.index = position; });
    firstIndex = null;
    secondIndex = null;
    lock = false;
    gameOver = false;
    moves = 0;
    matched = 0;
    elapsed = 0;
    timerStarted = false;
    cardEls = [];

    els.winOverlay.hidden = true;
    els.board.className = "board cols-" + level.cols;
    els.board.innerHTML = deck.map(cardMarkup).join("");
    cardEls = Array.prototype.slice.call(els.board.querySelectorAll(".card"));
    updateLevelTabs();
    updateHud();
    renderBest();
    setTip("翻开两张卡片，找到相同的图案。");
    document.title = brandName + " · 记忆翻牌";
  }

  /* ------------------------------ game flow ------------------------------ */
  function ariaFor(card, order) {
    if (card.matched) return "第 " + (order + 1) + " 张卡片：" + card.symbol + "，已配对";
    if (card.flipped) return "第 " + (order + 1) + " 张卡片：" + card.symbol;
    return "第 " + (order + 1) + " 张卡片，未翻开";
  }

  function flipBack(index) {
    const card = deck[index];
    const el = cardEls[index];
    card.flipped = false;
    if (el) {
      el.classList.remove("is-flipped", "is-wrong");
      el.setAttribute("aria-label", ariaFor(card, index));
    }
  }

  function onCardClick(event) {
    const button = event.target.closest(".card");
    if (!button || lock || gameOver) return;
    const index = Number(button.getAttribute("data-index"));
    const card = deck[index];
    if (!card || card.flipped || card.matched) return;

    startTimer();
    card.flipped = true;
    button.classList.add("is-flipped");
    button.setAttribute("aria-label", ariaFor(card, index));

    if (firstIndex === null) {
      firstIndex = index;
      setTip("再翻一张，看看图案是否相同。");
      return;
    }

    secondIndex = index;
    moves += 1;
    updateHud();

    const first = deck[firstIndex];
    const second = deck[secondIndex];
    const a = firstIndex;
    const b = secondIndex;

    if (first.symbol === second.symbol) {
      lock = true;
      setTip("图案相同，配对成功！");
      compareTimer = window.setTimeout(function () {
        first.matched = true;
        second.matched = true;
        matched += 1;
        [a, b].forEach(function (idx) {
          const el = cardEls[idx];
          if (!el) return;
          el.classList.add("is-matched");
          el.disabled = true;
          el.setAttribute("aria-label", ariaFor(deck[idx], idx));
        });
        firstIndex = null;
        secondIndex = null;
        lock = false;
        updateHud();
        if (matched === LEVELS[difficulty].pairs) {
          setTip("全部配对成功，太厉害了！");
          gameOver = true;
          lock = true;
          stopTimer();
          if (timerStarted) elapsed = Math.floor((Date.now() - startTime) / 1000);
          els.timer.textContent = formatTime(elapsed);
          compareTimer = window.setTimeout(finishGame, 620);
        } else if (matched === LEVELS[difficulty].pairs - 1) {
          setTip("只差最后一对了，稳住！");
        } else {
          setTip("配对成功！记住其他卡片的位置，继续。");
        }
      }, 360);
    } else {
      lock = true;
      setTip("图案不同，记住它们的位置。");
      cardEls[a].classList.add("is-wrong");
      cardEls[b].classList.add("is-wrong");
      compareTimer = window.setTimeout(function () {
        flipBack(a);
        flipBack(b);
        firstIndex = null;
        secondIndex = null;
        lock = false;
      }, 860);
    }
  }

  function finishGame() {
    const level = LEVELS[difficulty];
    const previous = bestRecords[difficulty];
    const isNewRecord = !previous || moves < previous.moves || (moves === previous.moves && elapsed < previous.time);
    if (isNewRecord) {
      bestRecords[difficulty] = { moves: moves, time: elapsed };
      saveBest();
    }
    renderBest();

    els.winSummary.textContent = level.label + "模式 · 用 " + moves + " 步、" + formatTime(elapsed) + " 完成了配对";
    els.recordBadge.hidden = !isNewRecord;

    if (level.next) {
      els.winNext.hidden = false;
      els.winNext.dataset.next = level.next;
      els.winNext.textContent = "下一难度：" + LEVELS[level.next].label + " →";
    } else {
      els.winNext.hidden = true;
      els.winNext.dataset.next = "";
    }

    els.winOverlay.hidden = false;
    document.title = "🎉 获胜 · " + brandName;
    launchConfetti();
    window.setTimeout(function () {
      if (!els.winOverlay.hidden) {
        (level.next ? els.winNext : els.winAgain).focus();
      }
    }, 120);
  }

  /* ------------------------------ confetti ------------------------------ */
  function stopConfetti() {
    if (confettiFrame !== null) {
      window.cancelAnimationFrame(confettiFrame);
      confettiFrame = null;
    }
    const canvas = els.confettiCanvas;
    const ctx = canvas.getContext && canvas.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function launchConfetti() {
    const canvas = els.confettiCanvas;
    const ctx = canvas.getContext && canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles = window.getComputedStyle(document.documentElement);
    const accent = (styles.getPropertyValue("--accent") || "#6c4cf5").trim();
    const colors = [accent, "#d9ff63", "#ff8fb1", "#ffd166", "#7ce0ff", "#ffffff"];
    const count = Math.min(190, Math.max(90, Math.round(width / 8)));
    const particles = [];
    for (let i = 0; i < count; i += 1) {
      particles.push({
        x: width / 2 + (Math.random() - 0.5) * width * 0.28,
        y: height * 0.44 + (Math.random() - 0.5) * 40,
        vx: (Math.random() - 0.5) * 15,
        vy: -Math.random() * 15 - 5,
        size: 6 + Math.random() * 8,
        color: colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.34,
        round: Math.random() > 0.55,
        life: 0,
        maxLife: 130 + Math.random() * 80
      });
    }

    if (confettiFrame !== null) window.cancelAnimationFrame(confettiFrame);
    let last = performance.now();
    function frame(now) {
      const dt = Math.min(2.6, (now - last) / 16.67);
      last = now;
      ctx.clearRect(0, 0, width, height);
      let alive = false;
      particles.forEach(function (p) {
        p.life += dt;
        if (p.life > p.maxLife) return;
        alive = true;
        p.vy += 0.36 * dt;
        p.vx *= 0.992;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        const alpha = Math.min(1, (p.maxLife - p.life) / 28);
        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.round) {
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.36, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
        }
        ctx.restore();
      });
      if (alive) {
        confettiFrame = window.requestAnimationFrame(frame);
      } else {
        confettiFrame = null;
        ctx.clearRect(0, 0, width, height);
      }
    }
    confettiFrame = window.requestAnimationFrame(frame);
  }

  /* ------------------------------ events ------------------------------ */
  els.board.addEventListener("click", onCardClick);

  document.querySelectorAll(".level-tab").forEach(function (tab) {
    tab.addEventListener("click", function () {
      const next = tab.getAttribute("data-level");
      if (!LEVELS[next] || next === difficulty) return;
      difficulty = next;
      startGame();
      showToast("已切换到「" + LEVELS[difficulty].label + "」模式，加油！");
    });
  });

  els.restartTop.addEventListener("click", function () {
    startGame();
    showToast("已重新洗牌，加油！");
  });

  els.winAgain.addEventListener("click", function () {
    startGame();
  });

  els.winNext.addEventListener("click", function () {
    const next = els.winNext.dataset.next;
    if (!next || !LEVELS[next]) return;
    difficulty = next;
    startGame();
    showToast("已进入「" + LEVELS[difficulty].label + "」模式");
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !els.winOverlay.hidden) {
      startGame();
    }
  });

  window.addEventListener("resize", function () {
    if (!els.winOverlay.hidden) {
      stopConfetti();
      launchConfetti();
    }
  });

  startGame();
})();
