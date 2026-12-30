/* Cloud-session helpers shared by the landing page, workspace and auth gate. */

import { api } from "./api.js";
import { icon } from "./icons.js";

export function escapeAccountText(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

export function cloudAccount(state) {
  if (!state || !state.cloud || !state.user) return null;
  const user = state.user;
  return {
    name: user.name || user.email || "账户",
    email: user.email || ""
  };
}

export function accountChip(state, extraClass = "") {
  const account = cloudAccount(state);
  if (!account) return "";
  const cls = `account-chip${extraClass ? " " + extraClass : ""}`;
  return `<button class="${cls}" type="button" data-action="logout" title="当前账号 ${escapeAccountText(account.email)} · 点击退出登录">${icon("logout")}<span>${escapeAccountText(account.name)}</span></button>`;
}

export async function logoutAndReload() {
  try {
    await api.logout();
  } catch (error) {
    /* even if the request fails, reload to re-check the session */
  }
  location.reload();
}
