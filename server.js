// 心语 Gemini 中转 — Render Node 版
// 深圳ECS -> 本服务(Render Singapore) -> Gemini OpenAI兼容接口
// 环境变量（Render Dashboard -> Environment 里填，不要写进代码/仓库）：
//   GEMINI_API_KEY  Gemini API 密钥
//   RELAY_TOKEN     与 ECS .env 里 OPENAI_API_KEY 相同的值
//   PORT            Render 自动注入，本地默认 10000
// 鉴权：Authorization: Bearer <RELAY_TOKEN>（与心语后端现有发法一致，无需改后端代码）
// 可选 UPSTREAM_BASE_URL 仅供本地测试 mock，Render 上不要设置。
import http from "node:http";
import { Readable } from "node:stream";

const UPSTREAM =
  process.env.UPSTREAM_BASE_URL ||
  "https://generativelanguage.googleapis.com/v1beta/openai";
const ALLOWED_MODELS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
  "gemini-3-flash",
]);
const PORT = Number(process.env.PORT) || 10000;

function sendJson(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");

    if (url.pathname === "/health" || url.pathname === "/") {
      return sendJson(res, { ok: true, service: "xinyu-gemini-relay" });
    }

    // 只转发 chat/completions 和 models
    if (
      !["/v1/chat/completions", "/chat/completions", "/v1/models", "/models"].includes(
        url.pathname,
      )
    ) {
      return sendJson(res, { error: "not found" }, 404);
    }

    const relayToken = process.env.RELAY_TOKEN;
    if (!relayToken || req.headers.authorization !== `Bearer ${relayToken}`) {
      return sendJson(res, { error: "unauthorized" }, 401);
    }
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return sendJson(res, { error: "GEMINI_API_KEY not configured" }, 500);
    }

    const upstreamPath = url.pathname.replace(/^\/v1/, "");
    let body = null;
    if (req.method === "POST") {
      body = await readBody(req);
      try {
        const parsed = JSON.parse(body);
        if (parsed.model && !ALLOWED_MODELS.has(parsed.model)) {
          return sendJson(res, { error: `model not allowed: ${parsed.model}` }, 400);
        }
      } catch {
        return sendJson(res, { error: "invalid json" }, 400);
      }
    } else if (req.method !== "GET") {
      return sendJson(res, { error: "method not allowed" }, 405);
    }

    let resp;
    try {
      resp = await fetch(UPSTREAM + upstreamPath, {
        method: req.method,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${geminiKey}`,
        },
        body,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      console.error("upstream fetch failed:", err?.message || err);
      return sendJson(res, { error: "upstream unreachable" }, 502);
    }

    res.writeHead(resp.status, {
      "content-type": resp.headers.get("content-type") || "application/json",
    });
    if (resp.body) {
      Readable.fromWeb(resp.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    console.error("request failed:", err?.message || err);
    if (!res.headersSent) sendJson(res, { error: "internal error" }, 500);
    else res.end();
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`xinyu-gemini-relay listening on :${PORT}`);
});
