/**
 * 冒烟测试客户端：以 stdio 方式启动 server.js（绝对路径，与 ZCode 配置一致），验证
 *   1) MCP 握手与 initialize
 *   2) tools/list 能列出两个工具
 *   3) 未配置 key 时错误处理路径（返回指引信息而非崩溃）
 *   4) MOCK_ERROR_TEST=1 时，额外验证 HTTP 错误映射（mock 返回 402）
 * 配置了 DEEPSEEK_API_KEY 时会发起真实搜索；配合 mock-deepseek.mjs 可做无 Key 全链路测试：
 *   DEEPSEEK_BASE_URL=http://127.0.0.1:8931 DEEPSEEK_API_KEY=dummy-key MOCK_ERROR_TEST=1 npm test
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("./server.js", import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  // SDK 默认只传白名单环境变量，这里显式继承，确保 DEEPSEEK_* 能到达服务器进程
  env: { ...process.env },
});

const client = new Client({ name: "smoke-test", version: "0.0.1" });
await client.connect(transport);

const tools = await client.listTools();
console.log("== tools/list ==");
for (const t of tools.tools) {
  console.log(`- ${t.name}: ${t.description.split("\n")[0]}`);
}

console.log("\n== call web_search ==");
const res = await client.callTool({
  name: "web_search",
  arguments: { query: "DeepSeek", count: 3 },
});
console.log(`isError: ${res.isError ?? false}`);
console.log(res.content.map((c) => c.text).join("\n").slice(0, 1600));

if (process.env.DEEPSEEK_API_KEY || process.env.MOCK_ERROR_TEST === "1") {
  console.log("\n== call web_fetch ==");
  const res2 = await client.callTool({
    name: "web_fetch",
    arguments: { url: "https://example.com", max_chars: 2000 },
  });
  console.log(`isError: ${res2.isError ?? false}`);
  console.log(res2.content.map((c) => c.text).join("\n").slice(0, 1200));
}

if (process.env.MOCK_ERROR_TEST === "1") {
  console.log("\n== call web_search (HTTP 402 错误映射) ==");
  const res3 = await client.callTool({
    name: "web_search",
    arguments: { query: "__error__ 余额测试", count: 3 },
  });
  console.log(`isError: ${res3.isError ?? false}`);
  console.log(res3.content.map((c) => c.text).join("\n").slice(0, 600));
}

await client.close();
console.log("\nSMOKE TEST DONE");
