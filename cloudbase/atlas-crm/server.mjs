// CloudBase HTTP 云函数（V2，Node.js 24）入口。
//
// CloudBase 云函数 V2 只支持 Node.js 24，因此这里用 node:http 启动一个
// 标准 Web 服务（监听 0.0.0.0:9000），把每个请求转成 Fetch Request 交给
// worker.mjs（与 Cloudflare Workers 版共用同一份运行时代码），再写回响应。
// 业务数据全部保存在真实 Turso，凭证只从云函数环境变量读取：
//   TURSO_DATABASE_URL / TURSO_AUTH_TOKEN

import http from "node:http";
import worker from "./worker.mjs";

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 9000);
const MAX_BODY_BYTES = 2_000_000;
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

const server = http.createServer(async (req, res) => {
  try {
    // 读完请求体（超过 2 MB 的字节只计数不保留，读完后再返回 413）。
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        continue;
      }
      chunks.push(chunk);
    }
    if (tooLarge) {
      sendJson(res, 413, {
        error: { message: "请求体过大（上限 2 MB）", code: "payload_too_large" },
      });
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

    const method = (req.method || "GET").toUpperCase();
    const url = new URL(req.url || "/", "http://localhost");
    const init = { method, headers };
    if (method !== "GET" && method !== "HEAD" && size > 0) {
      init.body = Buffer.concat(chunks);
    }

    const response = await worker.fetch(new Request(url.href, init), env);
    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    const body = method === "HEAD" ? null : Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, responseHeaders);
    res.end(body);
  } catch (error) {
    console.error("[atlas-crm] request failed:", error && error.stack ? error.stack : error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: { message: "服务器内部错误", code: "internal" } });
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(
    `[atlas-crm] listening on http://${HOST}:${PORT} ` +
      `(runtime=cloudbase, node=${process.version}, database=${env.TURSO_DATABASE_URL ? "turso" : "unconfigured"})`,
  );
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
