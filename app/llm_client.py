"""Minimal OpenAI-compatible chat completions client (stdlib only)."""

from __future__ import annotations

import json
import re
import socket
import time
import urllib.error
import urllib.request

from .errors import AppError, RunCancelled


def _chat_endpoint(base_url: str) -> str:
    base = (base_url or "").strip().rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    if base.endswith("/models"):
        base = base[: -len("/models")]
    return base + "/chat/completions"


def _headers(settings: dict) -> dict:
    headers = {
        "Content-Type": "application/json",
        "Accept": "text/event-stream, application/json",
        "User-Agent": "atoms-demo/1.0",
    }
    key = (settings.get("api_key") or "").strip()
    if key:
        headers["Authorization"] = f"Bearer {key}"
    if settings.get("provider") == "openrouter":
        headers["HTTP-Referer"] = "http://localhost"
        headers["X-Title"] = "Atoms Demo"
    return headers


def _error_from_http(exc: urllib.error.HTTPError) -> AppError:
    status = exc.code
    detail = ""
    try:
        raw = getattr(exc, "_atoms_error_body", None)
        if raw is None:
            raw = exc.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw)
        err = parsed.get("error") if isinstance(parsed, dict) else None
        if isinstance(err, dict):
            detail = str(err.get("message") or err.get("code") or "")
        elif isinstance(err, str):
            detail = err
        elif isinstance(parsed, dict) and parsed.get("message"):
            detail = str(parsed["message"])
        else:
            detail = raw
    except Exception:  # noqa: BLE001 - best-effort error body extraction
        detail = ""
    detail = _reject_sensitive(" ".join(detail.split())[:260])
    context_error = _context_error_from_detail(detail)
    if context_error is not None:
        return context_error

    if status in (401, 403):
        base = "API Key 无效或没有访问权限，请检查密钥是否填写正确"
    elif status == 404:
        base = "接口地址或模型不存在，请检查 Base URL 与模型名称"
    elif status == 429:
        base = "请求过于频繁或账户额度不足，请稍后再试"
    elif status == 400:
        base = "模型服务拒绝了请求"
    elif status >= 500:
        base = "模型服务暂时不可用，请稍后再试"
    else:
        base = f"模型服务返回错误（HTTP {status}）"
    message = f"{base}。{('服务端信息：' + detail) if detail else ''}".strip()
    return AppError(message, code="llm_error", status=502)


_CONTEXT_ERROR_HINTS = (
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
)


def _context_error_from_detail(detail: str) -> AppError | None:
    """Translate provider "context length exceeded" errors into an actionable hint."""
    low = (detail or "").lower()
    if not low:
        return None
    if not (any(hint in low for hint in _CONTEXT_ERROR_HINTS) or ("context" in low and ("exceed" in low or "limit" in low))):
        return None
    info = f"服务端信息：{detail}" if detail else ""
    return AppError(
        "输入上下文超出模型容量。请在「LLM 配置」中调大「最大输入 Tokens」，或换用支持更长上下文的模型；也可以精简需求 / 项目代码后重试。"
        + (f"（{info}）" if info else ""),
        code="llm_context",
        status=400,
    )


def _reject_sensitive(detail: str) -> str:
    """Never echo anything that looks like a full API key back to the client."""
    parts = detail.split()
    cleaned = []
    for part in parts:
        if part.startswith("sk-") or part.startswith("test-key-"):
            cleaned.append("***")
        else:
            cleaned.append(part)
    return " ".join(cleaned)


def stream_chat(
    settings: dict,
    messages: list[dict],
    *,
    max_tokens: int | None = None,
    temperature: float | None = None,
    json_mode: bool = True,
    timeout: int = 600,
    on_delta=None,
    should_cancel=None,
) -> tuple[str, str | None]:
    """Call ``/chat/completions`` and return ``(content, finish_reason)``.

    Streaming SSE is used by default so long code generations arrive
    incrementally and ``on_delta(character_count)`` can report progress.
    Providers that answer with a plain JSON body are handled as a fallback.
    """
    endpoint = _chat_endpoint(settings.get("base_url", ""))
    payload = {
        "model": settings.get("model") or "",
        "messages": messages,
        "stream": True,
        "temperature": settings.get("temperature", 0.6) if temperature is None else temperature,
        "max_tokens": int(settings.get("max_tokens", 8192) if max_tokens is None else max_tokens),
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}

    def do_request(body: dict):
        request = urllib.request.Request(
            endpoint,
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers=_headers(settings),
            method="POST",
        )
        return urllib.request.urlopen(request, timeout=timeout)

    def read_error_text(exc: urllib.error.HTTPError) -> str:
        try:
            raw = exc.read().decode("utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            raw = ""
        try:
            # Remember the consumed body so _error_from_http can still parse it if we re-raise.
            exc._atoms_error_body = raw  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass
        return raw

    try:
        response = None
        attempt = 0
        while response is None:
            if should_cancel and should_cancel():
                raise RunCancelled()
            try:
                response = do_request(payload)
            except urllib.error.HTTPError as exc:
                if exc.code != 400 or attempt >= 3:
                    raise
                raw = read_error_text(exc)
                low = raw.lower()
                changed = False
                # Some OpenAI-compatible servers do not implement JSON mode.
                if "response_format" in payload and (
                    "response_format" in low or ("json" in low and "support" in low)
                ):
                    payload.pop("response_format", None)
                    changed = True
                # Some providers cap max_tokens below the user's setting (e.g. 8192).
                elif payload["max_tokens"] > 1024 and ("max_tokens" in low or "max tokens" in low):
                    match = re.search(r"(?:<=|max(?:imum)?[^0-9]{0,24})(\d{3,6})", low)
                    if match:
                        new_limit = int(match.group(1))
                    else:
                        current = payload["max_tokens"]
                        new_limit = 8192 if current > 8192 else 4096 if current > 4096 else 2048
                    new_limit = max(1024, min(1_000_000, new_limit))
                    if new_limit < payload["max_tokens"]:
                        payload["max_tokens"] = new_limit
                        changed = True
                if not changed:
                    raise
                attempt += 1
    except urllib.error.HTTPError as exc:
        raise _error_from_http(exc) from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        if isinstance(reason, socket.timeout) or "timed out" in str(reason).lower():
            raise AppError("连接模型服务超时，请检查网络或稍后重试", code="llm_timeout", status=504) from exc
        raise AppError(
            f"无法连接到模型服务（{reason}）。请检查 Base URL，或确认本地服务（如 Ollama）已经启动。",
            code="llm_unreachable",
            status=502,
        ) from exc
    except (socket.timeout, TimeoutError) as exc:
        raise AppError("模型响应超时，请稍后重试或减小生成规模", code="llm_timeout", status=504) from exc

    content_parts: list[str] = []
    finish_reason: str | None = None
    raw_lines: list[str] = []
    used_sse = False

    def handle_chunk(chunk: dict) -> None:
        nonlocal finish_reason
        if not isinstance(chunk, dict):
            return
        if chunk.get("error"):
            err = chunk["error"]
            message = err.get("message") if isinstance(err, dict) else str(err)
            cleaned = _reject_sensitive(str(message)[:240])
            context_error = _context_error_from_detail(cleaned)
            if context_error is not None:
                raise context_error
            raise AppError(f"模型服务返回错误：{cleaned}", code="llm_error", status=502)
        choices = chunk.get("choices") or []
        if not choices:
            return
        choice = choices[0] or {}
        delta = choice.get("delta") or {}
        text = delta.get("content")
        if text is None and isinstance(choice.get("message"), dict):
            text = choice["message"].get("content")
        if text is None:
            text = choice.get("text")
        if isinstance(text, list):  # some providers return content parts
            text = "".join(str(part.get("text", "")) for part in text if isinstance(part, dict))
        if text:
            content_parts.append(str(text))
            if on_delta:
                on_delta(sum(len(part) for part in content_parts))
        if choice.get("finish_reason"):
            finish_reason = str(choice["finish_reason"])

    try:
        with response:
            content_type = (response.headers.get("Content-Type") or "").lower()
            if "text/event-stream" in content_type:
                used_sse = True
                for raw_line in response:
                    if should_cancel and should_cancel():
                        raise RunCancelled()
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line or line.startswith(":") or line.startswith("event:"):
                        continue
                    if line.startswith("data:"):
                        data = line[5:].strip()
                        if data == "[DONE]":
                            break
                        try:
                            handle_chunk(json.loads(data))
                        except json.JSONDecodeError:
                            continue
                    elif line.startswith("{"):
                        raw_lines.append(line)
            else:
                # Unknown / non-SSE content type: read everything and inspect it.
                raw = response.read().decode("utf-8", errors="replace")
                stripped = raw.lstrip()
                if stripped.startswith("{") and '"choices"' in stripped[:400]:
                    try:
                        parsed = json.loads(stripped)
                        choices = parsed.get("choices") or []
                        if choices:
                            handle_chunk(parsed)
                            if not content_parts:
                                message = (choices[0] or {}).get("message") or {}
                                add = message.get("content") or ""
                                if add:
                                    content_parts.append(add)
                                    if on_delta:
                                        on_delta(len(add))
                    except json.JSONDecodeError as exc:
                        raise AppError("模型返回了无法解析的响应", code="llm_bad_response", status=502) from exc
                else:
                    used_sse = True
                    for line in raw.splitlines():
                        line = line.strip()
                        if line.startswith("data:"):
                            data = line[5:].strip()
                            if data == "[DONE]":
                                break
                            try:
                                handle_chunk(json.loads(data))
                            except json.JSONDecodeError:
                                continue
                        elif line.startswith("{"):
                            raw_lines.append(line)
                    if not content_parts and raw_lines:
                        try:
                            handle_chunk(json.loads("\n".join(raw_lines)))
                        except json.JSONDecodeError:
                            pass
    except AppError:
        raise
    except (socket.timeout, TimeoutError) as exc:
        raise AppError("模型生成超时，请稍后重试", code="llm_timeout", status=504) from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        raise AppError(f"与模型服务的连接中断：{reason}", code="llm_unreachable", status=502) from exc

    content = "".join(content_parts)
    if not content and raw_lines:
        try:
            handle_chunk(json.loads("\n".join(raw_lines)))
            content = "".join(content_parts)
        except json.JSONDecodeError:
            pass
    if not content.strip():
        if finish_reason == "length":
            raise AppError("模型的输出被截断了，请调大「最大输出 Tokens」后重试", code="llm_truncated", status=502)
        raise AppError(
            "模型返回了空内容。请确认该模型支持对话补全，或换一个模型再试。",
            code="llm_empty",
            status=502,
        )
    return content, finish_reason


def test_connection(settings: dict) -> dict:
    started = time.time()
    content, finish_reason = stream_chat(
        settings,
        [
            {"role": "system", "content": "You are a connectivity test. Reply with a short greeting."},
            {"role": "user", "content": "请只回复：连接成功"},
        ],
        max_tokens=32,
        temperature=0,
        json_mode=False,
        timeout=45,
    )
    latency = int((time.time() - started) * 1000)
    return {
        "ok": True,
        "latency_ms": latency,
        "model": settings.get("model"),
        "provider": settings.get("provider"),
        "sample": content.strip()[:80],
        "finish_reason": finish_reason,
    }
