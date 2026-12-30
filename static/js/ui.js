/* Shared UI helpers: escaping, toasts, modals, confirm dialogs, formatting */

import { icon } from "./icons.js";

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function debounce(fn, wait = 120) {
  let timer = null;
  return function debounced(...args) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn.apply(this, args), wait);
  };
}

/* ------------------------------- Toast ------------------------------- */
export function toast(message, type = "default") {
  const root = document.getElementById("toast-root");
  if (!root) return;
  while (root.children.length >= 3) root.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = `toast${type === "error" ? " is-error" : type === "success" ? " is-success" : ""}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  const ico = document.createElement("span");
  ico.innerHTML = icon(type === "error" ? "alertCircle" : type === "success" ? "circleCheck" : "info");
  el.appendChild(ico.firstElementChild);
  const text = document.createElement("span");
  text.textContent = message;
  el.appendChild(text);
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add("is-visible"));
  window.setTimeout(() => {
    el.classList.remove("is-visible");
    window.setTimeout(() => el.remove(), 320);
  }, type === "error" ? 8000 : 3000);
}

/* ------------------------------- Time ------------------------------- */
export function formatRelative(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Math.max(0, Date.now() - date.getTime());
  const minute = 60000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return "昨天";
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function formatDateTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatClock(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/* ----------------------------- Clipboard ----------------------------- */
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (error) { /* fall through to legacy path */ }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch (error) {
    return false;
  }
}

/* ------------------------------- Modals ------------------------------- */
let activeModal = null;
const modalStack = [];

function focusableIn(container) {
  return Array.from(
    container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function openModal({ html, panelClass = "", onMount, onClose, initialFocus, closeOnBackdrop = true, labelledBy = "", allowStack = false }) {
  if (activeModal && !allowStack) activeModal.close("replaced");
  const root = document.getElementById("modal-root");
  const previous = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  const panel = document.createElement("div");
  panel.className = `modal-panel ${panelClass}`.trim();
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  if (labelledBy) panel.setAttribute("aria-labelledby", labelledBy);
  panel.innerHTML = html;
  overlay.appendChild(panel);
  root.appendChild(overlay);
  document.body.classList.add("modal-open");

  let closed = false;
  const modal = {
    overlay,
    panel,
    close(result) {
      if (closed) return;
      closed = true;
      overlay.classList.add("is-closing");
      document.removeEventListener("keydown", onKeydown, true);
      const stackIndex = modalStack.indexOf(modal);
      if (stackIndex >= 0) modalStack.splice(stackIndex, 1);
      window.setTimeout(() => {
        overlay.remove();
        if (!modalStack.length) document.body.classList.remove("modal-open");
      }, 180);
      if (activeModal === modal) activeModal = modalStack[modalStack.length - 1] || null;
      if (onClose) onClose(result);
      if (previous && typeof previous.focus === "function") {
        window.setTimeout(() => {
          try { previous.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
        }, 0);
      }
    }
  };

  function onKeydown(event) {
    if (activeModal !== modal) return;
    if (event.key === "Escape") {
      event.preventDefault();
      modal.close("escape");
      return;
    }
    if (event.key === "Tab") {
      const items = focusableIn(panel);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  overlay.addEventListener("mousedown", (event) => {
    if (closeOnBackdrop && event.target === overlay) modal.close("backdrop");
  });
  panel.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-close]");
    if (trigger && panel.contains(trigger)) modal.close("close");
  });
  document.addEventListener("keydown", onKeydown, true);
  activeModal = modal;
  modalStack.push(modal);
  if (onMount) onMount(panel, modal.close.bind(modal));
  window.setTimeout(() => {
    if (closed) return;
    let target = initialFocus ? panel.querySelector(initialFocus) : panel.querySelector("[autofocus]");
    if (!target) target = focusableIn(panel)[0];
    if (target) {
      try { target.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    }
  }, 50);
  return modal;
}

export function closeModal(reason = "manual") {
  if (activeModal) activeModal.close(reason);
}

export function confirmDialog({ title, message, confirmText = "确定", cancelText = "取消", danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    openModal({
      panelClass: "confirm-panel",
      closeOnBackdrop: true,
      html: `
        <div class="confirm-icon${danger ? "" : " is-info"}">${icon(danger ? "trash" : "info")}</div>
        <h2>${escapeHtml(title)}</h2>
        <p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>
        <div class="confirm-actions">
          <button class="btn btn-ghost" type="button" data-confirm-cancel>${escapeHtml(cancelText)}</button>
          <button class="btn ${danger ? "btn-danger" : "btn-primary"}" type="button" data-confirm-ok>${escapeHtml(confirmText)}</button>
        </div>
      `,
      initialFocus: "[data-confirm-cancel]",
      onMount(panel, close) {
        panel.querySelector("[data-confirm-cancel]").addEventListener("click", () => close(false));
        panel.querySelector("[data-confirm-ok]").addEventListener("click", () => close(true));
      },
      onClose(result) {
        if (!settled) {
          settled = true;
          resolve(result === true);
        }
      }
    });
  });
}

/* ------------------------------ Engine helpers ------------------------------ */
export function providerOf(settings, id) {
  const providers = (settings && settings.providers) || [];
  return providers.find((item) => item.id === id) || { id: id || "custom", label: "自定义", mark: "API", base_url: "", models: [], requires_key: false, description: "" };
}

export function engineLabel(settings) {
  if (!settings || settings.mode !== "llm") return "演示引擎";
  const provider = providerOf(settings, settings.provider);
  return `${provider.label} · ${settings.model || "未设置模型"}`;
}

export function engineMode(settings) {
  return settings && settings.mode === "llm" ? "llm" : "demo";
}

/* Input context budget (tokens) configured in LLM settings. Mirrors app/generator.py. */
export function maxInputTokensOf(settings) {
  const value = Math.round(Number(settings && settings.max_input_tokens));
  if (!Number.isFinite(value) || value <= 0) return 128000;
  return Math.min(1000000, Math.max(4096, value));
}

/* Maximum user prompt length in characters (~50% of the input token budget, 8K–160K chars). */
export function promptCharLimit(settings) {
  return Math.max(8000, Math.min(160000, Math.floor(maxInputTokensOf(settings) * 0.5)));
}

export function naturalLineBreaks(text) {
  return escapeHtml(text).replace(/\n/g, "<br>");
}

/* Lightweight, safe Markdown rendering for assistant messages. */
export function renderMessageText(text) {
  const safe = escapeHtml(text || "");
  const blocks = safe.split(/\n{2,}/).map((block) => {
    const inline = block
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\n/g, "<br>");
    return `<p>${inline}</p>`;
  });
  return blocks.join("");
}
