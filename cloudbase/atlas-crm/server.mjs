// CloudBase HTTP 云函数（V2，Node.js 24）入口。
//
// CloudBase 云函数 V2 只支持 Node.js 24，因此这里用 node:http 启动一个
// 标准 Web 服务（监听 0.0.0.0:9000），把每个请求转成 Fetch Request：
//   * /builder（及其子路径）交给 builder.mjs —— Atoms Demo 平台二期；
//   * 其余路径交给 worker.mjs —— Atlas CRM（与 Cloudflare Workers 版共用）。
// 响应统一以流式方式写回（SSE 生成进度、下载、静态资源），不会把整个
// 响应体读进内存后再发送。业务数据全部保存在真实 Turso，凭证只从云函数
// 环境变量读取：TURSO_DATABASE_URL / TURSO_AUTH_TOKEN

import http from "node:http";
import { Readable } from "node:stream";
import worker from "./worker.mjs";
import builder from "./builder.mjs";

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 9000);
const MAX_BODY_BYTES = 2_000_000;
// Runtime object uploads send base64 JSON: allow the ~4/3 encoding overhead so a
// 2 MB object (enforced by builder-cloud.mjs) can actually reach the runtime.
const RUNTIME_UPLOAD_MAX_BODY_BYTES = 3_000_000;
const RUNTIME_UPLOAD_PATH_RE = /^\/builder\/runtime\/(?:preview|p)\/[^/]+\/api\/storage\/?$/;
const env = {
  TURSO_DATABASE_URL: (process.env.TURSO_DATABASE_URL || "").trim(),
  TURSO_AUTH_TOKEN: (process.env.TURSO_AUTH_TOKEN || "").trim(),
};

// 逐跳头部由 Node 自己管理；Content-Length 由 Request 根据 body 重新计算。
const SKIP_REQUEST_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "expect",
]);

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

function isBuilderPath(pathname) {
  return pathname === "/builder" || pathname.startsWith("/builder/");
}

function newRequestId() {
  return "req_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

async function pipeResponse(res, response, method, requestId) {
  const responseHeaders = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });
  if (requestId && !responseHeaders["x-request-id"]) responseHeaders["x-request-id"] = requestId;
  // The request body has already been fully read, so no Content-Length rewrite
  // is needed; Node uses chunked encoding when no length is present.
  res.writeHead(response.status, responseHeaders);
  const contentType = String(responseHeaders["content-type"] || "");
  if (contentType.includes("text/event-stream")) {
    res.flushHeaders();
    if (res.socket) res.socket.setNoDelay(true);
  }
  if (method === "HEAD" || !response.body) {
    if (response.body) {
      try {
        await response.body.cancel();
      } catch (_error) {
        /* ignore */
      }
    }
    res.end();
    return;
  }
  const stream = Readable.fromWeb(response.body);
  let settled = false;
  res.on("close", () => {
    if (!res.writableFinished && !settled) {
      settled = true;
      // Destroying the Node stream cancels the underlying ReadableStream,
      // which lets builder.mjs mark an in-flight generation as cancelled.
      stream.destroy();
    }
  });
  stream.on("error", (error) => {
    console.error("[atlas-crm] response stream error:", error && error.message ? error.message : error);
    if (!settled) settled = true;
    if (!res.writableEnded) res.destroy();
  });
  stream.on("end", () => {
    settled = true;
  });
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  const incomingId = typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"].trim().slice(0, 80) : "";
  const requestId = incomingId || newRequestId();
  try {
    const method = (req.method || "GET").toUpperCase();
    const url = new URL(req.url || "/", "http://localhost");
    const isRuntimeUpload = method === "POST" && RUNTIME_UPLOAD_PATH_RE.test(url.pathname);
    const bodyLimit = isRuntimeUpload ? RUNTIME_UPLOAD_MAX_BODY_BYTES : MAX_BODY_BYTES;
    // 读完请求体（超过上限的字节只计数不保留，读完后再返回 413）。
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > bodyLimit) {
        tooLarge = true;
        continue;
      }
      chunks.push(chunk);
    }
    if (tooLarge) {
      sendJson(res, 413, {
        error: {
          message: isRuntimeUpload ? "请求体过大（运行时文件上传上限 3 MB 的 base64 请求）" : "请求体过大（上限 2 MB）",
          code: "payload_too_large",
          request_id: requestId,
        },
      }, { "X-Request-Id": requestId });
      return;
    }

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (SKIP_REQUEST_HEADERS.has(key.toLowerCase())) continue;
      if (Array.isArray(value)) {
        for (const item of value) headers.append(key, item);
      } else {
        headers.set(key, value);
      }
    }
    headers.set("x-request-id", requestId);

    const init = { method, headers };
    if (method !== "GET" && method !== "HEAD" && size > 0) {
      init.body = Buffer.concat(chunks);
    }

    const request = new Request(url.href, init);
    const response = isBuilderPath(url.pathname)
      ? await builder.fetch(request, env)
      : await worker.fetch(request, env);
    await pipeResponse(res, response, method, requestId);
  } catch (error) {
    console.error(`[atlas-crm] request failed (request_id=${requestId}):`, error && error.stack ? error.stack : error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: { message: "服务器内部错误，请稍后重试", code: "internal", request_id: requestId } }, { "X-Request-Id": requestId });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(
    `[atlas-crm] listening on http://${HOST}:${PORT} ` +
      `(runtime=cloudbase, node=${process.version}, database=${env.TURSO_DATABASE_URL ? "turso" : "unconfigured"}, builder=/builder, phase=3)`,
  );
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
