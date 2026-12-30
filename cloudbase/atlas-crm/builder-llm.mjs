// Real LLM client + multi-agent pipeline for the Atoms Builder cloud runtime
// (phase 3). Pure JS port of app/llm_client.py + app/generator.py's LLM path +
// app/team.py normalize_plan, with zero third-party dependencies.
//
// Depends only on builder-engine.mjs (one-way) so the demo path stays usable
// even when no model is configured. Credentials are only read from the
// server-side settings object and never logged or echoed back to the browser.

import {
  AGENTS,
  EngineError,
  TEMPLATE_BY_SLUG,
  agentEvent,
  applySeoAssets,
  buildDemoPlan,
  buildGrowthPlan,
  buildReadme,
  cancelledResult,
  clip,
  crmSchema,
  demoAskAnswer,
  deriveName,
  fillFileStructureArtifacts,
  genericSchema,
  isApprovalPrompt,
  mergePromptIntoPlan,
  normalizeCloudSchema,
  nowIso,
  pickDemoSpec,
  replaceTextDeep,
  runDemoPipeline,
  runDemoRefine,
  safeRelPath,
  sleep,
  storiesFor,
  teamResult,
  templateFiles,
  verifyProject,
} from "./builder-engine.mjs";
import { DATA } from "./builder-assets.mjs";

export const DEFAULT_MAX_INPUT_TOKENS = 128_000;
export const MIN_MAX_INPUT_TOKENS = 4_096;
export const MAX_MAX_INPUT_TOKENS = 1_000_000;
export const MIN_MAX_OUTPUT_TOKENS = 512;
export const MAX_MAX_OUTPUT_TOKENS = 1_000_000;
export const MAX_QA_ROUNDS = 2;
export const APPROVAL_PHRASES = [
  "批准计划并开始构建", "批准并开始构建", "开始构建", "开始构建吧", "批准", "同意", "同意并开始构建",
];

const CONTEXT_ERROR_HINTS = [
  "maximum context length",
  "context_length_exceeded",
  "context length exceeded",
  "context window",
  "maximum context",
  "too many tokens",
  "reduce the length of the messages",
  "prompt is too long",
  "input is too long",
  "input length",
];

const CLOUD_GUIDE = `
如果计划中包含 cloud（Atoms Cloud 本地运行时）：
- 运行时会在预览/发布页面自动注入 window.Atoms SDK，无需手写 <script src="/runtime/sdk.js">。
- 认证：await Atoms.auth.register({name,email,password}) / login({email,password}) / me() / logout()；SDK 自动保存并携带会话令牌。未登录时展示登录/注册界面，登录后展示业务界面。
- 数据：await Atoms.db.list(collection, params) → {records}；Atoms.db.create(collection, data) → {record}；Atoms.db.update(collection, id, data) → {record}；Atoms.db.remove(collection, id) → {ok}。所有数据读写都必须通过这些方法落到服务端数据库，不要只存在内存或 localStorage。
- 提交给 Atoms.db 的字段名和类型必须与 cloud.collections[].fields 完全一致，不要提交未知字段，不要提交 owner_id（由运行时自动写入）。
- 首次进入且当前用户列表为空时，可通过 Atoms.db.create 写入 3–4 条示例记录（用 localStorage 标记只初始化一次）。
- 如果计划中没有 cloud，则使用 localStorage 保存需要持久化的状态；不要调用 window.Atoms。
`;

export const SYSTEM_INITIAL = `你是 Atoms 团队里的 Alex（AI 工程师），擅长把已经由产品经理和架构师确认的计划实现为可直接运行、完成度极高的应用。

严格遵守以下规则：
1. 只输出一个合法 JSON 对象，不要 Markdown 代码围栏、注释或任何额外文字。格式：
{"name":"简短中文项目名（不超过20字）","reply":"给用户的简洁中文说明，介绍实现了什么以及如何使用","summary":"一句话变更摘要","files":{"index.html":"完整内容","styles.css":"完整内容","app.js":"完整内容","README.md":"完整内容"}}
2. 使用原生 HTML + CSS + JavaScript（ES6+），不使用构建工具、npm、React、Vue、TypeScript 或后端框架。入口必须是 index.html，并通过相对路径引用 styles.css / app.js。
3. 必须严格实现团队计划中的 PRD 用户故事与验收标准，以及架构中的数据模型、页面与模块边界；不得遗漏核心功能或验收条件。
4. 每个文件必须完整、可直接运行，禁止省略、TODO、占位符或空实现。代码总量控制在 1200 行以内，保持精炼但完整。
5. 设计：有明确的设计语言，排版精致、留白舒适；响应式适配桌面、平板和手机；包含 hover/focus 状态与克制的微动效。
6. 功能完整：界面上的每个按钮、表单、链接、导航都要有真实效果；不要出现点不动的假按钮或无效链接。所有用户输入在插入 HTML 前必须转义，不使用 eval / new Function / document.write。
7. 尽量离线可运行：不依赖需要密钥的外部后端或构建步骤；图标使用内联 SVG 或 emoji；图表用 Canvas/SVG 手写；字体使用系统字体栈，不依赖外部 CDN。
8. 所有可见文案使用与用户相同的语言（默认中文）。
9. 所有字符串中的换行、双引号和反斜杠必须正确 JSON 转义。输出前自查 JSON 合法性。
` + CLOUD_GUIDE;

export const SYSTEM_REFINE = `你是 Atoms 团队里的 Alex（AI 工程师）。现在需要根据团队最新计划与用户指令，修改一个已经存在的项目。

严格遵守以下规则：
1. 只输出一个合法 JSON 对象，不要 Markdown 代码围栏、注释或任何额外文字。格式：
{"name":"（可选）新的简短项目名","reply":"给用户的简洁中文说明，介绍本次改了什么以及如何使用","summary":"一句话变更摘要","files":{"只包含本次新增或修改文件的相对路径":"修改后的完整文件内容"},"delete":["需要删除的相对路径，可选"]}
2. files 中只返回发生变化的文件，每个文件必须是修改后的完整内容，不要只返回 diff 或片段，也不要原样返回未修改的文件。
3. 必须沿用现有技术栈（原生 HTML/CSS/JS）、相对路径引用方式与现有云后端接入方式，入口保持为 index.html。若需新增页面或脚本，可以新增 .html/.css/.js 文件。
4. 除非明确要求，否则保留现有功能、视觉风格与已有云集成；所有按钮、表单与交互都必须真实可用，不要留下空实现或 TODO。
5. 修改必须彻底、完整、可直接运行，覆盖计划中本次变更的全部验收标准。总代码量控制在 1600 行以内。
6. 所有字符串中的换行、双引号和反斜杠必须正确 JSON 转义。
` + CLOUD_GUIDE;

export const SYSTEM_REPAIR = `你是一个严格的 JSON 修复器。用户会给你一段本应是合法 JSON 的模型输出，它可能存在代码围栏、注释、尾随逗号、未转义字符或前后多余文字。请把它修复为一个合法 JSON 对象并只输出该 JSON，不要输出 Markdown 围栏或任何解释。保持原有字段和文件内容不变，不要删减代码。`;

export const SYSTEM_PLANNER = `ATOMS_PLANNER
你是 Atoms 的 AI 产品团队：Mike（团队负责人）、Iris（深度研究员）、Emma（产品经理）、Bob（架构师）。你们先共同制定可直接交给工程师 Alex 执行的产品计划，再进入开发。只输出一个合法 JSON 对象，不要代码围栏或解释。

JSON 结构：
{
  "task_brief": {
    "title": "项目名", "brand": "品牌名", "summary": "任务摘要", "app_type": "品牌官网|Web 应用|SaaS 落地页|小游戏|数据看板|全栈 Web 应用",
    "audience": "目标用户", "goals": ["可验证的目标"], "constraints": ["约束"], "quality_rules": ["质量门槛"],
    "required_specialists": ["Mike","Iris","Emma","Bob","Alex","David","Sarah","Adrian"],
    "needs_backend": false, "needs_auth": false, "needs_data": false
  },
  "research": {"summary": "研究摘要", "market": "市场/场景判断", "audience": "核心人群洞察", "competitors": ["替代方案与不足"], "opportunity": "机会点", "keywords": ["SEO 关键词"], "assumptions": ["研究假设，必须注明未进行实时联网检索"]},
  "prd": {
    "problem": "要解决的问题", "goals": ["目标"], "users": ["用户画像"], "in_scope": ["本轮范围"], "out_of_scope": ["本轮不做"],
    "stories": [{"id":"US-1","title":"用户故事标题","as_a":"角色","want":"我想要的能力","so_that":"价值","acceptance":["可测试的验收标准，至少 1 条"]}],
    "metrics": ["成功指标"], "risks": ["风险"]
  },
  "architecture": {
    "summary": "架构摘要", "stack": ["技术栈"], "pages": ["页面/视图"], "modules": ["模块及职责"],
    "data_models": [{"name":"集合/实体名","label":"中文名","fields":"字段说明","storage":"存储位置","owner_field":"owner_id 或 null"}],
    "api_endpoints": ["API 或说明"], "decisions": [{"decision":"决策","reason":"理由","tradeoff":"代价/备选"}],
    "non_functional": ["性能/安全/可访问性/响应式等要求"]
  },
  "cloud": null 或 {"auth": true, "collections": [{"name":"英文蛇形集合名","label":"中文名","auth_required":true,"public_read":false,"public_write":false,"owner_field":"owner_id" 或 null,"fields":[{"name":"英文蛇形字段名","label":"中文名","type":"text|email|number|boolean|date","required":true,"options":["仅枚举字段可选"]}]}]},
  "seo": {"title": "页面标题", "description": "不超过 150 字的描述", "keywords": ["关键词"]}
}

要求：
- 如需登录/注册、用户账号、服务端数据持久化、数据库、CRM、SaaS 后台、内部工具、多用户数据隔离等，必须设置 "cloud"（auth=true，owner_field="owner_id" 用于个人数据隔离），task_brief 的 needs_backend/needs_auth/needs_data 设为 true，并让 PRD 与架构包含对应验收标准与 API 设计。
- 纯官网、落地页、单机小工具、离线小游戏可以不需要云后端，"cloud": null。
- PRD 必须有 3–5 条用户故事，每条至少有 1 条可测试的验收标准；架构必须给出有理由的决策与权衡。
- 研究内容基于你的知识给出务实假设，不得编造实时数据，并在 assumptions 中说明未实时联网检索。
- 如果用户是在已有项目上提出增量修改：只规划本次变更的范围、验收标准与架构调整，不要重写无关部分；已有云后端必须保留或兼容升级。
- 如果用户要求"仅规划"，计划必须足够完整，审批后工程师可以仅凭该计划直接实现。
- 所有可见文案语言与用户需求一致（默认中文）。`;

export const SYSTEM_QA = `ATOMS_QA
你是 Atoms 团队的 David（数据分析师 / 质量验收）。请根据 PRD 的验收标准审查待交付代码，找出真实缺陷：核心功能缺失、按钮/表单无效、数据未持久化或未接入 Atoms Cloud、权限/登录缺失、响应式问题、与需求明显不符。不要挑纯风格偏好。
只输出一个合法 JSON 对象，不要代码围栏或解释：
{"verdict":"pass"|"needs_fix","score":0-100,"summary":"一句话结论","issues":[{"severity":"high"|"medium"|"low","file":"相关文件或空字符串","title":"问题标题","detail":"具体问题与影响","fix":"可执行的修复建议","acceptance":"对应 US 编号或空字符串"}]}
规则：
- 只把影响验收的问题列为 high 或 medium；小的优化建议列为 low 或直接不列。
- 若确定性验证结果与代码表明核心流程可用且无实质缺陷，verdict 必须为 pass，issues 为空数组。
- 检查重点：PRD 每条验收标准是否实现；若 cloud 非空，代码是否真实调用 window.Atoms.auth 与 Atoms.db 操作所有必要集合，而不是只用内存/localStorage；是否所有用户输入渲染前转义；是否没有 TODO/占位逻辑。`;

export const SYSTEM_ASK = `ATOMS_ASK
你是 Atoms 团队的 Mike（团队负责人）。请结合当前项目的团队工件（任务简报、PRD、架构、QA 报告、云后端配置）与文件列表，简明、诚实地回答用户关于项目的问题。
要求：不要修改代码，不要输出 JSON 或代码围栏；回答控制在 300 字以内，先直接回答，再给出必要的依据或下一步建议；如果上下文不足，直接说明并建议用户在「构建」模式下提出具体修改。`;

// ---------------------------------------------------------------------------
// LLM HTTP client (app/llm_client.py)
// ---------------------------------------------------------------------------
export function chatEndpoint(baseUrl) {
  let base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) return base;
  if (base.endsWith("/models")) base = base.slice(0, -"/models".length);
  return base + "/chat/completions";
}

function llmHeaders(settings) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json",
    "User-Agent": "atoms-demo/1.0",
  };
  const key = String(settings.api_key || "").trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  if (settings.provider === "openrouter") {
    headers["HTTP-Referer"] = "http://localhost";
    headers["X-Title"] = "Atoms Demo";
  }
  return headers;
}

export function rejectSensitive(detail) {
  return String(detail || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => (part.startsWith("sk-") || part.startsWith("test-key-") ? "***" : part))
    .join(" ");
}

function contextErrorFromDetail(detail) {
  const low = String(detail || "").toLowerCase();
  if (!low) return null;
  const matched = CONTEXT_ERROR_HINTS.some((hint) => low.includes(hint)) || (low.includes("context") && (low.includes("exceed") || low.includes("limit")));
  if (!matched) return null;
  const info = detail ? `服务端信息：${detail}` : "";
  return new EngineError(
    "输入上下文超出模型容量。请在「LLM 配置」中调大「最大输入 Tokens」，或换用支持更长上下文的模型；也可以精简需求 / 项目代码后重试。" +
      (info ? `（${info}）` : ""),
    "llm_context",
    400,
  );
}

function extractErrorDetail(raw) {
  let detail = "";
  try {
    const parsed = JSON.parse(raw);
    const err = parsed && typeof parsed === "object" ? parsed.error : null;
    if (err && typeof err === "object" && !Array.isArray(err)) detail = String(err.message || err.code || "");
    else if (typeof err === "string") detail = err;
    else if (parsed && typeof parsed === "object" && parsed.message) detail = String(parsed.message);
    else detail = raw;
  } catch (_error) {
    detail = "";
  }
  detail = rejectSensitive(String(detail).split(/\s+/).filter(Boolean).join(" ").slice(0, 260));
  return detail;
}

function errorFromHttp(status, raw) {
  const detail = extractErrorDetail(raw || "");
  const contextError = contextErrorFromDetail(detail);
  if (contextError) return contextError;
  let base;
  if (status === 401 || status === 403) base = "API Key 无效或没有访问权限，请检查密钥是否填写正确";
  else if (status === 404) base = "接口地址或模型不存在，请检查 Base URL 与模型名称";
  else if (status === 429) base = "请求过于频繁或账户额度不足，请稍后再试";
  else if (status === 400) base = "模型服务拒绝了请求";
  else if (status >= 500) base = "模型服务暂时不可用，请稍后再试";
  else base = `模型服务返回错误（HTTP ${status}）`;
  const message = `${base}。${detail ? `服务端信息：${detail}` : ""}`.trim();
  return new EngineError(message, "llm_error", 502);
}

function cancelledError() {
  return new EngineError("已停止生成。", "cancelled", 409);
}

function reasonOf(error) {
  const cause = error && error.cause ? error.cause : null;
  if (cause) return String(cause.code || cause.message || cause);
  return String(error && error.message ? error.message : error);
}

function handleChunk(chunk, state) {
  if (!chunk || typeof chunk !== "object" || Array.isArray(chunk)) return;
  if (chunk.error) {
    const err = chunk.error;
    const message = err && typeof err === "object" ? err.message : String(err);
    const cleaned = rejectSensitive(String(message || "").slice(0, 240));
    const contextError = contextErrorFromDetail(cleaned);
    if (contextError) throw contextError;
    throw new EngineError(`模型服务返回错误：${cleaned}`, "llm_error", 502);
  }
  const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
  if (!choices.length) return;
  const choice = choices[0] && typeof choices[0] === "object" ? choices[0] : {};
  const delta = choice.delta && typeof choice.delta === "object" ? choice.delta : {};
  let text = delta.content;
  if (text === undefined || text === null) {
    if (choice.message && typeof choice.message === "object") text = choice.message.content;
  }
  if (text === undefined || text === null) text = choice.text;
  if (Array.isArray(text)) {
    text = text.filter((part) => part && typeof part === "object").map((part) => String(part.text === undefined ? "" : part.text)).join("");
  }
  if (text) {
    state.parts.push(String(text));
    if (state.onDelta) state.onDelta(state.parts.reduce((sum, part) => sum + part.length, 0));
  }
  if (choice.finish_reason) state.finishReason = String(choice.finish_reason);
}

async function consumeSseLines(lines, state, shouldCancel) {
  for (const rawLine of lines) {
    if (shouldCancel && shouldCancel()) throw cancelledError();
    const line = String(rawLine || "").trim();
    if (!line || line.startsWith(":") || line.startsWith("event:")) continue;
    if (line.startsWith("data:")) {
      const data = line.slice(5).trim();
      if (data === "[DONE]") break;
      try {
        handleChunk(JSON.parse(data), state);
      } catch (error) {
        if (error instanceof EngineError) throw error;
        /* ignore malformed SSE chunk */
      }
    } else if (line.startsWith("{")) {
      state.rawLines.push(line);
    }
  }
}

/**
 * Call /chat/completions and return {content, finishReason}. Mirrors
 * app/llm_client.py stream_chat (SSE with plain-JSON fallback, 400 retries,
 * sanitized error messages, cancellation and timeout handling).
 */
export async function streamChat(settings, messages, options = {}) {
  const { maxTokens = null, temperature = null, jsonMode = true, timeout = 600, onDelta = null, shouldCancel = null } = options;
  settings = settings && typeof settings === "object" ? settings : {};
  const endpoint = chatEndpoint(settings.base_url || "");
  const payload = {
    model: settings.model || "",
    messages,
    stream: true,
    temperature: temperature === null || temperature === undefined ? (settings.temperature === undefined ? 0.6 : settings.temperature) : temperature,
    max_tokens: Math.trunc(Number(maxTokens === null || maxTokens === undefined ? (settings.max_tokens === undefined ? 8192 : settings.max_tokens) : maxTokens)),
  };
  if (!Number.isFinite(payload.max_tokens)) payload.max_tokens = 8192;
  if (jsonMode) payload.response_format = { type: "json_object" };

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch (_error) {
      /* already aborted */
    }
  }, Math.max(1, Number(timeout) || 600) * 1000);
  if (timer && typeof timer.unref === "function") timer.unref();

  let response = null;
  let attempt = 0;
  try {
    while (response === null) {
      if (shouldCancel && shouldCancel()) throw cancelledError();
      let res;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers: llmHeaders(settings),
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (error) {
        if (shouldCancel && shouldCancel()) throw cancelledError();
        const reason = reasonOf(error);
        if (timedOut || (error && (error.name === "AbortError" || error.name === "TimeoutError")) || /timed out|timeout/i.test(reason)) {
          throw new EngineError("连接模型服务超时，请检查网络或稍后重试", "llm_timeout", 504);
        }
        throw new EngineError(
          `无法连接到模型服务（${reason}）。请检查 Base URL，或确认本地服务（如 Ollama）已经启动。`,
          "llm_unreachable",
          502,
        );
      }
      if (res.status >= 400) {
        const raw = await res.text().catch(() => "");
        if (res.status === 400 && attempt < 3) {
          const low = raw.toLowerCase();
          let changed = false;
          if (Object.prototype.hasOwnProperty.call(payload, "response_format") && (low.includes("response_format") || (low.includes("json") && low.includes("support")))) {
            delete payload.response_format;
            changed = true;
          } else if (payload.max_tokens > 1024 && (low.includes("max_tokens") || low.includes("max tokens"))) {
            const match = /(?:<=|max(?:imum)?[^0-9]{0,24})(\d{3,6})/.exec(low);
            let newLimit;
            if (match) newLimit = parseInt(match[1], 10);
            else {
              const current = payload.max_tokens;
              newLimit = current > 8192 ? 8192 : current > 4096 ? 4096 : 2048;
            }
            newLimit = Math.max(1024, Math.min(MAX_MAX_OUTPUT_TOKENS, newLimit));
            if (newLimit < payload.max_tokens) {
              payload.max_tokens = newLimit;
              changed = true;
            }
          }
          if (!changed) throw errorFromHttp(res.status, raw);
          attempt += 1;
          continue;
        }
        throw errorFromHttp(res.status, raw);
      }
      response = res;
    }

    const state = { parts: [], finishReason: null, rawLines: [], onDelta };
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    const abortSignalError = () => {
      if (shouldCancel && shouldCancel()) return cancelledError();
      if (timedOut) return new EngineError("模型生成超时，请稍后重试", "llm_timeout", 504);
      return new EngineError("模型响应超时，请稍后重试或减小生成规模", "llm_timeout", 504);
    };
    const readAll = async () => {
      try {
        return await response.text();
      } catch (error) {
        if (timedOut || (error && (error.name === "AbortError" || error.name === "TimeoutError"))) throw abortSignalError();
        if (shouldCancel && shouldCancel()) throw cancelledError();
        throw new EngineError(`与模型服务的连接中断：${reasonOf(error)}`, "llm_unreachable", 502);
      }
    };
    if (contentType.includes("text/event-stream")) {
      const raw = await readAll();
      await consumeSseLines(raw.split(/\r?\n/), state, shouldCancel);
    } else {
      const raw = await readAll();
      const stripped = raw.replace(/^\s+/, "");
      if (stripped.startsWith("{") && stripped.slice(0, 400).includes('"choices"')) {
        let parsed;
        try {
          parsed = JSON.parse(stripped);
        } catch (_error) {
          throw new EngineError("模型返回了无法解析的响应", "llm_bad_response", 502);
        }
        const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
        if (choices.length) {
          handleChunk(parsed, state);
          if (!state.parts.length) {
            const message = (choices[0] && typeof choices[0] === "object" && choices[0].message) || {};
            const add = message.content || "";
            if (add) {
              state.parts.push(String(add));
              if (onDelta) onDelta(String(add).length);
            }
          }
        }
      } else {
        const lines = raw.split(/\r?\n/);
        await consumeSseLines(lines, state, shouldCancel);
        if (!state.parts.length && state.rawLines.length) {
          try {
            handleChunk(JSON.parse(state.rawLines.join("\n")), state);
          } catch (error) {
            if (error instanceof EngineError) throw error;
          }
        }
      }
    }
    let content = state.parts.join("");
    if (!content && state.rawLines.length) {
      try {
        handleChunk(JSON.parse(state.rawLines.join("\n")), state);
        content = state.parts.join("");
      } catch (error) {
        if (error instanceof EngineError) throw error;
      }
    }
    if (!content.trim()) {
      if (state.finishReason === "length") {
        throw new EngineError("模型的输出被截断了，请调大「最大输出 Tokens」后重试", "llm_truncated", 502);
      }
      throw new EngineError("模型返回了空内容。请确认该模型支持对话补全，或换一个模型再试。", "llm_empty", 502);
    }
    return { content, finishReason: state.finishReason };
  } finally {
    clearTimeout(timer);
  }
}

export async function testConnection(settings) {
  const preset = (DATA.providers && DATA.providers[settings.provider]) || {};
  if (!settings.base_url) throw new EngineError("LLM 配置缺少 Base URL，请打开「LLM 配置」补充", "llm_config", 400);
  if (!settings.model) throw new EngineError("LLM 配置缺少模型名称，请打开「LLM 配置」补充", "llm_config", 400);
  if (preset.requires_key && !String(settings.api_key || "").trim()) {
    throw new EngineError("尚未配置 API Key，请点击「LLM 配置」填写后再测试连接", "llm_config", 400);
  }
  const started = Date.now();
  const { content, finishReason } = await streamChat(
    settings,
    [
      { role: "system", content: "You are a connectivity test. Reply with a short greeting." },
      { role: "user", content: "请只回复：连接成功" },
    ],
    { maxTokens: 32, temperature: 0, jsonMode: false, timeout: 45 },
  );
  return {
    ok: true,
    latency_ms: Date.now() - started,
    model: settings.model,
    provider: settings.provider,
    sample: content.trim().slice(0, 80),
    finish_reason: finishReason,
  };
}

// ---------------------------------------------------------------------------
// JSON extraction & normalisation (app/generator.py)
// ---------------------------------------------------------------------------
export function stripDecoration(text) {
  let cleaned = String(text || "").trim().replace(/^\uFEFF+/, "");
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```[a-zA-Z0-9_-]*\s*/, "");
    cleaned = cleaned.replace(/\s*```\s*$/, "");
  }
  return cleaned.trim();
}

function escapeControlCharsInStrings(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        out += ch;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        out += ch;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        if (ch === "\n") out += "\\n";
        else if (ch === "\r") out += "\\r";
        else if (ch === "\t") out += "\\t";
        else out += "\\u" + code.toString(16).padStart(4, "0");
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

function lenientJsonParse(candidate) {
  try {
    return JSON.parse(candidate);
  } catch (_first) {
    try {
      return JSON.parse(escapeControlCharsInStrings(candidate));
    } catch (_second) {
      return undefined;
    }
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function decodeFirstObject(text) {
  const source = String(text || "");
  let depth = 0;
  let inString = false;
  let escaped = false;
  let started = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      depth += 1;
      started = true;
    } else if (ch === "}" || ch === "]") {
      depth -= 1;
      if (started && depth <= 0) {
        const parsed = lenientJsonParse(source.slice(0, i + 1));
        if (parsed !== undefined) return parsed;
        return undefined;
      }
    }
  }
  return undefined;
}

export function parseJsonResponse(content) {
  const cleaned = stripDecoration(content);
  const candidates = [cleaned];
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));
  for (const candidate of candidates) {
    for (const _strict of [false, true]) {
      const parsed = lenientJsonParse(candidate);
      if (isPlainObject(parsed)) return parsed;
    }
    const withoutTrailing = candidate.replace(/,\s*([}\]])/g, "$1");
    const parsed = lenientJsonParse(withoutTrailing);
    if (isPlainObject(parsed)) return parsed;
  }
  if (start >= 0) {
    const parsed = decodeFirstObject(cleaned.slice(start));
    if (isPlainObject(parsed)) return parsed;
  }
  throw new Error("无法从模型输出中解析出 JSON 对象");
}

function badOutput(message) {
  return new EngineError(message, "llm_bad_output", 502);
}

export function normalizeFiles(rawFiles) {
  let items = [];
  if (isPlainObject(rawFiles)) {
    items = Object.entries(rawFiles);
  } else if (Array.isArray(rawFiles)) {
    for (const entry of rawFiles) {
      if (!isPlainObject(entry)) throw badOutput("模型返回的 files 列表格式不正确");
      const path = entry.path || entry.name || entry.file;
      let content = entry.content;
      if (content === undefined || content === null) content = entry.code;
      if (path === undefined || path === null) throw badOutput("模型返回的文件缺少 path 字段");
      items.push([String(path), content]);
    }
  } else if (rawFiles === undefined || rawFiles === null) {
    return {};
  } else {
    throw badOutput("模型返回的 files 字段格式不正确");
  }

  let files = {};
  for (const [rawPath, rawContent] of items) {
    let content = rawContent;
    if (typeof content !== "string") {
      if (Array.isArray(content)) content = content.map((part) => String(part)).join("\n");
      else if (content === undefined || content === null) continue;
      else content = String(content);
    }
    let path;
    try {
      path = safeRelPath(String(rawPath));
    } catch (_error) {
      throw badOutput(`模型返回了不合法的文件路径：${rawPath}`);
    }
    files[path] = content;
  }

  if (Object.keys(files).length && !Object.prototype.hasOwnProperty.call(files, "index.html")) {
    const entries = Object.entries(files);
    const parts = entries.map(([p]) => p.split("/"));
    if (parts.every((part) => part.length > 1)) {
      const first = new Set(parts.map((part) => part[0]));
      if (first.size === 1) {
        const stripped = {};
        entries.forEach(([, content], index) => {
          stripped[parts[index].slice(1).join("/")] = content;
        });
        if (Object.prototype.hasOwnProperty.call(stripped, "index.html")) files = stripped;
      }
    }
  }
  return files;
}

function resultText(data, keys, defaultValue = "") {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return defaultValue;
}

export function normalizeResult(data, existingFiles = null) {
  if (!isPlainObject(data)) throw badOutput("模型输出格式不正确");
  let rawFiles = data.files;
  if (rawFiles === undefined || rawFiles === null) {
    const topLevelFiles = {};
    for (const [key, value] of Object.entries(data)) {
      if (/\.(html?|css|js|mjs|md|svg|json)$/i.test(key)) topLevelFiles[key] = value;
    }
    if (Object.keys(topLevelFiles).length) rawFiles = topLevelFiles;
  }
  const files = normalizeFiles(rawFiles);
  for (const [path, content] of Object.entries(files)) {
    if (!content.trim()) throw badOutput(`模型返回的文件 ${path} 内容为空，请重试`);
  }

  let deleteRaw = data.delete || [];
  if (typeof deleteRaw === "string") deleteRaw = [deleteRaw];
  const del = [];
  if (Array.isArray(deleteRaw)) {
    for (const path of deleteRaw) {
      if (typeof path !== "string" || !path.trim()) continue;
      let clean;
      try {
        clean = safeRelPath(path);
      } catch (_error) {
        continue;
      }
      if (clean === "index.html") continue;
      if (existingFiles === null || existingFiles === undefined || Object.prototype.hasOwnProperty.call(existingFiles, clean)) {
        del.push(clean);
      }
    }
  }

  const isRefine = existingFiles !== null && existingFiles !== undefined;
  if (!isRefine && !Object.prototype.hasOwnProperty.call(files, "index.html")) {
    const rootHtml = Object.keys(files).filter((p) => !p.includes("/") && p.endsWith(".html"));
    if (rootHtml.length === 1) {
      files["index.html"] = files[rootHtml[0]];
      delete files[rootHtml[0]];
    } else {
      throw badOutput("模型没有返回入口文件 index.html，无法作为可预览的项目保存。请重试或换一个模型。");
    }
  }

  const name = resultText(data, ["name", "project_name", "title"]).replace(/\s+/g, " ").trim().slice(0, 28);
  let reply = resultText(data, ["reply", "message", "explanation"], "已完成更新，预览已刷新。");
  const summary = resultText(data, ["summary", "description"], "更新项目").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!reply) reply = "已完成更新，预览已刷新。";
  return {
    name: name || null,
    reply: reply.slice(0, 4000),
    summary: summary || "更新项目",
    files,
    delete: [...new Set(del)],
  };
}

export function fenceLang(path) {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  return { js: "javascript", htm: "html" }[ext] || ext || "text";
}

// ---------------------------------------------------------------------------
// Token budgets (app/generator.py)
// ---------------------------------------------------------------------------
export function maxInputTokensOf(settings) {
  const raw = settings && typeof settings === "object" && settings.max_input_tokens !== undefined ? settings.max_input_tokens : DEFAULT_MAX_INPUT_TOKENS;
  let value;
  if (typeof raw === "number") value = Number.isFinite(raw) ? Math.trunc(raw) : NaN;
  else if (typeof raw === "boolean") value = raw ? 1 : 0;
  else if (typeof raw === "string" && raw.trim() !== "") {
    const num = Number(raw);
    value = Number.isFinite(num) ? Math.trunc(num) : NaN;
  } else value = NaN;
  if (!Number.isFinite(value)) value = DEFAULT_MAX_INPUT_TOKENS;
  return Math.max(MIN_MAX_INPUT_TOKENS, Math.min(MAX_MAX_INPUT_TOKENS, value));
}

export function promptCharLimitOf(settings) {
  return Math.max(8_000, Math.min(160_000, Math.trunc(maxInputTokensOf(settings) * 0.5)));
}

export function inputBudgets(settings) {
  const tokens = maxInputTokensOf(settings);
  return {
    tokens,
    prompt_chars: promptCharLimitOf(settings),
    plan_context: Math.max(12_000, Math.min(48_000, Math.trunc(tokens * 0.30))),
    planner_artifacts: Math.max(8_000, Math.min(24_000, Math.trunc(tokens * 0.15))),
    planner_cloud: Math.max(4_000, Math.min(12_000, Math.trunc(tokens * 0.08))),
    refine_plan: Math.max(8_000, Math.min(32_000, Math.trunc(tokens * 0.20))),
    refine_code_chars: Math.max(24_000, Math.trunc(tokens * 1.5)),
    refine_history_chars: Math.max(700, Math.min(3_000, Math.trunc(tokens * 0.015))),
    qa_context: Math.max(10_000, Math.min(40_000, Math.trunc(tokens * 0.25))),
    qa_code_chars: Math.max(40_000, Math.trunc(tokens * 1.25)),
    ask_context: Math.max(8_000, Math.min(40_000, Math.trunc(tokens * 0.25))),
    ask_files: Math.max(10_000, Math.min(64_000, Math.trunc(tokens * 0.40))),
    ask_file_snippet: Math.max(3_000, Math.min(16_000, Math.trunc(tokens * 0.08))),
  };
}

// ---------------------------------------------------------------------------
// Artifact helpers (app/team.py _str / _list / _first + normalize_plan)
// ---------------------------------------------------------------------------
export function teamStr(value, defaultValue = "", limit = 600) {
  let v = value;
  if (Array.isArray(v)) v = v.filter((item) => item !== null && item !== undefined).map((item) => String(item)).join("；");
  else if (isPlainObject(v)) v = Object.entries(v).map(([k, item]) => `${k}：${item}`).join("；");
  const text = String(v === null || v === undefined ? defaultValue : v).replace(/\s+/g, " ").trim();
  return (text || String(defaultValue === null || defaultValue === undefined ? "" : defaultValue)).slice(0, limit);
}

export function teamList(value, limit = 10, itemLimit = 240) {
  if (value === null || value === undefined) return [];
  if (typeof value === "string") {
    const strip = (part) => part.replace(/^[ \-•\t]+|[ \-•\t]+$/g, "");
    const parts = value.split(/[\n；;]+/).map(strip).filter(Boolean);
    const out = parts.map((part) => part.slice(0, itemLimit)).slice(0, limit);
    return out.length ? out : [value.trim().slice(0, itemLimit)];
  }
  if (isPlainObject(value)) {
    return Object.entries(value).slice(0, limit).map(([k, item]) => `${k}：${teamStr(item, "", itemLimit)}`);
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (isPlainObject(item)) {
        const text = item.title || item.name || item.decision || item.text ||
          Object.entries(item).map(([k, v]) => `${k}：${v}`).join("；");
        out.push(teamStr(text, "", itemLimit));
      } else if (item !== null && item !== undefined && String(item).trim()) {
        out.push(teamStr(item, "", itemLimit));
      }
    }
    return out.slice(0, limit);
  }
  return [teamStr(value, "", itemLimit)];
}

export function teamFirst(raw, keys, defaultValue = "") {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      const value = raw[key];
      if (value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0)) return value;
    }
  }
  return defaultValue;
}

export function normalizePlan(rawInput, { prompt = "", fallback = null } = {}) {
  const raw = isPlainObject(rawInput) ? rawInput : {};
  const fb = isPlainObject(fallback) ? fallback : {};
  const tbRaw = isPlainObject(raw.task_brief) ? raw.task_brief : raw;
  const tbFb = isPlainObject(fb.task_brief) ? fb.task_brief : {};
  const brief = {
    title: teamStr(teamFirst(tbRaw, ["title", "name", "project_name"], tbFb.title ?? ""), "新项目", 80),
    brand: teamStr(teamFirst(tbRaw, ["brand"], tbFb.brand ?? ""), "", 40),
    summary: teamStr(teamFirst(tbRaw, ["summary", "brief", "description"], tbFb.summary ?? ""), teamStr(prompt, "", 240), 400),
    app_type: teamStr(teamFirst(tbRaw, ["app_type", "type"], tbFb.app_type ?? "Web 应用"), "Web 应用", 40),
    audience: teamStr(teamFirst(tbRaw, ["audience", "target_users", "users"], tbFb.audience ?? ""), "目标用户", 260),
    goals: teamList(teamFirst(tbRaw, ["goals", "objectives"], tbFb.goals ?? []), 6),
    constraints: teamList(teamFirst(tbRaw, ["constraints"], tbFb.constraints ?? []), 8),
    quality_rules: teamList(teamFirst(tbRaw, ["quality_rules", "quality_gates"], tbFb.quality_rules ?? []), 8),
    required_specialists: teamList(teamFirst(tbRaw, ["required_specialists", "specialists"], tbFb.required_specialists ?? []), 8),
    needs_backend: Boolean(teamFirst(tbRaw, ["needs_backend", "needs_cloud"], tbFb.needs_backend ?? false)),
    needs_auth: Boolean(teamFirst(tbRaw, ["needs_auth", "needs_login"], tbFb.needs_auth ?? false)),
    needs_data: Boolean(teamFirst(tbRaw, ["needs_data", "needs_database"], tbFb.needs_data ?? false)),
    original_prompt: prompt,
    workflow_mode: tbFb.workflow_mode ?? "build",
  };
  if (!brief.goals.length) brief.goals = [DATA.defaultProfile.goals[0]];
  if (!brief.constraints.length) brief.constraints = ["响应式布局", "完整的真实交互"];
  if (!brief.quality_rules.length) brief.quality_rules = ["核心流程可走通", "无未完成占位符"];
  if (!brief.required_specialists.length) brief.required_specialists = ["Mike", "Iris", "Emma", "Bob", "Alex", "David", "Sarah", "Adrian"];
  if (!brief.brand) brief.brand = brief.title.split("·")[0].trim().slice(0, 20) || "Atoms App";

  const rRaw = isPlainObject(raw.research) ? raw.research : {};
  const rFb = isPlainObject(fb.research) ? fb.research : {};
  const research = {
    summary: teamStr(teamFirst(rRaw, ["summary", "overview"], rFb.summary ?? ""), "基于提示词与模型知识的研究摘要", 300),
    market: teamStr(teamFirst(rRaw, ["market", "market_context", "trend"], rFb.market ?? ""), "", 360),
    audience: teamStr(teamFirst(rRaw, ["audience", "target_audience"], rFb.audience ?? brief.audience), brief.audience, 300),
    competitors: teamList(teamFirst(rRaw, ["competitors", "alternatives"], rFb.competitors ?? []), 6, 180),
    opportunity: teamStr(teamFirst(rRaw, ["opportunity", "positioning"], rFb.opportunity ?? ""), "", 320),
    keywords: teamList(teamFirst(rRaw, ["keywords", "search_terms"], rFb.keywords ?? []), 10, 30),
    assumptions: teamList(teamFirst(rRaw, ["assumptions", "caveats"], rFb.assumptions ?? []), 5, 200),
  };
  if (!research.assumptions.length) research.assumptions = ["研究基于模型知识与用户提示词，未进行实时联网检索，请在发布前用真实用户访谈校验。"];

  const pRaw = isPlainObject(raw.prd) ? raw.prd : {};
  const pFb = isPlainObject(fb.prd) ? fb.prd : {};
  const storiesRaw = teamFirst(pRaw, ["stories", "user_stories"], pFb.stories ?? []);
  let stories = [];
  if (Array.isArray(storiesRaw)) {
    storiesRaw.slice(0, 6).forEach((rawItem, index) => {
      let item = rawItem;
      if (typeof item === "string") item = { title: item, acceptance: [] };
      if (!isPlainObject(item)) return;
      let criteria = teamFirst(item, ["acceptance", "acceptance_criteria", "criteria"], []);
      if (typeof criteria === "string") criteria = teamList(criteria, 4);
      criteria = Array.isArray(criteria)
        ? criteria.map((c) => String(c === null || c === undefined ? "" : c).trim().slice(0, 200)).filter(Boolean).slice(0, 5)
        : teamList(criteria, 5, 200);
      if (!criteria.length) criteria = ["对应功能可用并能通过页面交互完成"];
      stories.push({
        id: teamStr(item.id || `US-${index + 1}`, `US-${index + 1}`, 12),
        title: teamStr(teamFirst(item, ["title", "name"], ""), `用户故事 ${index + 1}`, 90),
        as_a: teamStr(teamFirst(item, ["as_a", "asA", "role", "user"], "目标用户"), "目标用户", 120),
        want: teamStr(teamFirst(item, ["want", "i_want", "action", "feature"], ""), "", 200),
        so_that: teamStr(teamFirst(item, ["so_that", "soThat", "benefit", "value"], ""), "", 200),
        acceptance: criteria,
      });
    });
  }
  if (!stories.length) stories = (pFb.stories && pFb.stories.length ? pFb.stories : storiesFor({ audience: brief.audience, features: brief.goals }, false));
  const prd = {
    problem: teamStr(teamFirst(pRaw, ["problem", "problem_statement", "summary"], pFb.problem ?? ""), brief.summary, 500),
    goals: teamList(teamFirst(pRaw, ["goals", "objectives"], pFb.goals ?? brief.goals), 6),
    users: teamList(teamFirst(pRaw, ["users", "personas"], pFb.users ?? [brief.audience]), 5),
    in_scope: teamList(teamFirst(pRaw, ["in_scope", "scope", "features"], pFb.in_scope ?? []), 10),
    out_of_scope: teamList(teamFirst(pRaw, ["out_of_scope", "non_goals", "not_in_scope"], pFb.out_of_scope ?? []), 8),
    stories,
    metrics: teamList(teamFirst(pRaw, ["metrics", "success_metrics"], pFb.metrics ?? []), 6),
    risks: teamList(teamFirst(pRaw, ["risks"], pFb.risks ?? []), 6),
  };
  if (!prd.goals.length) prd.goals = brief.goals;
  if (!prd.users.length) prd.users = [brief.audience];
  if (!prd.in_scope.length) prd.in_scope = teamList(prompt, 6);
  if (!prd.out_of_scope.length) prd.out_of_scope = ["不在本轮范围内的第三方服务与真实支付"];
  if (!prd.metrics.length) prd.metrics = ["核心任务完成率", "核心操作转化率"];
  if (!prd.risks.length) prd.risks = ["需求范围蔓延", "移动端布局问题"];

  const aRaw = isPlainObject(raw.architecture) ? raw.architecture : {};
  const aFb = isPlainObject(fb.architecture) ? fb.architecture : {};
  const decisionsRaw = teamFirst(aRaw, ["decisions", "decision_log", "tradeoffs"], aFb.decisions ?? []);
  const decisions = [];
  if (Array.isArray(decisionsRaw)) {
    for (const item of decisionsRaw.slice(0, 8)) {
      if (typeof item === "string") decisions.push({ decision: item.slice(0, 160), reason: "", tradeoff: "" });
      else if (isPlainObject(item)) {
        decisions.push({
          decision: teamStr(teamFirst(item, ["decision", "title", "choice"], ""), "", 180),
          reason: teamStr(teamFirst(item, ["reason", "rationale", "why"], ""), "", 260),
          tradeoff: teamStr(teamFirst(item, ["tradeoff", "alternative", "risk", "cost"], ""), "", 260),
        });
      }
    }
  }
  const dataModelsRaw = teamFirst(aRaw, ["data_models", "models", "schema"], aFb.data_models ?? []);
  const dataModels = [];
  if (Array.isArray(dataModelsRaw)) {
    for (const item of dataModelsRaw.slice(0, 8)) {
      if (typeof item === "string") dataModels.push({ name: item.slice(0, 60), fields: "", storage: "", owner_field: null });
      else if (isPlainObject(item)) {
        let fields = item.fields === undefined ? "" : item.fields;
        if (Array.isArray(fields)) {
          fields = fields
            .filter((f) => typeof f === "string" || isPlainObject(f))
            .map((f) => (typeof f === "string" ? f : `${f.name || ""}:${f.type || ""}`));
        }
        dataModels.push({
          name: teamStr(teamFirst(item, ["name", "entity", "table"], "entity"), "entity", 60),
          label: teamStr(teamFirst(item, ["label", "description"], ""), "", 80),
          fields: typeof fields === "string" ? fields : fields.map((f) => String(f)).join("；").slice(0, 400),
          storage: teamStr(teamFirst(item, ["storage", "store"], ""), "", 100),
          owner_field: item.owner_field === undefined ? null : item.owner_field,
        });
      }
    }
  }
  const architecture = {
    summary: teamStr(teamFirst(aRaw, ["summary", "overview"], aFb.summary ?? ""), "零构建原生前端架构", 420),
    stack: teamList(teamFirst(aRaw, ["stack", "tech_stack", "technologies"], aFb.stack ?? []), 10, 90),
    pages: teamList(teamFirst(aRaw, ["pages", "routes", "screens"], aFb.pages ?? []), 12, 160),
    modules: teamList(teamFirst(aRaw, ["modules", "components", "file_structure"], aFb.modules ?? []), 12, 160),
    data_models: dataModels.length ? dataModels : (Array.isArray(aFb.data_models) ? JSON.parse(JSON.stringify(aFb.data_models)) : []),
    api_endpoints: teamList(teamFirst(aRaw, ["api_endpoints", "apis", "endpoints"], aFb.api_endpoints ?? []), 16, 180),
    decisions: decisions.length ? decisions : (Array.isArray(aFb.decisions) ? JSON.parse(JSON.stringify(aFb.decisions)) : []),
    non_functional: teamList(teamFirst(aRaw, ["non_functional", "non_functional_requirements", "quality"], aFb.non_functional ?? []), 8, 160),
  };
  if (!architecture.stack.length) architecture.stack = ["HTML5", "CSS3", "原生 JavaScript"];
  if (!architecture.non_functional.length) architecture.non_functional = ["响应式布局", "安全渲染用户输入", "发布前进行静态验证"];
  if (!architecture.pages.length) architecture.pages = Array.isArray(aFb.pages) && aFb.pages.length ? aFb.pages : ["index.html — 单页应用"];
  if (!architecture.modules.length) architecture.modules = Array.isArray(aFb.modules) && aFb.modules.length ? aFb.modules : ["index.html / styles.css / app.js"];

  const seoRaw = isPlainObject(raw.seo) ? raw.seo : {};
  const sFb = isPlainObject(fb.seo) ? fb.seo : {};
  const seo = {
    title: teamStr(teamFirst(seoRaw, ["title", "page_title"], sFb.title ?? ""), `${brief.brand} — ${brief.title}`, 80),
    description: teamStr(teamFirst(seoRaw, ["description", "meta_description"], sFb.description ?? ""), prd.problem, 160),
    keywords: teamList(teamFirst(seoRaw, ["keywords"], research.keywords && research.keywords.length ? research.keywords : (sFb.keywords ?? [])), 8, 30),
  };
  if (!seo.keywords.length) seo.keywords = [brief.brand, brief.title];
  return { task_brief: brief, research, prd, architecture, seo };
}

// ---------------------------------------------------------------------------
// Low-level LLM calls
// ---------------------------------------------------------------------------
function emitEvent(emit, event, data) {
  if (!emit) return;
  try {
    emit(event, data);
  } catch (_error) {
    /* never let a closed stream break the run */
  }
}

function statusEvent(emit, phase, message, agent = "", chars = 0) {
  const data = { phase, message };
  if (agent) data.agent = agent;
  if (chars) data.chars = chars;
  emitEvent(emit, "status", data);
}

function badJsonError() {
  return new EngineError(
    "模型返回的内容无法解析为合法 JSON，请重试，或换用指令遵循能力更强的模型（如 deepseek-chat / gpt-4o-mini）。",
    "llm_bad_json",
    502,
  );
}

export async function repairJson(settings, raw, { onStatus = null, shouldCancel = null } = {}) {
  if (onStatus) onStatus("repair", "模型输出格式需要修复，正在重试解析…");
  const messages = [
    { role: "system", content: SYSTEM_REPAIR },
    { role: "user", content: String(raw || "").slice(0, 160_000) },
  ];
  let repaired;
  let finish;
  try {
    ({ content: repaired, finishReason: finish } = await streamChat(settings, messages, { jsonMode: true, shouldCancel }));
  } catch (error) {
    if (error instanceof EngineError && error.code === "cancelled") throw error;
    throw new EngineError(`模型输出不是合法 JSON，自动修复失败：${error.message}`, "llm_bad_json", 502);
  }
  if (finish === "length") {
    throw new EngineError("模型输出被截断，无法解析为完整代码。请调大「最大输出 Tokens」后重试。", "llm_truncated", 502);
  }
  try {
    return parseJsonResponse(repaired);
  } catch (_error) {
    throw badJsonError();
  }
}

export async function runLlmGeneration(settings, prompt, { existingFiles = null, history = null, onStatus = null, shouldCancel = null } = {}) {
  settings = settings && typeof settings === "object" ? settings : {};
  if (!String(settings.base_url || "").trim()) throw new EngineError("LLM 配置不完整：请先填写 Base URL", "llm_config", 400);
  if (!String(settings.model || "").trim()) throw new EngineError("LLM 配置不完整：请先填写模型名称", "llm_config", 400);
  const budgets = inputBudgets(settings);
  const isRefine = existingFiles !== null && existingFiles !== undefined;
  let messages;
  if (isRefine) {
    const codeFiles = Object.fromEntries(Object.entries(existingFiles).filter(([k]) => k.toLowerCase() !== "readme.md"));
    const total = Object.values(codeFiles).reduce((sum, v) => sum + String(v).length, 0);
    if (total > budgets.refine_code_chars) {
      throw new EngineError(
        `当前项目代码过长（${total.toLocaleString("en-US")} 字符），超出当前「最大输入 Tokens」配置（${budgets.tokens.toLocaleString("en-US")}）的上下文容量。` +
          "可以在「LLM 配置」中调大最大输入 Tokens，或换用支持更长上下文的模型，也可以精简代码。",
        "llm_context",
        400,
      );
    }
    const fileBlocks = Object.entries(codeFiles).map(([path, content]) => `=== ${path} ===\n\`\`\`${fenceLang(path)}\n${content}\n\`\`\``).join("\n\n");
    messages = [{ role: "system", content: SYSTEM_REFINE }];
    for (const item of (history || []).slice(-6)) {
      const role = item && item.role;
      const content = String((item && item.content) || "").trim();
      if ((role === "user" || role === "assistant") && content) messages.push({ role, content: content.slice(0, budgets.refine_history_chars) });
    }
    messages.push({
      role: "user",
      content:
        `用户最新指令：\n${prompt}\n\n` +
        `当前项目文件如下（共 ${Object.keys(codeFiles).length} 个代码文件，${total} 字符）：\n\n${fileBlocks}\n\n` +
        "请根据用户最新指令修改项目，只返回新增或修改过的文件（完整内容）以及需要删除的文件列表，输出合法 JSON。",
    });
    if (onStatus) onStatus("thinking", "正在分析现有代码与你的修改需求…");
  } else {
    messages = [
      { role: "system", content: SYSTEM_INITIAL },
      { role: "user", content: prompt },
    ];
    if (onStatus) onStatus("thinking", "正在连接模型，理解需求并规划页面结构…");
  }

  const state = { chars: 0, lastEmit: 0 };
  const onDelta = (chars) => {
    state.chars = chars;
    const now = Date.now();
    if (onStatus && now - state.lastEmit >= 350) {
      state.lastEmit = now;
      onStatus("coding", `正在编写代码 · 已接收 ${chars.toLocaleString("en-US")} 字符`, { chars });
    }
  };
  const { content, finishReason } = await streamChat(settings, messages, { onDelta, jsonMode: true, shouldCancel });
  if (onStatus) onStatus("coding", `代码已接收（${state.chars.toLocaleString("en-US")} 字符），正在校验…`, { chars: state.chars });
  if (finishReason === "length") {
    throw new EngineError("模型的输出达到长度上限被截断了，代码不完整。请在「LLM 配置」中调大「最大输出 Tokens」后重试。", "llm_truncated", 502);
  }
  if (finishReason === "content_filter") {
    throw new EngineError("模型因内容策略中止了本次生成，请调整描述后重试。", "llm_filtered", 502);
  }
  let data;
  try {
    data = parseJsonResponse(content);
  } catch (_error) {
    data = await repairJson(settings, content, { onStatus, shouldCancel });
  }
  if (onStatus) onStatus("saving", "正在整理文件并写入项目…");
  const result = normalizeResult(data, existingFiles);
  result.mode = "llm";
  return result;
}

export async function callLlmJson(settings, messages, { onDelta = null, shouldCancel = null, maxTokens = null, temperature = null } = {}) {
  let content;
  let finish;
  try {
    ({ content, finishReason: finish } = await streamChat(settings, messages, {
      maxTokens, temperature, jsonMode: true, onDelta, shouldCancel,
    }));
  } catch (error) {
    if (error instanceof EngineError && error.code === "cancelled") throw error;
    throw error;
  }
  if (finish === "length") {
    throw new EngineError("模型输出达到长度上限被截断，无法生成完整结果。请调大「最大输出 Tokens」后重试。", "llm_truncated", 502);
  }
  if (finish === "content_filter") {
    throw new EngineError("模型因内容策略中止了本次输出，请调整描述后重试。", "llm_filtered", 502);
  }
  try {
    return parseJsonResponse(content);
  } catch (_error) {
    let repaired;
    let finish2;
    try {
      ({ content: repaired, finishReason: finish2 } = await streamChat(settings, [
        { role: "system", content: SYSTEM_REPAIR },
        { role: "user", content: content.slice(0, 150_000) },
      ], { maxTokens, temperature: 0.1, jsonMode: true, shouldCancel }));
    } catch (error) {
      if (error instanceof EngineError && error.code === "cancelled") throw error;
      throw new EngineError(`模型输出不是合法 JSON，自动修复失败：${error.message}`, "llm_bad_json", 502);
    }
    if (finish2 === "length") {
      throw new EngineError("模型输出被截断，无法解析为完整结果。请调大「最大输出 Tokens」后重试。", "llm_truncated", 502);
    }
    try {
      return parseJsonResponse(repaired);
    } catch (_error2) {
      throw badJsonError();
    }
  }
}

export function planContextJson(artifacts, cloudSchema, { maxChars = 16_000 } = {}) {
  const arts = artifacts || {};
  const payload = {
    task_brief: arts.task_brief ?? null,
    research: arts.research ?? null,
    prd: arts.prd ?? null,
    architecture: arts.architecture ?? null,
    seo: arts.seo ?? null,
    cloud: cloudSchema ?? null,
  };
  let text = JSON.stringify(payload);
  if (text.length > maxChars) text = text.slice(0, maxChars) + "…(上下文已截断)";
  return text;
}

function isCancelledError(error) {
  return error instanceof EngineError && error.code === "cancelled";
}

export async function callPlanLlm(settings, prompt, { existingFiles = null, existingArtifacts = null, existingCloud = null, mode = "build", shouldCancel = null, emit = null } = {}) {
  const filesPrev = existingFiles || {};
  const artifactsPrev = existingArtifacts || {};
  const budgets = inputBudgets(settings);
  const hasCode = Object.keys(filesPrev).length > 0;
  const demoFb = !hasCode ? buildDemoPlan(prompt, pickDemoSpec(prompt), null, mode) : null;
  const fallbackPlan = (reason) => {
    if (demoFb !== null) {
      return { plan: JSON.parse(JSON.stringify(demoFb)), schema: null, warn: `${reason}，已回退到本地团队计划。` };
    }
    const fb = buildDemoPlan(prompt, pickDemoSpec(prompt), existingCloud, mode);
    return {
      plan: fb,
      schema: existingCloud ? JSON.parse(JSON.stringify(existingCloud)) : null,
      warn: `${reason}，已回退到本地变更计划。`,
    };
  };
  let userContent =
    `用户最新需求：\n${prompt}\n\n` +
    `任务类型：${hasCode ? "增量修改已有项目" : "从零构建新项目"}；输出模式：${mode === "plan" ? "仅规划，等待用户批准" : "规划并准备构建"}。\n`;
  if (hasCode) {
    userContent += `\n当前项目文件：${Object.keys(filesPrev).sort().join(", ").slice(0, 2400)}\n`;
    if (Object.keys(artifactsPrev).length) {
      const prev = {
        task_brief: artifactsPrev.task_brief ?? null,
        prd: artifactsPrev.prd ?? null,
        architecture: artifactsPrev.architecture ?? null,
      };
      userContent += "\n已有团队工件（增量修改时保留并兼容，不要重写无关部分）：\n" + JSON.stringify(prev).slice(0, budgets.planner_artifacts) + "\n";
    }
    if (existingCloud) {
      userContent += "\n当前项目已启用 Atoms Cloud 后端（增量修改必须保留兼容）：\n" + JSON.stringify(existingCloud).slice(0, budgets.planner_cloud) + "\n";
    }
  }
  userContent += "\n请输出完整的团队计划 JSON。";
  const messages = [
    { role: "system", content: SYSTEM_PLANNER },
    { role: "user", content: userContent },
  ];
  const progress = { chars: 0, last: 0 };
  const onDelta = (chars) => {
    progress.chars = chars;
    const now = Date.now();
    if (now - progress.last >= 350) {
      progress.last = now;
      statusEvent(emit, "planning", `AI 团队正在研究、规划与设计架构… 已接收 ${chars.toLocaleString("en-US")} 字符`, "Mike", chars);
    }
  };
  const rawMax = Number(settings.max_tokens) || 8192;
  const maxTokens = Math.max(1024, Math.min(Math.trunc(rawMax), 4096));
  const rawTemp = Number(settings.temperature === undefined ? 0.6 : settings.temperature) || 0.6;
  const temperature = Math.max(0, Math.min(0.7, rawTemp));
  let raw;
  try {
    raw = await callLlmJson(settings, messages, { onDelta, shouldCancel, maxTokens, temperature });
  } catch (error) {
    if (isCancelledError(error)) throw error;
    if (error instanceof EngineError && (error.code === "llm_bad_json" || error.code === "llm_truncated")) {
      return fallbackPlan(`规划输出异常（${error.message}）`);
    }
    throw error;
  }
  if (isPlainObject(raw.plan)) raw = raw.plan;
  if (!["task_brief", "taskBrief", "prd", "research", "architecture"].some((key) => Object.prototype.hasOwnProperty.call(raw, key))) {
    return fallbackPlan("规划结果缺少必要字段");
  }
  const artifactsPlan = normalizePlan(raw, { prompt, fallback: demoFb });
  const brief = artifactsPlan.task_brief;
  const appName = brief.brand || brief.title || "App";
  let rawCloud = isPlainObject(raw.cloud) ? raw.cloud : null;
  if (rawCloud === null && isPlainObject(raw.architecture) && isPlainObject(raw.architecture.cloud)) rawCloud = raw.architecture.cloud;
  if (rawCloud === null && raw.cloud === true) rawCloud = true;
  let schema = rawCloud ? normalizeCloudSchema(rawCloud, appName) : null;
  if (schema === null && (brief.needs_backend || brief.needs_auth || brief.needs_data)) schema = genericSchema(appName);
  if (schema === null && existingCloud) schema = JSON.parse(JSON.stringify(existingCloud));
  if (schema) {
    schema.app_name = appName;
    brief.needs_backend = true;
    brief.needs_auth = Boolean(schema.auth);
    brief.needs_data = true;
    const arch = artifactsPlan.architecture;
    if (!Array.isArray(arch.data_models) || !arch.data_models.length) {
      arch.data_models = (schema.collections || []).map((c) => ({
        name: c.name,
        label: c.label || c.name,
        fields: (c.fields || []).map((f) => f.name).join("、"),
        storage: "Atoms Cloud（SQLite）",
        owner_field: c.owner_field || null,
      }));
    }
    const endpoints = arch.api_endpoints || [];
    if (!endpoints.length || (endpoints.length === 1 && String(endpoints[0]).startsWith("无后端"))) {
      arch.api_endpoints = [
        "POST /runtime/:project/api/auth/register",
        "POST /runtime/:project/api/auth/login",
        "GET /runtime/:project/api/auth/me",
        ...(schema.collections || []).map((c) => `/runtime/:project/api/collections/${c.name}`),
      ];
    }
  }
  return { plan: artifactsPlan, schema, warn: null };
}

export async function engineerJsonCall(settings, messages, { shouldCancel = null, emit = null, label = "Alex 正在编写代码" } = {}) {
  const progress = { chars: 0, last: 0 };
  const onDelta = (chars) => {
    progress.chars = chars;
    const now = Date.now();
    if (now - progress.last >= 350) {
      progress.last = now;
      statusEvent(emit, "coding", `${label} · 已接收 ${chars.toLocaleString("en-US")} 字符`, "Alex", chars);
    }
  };
  const rawMax = Number(settings.max_tokens) || 8192;
  const rawTemp = Number(settings.temperature === undefined ? 0.6 : settings.temperature) || 0.0;
  const data = await callLlmJson(settings, messages, {
    onDelta, shouldCancel, maxTokens: Math.trunc(rawMax), temperature: rawTemp,
  });
  statusEvent(emit, "coding", `${label} · 已接收 ${progress.chars.toLocaleString("en-US")} 字符，正在校验输出…`, "Alex", progress.chars);
  return data;
}

export async function callEngineerInitial(settings, prompt, artifacts, cloudSchema, { shouldCancel = null, emit = null } = {}) {
  const budgets = inputBudgets(settings);
  const userContent =
    `【团队已批准的计划】\n${planContextJson(artifacts, cloudSchema, { maxChars: budgets.plan_context })}\n\n` +
    `【用户原始需求】\n${prompt}\n\n` +
    "请作为 Alex 直接实现完整项目并输出合法 JSON（包含 index.html、styles.css、app.js、README.md；" +
    "若计划启用 cloud，必须真实接入 window.Atoms，不得只用内存或 localStorage 假装持久化）。";
  const messages = [
    { role: "system", content: SYSTEM_INITIAL },
    { role: "user", content: userContent },
  ];
  const data = await engineerJsonCall(settings, messages, { shouldCancel, emit, label: "Alex 正在编写完整代码" });
  return normalizeResult(data, null);
}

export async function callEngineerRefine(settings, prompt, artifacts, cloudSchema, existingFiles, history, { shouldCancel = null, emit = null } = {}) {
  const budgets = inputBudgets(settings);
  const codeFiles = Object.fromEntries(
    Object.entries(existingFiles || {}).filter(([p]) => !["readme.md", "robots.txt", "sitemap.xml"].includes(p.toLowerCase())),
  );
  const total = Object.values(codeFiles).reduce((sum, v) => sum + String(v).length, 0);
  if (total > budgets.refine_code_chars) {
    throw new EngineError(
      `当前项目代码过长（${total.toLocaleString("en-US")} 字符），超出当前「最大输入 Tokens」配置（${budgets.tokens.toLocaleString("en-US")}）的上下文容量。` +
        "可以在「LLM 配置」中调大最大输入 Tokens，或换用支持更长上下文的模型，也可以精简代码。",
      "llm_context",
      400,
    );
  }
  const fileBlocks = Object.entries(codeFiles).map(([path, content]) => `=== ${path} ===\n\`\`\`${fenceLang(path)}\n${content}\n\`\`\``).join("\n\n");
  const messages = [{ role: "system", content: SYSTEM_REFINE }];
  for (const item of (history || []).slice(-4)) {
    const role = item && item.role;
    const content = String((item && item.content) || "").trim();
    if ((role === "user" || role === "assistant") && content && !(item && item.error)) {
      messages.push({ role, content: content.slice(0, budgets.refine_history_chars) });
    }
  }
  messages.push({
    role: "user",
    content:
      `用户最新指令 / 修复指令：\n${prompt}\n\n` +
      `【团队计划 / 本次变更范围】\n${planContextJson(artifacts, cloudSchema, { maxChars: budgets.refine_plan })}\n\n` +
      `当前项目文件如下（共 ${Object.keys(codeFiles).length} 个代码文件，${total} 字符）：\n\n${fileBlocks}\n\n` +
      "请根据团队计划与最新指令修改项目，只返回新增或修改过的文件（完整内容）以及需要删除的文件列表，输出合法 JSON。",
  });
  const data = await engineerJsonCall(settings, messages, { shouldCancel, emit, label: "Alex 正在修改代码" });
  return normalizeResult(data, existingFiles);
}

export async function callQaLlm(settings, { prompt, artifacts, files, cloudSchema, verification, shouldCancel = null, emit = null, roundNo = 1 }) {
  const budgets = inputBudgets(settings);
  const codeFiles = Object.fromEntries(
    Object.entries(files || {}).filter(([p]) => !["readme.md", "robots.txt", "sitemap.xml"].includes(p.toLowerCase())),
  );
  const blocks = [];
  let budget = budgets.qa_code_chars;
  const perFileCap = Math.max(30_000, Math.min(60_000, Math.floor(budgets.qa_code_chars / 2)));
  for (const [path, content] of Object.entries(codeFiles)) {
    let snippet = String(content).slice(0, perFileCap);
    if (budget - snippet.length < 0) snippet = snippet.slice(0, Math.max(0, budget));
    blocks.push(`=== ${path} ===\n${snippet}`);
    budget -= snippet.length;
    if (budget <= 0) break;
  }
  const context = {
    user_request: prompt,
    task_brief: (artifacts || {}).task_brief ?? null,
    prd: (artifacts || {}).prd ?? null,
    architecture: (artifacts || {}).architecture ?? null,
    cloud: cloudSchema ?? null,
    deterministic_verification: {
      passed: verification.passed,
      score: verification.score,
      checks: (verification.checks || []).map((c) => ({ label: c.label, status: c.status, detail: c.detail })),
    },
  };
  const userContent =
    "请审查以下待交付项目，对照 PRD 验收标准给出 verdict 与问题列表。\n\n" +
    "【计划、云配置与确定性检查】\n" + JSON.stringify(context).slice(0, budgets.qa_context) + "\n\n" +
    "【当前项目代码】\n" + blocks.join("\n\n").slice(0, budgets.qa_context + budgets.qa_code_chars);
  const messages = [
    { role: "system", content: SYSTEM_QA },
    { role: "user", content: userContent },
  ];
  const progress = { chars: 0, last: 0 };
  const onDelta = (chars) => {
    progress.chars = chars;
    const now = Date.now();
    if (now - progress.last >= 350) {
      progress.last = now;
      statusEvent(emit, "qa", `David 正在对照 PRD 审查代码… 已接收 ${chars.toLocaleString("en-US")} 字符`, "David", chars);
    }
  };
  const rawMax = Number(settings.max_tokens) || 8192;
  let raw;
  try {
    raw = await callLlmJson(settings, messages, {
      onDelta, shouldCancel, maxTokens: Math.max(1024, Math.min(Math.trunc(rawMax), 2048)), temperature: 0.1,
    });
  } catch (error) {
    if (isCancelledError(error)) throw error;
    return [null, `第 ${roundNo} 轮 AI 审查已跳过：${error.message}`];
  }
  if (!isPlainObject(raw)) return [null, `第 ${roundNo} 轮 AI 审查返回格式异常，已跳过`];
  const issues = [];
  const rawIssues = Array.isArray(raw.issues) ? raw.issues : [];
  for (const item of rawIssues.slice(0, 10)) {
    if (!isPlainObject(item)) continue;
    let severity = String(item.severity || "medium").toLowerCase();
    if (!["high", "medium", "low"].includes(severity)) severity = "medium";
    const title = teamStr(item.title || item.issue || "", "", 110);
    const detail = teamStr(item.detail || item.description || "", "", 420);
    if (!title && !detail) continue;
    issues.push({
      id: `qa_${roundNo}_${issues.length + 1}`,
      severity,
      title: title || "验收问题",
      detail,
      file: teamStr(item.file, "", 80),
      fix: teamStr(item.fix || item.suggestion, "", 320),
      acceptance: teamStr(item.acceptance || item.criterion, "", 20),
      source: "ai_qa",
    });
  }
  const rawVerdict = String(raw.verdict || "").toLowerCase();
  const hasBlocking = issues.some((i) => i.severity === "high" || i.severity === "medium");
  const verdict = (rawVerdict === "needs_fix" && hasBlocking) || hasBlocking ? "needs_fix" : "pass";
  let score;
  try {
    const rawScore = raw.score === undefined ? (verdict === "pass" ? 85 : 65) : raw.score;
    score = Math.trunc(Number(rawScore));
    if (!Number.isFinite(score)) throw new Error("invalid");
  } catch (_error) {
    score = verdict === "pass" ? 85 : 65;
  }
  score = Math.max(0, Math.min(100, score));
  return [{
    verdict,
    score,
    summary: teamStr(raw.summary, "AI 审查完成", 240),
    issues,
    round: roundNo,
  }, null];
}

export function combineQa(verification, qaLlm, rounds = 0) {
  const issues = [...((verification && verification.issues) || [])];
  if (qaLlm) issues.push(...(qaLlm.issues || []));
  const aiBlocking = Boolean(qaLlm && (qaLlm.issues || []).some((i) => i.severity === "high" || i.severity === "medium"));
  const passed = Boolean(verification && verification.passed) && !aiBlocking;
  let score = Math.trunc(Number((verification && verification.score) || 0)) || 0;
  if (qaLlm) score = Math.round(score * 0.5 + (Math.trunc(Number(qaLlm.score)) || 0) * 0.5);
  let summary = (verification && verification.summary) || "";
  if (qaLlm) summary = `${summary}；AI 审查：${qaLlm.summary || ""}`;
  return {
    passed,
    score,
    verdict: passed ? "pass" : "needs_fix",
    checks: (verification && verification.checks) || [],
    acceptance: (verification && verification.acceptance) || [],
    issues,
    rounds,
    ai_review: qaLlm || null,
    summary: summary.slice(0, 320),
  };
}

export function qaBrief(qa) {
  const blocking = (qa.issues || []).filter((i) => i.severity === "high" || i.severity === "medium");
  if (blocking.length) return "待处理：" + blocking.slice(0, 3).map((i) => `[${i.severity}] ${i.title || ""}`).join("；");
  return qa.passed ? "所有阻塞性问题已清零" : "存在未通过的验证项";
}

// ---------------------------------------------------------------------------
// Ask mode + full multi-agent pipeline (app/generator.py)
// ---------------------------------------------------------------------------
export async function runAsk(settings, prompt, {
  existingFiles = {}, existingArtifacts = {}, existingCloud = null, existingWorkflow = {},
  existingEngine = null, emit = null, shouldCancel = () => false, runId = "", startTime = Date.now(),
} = {}) {
  const isLlm = settings && settings.mode === "llm";
  const engineMode = isLlm ? "llm" : "demo";
  const agents = [{ name: "Mike", role: AGENTS.Mike.role, summary: "结合项目工件回答问题" }];
  const prevWorkflow = isPlainObject(existingWorkflow) ? JSON.parse(JSON.stringify(existingWorkflow)) : { stage: "idle", plan_approved: false, last_mode: null };
  const state = {
    artifacts: JSON.parse(JSON.stringify(existingArtifacts || {})),
    cloud: existingCloud ? JSON.parse(JSON.stringify(existingCloud)) : null,
    planDone: false,
    phase: "ask",
  };
  const checkCancel = () => {
    if (shouldCancel && shouldCancel()) throw new EngineError("已停止回答。", "cancelled", 409);
  };
  try {
    agentEvent(emit, "mike-ask", "Mike", "working", "理解问题并检索项目上下文", "", ["读取团队工件", "检查文件与云配置"]);
    checkCancel();
    const files = existingFiles || {};
    const artifacts = state.artifacts;
    let reply;
    if (isLlm) {
      const budgets = inputBudgets(settings);
      const context = planContextJson(artifacts, state.cloud, { maxChars: budgets.ask_context });
      const fileNotes = [];
      let budget = budgets.ask_files;
      for (const [path, content] of Object.entries(files)) {
        if (["readme.md", "robots.txt", "sitemap.xml"].includes(path.toLowerCase())) continue;
        const snippet = String(content).slice(0, Math.min(budgets.ask_file_snippet, Math.max(0, budget)));
        if (!snippet) break;
        fileNotes.push(`=== ${path} ===\n${snippet}`);
        budget -= snippet.length;
        if (budget <= 0) break;
      }
      const userContent =
        `【团队工件摘要】\n${context}\n\n【项目文件】\n` + (fileNotes.length ? fileNotes.join("\n\n") : "（当前还没有代码文件）") +
        `\n\n【用户问题】\n${prompt}`;
      const progress = { last: 0 };
      const onDelta = (chars) => {
        const now = Date.now();
        if (now - progress.last >= 350) {
          progress.last = now;
          statusEvent(emit, "answering", `Mike 正在结合项目上下文回答… 已接收 ${chars.toLocaleString("en-US")} 字符`, "Mike", chars);
        }
      };
      let finish;
      let rawReply;
      try {
        ({ content: rawReply, finishReason: finish } = await streamChat(settings, [
          { role: "system", content: SYSTEM_ASK },
          { role: "user", content: userContent },
        ], { jsonMode: false, onDelta, shouldCancel }));
      } catch (error) {
        if (isCancelledError(error)) throw error;
        throw error;
      }
      if (finish === "length") throw new EngineError("回答达到长度上限被截断，请精简问题后重试。", "llm_truncated", 502);
      reply = rawReply.trim();
    } else {
      reply = demoAskAnswer(prompt, files, artifacts, state.cloud);
    }
    agentEvent(emit, "mike-ask", "Mike", "done", "已回答", reply.slice(0, 110), ["引用团队工件与文件"]);
    return teamResult({
      name: null, reply, summary: "问答", files: {}, delete: [], artifacts: state.artifacts, cloud: state.cloud,
      workflow: prevWorkflow, engine: existingEngine, mode: engineMode, cancelled: false, agents,
      verification: null, stage: "ask", planReady: false, noVersion: true, warnings: [], runId, startTime,
    });
  } catch (error) {
    if (isCancelledError(error)) {
      return cancelledResult({
        state, prevArtifacts: existingArtifacts || {}, prevWorkflow, prevCloud: existingCloud, existingEngine,
        engineMode, runId, startTime, agents, prompt, message: "已停止回答，当前项目内容保持不变。",
      });
    }
    throw error;
  }
}

/**
 * Run the Atoms-style multi-agent pipeline. Non-LLM settings delegate to the
 * offline demo engine (builder-engine.mjs); LLM settings run the real model
 * calls ported from app/generator.py run_team_pipeline.
 */
export async function runTeamPipeline({
  settings = null, prompt = "", mode = "build", approvePlan = false,
  existingFiles = {}, existingArtifacts = {}, existingWorkflow = {}, existingEngine = null,
  cloud = null, currentTitle = "", emit = null, runId = "", isCancelled = () => false,
  delayMs = 130, history = [],
} = {}) {
  const startTime = Date.now();
  mode = ["build", "plan", "ask"].includes(mode) ? mode : "build";
  prompt = String(prompt || "").trim();
  const isLlm = Boolean(settings && typeof settings === "object" && settings.mode === "llm");
  if (!isLlm) {
    return runDemoPipeline({
      prompt, mode, approvePlan, existingFiles, existingArtifacts, existingWorkflow, existingEngine,
      cloud, currentTitle, emit, runId, isCancelled, delayMs,
    });
  }
  const engineMode = "llm";
  const existingFilesMap = { ...(existingFiles || {}) };
  const hasCode = Object.keys(existingFilesMap).length > 0;
  const prevArtifacts = isPlainObject(existingArtifacts) ? JSON.parse(JSON.stringify(existingArtifacts)) : {};
  const prevCloud = isPlainObject(cloud) ? JSON.parse(JSON.stringify(cloud)) : null;
  const prevWorkflow = isPlainObject(existingWorkflow)
    ? JSON.parse(JSON.stringify(existingWorkflow))
    : { stage: "idle", plan_approved: false, last_mode: null };

  if (mode === "ask") {
    return runAsk(settings, prompt, {
      existingFiles: existingFilesMap, existingArtifacts: prevArtifacts, existingCloud: prevCloud,
      existingWorkflow: prevWorkflow, existingEngine, emit, shouldCancel: isCancelled, runId, startTime,
    });
  }

  const agentsUsed = [];
  const warnings = [];
  const state = {
    artifacts: JSON.parse(JSON.stringify(prevArtifacts)),
    cloud: prevCloud,
    workflow: JSON.parse(JSON.stringify(prevWorkflow)),
    planDone: false,
    phase: "planning",
  };
  const record = (agent, summary) => {
    const entry = { name: agent, role: (AGENTS[agent] || {}).role || "AI 团队成员", summary: teamStr(summary, "", 150) };
    const index = agentsUsed.findIndex((item) => item.name === agent);
    if (index >= 0) agentsUsed[index] = entry;
    else agentsUsed.push(entry);
  };
  const checkCancel = () => {
    if (isCancelled()) throw new EngineError("已停止生成。", "cancelled", 409);
  };
  const cancelled = () => cancelledResult({
    state, prevArtifacts, prevWorkflow, prevCloud, existingEngine, engineMode, runId, startTime,
    agents: agentsUsed, prompt,
  });

  try {
    // ------------------------------------------------------------ planning
    const reusePlan = Boolean(prevArtifacts.prd && prevArtifacts.architecture && prevWorkflow.stage === "planned");
    let effectivePrompt = prompt;
    let cloudSchema = null;
    if (reusePlan) {
      agentEvent(emit, "mike-plan", "Mike", "working", "确认已批准计划并同步最新要求", "", ["读取已批准计划"]);
      checkCancel();
      state.artifacts = mergePromptIntoPlan(prevArtifacts, prompt);
      const storedPrompt = (prevArtifacts.task_brief || {}).original_prompt || prompt;
      const approval = isApprovalPrompt(prompt);
      effectivePrompt = approval ? storedPrompt : `${storedPrompt}；追加要求：${prompt}`;
      cloudSchema = prevCloud;
      agentEvent(emit, "mike-plan", "Mike", "done", "复用已批准计划", `按已批准的 PRD 与架构开始构建；范围：${teamStr(effectivePrompt, "", 90)}`);
      record("Mike", "复用已批准计划并同步要求");
    } else {
      agentEvent(emit, "mike-plan", "Mike", "working", "拆解需求，制定任务简报", "", ["解析用户目标与约束", "确定需要的专家与质量门槛"]);
      checkCancel();
      const planOut = await callPlanLlm(settings, prompt, {
        existingFiles: existingFilesMap, existingArtifacts: prevArtifacts, existingCloud: prevCloud,
        mode, shouldCancel: isCancelled, emit,
      });
      const planArtifacts = planOut.plan;
      if (planOut.warn) warnings.push(planOut.warn);
      cloudSchema = planOut.schema;
      agentEvent(emit, "mike-plan", "Mike", "done", "任务简报已生成", teamStr(planArtifacts.task_brief.summary, "", 100), ["分发任务给 Iris / Emma / Bob"]);
      record("Mike", "拆解需求：" + planArtifacts.task_brief.summary);
      agentEvent(emit, "iris-research", "Iris", "working", "研究目标用户、替代方案与关键词");
      checkCancel();
      agentEvent(emit, "iris-research", "Iris", "done", "研究假设已产出", teamStr(planArtifacts.research.summary, "", 110), ["整理市场与人群假设（未联网）", "提炼 SEO 关键词"]);
      record("Iris", planArtifacts.research.summary);
      agentEvent(emit, "emma-prd", "Emma", "working", "编写 PRD、用户故事与验收标准");
      checkCancel();
      const stories = planArtifacts.prd.stories || [];
      const criteriaCount = stories.reduce((sum, s) => sum + ((s.acceptance || []).length), 0);
      agentEvent(emit, "emma-prd", "Emma", "done", `PRD 已就绪（${stories.length} 条用户故事）`, `范围：${(planArtifacts.prd.in_scope || []).slice(0, 3).join("、")}`, [`验收标准 ${criteriaCount} 条`, "明确范围外事项与风险"]);
      record("Emma", `PRD：${stories.length} 条用户故事，${criteriaCount} 条验收标准`);
      agentEvent(emit, "bob-arch", "Bob", "working", "设计技术栈、数据模型与模块边界");
      checkCancel();
      const stack = planArtifacts.architecture.stack || [];
      agentEvent(emit, "bob-arch", "Bob", "done", "架构方案已确定", `${stack.slice(0, 3).join(" / ")} · ${cloudSchema ? "Atoms Cloud SQLite" : "localStorage 持久化"}`, ["记录技术决策与权衡", "设计数据模型与 API 边界"]);
      record("Bob", `架构：${stack.slice(0, 3).join(" / ")}；${cloudSchema ? "Atoms Cloud" : "localStorage"}`);
      const merged = JSON.parse(JSON.stringify(prevArtifacts));
      Object.assign(merged, planArtifacts);
      state.artifacts = merged;
      state.cloud = cloudSchema !== null && cloudSchema !== undefined ? cloudSchema : prevCloud;
      cloudSchema = state.cloud;
      if (cloudSchema) {
        const brief = state.artifacts.task_brief;
        brief.needs_backend = true;
        brief.needs_auth = Boolean(cloudSchema.auth);
        brief.needs_data = true;
      }
      state.workflow = {
        stage: "planned", plan_approved: false, last_mode: mode === "plan" ? "plan" : "build",
        planned_at: nowIso(), original_prompt: (state.artifacts.task_brief || {}).original_prompt || prompt,
      };
    }

    const artifacts = state.artifacts;
    cloudSchema = state.cloud;
    state.planDone = true;

    // ------------------------------------------------------------ plan only
    if (mode === "plan") {
      agentEvent(emit, "mike-plan-ready", "Mike", "done", "计划已就绪，等待你的批准", "任务简报、研究假设、PRD 与架构已保存；批准后 Alex 才会开始写代码。");
      record("Mike", "计划已就绪，等待用户批准");
      state.workflow = {
        stage: "planned", plan_approved: false, last_mode: "plan", planned_at: nowIso(),
        original_prompt: (artifacts.task_brief || {}).original_prompt || prompt,
      };
      artifacts.last_run = {
        run_id: runId, mode: "plan", engine: engineMode, status: "completed",
        duration_ms: Date.now() - startTime, agents: agentsUsed, warnings, finished_at: nowIso(),
      };
      const planStories = (artifacts.prd || {}).stories || [];
      const criteriaTotal = planStories.reduce((sum, s) => sum + ((s.acceptance || []).length), 0);
      const reply =
        "团队计划已经完成并保存：\n\n" +
        `• **任务简报**：${teamStr((artifacts.task_brief || {}).summary, "", 120)}\n` +
        `• **PRD**：${planStories.length} 条用户故事，${criteriaTotal} 条验收标准\n` +
        `• **架构**：${((artifacts.architecture || {}).stack || []).slice(0, 3).join(" / ")}\n` +
        (cloudSchema ? "• **云后端**：已设计 Atoms Cloud 认证与数据集合\n" : "• **数据持久化**：localStorage（未启用云后端）\n") +
        "\n请打开右侧「团队」标签查看完整计划。确认无误后点击「批准计划并开始构建」，Alex 才会开始实现；也可以在下方追加修改意见。";
      return teamResult({
        name: null, reply, summary: "团队计划已就绪", files: {}, delete: [], artifacts, cloud: cloudSchema,
        workflow: state.workflow, engine: existingEngine, mode: engineMode, cancelled: false, agents: agentsUsed,
        verification: null, stage: "planned", planReady: true, noVersion: true, warnings, runId, startTime,
      });
    }

    // ------------------------------------------------------------ Alex: build
    checkCancel();
    state.phase = "build";
    agentEvent(emit, "alex-build", "Alex", "working", "读取 PRD 与架构，编写完整代码", "", ["读取团队计划", "实现页面 / 样式 / 交互", "接入 Atoms Cloud（如启用）"]);
    let engineRes;
    let engineOut;
    if (hasCode) {
      engineRes = await callEngineerRefine(settings, effectivePrompt, artifacts, cloudSchema, existingFilesMap, history, { shouldCancel: isCancelled, emit });
      engineOut = null;
    } else {
      engineRes = await callEngineerInitial(settings, effectivePrompt, artifacts, cloudSchema, { shouldCancel: isCancelled, emit });
      engineOut = { type: "llm", slug: null };
    }
    checkCancel();
    const changedNow = { ...(engineRes.files || {}) };
    const deleteNow = [...(engineRes.delete || [])];
    let fullFiles = { ...existingFilesMap, ...changedNow };
    for (const p of deleteNow) delete fullFiles[p];

    if (hasCode && !Object.keys(changedNow).length && !deleteNow.length) {
      agentEvent(emit, "alex-build", "Alex", "done", "本次没有需要修改的代码", teamStr(engineRes.summary, "", 110));
      record("Alex", "本次没有需要修改的代码");
      agentEvent(emit, "mike-final", "Mike", "done", "已回复，无需改动代码", "保留现有文件与版本；本次请求已记录到对话与团队工件。");
      record("Mike", "已回复，无需改动代码");
      const keepArtifacts = state.artifacts;
      keepArtifacts.last_run = {
        run_id: runId, mode: "build", engine: engineMode, status: "no_changes",
        duration_ms: Date.now() - startTime, agents: agentsUsed, warnings, finished_at: nowIso(),
      };
      const workflow = prevWorkflow.stage === "built"
        ? JSON.parse(JSON.stringify(prevWorkflow))
        : { stage: "built", plan_approved: true, last_mode: "build", built_at: nowIso() };
      return teamResult({
        name: null, reply: engineRes.reply || "本次没有修改代码。", summary: engineRes.summary || "未改动文件",
        files: {}, delete: [], artifacts: keepArtifacts, cloud: cloudSchema, workflow, engine: null, mode: engineMode,
        cancelled: false, agents: agentsUsed, verification: null, stage: "built", planReady: false, noVersion: true,
        warnings, runId, startTime,
      });
    }

    agentEvent(
      emit, "alex-build", "Alex", "done", `已写入 ${Object.keys(changedNow).length} 个文件`,
      teamStr(engineRes.summary, "", 110),
      Object.entries(changedNow).slice(0, 4).map(([p, c]) => `${p}（${String(c).length.toLocaleString("en-US")} 字符）`),
    );
    record("Alex", `实现 ${Object.keys(changedNow).length} 个文件：${teamStr(engineRes.summary, "", 100)}`);
    if (!hasCode) fullFiles["README.md"] = buildReadme(engineRes.name || (artifacts.task_brief || {}).title, artifacts, engineMode, cloudSchema);

    // ------------------------------------------------------------ David: verify + AI QA + repair
    checkCancel();
    state.phase = "qa";
    agentEvent(emit, "david-verify-1", "David", "working", "运行确定性验证并映射 PRD 验收标准", "", ["资源 / 锚点 / 响应式检查", "JS 结构检查", "验收标准映射"]);
    let verification = verifyProject(fullFiles, artifacts, cloudSchema);
    let qaLlm = null;
    let qaWarn = null;
    agentEvent(emit, "david-qa-1", "David", "working", "AI 审查代码是否符合 PRD 与验收标准", "", ["对照 PRD 用户故事", "检查真实交互与云后端接入"]);
    [qaLlm, qaWarn] = await callQaLlm(settings, {
      prompt: effectivePrompt, artifacts, files: fullFiles, cloudSchema, verification,
      shouldCancel: isCancelled, emit, roundNo: 1,
    });
    if (qaWarn) warnings.push(qaWarn);
    let qa = combineQa(verification, qaLlm, 0);
    agentEvent(emit, "david-verify-1", "David", "done", "确定性验证：" + verification.summary, qaBrief(qa), verification.checks.slice(0, 6).map((c) => `${c.label}：${c.status}`));
    record("David", "验证：" + verification.summary + (qaLlm ? `；AI 审查：${qaLlm.summary || ""}` : ""));
    if (qaLlm) {
      agentEvent(emit, "david-qa-1", "David", "done", `AI 代码审查：${qaLlm.verdict === "pass" ? "通过" : "发现需修复问题"}`, teamStr(qaLlm.summary, "", 110), [`得分 ${qaLlm.score}`, `问题 ${qaLlm.issues.length} 项`]);
    }
    let rounds = 0;
    while (!qa.passed && rounds < MAX_QA_ROUNDS) {
      checkCancel();
      const blocking = (qa.issues || []).filter((i) => i.severity === "high" || i.severity === "medium");
      if (!blocking.length) break;
      rounds += 1;
      agentEvent(emit, `alex-repair-${rounds}`, "Alex", "working", `根据 QA 报告修复问题（第 ${rounds} 轮）`, "", blocking.slice(0, 5).map((i) => i.title || ""));
      const fixLines = blocking.slice(0, 6).map((i) =>
        `- [${i.severity || "medium"}] ${i.title || ""}：${i.detail || ""}（修复建议：${i.fix || ""}；验收项：${i.acceptance || "通用"}）`
      ).join("\n");
      const fixPrompt = `QA 修复指令：请修复以下验收问题，保持其他功能不变，并返回修改后的完整文件与 delete 列表：\n${fixLines}\n原始用户需求：${effectivePrompt}`;
      let fixRes;
      try {
        fixRes = await callEngineerRefine(settings, fixPrompt, artifacts, cloudSchema, fullFiles, [], { shouldCancel: isCancelled, emit });
      } catch (error) {
        if (isCancelledError(error)) throw error;
        if (error instanceof EngineError) {
          warnings.push(`第 ${rounds} 轮自动修复失败：${error.message}`);
          agentEvent(emit, `alex-repair-${rounds}`, "Alex", "done", "自动修复未完成，保留当前版本", error.message.slice(0, 120));
          break;
        }
        throw error;
      }
      const fixFiles = { ...(fixRes.files || {}) };
      const fixDelete = [...(fixRes.delete || [])];
      if (!Object.keys(fixFiles).length && !fixDelete.length) {
        warnings.push(`第 ${rounds} 轮自动修复未返回有效文件`);
        agentEvent(emit, `alex-repair-${rounds}`, "Alex", "done", "模型未返回有效修复", "保留当前版本并记录未解决问题");
        break;
      }
      Object.assign(fullFiles, fixFiles);
      for (const p of fixDelete) if (p !== "index.html") delete fullFiles[p];
      if (engineRes.reply) engineRes.reply = engineRes.reply.replace(/\s+$/, "") + `\n\n已根据 QA 报告完成第 ${rounds} 轮修复。`;
      agentEvent(emit, `alex-repair-${rounds}`, "Alex", "done", `已应用第 ${rounds} 轮修复`, `修改 ${Object.keys(fixFiles).length} 个文件、删除 ${fixDelete.length} 个文件`, Object.keys(fixFiles).slice(0, 4));
      record("Alex", `根据 QA 报告完成第 ${rounds} 轮修复（${Object.keys(fixFiles).length} 个文件）`);
      agentEvent(emit, `david-verify-${rounds + 1}`, "David", "working", "重新运行验证与验收映射");
      verification = verifyProject(fullFiles, artifacts, cloudSchema);
      [qaLlm, qaWarn] = await callQaLlm(settings, {
        prompt: effectivePrompt, artifacts, files: fullFiles, cloudSchema, verification,
        shouldCancel: isCancelled, emit, roundNo: rounds + 1,
      });
      if (qaWarn) warnings.push(qaWarn);
      qa = combineQa(verification, qaLlm, rounds);
      agentEvent(emit, `david-verify-${rounds + 1}`, "David", "done", "确定性验证：" + verification.summary, qaBrief(qa), verification.checks.slice(0, 6).map((c) => `${c.label}：${c.status}`));
      if (qaLlm) {
        agentEvent(emit, `david-qa-${rounds + 1}`, "David", "done", `复审：${qaLlm.verdict === "pass" ? "通过" : "仍有待修复问题"}`, teamStr(qaLlm.summary, "", 110), [`得分 ${qaLlm.score}`]);
      }
      record("David", `第 ${rounds} 轮复审：${(qa.summary || "").slice(0, 110)}`);
    }
    qa.rounds = rounds;
    qa.warnings = warnings;
    artifacts.qa = qa;

    // ------------------------------------------------------------ Sarah: SEO
    checkCancel();
    state.phase = "seo";
    agentEvent(emit, "sarah-seo", "Sarah", "working", "注入 SEO 元数据并生成 robots.txt / sitemap.xml", "", ["补充 Open Graph / Twitter Card", "注入 JSON-LD 结构化数据", "生成 robots.txt 与 sitemap.xml"]);
    const brandName = (artifacts.task_brief || {}).brand || engineRes.name || (artifacts.task_brief || {}).title;
    const titleHint = engineRes.name || (artifacts.task_brief || {}).title;
    const seoBefore = artifacts.seo || {};
    let seoResult;
    let _seoChanged;
    [fullFiles, _seoChanged, seoResult] = applySeoAssets(fullFiles, artifacts, { title: titleHint, brand: brandName });
    artifacts.seo = { ...seoBefore, ...seoResult };
    agentEvent(emit, "sarah-seo", "Sarah", "done", "SEO 资产已就绪", teamStr(seoResult.summary, "", 110), [`关键词：${(seoResult.keywords || []).slice(0, 4).join("、")}`, `新增文件：${(seoResult.files_added || []).join("、") || "无"}`]);
    record("Sarah", seoResult.summary || "SEO 资产已生成");

    // ------------------------------------------------------------ Adrian: growth
    checkCancel();
    state.phase = "growth";
    agentEvent(emit, "adrian-growth", "Adrian", "working", "制定定位、渠道组合、广告文案与 UTM 方案", "", ["定位与 ICP", "渠道与 3 条广告文案", "UTM 链接与转化事件"]);
    const growth = buildGrowthPlan(artifacts, { title: titleHint, brand: brandName });
    artifacts.growth = growth;
    agentEvent(emit, "adrian-growth", "Adrian", "done", "增长方案已生成", growth.summary, ["渠道组合与广告文案", "UTM 链接与转化事件", "发布检查清单"]);
    record("Adrian", growth.summary);

    // ------------------------------------------------------------ Mike: finalize
    let finalChanged;
    let finalDeleted;
    if (hasCode) {
      finalChanged = {};
      for (const [p, c] of Object.entries(fullFiles)) if (existingFilesMap[p] !== c) finalChanged[p] = c;
      finalDeleted = Object.keys(existingFilesMap).filter((p) => !(p in fullFiles));
    } else {
      finalChanged = { ...fullFiles };
      finalDeleted = [];
    }
    const summaryText = teamStr(engineRes.summary || ("生成 " + titleHint), "更新项目", 80);
    artifacts.last_run = {
      run_id: runId, mode: "build", engine: engineMode, status: "completed",
      duration_ms: Date.now() - startTime, agents: agentsUsed, warnings, finished_at: nowIso(),
    };
    state.workflow = {
      stage: "built", plan_approved: true, last_mode: "build", built_at: nowIso(),
      original_prompt: (artifacts.task_brief || {}).original_prompt || prompt,
    };
    const verificationPayload = {
      passed: qa.passed,
      score: qa.score,
      summary: qa.summary || "",
      rounds,
      checks_total: verification.checks.length,
      checks_passed: verification.checks.filter((c) => c.status === "pass").length,
      issues_open: (qa.issues || []).filter((i) => ["high", "medium"].includes(i.severity)).length,
    };
    let reply = (engineRes.reply || "已完成。").replace(/\s+$/, "");
    reply += `\n\n**团队验证**：${qa.summary || ""}。Sarah 已注入 SEO 元数据、robots.txt 与 sitemap.xml，Adrian 已生成增长方案，完整工件见右侧「团队」标签。`;
    if (!qa.passed) {
      const openTitles = (qa.issues || []).filter((i) => ["high", "medium"].includes(i.severity)).map((i) => i.title || "");
      if (openTitles.length) reply += ` 仍有待处理项：${openTitles.slice(0, 3).join("；")}。可在发布面板查看，或继续发送消息让团队修复。`;
    }
    agentEvent(emit, "mike-final", "Mike", "working", "汇总变更、验证结果与版本卡片");
    agentEvent(emit, "mike-final", "Mike", "done", `交付完成 · ${summaryText}`, `QA ${qa.passed ? "通过" : "仍有待处理项"}（${qa.score} 分，修复 ${rounds} 轮）· 修改 ${Object.keys(finalChanged).length} 个文件`);
    record("Mike", "汇总交付结果并生成版本卡片");
    const newName = engineRes.name || (hasCode ? null : (artifacts.task_brief || {}).title);
    return teamResult({
      name: newName, reply, summary: summaryText, files: finalChanged, delete: finalDeleted,
      artifacts, cloud: cloudSchema, workflow: state.workflow, engine: engineOut, mode: engineMode,
      cancelled: false, agents: agentsUsed, verification: verificationPayload, stage: "built",
      planReady: false, noVersion: !(Object.keys(finalChanged).length || finalDeleted.length),
      warnings, runId, startTime,
    });
  } catch (error) {
    if (isCancelledError(error)) return cancelled();
    throw error;
  }
}

