/* LLM settings modal: demo engine vs. any OpenAI-compatible provider */

import { api } from "./api.js";
import { icon } from "./icons.js";
import { escapeHtml, engineLabel, maxInputTokensOf, openModal, providerOf, toast } from "./ui.js";

export function openSettingsModal({ settings, onSaved }) {
  const providers = settings.providers || [];
  let saved = settings;
  let mode = settings.mode === "llm" ? "llm" : "demo";
  let providerId = providers.some((p) => p.id === settings.provider) ? settings.provider : providers[0]?.id || "custom";
  let clearKey = false;
  let busy = false;
  const cloudPhase = settings.cloud_phase || null;
  const llmLocked = Boolean(cloudPhase && cloudPhase.llm_enabled === false);

  const html = `
    <div class="settings-head">
      <div class="settings-title-wrap">
        <div class="settings-icon">${icon("settings")}</div>
        <div>
          <h2 id="settingsTitle">LLM 配置</h2>
          <p>${llmLocked ? "云端二期仅支持内置演示引擎；真实 LLM 配置与调用将在三期开放。" : "选择内置演示引擎，或接入任意 OpenAI 兼容模型来生成与改写代码。"}</p>
        </div>
      </div>
      <button class="icon-btn settings-close" type="button" data-close aria-label="关闭设置">${icon("close")}</button>
    </div>

    <div class="mode-switch" role="radiogroup" aria-label="生成引擎">
      <button class="mode-option" type="button" role="radio" data-mode="demo" aria-checked="false">
        <span class="mode-option-icon">${icon("zap")}</span>
        <span class="mode-option-text">
          <strong>演示引擎 <em>无需 Key</em></strong>
          <small>内置 7 套可运行模板（含全栈 CRM），离线也能跑多智能体流水线。</small>
        </span>
      </button>
      <button class="mode-option" type="button" role="radio" data-mode="llm" aria-checked="false"${llmLocked ? ' disabled aria-disabled="true" title="云端二期暂未开放真实 LLM"' : ""}>
        <span class="mode-option-icon">${icon("cpu")}</span>
        <span class="mode-option-text">
          <strong>真实 LLM <em>${llmLocked ? "云端暂未开放 · 三期接入" : "OpenAI 兼容"}</em></strong>
          <small>规划、编码、QA 审查与自动修复都会调用你的模型，按任意想法生成与改写应用。</small>
        </span>
      </button>
    </div>

    <div class="demo-info" id="demoInfo">
      <div class="demo-info-icon">${icon("sparkles")}</div>
      <div>
        <strong>开箱即用，不需要任何 API Key</strong>
        <p>${llmLocked ? "演示引擎是服务端内置的离线规则引擎，会按固定流程产出团队计划、代码、验证报告、SEO 与增长方案，适合立即体验完整流程；它不会调用任何外部模型。" : "演示引擎完全在本机运行，会跑完整的多智能体流水线：团队计划、代码、验证报告、SEO 与增长方案都是真实产出，适合立即体验完整流程。"}</p>
        <ul>
          <li>${icon("check")} 8 位 AI 专家与共享团队工件</li>
          <li>${icon("check")} 仅规划 / 构建 / 问答模式</li>
          <li>${icon("check")} 实时预览与查看代码</li>
          <li>${icon("check")} ${llmLocked ? "完整发布生命周期（发布 / 暂停 / 恢复 / 下线 / 回滚）与项目级 Atoms Cloud 运行时（多项目隔离）" : "Atoms Cloud 本地后端"}</li>
          <li>${icon("check")} 安全扫描与发布上线</li>
          <li>${icon("check")} 导出 ZIP、修改品牌名与主题色</li>
        </ul>
      </div>
    </div>

    <div class="llm-fields" id="llmFields" hidden>
      <div>
        <div class="form-label-row">
          <span class="label-text">模型服务商</span>
          <small id="providerDesc"></small>
        </div>
        <div class="provider-grid" id="providerGrid" role="radiogroup" aria-label="模型服务商"></div>
      </div>

      <div>
        <div class="form-label-row">
          <label for="baseUrlInput">Base URL</label>
          <small>OpenAI 兼容接口地址，通常以 /v1 结尾</small>
        </div>
        <input class="field-input" id="baseUrlInput" type="url" spellcheck="false" autocomplete="off" placeholder="https://api.openai.com/v1">
      </div>

      <div>
        <div class="form-label-row">
          <label for="apiKeyInput">API Key</label>
          <button class="link-btn" id="clearKeyBtn" type="button" hidden>清除已保存的密钥</button>
        </div>
        <div class="input-wrap">
          <input class="field-input" id="apiKeyInput" type="password" spellcheck="false" autocomplete="new-password" placeholder="sk-...">
          <button class="input-action" id="toggleKeyBtn" type="button" aria-label="显示或隐藏密钥">${icon("eye")}</button>
        </div>
        <p class="field-help"><span id="keyHint"></span></p>
      </div>

      <div>
        <div class="form-label-row">
          <label for="modelInput">模型名称</label>
          <small>可直接输入任意模型 ID</small>
        </div>
        <input class="field-input" id="modelInput" type="text" list="modelOptions" spellcheck="false" autocomplete="off" placeholder="例如 deepseek-chat">
        <datalist id="modelOptions"></datalist>
        <div class="model-chips" id="modelChips"></div>
      </div>

      <div class="advanced-row">
        <div>
          <div class="form-label-row">
            <label for="tempInput">Temperature</label>
            <small>创造性</small>
          </div>
          <div class="range-row">
            <input id="tempInput" type="range" min="0" max="2" step="0.05" aria-label="Temperature">
            <span class="range-value" id="tempValue">0.60</span>
          </div>
        </div>
        <div>
          <div class="form-label-row">
            <label for="maxTokensInput">最大输出 Tokens</label>
            <small>建议 8192 起，按模型上限调整</small>
          </div>
          <input class="field-input" id="maxTokensInput" type="number" min="512" max="64000" step="512" inputmode="numeric">
        </div>
      </div>

      <div>
        <div class="form-label-row">
          <label for="maxInputTokensInput">最大输入 Tokens</label>
          <small>上下文窗口预算，主流模型已支持 128K 及以上长文本</small>
        </div>
        <input class="field-input" id="maxInputTokensInput" type="number" min="4096" max="1000000" step="1024" inputmode="numeric">
        <p class="field-help"><span id="maxInputHelp"></span></p>
      </div>

      <div class="settings-note">
        ${icon("lock")}
        <span>${llmLocked ? "云端二期不会保存或使用真实模型 API Key；配置按账号保存在 Turso（atoms_settings 表），真实 LLM 将在三期接入。" : "API Key 只保存在后端（本地版为本机 <code>data/settings.json</code>），不会返回给浏览器，也只会发送到上面填写的接口地址。"}</span>
      </div>
    </div>

    <div class="settings-foot">
      <div class="settings-status" id="settingsStatus" role="status" aria-live="polite"></div>
      <div class="settings-actions">
        <button class="btn btn-outline" id="testBtn" type="button">${icon("zap")}<span>测试连接</span></button>
        <button class="btn btn-primary" id="saveBtn" type="button">${icon("check")}<span>保存配置</span></button>
      </div>
    </div>
  `;

  openModal({
    html,
    panelClass: "settings-panel",
    labelledBy: "settingsTitle",
    closeOnBackdrop: true,
    initialFocus: ".mode-option.is-active",
    onMount(panel, close) {
      const el = {
        providerGrid: panel.querySelector("#providerGrid"),
        providerDesc: panel.querySelector("#providerDesc"),
        baseUrl: panel.querySelector("#baseUrlInput"),
        apiKey: panel.querySelector("#apiKeyInput"),
        toggleKey: panel.querySelector("#toggleKeyBtn"),
        clearKey: panel.querySelector("#clearKeyBtn"),
        keyHint: panel.querySelector("#keyHint"),
        model: panel.querySelector("#modelInput"),
        modelOptions: panel.querySelector("#modelOptions"),
        modelChips: panel.querySelector("#modelChips"),
        temp: panel.querySelector("#tempInput"),
        tempValue: panel.querySelector("#tempValue"),
        maxTokens: panel.querySelector("#maxTokensInput"),
        maxInputTokens: panel.querySelector("#maxInputTokensInput"),
        maxInputHelp: panel.querySelector("#maxInputHelp"),
        status: panel.querySelector("#settingsStatus"),
        testBtn: panel.querySelector("#testBtn"),
        saveBtn: panel.querySelector("#saveBtn"),
        demoInfo: panel.querySelector("#demoInfo"),
        llmFields: panel.querySelector("#llmFields")
      };

      /* ------------------------- initial values ------------------------- */
      const initialPreset = providerOf(saved, providerId);
      el.baseUrl.value = saved.base_url || initialPreset.base_url || "";
      el.model.value = saved.model || initialPreset.models[0] || "";
      el.temp.value = String(saved.temperature == null ? 0.6 : Math.max(0, Math.min(2, Number(saved.temperature))));
      el.tempValue.textContent = Number(el.temp.value).toFixed(2);
      el.maxTokens.value = String(saved.max_tokens || 8192);
      el.maxInputTokens.value = String(maxInputTokensOf(saved));

      function readMaxInputTokens() {
        const raw = Math.round(Number(el.maxInputTokens.value));
        if (!Number.isFinite(raw) || raw <= 0) return 128000;
        return Math.min(1000000, Math.max(4096, raw));
      }

      function updateMaxInputHelp() {
        const tokens = readMaxInputTokens();
        const promptChars = Math.max(8000, Math.min(160000, Math.floor(tokens * 0.5)));
        const codeChars = Math.max(24000, Math.floor(tokens * 1.5));
        el.maxInputHelp.textContent = `单次需求最多约 ${promptChars.toLocaleString()} 字；项目代码读取预算约 ${codeChars.toLocaleString()} 字符（工件与问答上下文同步扩大）。`;
      }
      updateMaxInputHelp();

      function setStatus(message, type = "", spinner = false) {
        el.status.className = `settings-status${type ? ` is-${type}` : ""}`;
        if (!message) {
          el.status.innerHTML = "";
          return;
        }
        const prefix = spinner
          ? '<span class="spinner" aria-hidden="true"></span>'
          : icon(type === "success" ? "circleCheck" : type === "error" ? "alertCircle" : "info");
        el.status.innerHTML = `${prefix}<span>${escapeHtml(message)}</span>`;
      }

      setStatus(
        mode === "demo"
          ? "当前使用演示引擎，可随时切换到真实 LLM。"
          : `当前引擎：${engineLabel(saved)}`
      );

      /* --------------------------- mode switch --------------------------- */
      function applyMode() {
        if (llmLocked) mode = "demo";
        panel.querySelectorAll(".mode-option").forEach((btn) => {
          const active = btn.getAttribute("data-mode") === mode;
          btn.classList.toggle("is-active", active);
          btn.setAttribute("aria-checked", active ? "true" : "false");
        });
        el.demoInfo.hidden = mode !== "demo";
        el.llmFields.hidden = mode !== "llm";
        el.testBtn.hidden = mode !== "llm" || llmLocked;
        if (mode === "demo") {
          setStatus(llmLocked ? "当前使用内置演示引擎；云端二期不调用真实 LLM。" : "当前使用演示引擎，无需网络与 API Key。");
        } else {
          setStatus(`将使用 ${providerOf(saved, providerId).label} · ${el.model.value || "未设置模型"}`);
        }
      }

      /* ---------------------------- providers ---------------------------- */
      function renderProviders() {
        el.providerGrid.innerHTML = providers
          .map(
            (p) => `
              <button class="provider-card" type="button" role="radio" data-provider="${escapeHtml(p.id)}" aria-checked="false">
                <span class="provider-mark">${escapeHtml(p.mark || "")}</span>
                <span>${escapeHtml(p.label)}</span>
              </button>`
          )
          .join("");
      }

      function updateKeyUi() {
        const preset = providerOf(saved, providerId);
        const hasSavedForKey = saved.has_key && providerId === saved.provider;
        el.clearKey.hidden = !hasSavedForKey;
        el.clearKey.textContent = clearKey ? "撤销清除" : "清除已保存的密钥";
        if (el.apiKey.value) {
          el.apiKey.placeholder = "已输入新的密钥，保存后生效";
        } else if (hasSavedForKey && clearKey) {
          el.apiKey.placeholder = "保存后将清除已保存的密钥";
        } else if (hasSavedForKey) {
          el.apiKey.placeholder = `已保存 ${saved.key_hint}，留空保持不变`;
        } else if (preset.requires_key) {
          el.apiKey.placeholder = `请输入 ${preset.label} 的 API Key`;
        } else {
          el.apiKey.placeholder = "本地服务可不填（例如 Ollama）";
        }
        if (hasSavedForKey && !clearKey) {
          el.keyHint.textContent = `当前已保存密钥 ${saved.key_hint}；接口地址不变且留空时会继续使用它。`;
        } else if (hasSavedForKey && clearKey) {
          el.keyHint.textContent = "保存后将清除服务端已保存的密钥。";
        } else if (preset.requires_key) {
          el.keyHint.textContent = "密钥只保存在服务端，不会回显到浏览器。";
        } else {
          el.keyHint.textContent = "本地或自建接口通常无需密钥；如服务端要求也可填写。";
        }
      }

      function applyProvider(updateFields) {
        const preset = providerOf(saved, providerId);
        panel.querySelectorAll(".provider-card").forEach((btn) => {
          const active = btn.getAttribute("data-provider") === providerId;
          btn.classList.toggle("is-active", active);
          btn.setAttribute("aria-checked", active ? "true" : "false");
        });
        el.providerDesc.textContent = preset.description || "任意 OpenAI 兼容接口";
        if (updateFields) {
          el.baseUrl.value = preset.base_url || "";
          el.model.value = preset.models[0] || "";
          el.apiKey.value = "";
          clearKey = false;
          const isTyped = el.apiKey.type === "text";
          if (isTyped) toggleKeyVisibility();
        }
        if (!el.model.value && preset.models.length) el.model.value = preset.models[0];
        el.modelOptions.innerHTML = (preset.models || [])
          .map((m) => `<option value="${escapeHtml(m)}"></option>`)
          .join("");
        el.modelChips.innerHTML = (preset.models || [])
          .map(
            (m) =>
              `<button class="model-chip" type="button" data-model="${escapeHtml(m)}" title="使用 ${escapeHtml(m)}">${escapeHtml(m)}</button>`
          )
          .join("");
        el.modelChips.hidden = !(preset.models || []).length;
        updateKeyUi();
      }

      function toggleKeyVisibility() {
        const show = el.apiKey.type === "password";
        el.apiKey.type = show ? "text" : "password";
        el.toggleKey.innerHTML = icon(show ? "eyeOff" : "eye");
        el.toggleKey.setAttribute("aria-label", show ? "隐藏密钥" : "显示密钥");
      }

      function clearStatusOnEdit() {
        if (el.status.classList.contains("is-error")) setStatus("");
      }

      /* ----------------------------- test/save ----------------------------- */
      function buildDraft() {
        const draft = {
          provider: providerId,
          base_url: el.baseUrl.value.trim(),
          model: el.model.value.trim(),
          temperature: Number(el.temp.value),
          max_tokens: Number(el.maxTokens.value) || 8192,
          max_input_tokens: readMaxInputTokens()
        };
        const key = el.apiKey.value.trim();
        if (key) draft.api_key = key;
        return draft;
      }

      function setBusy(nextBusy, kind) {
        busy = nextBusy;
        el.testBtn.disabled = nextBusy;
        el.saveBtn.disabled = nextBusy;
        if (kind === "test") {
          el.testBtn.innerHTML = nextBusy ? '<span class="spinner"></span><span>测试中…</span>' : `${icon("zap")}<span>测试连接</span>`;
        }
        if (kind === "save") {
          el.saveBtn.innerHTML = nextBusy ? '<span class="spinner"></span><span>保存中…</span>' : `${icon("check")}<span>保存配置</span>`;
        }
      }

      async function handleTest() {
        if (busy) return;
        const draft = buildDraft();
        const preset = providerOf(saved, providerId);
        if (!draft.base_url) {
          setStatus("请先填写 Base URL。", "error");
          el.baseUrl.focus();
          return;
        }
        if (!/^https?:\/\//i.test(draft.base_url)) {
          setStatus("Base URL 需要以 http:// 或 https:// 开头。", "error");
          el.baseUrl.focus();
          return;
        }
        if (!draft.model) {
          setStatus("请填写模型名称。", "error");
          el.model.focus();
          return;
        }
        const savedKeyUsable = saved.has_key && providerId === saved.provider && draft.base_url.replace(/\/+$/, "") === (saved.base_url || "").replace(/\/+$/, "");
        if (preset.requires_key && !draft.api_key && !savedKeyUsable) {
          setStatus(`请填写 ${preset.label} 的 API Key 后再测试。`, "error");
          el.apiKey.focus();
          return;
        }
        setBusy(true, "test");
        setStatus("正在连接模型服务，请稍候…", "", true);
        try {
          const res = await api.testSettings(draft);
          const label = res.engine_label || `${preset.label} · ${res.model || draft.model}`;
          const sample = res.sample ? ` · 模型回复「${String(res.sample).replace(/\s+/g, " ").slice(0, 24)}」` : "";
          setStatus(`连接成功！${label} 响应正常（${res.latency_ms} ms）${sample}`, "success");
        } catch (error) {
          setStatus(error.message || "连接测试失败，请检查配置后重试。", "error");
        } finally {
          setBusy(false, "test");
        }
      }

      async function handleSave() {
        if (busy) return;
        let payload;
        if (mode === "demo") {
          payload = {
            mode: "demo",
            provider: saved.provider || "deepseek",
            base_url: saved.base_url || "",
            model: saved.model || "deepseek-chat",
            temperature: saved.temperature == null ? 0.6 : saved.temperature,
            max_tokens: saved.max_tokens || 8192,
            max_input_tokens: maxInputTokensOf(saved)
          };
        } else {
          const draft = buildDraft();
          const preset = providerOf(saved, providerId);
          if (!draft.base_url) {
            setMode("llm");
            setStatus("请先填写 Base URL。", "error");
            el.baseUrl.focus();
            return;
          }
          if (!/^https?:\/\//i.test(draft.base_url)) {
            setMode("llm");
            setStatus("Base URL 需要以 http:// 或 https:// 开头。", "error");
            el.baseUrl.focus();
            return;
          }
          if (!draft.model) {
            setMode("llm");
            setStatus("请填写模型名称。", "error");
            el.model.focus();
            return;
          }
          const savedKeyUsable = saved.has_key && !clearKey && providerId === saved.provider && draft.base_url.replace(/\/+$/, "") === (saved.base_url || "").replace(/\/+$/, "");
          if (preset.requires_key && !draft.api_key && !savedKeyUsable) {
            setMode("llm");
            setStatus(`请填写 ${preset.label} 的 API Key 后再保存。`, "error");
            el.apiKey.focus();
            return;
          }
          payload = { mode: "llm", ...draft };
          if (clearKey) payload.clear_key = true;
        }
        setBusy(true, "save");
        setStatus("正在保存配置…", "", true);
        try {
          const res = await api.saveSettings(payload);
          saved = res.settings;
          setBusy(false, "save");
          if (onSaved) onSaved(saved);
          close("saved");
          toast(`配置已保存 · 当前引擎：${engineLabel(saved)}`, "success");
        } catch (error) {
          setStatus(error.message || "保存失败，请稍后重试。", "error");
          setBusy(false, "save");
        }
      }

      function setMode(nextMode) {
        mode = nextMode === "llm" ? "llm" : "demo";
        applyMode();
      }

      /* ------------------------------ events ------------------------------ */
      panel.querySelector("[data-close]").addEventListener("click", () => close("close"));
      panel.querySelectorAll(".mode-option").forEach((btn) => {
        btn.addEventListener("click", () => {
          const next = btn.getAttribute("data-mode");
          if (next === "llm" && llmLocked) {
            setStatus(cloudPhase.note || "云端二期仅支持内置演示引擎，真实 LLM 将在三期开放。", "error");
            return;
          }
          if (next !== mode) setMode(next);
        });
      });

      renderProviders();
      el.providerGrid.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-provider]");
        if (!btn) return;
        const next = btn.getAttribute("data-provider");
        if (next === providerId) return;
        providerId = next;
        applyProvider(true);
        if (mode === "llm") setStatus(`将使用 ${providerOf(saved, providerId).label} · ${el.model.value || "未设置模型"}。`);
        el.toggleKey.setAttribute("aria-label", "显示或隐藏密钥");
        el.toggleKey.innerHTML = icon("eye");
      });
      el.modelChips.addEventListener("click", (event) => {
        const chip = event.target.closest("[data-model]");
        if (!chip) return;
        el.model.value = chip.getAttribute("data-model");
        el.model.focus();
        clearStatusOnEdit();
      });
      el.toggleKey.addEventListener("click", toggleKeyVisibility);
      el.clearKey.addEventListener("click", () => {
        clearKey = !clearKey;
        if (clearKey) el.apiKey.value = "";
        updateKeyUi();
        setStatus("");
      });
      el.apiKey.addEventListener("input", () => {
        if (el.apiKey.value) clearKey = false;
        updateKeyUi();
        clearStatusOnEdit();
      });
      el.baseUrl.addEventListener("input", clearStatusOnEdit);
      el.model.addEventListener("input", clearStatusOnEdit);
      el.temp.addEventListener("input", () => {
        el.tempValue.textContent = Number(el.temp.value).toFixed(2);
      });
      el.maxInputTokens.addEventListener("input", () => {
        updateMaxInputHelp();
        clearStatusOnEdit();
      });
      el.testBtn.addEventListener("click", handleTest);
      el.saveBtn.addEventListener("click", handleSave);
      panel.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          handleSave();
        }
      });

      applyProvider(false);
      applyMode();
    }
  });
}
