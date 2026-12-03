/**
 * 本地 mock：按 DeepSeek 官方文档的响应格式模拟 /v1/tools/search 和 /v1/tools/fetch，
 * 用于无真实 API Key 时的全链路测试。
 * 约定：Authorization 必须为 "Bearer dummy-key"；query 含 "__error__" 时返回 402 以验证错误映射。
 */
import http from "node:http";

const PORT = 8931;

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const auth = req.headers.authorization || "";
    const reply = (code, obj) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    console.error(`[mock] ${req.method} ${req.url} auth=${auth ? "present" : "missing"}`);

    if (auth !== "Bearer dummy-key") {
      return reply(401, { error: { message: "Unauthorized", type: "authentication_error", param: null, code: "invalid_request_error" } });
    }
    let payload = {};
    try { payload = JSON.parse(body || "{}"); } catch { /* ignore */ }

    if (req.url === "/v1/tools/search") {
      if ((payload.query || "").includes("__error__")) {
        return reply(402, { error: { message: "Insufficient Balance", type: "invalid_request_error", param: null, code: "invalid_request_error" } });
      }
      return reply(200, {
        results: [
          {
            rerank_score: 2.4,
            title: "DeepSeek V4 模型正式发布",
            url: "https://example.com/deepseek-v4",
            snippet: "DeepSeek V4 现已可用，支持工具调用与长上下文。",
            summary: "DeepSeek 发布 V4 模型，改进了工具调用与长上下文支持，面向智能体工作流。",
            content: "（模拟全文）".repeat(3000),
            site_name: "Example News",
            site_icon: "https://example.com/favicon.ico",
            date: "2026-06-01T00:00:00+00:00",
            authority: 3,
          },
          {
            rerank_score: 1.1,
            title: "第二条模拟结果",
            url: "https://example.org/second",
            snippet: "短摘要示例。",
            summary: "长摘要示例，约 600-800 字符。",
            site_name: "Example Org",
            site_icon: null,
            date: null,
            authority: 2,
          },
        ],
      });
    }

    if (req.url === "/v1/tools/fetch") {
      if (payload.url === "https://blocked.example.com/x") {
        return reply(404, { error: { message: "No readable content", type: "invalid_request_error", param: null, code: "invalid_request_error" } });
      }
      return reply(200, {
        title: "示例文章",
        content: "# 示例文章\n\n这是正文。" + "模拟段落内容。".repeat(400),
      });
    }

    reply(404, { error: { message: "unknown path", type: "invalid_request_error", param: null, code: "invalid_request_error" } });
  });
});

server.listen(PORT, "127.0.0.1", () => console.error(`[mock] DeepSeek mock listening on 127.0.0.1:${PORT}`));
