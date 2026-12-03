#!/usr/bin/env node
/**
 * DeepSeek Web MCP
 * 基于 DeepSeek 官方 Search & Fetch API 的 MCP 服务器
 *   - web_search: POST {BASE_URL}/v1/tools/search  联网搜索，返回结构化结果
 *   - web_fetch : POST {BASE_URL}/v1/tools/fetch   抓取网页，正文转 Markdown
 *
 * 环境变量：
 *   DEEPSEEK_API_KEY        必填（调用时校验，缺失时工具返回指引信息）
 *   DEEPSEEK_BASE_URL       选填，默认 https://api.deepseek.com
 *   DEEPSEEK_TIMEOUT_MS     选填，单次请求超时，默认 60000
 *   MAX_CONTENT_CHARS       选填，search 单条结果 content 截断长度，默认 20000
 *
 * 日志只写 stderr；stdout 是 stdio 传输的协议通道，禁止占用。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API_KEY = process.env.DEEPSEEK_API_KEY || "";
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
const TIMEOUT_MS = Number(process.env.DEEPSEEK_TIMEOUT_MS || 60000);
const MAX_CONTENT_CHARS = Number(process.env.MAX_CONTENT_CHARS || 20000);

const HTTP_HINTS = {
  400: "请求参数无效，请检查 query/url/count 等字段是否满足接口限制",
  401: "API Key 缺失或无效，请检查环境变量 DEEPSEEK_API_KEY",
  402: "DeepSeek 账户余额不足，请先充值再重试",
  403: "该 URL 被 DeepSeek 安全策略拒绝",
  404: "无法获取该页面的可用内容（页面不存在、被屏蔽、内容类型不支持或无可提取正文）",
  408: "读取请求超时，可稍后重试",
  413: "请求体过大",
  429: "触发限流（Search 100 QPS / Fetch 25 QPS，Fetch 另有按域名限制），请稍后重试",
  500: "DeepSeek 服务器内部错误，可稍后重试",
  504: "DeepSeek 下游请求超时，可稍后重试",
};

function textResult(text) {
  return { content: [{ type: "text", text }] };
}

function errorResult(message) {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function missingKeyResult() {
  return errorResult(
    "未配置 DeepSeek API Key。请在 MCP 服务器配置的 env 中设置 DEEPSEEK_API_KEY " +
    "（在 https://platform.deepseek.com 创建）。"
  );
}

function explainHttpError(status, detail) {
  const hint = HTTP_HINTS[status] || `HTTP ${status}`;
  return detail ? `DeepSeek API 错误（${status}）：${detail}\n提示：${hint}` : `DeepSeek API 错误（${status}）。提示：${hint}`;
}

async function callDeepSeek(path, body) {
  let res;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      throw new Error(`请求 DeepSeek 超时（${TIMEOUT_MS} ms），可稍后重试或调大 DEEPSEEK_TIMEOUT_MS`);
    }
    throw new Error(`无法连接 DeepSeek API（${BASE_URL}）：${err.message}`);
  }

  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    // 非 JSON 响应体，保留原文用于报错
  }
  if (!res.ok) {
    throw new Error(explainHttpError(res.status, data?.error?.message || raw.slice(0, 300)));
  }
  return data ?? {};
}

function clip(str, max) {
  if (!str || str.length <= max) return str;
  return str.slice(0, max) + `…[已截断，原文共 ${str.length} 字符]`;
}

const server = new McpServer({
  name: "deepseek-web",
  version: "0.1.0",
});

server.registerTool(
  "web_search",
  {
    title: "DeepSeek 联网搜索",
    description: [
      "使用 DeepSeek 自研搜索引擎进行联网搜索，返回结构化网页结果。",
      "query 最长 128 字符，支持操作符：",
      '  site: 限定站点（多站点用 OR 连接，如 "site:github.com OR site:huggingface.co"）；',
      "  -site: 排除站点；-词 排除包含该词的页面；\"短语\" 精确匹配；-\"短语\" 排除精确短语；",
      "  lang: 限定语言（如 lang:zh,en）；after:/before: 限定日期（年或年-月-日）。",
      "ori_question 可传入触发搜索的用户原始问题，帮助改善查询理解。",
      "need_content=true 时每条结果附页面正文（响应更大，按 MAX_CONTENT_CHARS 截断），默认只返回 snippet 与 summary。",
      "结果字段说明：rerank_score 为 0-3 相关性评分（≥1.5 视为高质量）；",
      "snippet 为 100-200 字符短摘要；summary 为 600-800 字符长摘要（适合直接阅读）；",
      "authority 为 0-4 来源权威级别（≥3 高度权威，-1 未知）；date 为 RFC 3339 UTC 时间（可能为 null）。",
    ].join("\n"),
    inputSchema: {
      query: z
        .string()
        .min(1)
        .max(128)
        .describe("搜索查询词，1-128 字符，支持 site:/lang:/after: 等操作符"),
      count: z
        .number()
        .int()
        .min(1)
        .max(50)
        .default(10)
        .describe("返回结果数量，1-50，默认 10"),
      need_content: z
        .boolean()
        .default(false)
        .describe("是否返回每条结果的页面正文 content，默认 false"),
      ori_question: z
        .string()
        .min(1)
        .max(128)
        .optional()
        .describe("触发搜索的用户原始问题，可选，用于改进查询理解"),
    },
  },
  async ({ query, count, need_content, ori_question }) => {
    if (!API_KEY) return missingKeyResult();
    try {
      const body = { query, count, need_content };
      if (ori_question) body.ori_question = ori_question;
      const data = await callDeepSeek("/v1/tools/search", body);
      const results = (data.results ?? []).map((r) => ({
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        summary: r.summary,
        rerank_score: r.rerank_score,
        authority: r.authority,
        date: r.date,
        site_name: r.site_name,
        ...(need_content ? { content: clip(r.content, MAX_CONTENT_CHARS) } : {}),
      }));
      console.error(`[deepseek-web] search "${query}" -> ${results.length} results`);
      return textResult(
        JSON.stringify(
          { query, count: results.length, results },
          null,
          2
        )
      );
    } catch (err) {
      console.error(`[deepseek-web] search failed: ${err.message}`);
      return errorResult(err.message);
    }
  }
);

server.registerTool(
  "web_fetch",
  {
    title: "DeepSeek 网页抓取",
    description:
      "抓取单个网页，返回标题与正文（Markdown 格式），适合阅读搜索结果的原文、" +
      "提取文章内容或阅读文档页面。仅支持带主机名的 HTTP/HTTPS URL，" +
      "不支持需要登录的页面与用户名/密码内嵌的 URL。" +
      "返回内容默认按 max_chars 截断以保护上下文，设为 0 表示不截断。",
    inputSchema: {
      url: z
        .string()
        .max(8192)
        .describe("要抓取的网页 URL，最长 8192 字符，须为 HTTP/HTTPS"),
      max_chars: z
        .number()
        .int()
        .min(0)
        .max(1000000)
        .default(60000)
        .describe("返回 Markdown 正文的最大字符数，超出截断；0 表示不截断，默认 60000"),
    },
  },
  async ({ url, max_chars }) => {
    if (!API_KEY) return missingKeyResult();
    try {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return errorResult(`URL 无效：${url}`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return errorResult("仅支持 HTTP/HTTPS URL");
      }
      if (parsed.username || parsed.password) {
        return errorResult("URL 不能包含用户名或密码（DeepSeek Fetch API 限制）");
      }
      const data = await callDeepSeek("/v1/tools/fetch", { url });
      const content = clip(data.content ?? "", max_chars);
      console.error(`[deepseek-web] fetch ${url} -> ${content.length} chars`);
      return textResult(
        JSON.stringify(
          { title: data.title ?? "", url, content },
          null,
          2
        )
      );
    } catch (err) {
      console.error(`[deepseek-web] fetch failed: ${err.message}`);
      return errorResult(err.message);
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[deepseek-web-mcp] started (base_url=${BASE_URL}, key=${API_KEY ? "configured" : "MISSING"})`);
}

main().catch((err) => {
  console.error(`[deepseek-web-mcp] fatal: ${err?.stack || err}`);
  process.exit(1);
});
