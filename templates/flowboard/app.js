/* FlowBoard — task board interactions */
(function () {
  "use strict";

  const STORAGE_KEY = "flowboard.tasks.v1";
  const STATUSES = ["todo", "doing", "done"];
  const PRIORITY_LABEL = { high: "高优先级", medium: "中优先级", low: "低优先级" };

  const ICONS = {
    clock: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    right: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
    undo: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 010 12h-2" transform="translate(0 -5)"/></svg>',
    edit: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4l10.5-10.5a2.1 2.1 0 00-3-3L5 17v3z"/><path d="M14 7l3 3"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/></svg>'
  };

  function seedTasks() {
    return [
      { id: "seed-1", title: "整理本周项目周报", desc: "汇总设计、研发与运营进展，周五下班前同步给团队。", status: "todo", priority: "high", due: "今天 17:00", createdAt: Date.now() - 90000 },
      { id: "seed-2", title: "预约周五的用户访谈", desc: "确认 3 位访谈对象的时间，并提前发出会议邀请。", status: "todo", priority: "medium", due: "周三", createdAt: Date.now() - 80000 },
      { id: "seed-3", title: "完成落地页首屏改版", desc: "替换主视觉，优化移动端排版，补充两个核心卖点。", status: "doing", priority: "high", due: "今天", createdAt: Date.now() - 70000 },
      { id: "seed-4", title: "梳理下季度产品路线图", desc: "整理候选需求池，标注优先级与预估工作量。", status: "doing", priority: "medium", due: "下周一", createdAt: Date.now() - 60000 },
      { id: "seed-5", title: "上线新版定价页面", desc: "已与市场、销售确认文案，并完成全端走查。", status: "done", priority: "low", due: "已完成", createdAt: Date.now() - 50000 }
    ];
  }

  let tasks = loadTasks();
  let searchQuery = "";
  let editingId = null;
  let lastFocused = null;
  let toastTimer = null;

  const board = document.getElementById("board");
  const modal = document.getElementById("taskModal");
  const form = document.getElementById("taskForm");
  const titleInput = document.getElementById("taskTitle");
  const descInput = document.getElementById("taskDesc");
  const statusInput = document.getElementById("taskStatus");
  const dueInput = document.getElementById("taskDue");
  const taskIdInput = document.getElementById("taskId");
  const titleError = document.getElementById("titleError");
  const modalTitle = document.getElementById("modalTitle");
  const deleteBtn = document.getElementById("deleteTask");
  const toast = document.getElementById("toast");
  const searchInput = document.getElementById("searchInput");

  function loadTasks() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return seedTasks();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return seedTasks();
      return parsed.filter(function (item) {
        return item && typeof item.id === "string" && typeof item.title === "string" && STATUSES.indexOf(item.status) !== -1;
      }).map(function (item) {
        return {
          id: item.id,
          title: String(item.title).slice(0, 120),
          desc: String(item.desc || "").slice(0, 300),
          status: item.status,
          priority: ["low", "medium", "high"].indexOf(item.priority) !== -1 ? item.priority : "medium",
          due: String(item.due || "").slice(0, 40),
          createdAt: Number(item.createdAt) || Date.now()
        };
      });
    } catch (error) {
      return seedTasks();
    }
  }

  function saveTasks() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    } catch (error) {
      showToast("浏览器存储不可用，本次改动仅在当前页面生效");
    }
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove("is-visible");
    }, 2400);
  }

  function findTask(id) {
    return tasks.find(function (task) { return task.id === id; });
  }

  function statusHint(status) {
    if (status === "todo") return "待处理";
    if (status === "doing") return "进行中";
    return "已完成";
  }

  function cardMarkup(task) {
    const moveTarget = task.status === "todo" ? "doing" : task.status === "doing" ? "done" : "todo";
    const moveIcon = task.status === "todo" ? ICONS.right : task.status === "doing" ? ICONS.check : ICONS.undo;
    const moveTitle = task.status === "todo" ? "移至进行中" : task.status === "doing" ? "标记为已完成" : "重新打开";
    const due = task.due
      ? '<span class="due">' + ICONS.clock + escapeHtml(task.due) + "</span>"
      : '<span class="due">' + ICONS.clock + "未设截止</span>";
    return (
      '<article class="task-card' + (task.status === "done" ? " is-done" : "") + '" draggable="true" data-id="' + escapeHtml(task.id) + '">' +
        '<div class="task-top">' +
          '<span class="priority priority-' + task.priority + '">' + PRIORITY_LABEL[task.priority] + "</span>" +
          due +
        "</div>" +
        '<h3 class="task-title">' + escapeHtml(task.title) + "</h3>" +
        (task.desc ? '<p class="task-desc">' + escapeHtml(task.desc) + "</p>" : "") +
        '<div class="task-foot">' +
          '<span class="task-meta">' + statusHint(task.status) + " · 可拖动</span>" +
          '<div class="task-actions">' +
            '<button class="icon-btn" type="button" data-move="' + moveTarget + '" title="' + moveTitle + '" aria-label="' + moveTitle + '">' + moveIcon + "</button>" +
            '<button class="icon-btn" type="button" data-edit title="编辑任务" aria-label="编辑任务">' + ICONS.edit + "</button>" +
            '<button class="icon-btn danger" type="button" data-delete title="删除任务" aria-label="删除任务">' + ICONS.trash + "</button>" +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function render() {
    const query = searchQuery.trim().toLowerCase();
    const visible = tasks.filter(function (task) {
      if (!query) return true;
      return (task.title + " " + task.desc).toLowerCase().indexOf(query) !== -1;
    });

    STATUSES.forEach(function (status) {
      const list = board.querySelector('[data-list="' + status + '"]');
      const items = visible.filter(function (task) { return task.status === status; });
      if (!list) return;
      if (!items.length) {
        list.innerHTML = '<div class="empty-state"><strong>' + (query ? "没有找到匹配的任务" : "这里还很空") + "</strong>" +
          (query ? "换个关键词试试看" : "点击下方按钮，添加第一件事") + "</div>";
      } else {
        list.innerHTML = items.map(cardMarkup).join("");
      }
      const countEl = { todo: "countTodo", doing: "countDoing", done: "countDone" }[status];
      const counter = document.getElementById(countEl);
      if (counter) counter.textContent = String(items.length);
    });

    const total = tasks.length;
    const doing = tasks.filter(function (task) { return task.status === "doing"; }).length;
    const done = tasks.filter(function (task) { return task.status === "done"; }).length;
    const rate = total ? Math.round((done / total) * 100) : 0;
    document.getElementById("statTotal").textContent = String(total);
    document.getElementById("statDoing").textContent = String(doing);
    document.getElementById("statRate").textContent = rate + "%";
  }

  /* ---------- Modal ---------- */
  function setPriority(value) {
    const radio = form.querySelector('input[name="priority"][value="' + value + '"]');
    if (radio) radio.checked = true;
  }

  function openModal(task, presetStatus) {
    lastFocused = document.activeElement;
    editingId = task ? task.id : null;
    modalTitle.textContent = task ? "编辑任务" : "新建任务";
    taskIdInput.value = task ? task.id : "";
    titleInput.value = task ? task.title : "";
    descInput.value = task ? task.desc : "";
    statusInput.value = task ? task.status : (presetStatus || "todo");
    dueInput.value = task ? task.due : "";
    setPriority(task ? task.priority : "medium");
    deleteBtn.hidden = !task;
    titleError.hidden = true;
    titleInput.classList.remove("invalid");
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    window.setTimeout(function () { titleInput.focus(); }, 30);
  }

  function closeModal() {
    modal.hidden = true;
    editingId = null;
    document.body.style.overflow = "";
    if (lastFocused && typeof lastFocused.focus === "function") {
      lastFocused.focus();
    }
  }

  function submitForm(event) {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) {
      titleError.hidden = false;
      titleInput.classList.add("invalid");
      titleInput.focus();
      return;
    }
    const priorityEl = form.querySelector('input[name="priority"]:checked');
    const data = {
      title: title,
      desc: descInput.value.trim(),
      status: statusInput.value,
      priority: priorityEl ? priorityEl.value : "medium",
      due: dueInput.value.trim()
    };
    if (editingId) {
      const task = findTask(editingId);
      if (task) Object.assign(task, data);
      saveTasks();
      render();
      closeModal();
      showToast("任务已更新");
    } else {
      tasks.unshift(Object.assign({ id: "t_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: Date.now() }, data));
      saveTasks();
      render();
      closeModal();
      showToast("已添加任务「" + title.slice(0, 18) + "」");
    }
  }

  function removeTask(id) {
    const task = findTask(id);
    if (!task) return;
    if (!window.confirm("确定要删除任务「" + task.title + "」吗？")) return;
    tasks = tasks.filter(function (item) { return item.id !== id; });
    saveTasks();
    render();
    if (!modal.hidden) closeModal();
    showToast("任务已删除");
  }

  function moveTask(id, targetStatus) {
    const task = findTask(id);
    if (!task || STATUSES.indexOf(targetStatus) === -1 || task.status === targetStatus) return;
    task.status = targetStatus;
    saveTasks();
    render();
    const messages = { todo: "已移回待处理", doing: "已移至进行中", done: "完成得漂亮！" };
    showToast(messages[targetStatus]);
  }

  /* ---------- Event wiring ---------- */
  document.querySelectorAll("[data-add]").forEach(function (button) {
    button.addEventListener("click", function () {
      openModal(null, button.getAttribute("data-add"));
    });
  });

  board.addEventListener("click", function (event) {
    const card = event.target.closest(".task-card");
    if (!card) return;
    const id = card.getAttribute("data-id");
    const moveButton = event.target.closest("[data-move]");
    if (moveButton) {
      moveTask(id, moveButton.getAttribute("data-move"));
      return;
    }
    if (event.target.closest("[data-edit]")) {
      openModal(findTask(id));
      return;
    }
    if (event.target.closest("[data-delete]")) {
      removeTask(id);
    }
  });

  /* Drag & drop */
  let draggingId = null;
  board.addEventListener("dragstart", function (event) {
    const card = event.target.closest(".task-card");
    if (!card) return;
    draggingId = card.getAttribute("data-id");
    card.classList.add("dragging");
    try {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", draggingId);
    } catch (error) { /* older browsers */ }
  });

  board.addEventListener("dragend", function (event) {
    const card = event.target.closest(".task-card");
    if (card) card.classList.remove("dragging");
    board.querySelectorAll(".column").forEach(function (col) { col.classList.remove("drag-over"); });
    draggingId = null;
  });

  board.querySelectorAll(".column").forEach(function (column) {
    column.addEventListener("dragover", function (event) {
      event.preventDefault();
      try { event.dataTransfer.dropEffect = "move"; } catch (error) { /* noop */ }
      column.classList.add("drag-over");
    });
    column.addEventListener("dragleave", function (event) {
      if (!column.contains(event.relatedTarget)) column.classList.remove("drag-over");
    });
    column.addEventListener("drop", function (event) {
      event.preventDefault();
      column.classList.remove("drag-over");
      const id = draggingId || (event.dataTransfer ? event.dataTransfer.getData("text/plain") : "");
      if (id) moveTask(id, column.getAttribute("data-status"));
    });
  });

  /* Modal events */
  document.getElementById("addTaskTop").addEventListener("click", function () { openModal(null, "todo"); });
  document.getElementById("modalClose").addEventListener("click", closeModal);
  document.getElementById("cancelTask").addEventListener("click", closeModal);
  form.addEventListener("submit", submitForm);
  titleInput.addEventListener("input", function () {
    if (titleInput.value.trim()) {
      titleError.hidden = true;
      titleInput.classList.remove("invalid");
    }
  });
  deleteBtn.addEventListener("click", function () {
    if (editingId) removeTask(editingId);
  });
  modal.addEventListener("mousedown", function (event) {
    if (event.target === modal) closeModal();
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !modal.hidden) closeModal();
  });

  searchInput.addEventListener("input", function () {
    searchQuery = searchInput.value;
    render();
  });

  document.getElementById("resetBoard").addEventListener("click", function () {
    if (!window.confirm("恢复示例任务会覆盖当前看板内容，确定继续吗？")) return;
    tasks = seedTasks();
    saveTasks();
    searchQuery = "";
    searchInput.value = "";
    render();
    showToast("已恢复示例任务");
  });

  /* Greeting */
  const hour = new Date().getHours();
  const greetingText = hour < 5
    ? "夜深了，先记下想法，明天再从容处理。"
    : hour < 12
      ? "早上好，今天也要从容一点。"
      : hour < 18
        ? "下午好，把重要的事往前推一推。"
        : "晚上好，收个尾，明天更轻松。";
  document.getElementById("greeting").textContent = greetingText;

  render();
})();
