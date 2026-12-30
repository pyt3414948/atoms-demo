"""LLM provider presets and local settings persistence.

The API key is stored only on the local machine (``data/settings.json``) and is
never returned in full to the browser.
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from urllib.parse import urlparse

from .errors import AppError

# Ordered: the frontend renders these in the same order as the provider picker.
PROVIDERS: dict[str, dict] = {
    "openai": {
        "label": "OpenAI",
        "base_url": "https://api.openai.com/v1",
        "models": ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"],
        "requires_key": True,
        "description": "OpenAI 官方接口",
        "mark": "OA",
    },
    "deepseek": {
        "label": "DeepSeek",
        "base_url": "https://api.deepseek.com/v1",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        "requires_key": True,
        "description": "深度求索官方 API，性价比高",
        "mark": "DS",
    },
    "openrouter": {
        "label": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "models": [
            "openai/gpt-4o-mini",
            "anthropic/claude-3.5-sonnet",
            "deepseek/deepseek-chat",
            "google/gemini-flash-1.5",
        ],
        "requires_key": True,
        "description": "一个 Key 调用多家模型",
        "mark": "OR",
    },
    "siliconflow": {
        "label": "硅基流动",
        "base_url": "https://api.siliconflow.cn/v1",
        "models": [
            "deepseek-ai/DeepSeek-V3",
            "Qwen/Qwen2.5-Coder-32B-Instruct",
            "deepseek-ai/DeepSeek-R1",
        ],
        "requires_key": True,
        "description": "SiliconFlow 模型广场",
        "mark": "SF",
    },
    "moonshot": {
        "label": "Moonshot",
        "base_url": "https://api.moonshot.cn/v1",
        "models": ["kimi-latest", "moonshot-v1-8k", "moonshot-v1-32k"],
        "requires_key": True,
        "description": "Kimi 大模型",
        "mark": "KM",
    },
    "zhipu": {
        "label": "智谱 GLM",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "models": ["glm-4-flash", "glm-4-plus", "glm-4-air"],
        "requires_key": True,
        "description": "智谱 AI 开放平台",
        "mark": "GL",
    },
    "ollama": {
        "label": "Ollama",
        "base_url": "http://localhost:11434/v1",
        "models": ["qwen2.5-coder:7b", "llama3.1:8b", "deepseek-coder-v2:16b"],
        "requires_key": False,
        "description": "本地模型，无需 API Key",
        "mark": "OL",
    },
    "custom": {
        "label": "自定义",
        "base_url": "",
        "models": [],
        "requires_key": False,
        "description": "任意 OpenAI 兼容接口",
        "mark": "API",
    },
}

DEFAULT_SETTINGS: dict = {
    "mode": "demo",  # "demo" = built-in offline engine, "llm" = OpenAI-compatible API
    "provider": "deepseek",
    "base_url": PROVIDERS["deepseek"]["base_url"],
    "api_key": "",
    "model": "deepseek-chat",
    "temperature": 0.6,
    "max_tokens": 8192,
    # Context budget (input tokens) used to scale prompt limits and how much
    # team artifacts / project code is sent to the model. Not sent to the API.
    "max_input_tokens": 128000,
    # Optional deployment integrations (never sent to the LLM).
    "vercel_token": "",
    "vercel_team": "",
    "vercel_api_base": "https://api.vercel.com",
}

MIN_MAX_INPUT_TOKENS = 4096
MAX_MAX_INPUT_TOKENS = 1_000_000
MIN_MAX_OUTPUT_TOKENS = 512
MAX_MAX_OUTPUT_TOKENS = 1_000_000


def _clamp_input_tokens(value, fallback: int = 128000) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(MIN_MAX_INPUT_TOKENS, min(MAX_MAX_INPUT_TOKENS, parsed))


def _clean_base_url(value: str) -> str:
    return (value or "").strip().rstrip("/")


def _validate_url(value: str) -> str:
    value = _clean_base_url(value)
    parsed = urlparse(value)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise AppError("Base URL 需要以 http:// 或 https:// 开头，例如 https://api.openai.com/v1")
    return value


class SettingsStore:
    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.path = self.data_dir / "settings.json"
        self._lock = threading.RLock()
        self._data = self._load()

    # ------------------------------------------------------------------ load
    def _load(self) -> dict:
        data = dict(DEFAULT_SETTINGS)
        if self.path.exists():
            try:
                stored = json.loads(self.path.read_text(encoding="utf-8"))
                if isinstance(stored, dict):
                    for key in DEFAULT_SETTINGS:
                        if key in stored:
                            data[key] = stored[key]
            except (OSError, json.JSONDecodeError):
                pass
        else:
            # Optional convenience: seed from environment variables on first run.
            env_key = (os.environ.get("OPENAI_API_KEY") or "").strip()
            if env_key:
                data.update(
                    {
                        "mode": "llm",
                        "provider": "custom",
                        "base_url": _clean_base_url(
                            os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1"
                        ),
                        "api_key": env_key,
                        "model": os.environ.get("OPENAI_MODEL") or "gpt-4o-mini",
                    }
                )
        return self._normalize_loaded(data)

    def _normalize_loaded(self, data: dict) -> dict:
        if data.get("provider") not in PROVIDERS:
            data["provider"] = "custom"
        if data.get("mode") not in ("demo", "llm"):
            data["mode"] = "demo"
        try:
            data["temperature"] = max(0.0, min(2.0, float(data.get("temperature", 0.6))))
        except (TypeError, ValueError):
            data["temperature"] = 0.6
        try:
            data["max_tokens"] = max(MIN_MAX_OUTPUT_TOKENS, min(MAX_MAX_OUTPUT_TOKENS, int(data.get("max_tokens", 8192))))
        except (TypeError, ValueError):
            data["max_tokens"] = 8192
        data["max_input_tokens"] = _clamp_input_tokens(data.get("max_input_tokens", 128000))
        data["base_url"] = _clean_base_url(str(data.get("base_url") or ""))
        data["model"] = str(data.get("model") or "").strip()
        data["api_key"] = str(data.get("api_key") or "").strip()
        data["vercel_token"] = str(data.get("vercel_token") or "").strip()
        data["vercel_team"] = str(data.get("vercel_team") or "").strip()
        try:
            data["vercel_api_base"] = _validate_url(str(data.get("vercel_api_base") or "https://api.vercel.com"))
        except AppError:
            data["vercel_api_base"] = "https://api.vercel.com"
        return data

    def _save(self) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    # ---------------------------------------------------------------- public
    def public(self) -> dict:
        with self._lock:
            data = dict(self._data)
        key = data.pop("api_key", "")
        data["has_key"] = bool(key)
        data["key_hint"] = self._key_hint(key)
        vercel_token = data.pop("vercel_token", "")
        data["has_vercel_token"] = bool(vercel_token)
        data["vercel_token_hint"] = self._key_hint(vercel_token)
        data["vercel"] = {
            "connected": bool(vercel_token),
            "team": data.get("vercel_team") or "",
            "token_hint": self._key_hint(vercel_token),
            "api_base": data.get("vercel_api_base") or "https://api.vercel.com",
        }
        data["providers"] = [
            {
                "id": pid,
                "label": p["label"],
                "base_url": p["base_url"],
                "models": p["models"],
                "requires_key": p["requires_key"],
                "description": p["description"],
                "mark": p["mark"],
            }
            for pid, p in PROVIDERS.items()
        ]
        return data

    @staticmethod
    def _key_hint(key: str) -> str:
        if not key:
            return ""
        if len(key) >= 10:
            return "••••••••" + key[-4:]
        return "••••••••"

    def engine_label(self) -> str:
        with self._lock:
            if self._data["mode"] == "demo":
                return "演示引擎"
            provider = PROVIDERS.get(self._data["provider"], {}).get("label", "自定义")
            return f"{provider} · {self._data['model'] or '未设置模型'}"

    # ---------------------------------------------------------------- update
    def update(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise AppError("配置格式不正确")
        with self._lock:
            current = dict(self._data)
            mode = payload.get("mode", current["mode"])
            if mode not in ("demo", "llm"):
                raise AppError("未知的运行模式")
            provider = payload.get("provider", current["provider"])
            if provider not in PROVIDERS:
                raise AppError("未知的模型服务商")
            preset = PROVIDERS[provider]

            base_url = _clean_base_url(str(payload.get("base_url", current["base_url"])))
            if not base_url and mode == "llm":
                base_url = preset["base_url"]
            model = str(payload.get("model", current["model"])).strip()
            if mode == "llm":
                base_url = _validate_url(base_url)
                if not model:
                    raise AppError("请填写模型名称，例如 deepseek-chat")
            elif base_url:
                base_url = _validate_url(base_url)

            if payload.get("clear_key"):
                api_key = ""
            elif "api_key" in payload and payload["api_key"] not in (None, ""):
                api_key = str(payload["api_key"]).strip()
            else:
                # An empty key field means "keep the saved key".
                api_key = current["api_key"]

            if mode == "llm" and preset["requires_key"] and not api_key:
                raise AppError(f"{preset['label']} 需要 API Key，请填写后再保存")

            if payload.get("clear_vercel_token"):
                vercel_token = ""
            elif "vercel_token" in payload and payload["vercel_token"] not in (None, ""):
                vercel_token = str(payload["vercel_token"]).strip()
            else:
                vercel_token = current.get("vercel_token", "")
            vercel_team = str(payload.get("vercel_team", current.get("vercel_team", ""))).strip()
            vercel_api_base = _clean_base_url(str(payload.get("vercel_api_base", current.get("vercel_api_base", "https://api.vercel.com"))))
            if not vercel_api_base:
                vercel_api_base = "https://api.vercel.com"
            vercel_api_base = _validate_url(vercel_api_base)

            try:
                temperature = float(payload.get("temperature", current["temperature"]))
            except (TypeError, ValueError):
                raise AppError("Temperature 必须是数字")
            temperature = max(0.0, min(2.0, temperature))
            try:
                max_tokens = int(payload.get("max_tokens", current["max_tokens"]))
            except (TypeError, ValueError):
                raise AppError("最大输出 Tokens 必须是整数")
            max_tokens = max(MIN_MAX_OUTPUT_TOKENS, min(MAX_MAX_OUTPUT_TOKENS, max_tokens))
            raw_input_tokens = payload.get("max_input_tokens", current.get("max_input_tokens", 128000))
            try:
                max_input_tokens = int(raw_input_tokens)
            except (TypeError, ValueError):
                raise AppError("最大输入 Tokens 必须是整数")
            max_input_tokens = max(MIN_MAX_INPUT_TOKENS, min(MAX_MAX_INPUT_TOKENS, max_input_tokens))

            self._data = {
                "mode": mode,
                "provider": provider,
                "base_url": base_url,
                "api_key": api_key,
                "model": model,
                "temperature": round(temperature, 2),
                "max_tokens": max_tokens,
                "max_input_tokens": max_input_tokens,
                "vercel_token": vercel_token,
                "vercel_team": vercel_team,
                "vercel_api_base": vercel_api_base,
            }
            self._save()
            return self.public()

    # -------------------------------------------------------- runtime resolve
    def runtime(self, draft: dict | None = None) -> dict:
        """Return full settings (including the secret key) for a real call.

        ``draft`` lets the settings modal test unsaved values. If the draft does
        not include a key, the saved key is reused only when the endpoint matches
        the saved endpoint, so a key is never silently sent to a new host.
        """
        with self._lock:
            saved = dict(self._data)
        if not isinstance(draft, dict) or not draft:
            return saved
        provider = draft.get("provider", saved["provider"])
        if provider not in PROVIDERS:
            raise AppError("未知的模型服务商")
        preset = PROVIDERS[provider]
        base_url = _clean_base_url(str(draft.get("base_url", saved["base_url"]))) or preset["base_url"]
        base_url = _validate_url(base_url)
        model = str(draft.get("model", saved["model"])).strip()
        if not model:
            raise AppError("请填写模型名称")
        draft_key = str(draft.get("api_key") or "").strip()
        if draft_key:
            api_key = draft_key
        elif base_url == saved["base_url"] and provider == saved["provider"]:
            api_key = saved["api_key"]
        else:
            api_key = ""
        if preset["requires_key"] and not api_key:
            raise AppError(f"{preset['label']} 需要 API Key，请填写后再测试连接")
        try:
            temperature = max(0.0, min(2.0, float(draft.get("temperature", saved["temperature"]))))
        except (TypeError, ValueError):
            temperature = saved["temperature"]
        try:
            max_tokens = max(MIN_MAX_OUTPUT_TOKENS, min(MAX_MAX_OUTPUT_TOKENS, int(draft.get("max_tokens", saved["max_tokens"]))))
        except (TypeError, ValueError):
            max_tokens = saved["max_tokens"]
        raw_input_tokens = draft.get("max_input_tokens", saved.get("max_input_tokens", 128000))
        try:
            max_input_tokens = max(MIN_MAX_INPUT_TOKENS, min(MAX_MAX_INPUT_TOKENS, int(raw_input_tokens)))
        except (TypeError, ValueError):
            max_input_tokens = _clamp_input_tokens(saved.get("max_input_tokens", 128000))
        return {
            "mode": "llm",
            "provider": provider,
            "base_url": base_url,
            "api_key": api_key,
            "model": model,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "max_input_tokens": max_input_tokens,
        }
