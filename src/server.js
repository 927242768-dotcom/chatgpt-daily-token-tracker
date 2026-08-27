import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import * as z from "zod/v4";
import { UsageStore, dateInTimeZone } from "./store.js";
import { estimateConversationTokens, estimateTextTokens } from "./tokenizer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const TIME_ZONE = process.env.TOKEN_TRACKER_TIMEZONE || "Asia/Shanghai";
const DATA_FILE = process.env.TOKEN_TRACKER_DATA || path.join(ROOT, "data", "usage.json");
const store = new UsageStore({ filePath: DATA_FILE, timeZone: TIME_ZONE });

function formatNumber(value) {
  return new Intl.NumberFormat("zh-CN").format(value || 0);
}

function validateDateString(value, fieldName = "日期") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${fieldName}必须是 YYYY-MM-DD 格式`);
  }
  return value;
}

function isLocalHostRequest(req) {
  const hostname = String(req.hostname || "").toLowerCase();
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function requireLocalHost(req, res, next) {
  if (isLocalHostRequest(req)) return next();
  return res.status(403).json({ error: "This endpoint is available only from this PC." });
}

function renderSummary(summary) {
  const exact = summary.exactTokens || 0;
  const estimated = summary.estimatedTokens || 0;
  const precisionLine = estimated > 0
    ? `精确记录 ${formatNumber(exact)}；估算记录 ${formatNumber(estimated)}`
    : `精确记录 ${formatNumber(exact)}`;

  return [
    `📅 ${summary.date || `${summary.startDate} ~ ${summary.endDate}`}`,
    `总 Token：${formatNumber(summary.totalTokens)}`,
    `输入：${formatNumber(summary.inputTokens)} ｜ 输出：${formatNumber(summary.outputTokens)} ｜ 缓存输入：${formatNumber(summary.cachedTokens)}`,
    `记录数：${formatNumber(summary.records)} ｜ ${precisionLine}`,
  ].join("\n");
}

function makeServer() {
  const server = new McpServer({
    name: "每日 Token 统计",
    version: "1.1.0",
  });

  server.registerTool(
    "today_usage",
    {
      title: "查看每日 Token 消耗",
      description: "查看今天（或指定日期）已记录的 input/output/total token 用量。适合用户问“今天用了多少 token”。",
      inputSchema: {
        date: z.string().optional().describe("可选日期，格式 YYYY-MM-DD；不填表示今天。"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ date }) => {
      const targetDate = date ? validateDateString(date) : dateInTimeZone(new Date(), TIME_ZONE);
      const summary = await store.getDay(targetDate);
      return {
        content: [{ type: "text", text: renderSummary(summary) }],
        structuredContent: summary,
      };
    },
  );

  server.registerTool(
    "usage_range",
    {
      title: "查看 Token 用量区间",
      description: "按日期区间查看累计 token 消耗和每日明细。",
      inputSchema: {
        startDate: z.string().describe("开始日期 YYYY-MM-DD"),
        endDate: z.string().describe("结束日期 YYYY-MM-DD"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ startDate, endDate }) => {
      validateDateString(startDate, "开始日期");
      validateDateString(endDate, "结束日期");
      if (startDate > endDate) throw new Error("开始日期不能晚于结束日期");
      const summary = await store.getRange(startDate, endDate);
      const rows = summary.days.length
        ? summary.days.map((day) => `${day.date}: ${formatNumber(day.totalTokens)} token`).join("\n")
        : "该区间暂无记录。";
      return {
        content: [{ type: "text", text: `${renderSummary(summary)}\n\n每日明细：\n${rows}` }],
        structuredContent: summary,
      };
    },
  );

  server.registerTool(
    "record_usage",
    {
      title: "记录精确 Token 用量",
      description: "把 OpenAI API 响应中已经得到的 usage 数字记入每日统计。只有拿到了真实 usage 数字时才应使用此工具。",
      inputSchema: {
        inputTokens: z.number().int().nonnegative().default(0),
        outputTokens: z.number().int().nonnegative().default(0),
        cachedTokens: z.number().int().nonnegative().default(0),
        model: z.string().optional().default("unknown"),
        source: z.string().optional().default("openai-api"),
        note: z.string().optional().default(""),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const record = await store.record({ ...args, precision: "exact" });
      const summary = await store.getDay(record.date);
      return {
        content: [{ type: "text", text: `已记录 ${formatNumber(record.totalTokens)} token。\n${renderSummary(summary)}` }],
        structuredContent: { record, summary },
      };
    },
  );

  server.registerTool(
    "estimate_and_record",
    {
      title: "估算并记录消息 Token",
      description: "对提供的文本进行 tokenizer 估算并记入当天统计。注意：这不是 ChatGPT 官方账单/官方 token 用量，只是对给定文本的估算。",
      inputSchema: {
        inputText: z.string().optional().default(""),
        outputText: z.string().optional().default(""),
        model: z.string().optional().default("chatgpt"),
        note: z.string().optional().default(""),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ inputText, outputText, model, note }) => {
      const estimated = estimateConversationTokens({ inputText, outputText });
      const record = await store.record({
        inputTokens: estimated.inputTokens,
        outputTokens: estimated.outputTokens,
        model,
        source: "text-estimate",
        precision: "estimated",
        note,
      });
      const summary = await store.getDay(record.date);
      return {
        content: [{
          type: "text",
          text: `本次估算 ${formatNumber(record.totalTokens)} token（输入 ${formatNumber(record.inputTokens)}，输出 ${formatNumber(record.outputTokens)}）。\n⚠️ 这是文本估算，不是 ChatGPT 官方计量。\n${renderSummary(summary)}`,
        }],
        structuredContent: { record, summary },
      };
    },
  );

  server.registerTool(
    "estimate_tokens",
    {
      title: "仅估算文本 Token",
      description: "只估算一段文本的 token 数，不保存记录。",
      inputSchema: { text: z.string().describe("要估算的文本") },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ text }) => {
      const tokens = estimateTextTokens(text);
      return {
        content: [{ type: "text", text: `估算结果：${formatNumber(tokens)} token（不保存）。` }],
        structuredContent: { estimatedTokens: tokens },
      };
    },
  );

  server.registerTool(
    "tracker_info",
    {
      title: "Token 统计插件说明",
      description: "说明这个插件能统计什么、不能统计什么，以及精确值和估算值的区别。",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => ({
      content: [{
        type: "text",
        text: [
          "每日 Token 统计插件 v1.1.0",
          `时区：${TIME_ZONE}`,
          "• 可以：保存 OpenAI API 返回的真实 usage；估算指定文本 token；按天/区间汇总。",
          "• 安装配套浏览器扩展后，可自动记录 chatgpt.com 页面中你发送的可见文本和 ChatGPT 的可见回复。",
          "• 不可以：读取 ChatGPT 隐藏系统提示词、内部推理或账号级官方 token 计量，因此网页自动统计仍是估算值。",
          "• 界面会明确区分“精确记录”和“估算记录”，避免误导。",
        ].join("\n"),
      }],
      structuredContent: { version: "1.1.0", timeZone: TIME_ZONE, officialChatGPTUsageAvailable: false, browserAutoTrackingSupported: true },
    }),
  );

  return server;
}

// The HTTP server still binds only to HOST (127.0.0.1 by default), but reverse
// tunnels send their public hostname in the Host header. Disable the SDK's
// localhost-only Host check here and replace it with a narrow allowlist below.
const app = createMcpExpressApp({ host: "0.0.0.0" });

app.use((req, res, next) => {
  const hostname = String(req.headers.host || "").split(":")[0].toLowerCase();
  const allowed = hostname === "127.0.0.1"
    || hostname === "localhost"
    || hostname.endsWith(".lhr.life")
    || hostname.endsWith(".localhost.run")
    || hostname.endsWith(".ngrok-free.app")
    || hostname.endsWith(".ngrok-free.dev")
    || hostname.endsWith(".ngrok.app")
    || hostname.endsWith(".ngrok.dev")
    || hostname.endsWith(".ngrok.io");

  if (!allowed) {
    return res.status(403).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: `Invalid Host: ${hostname || "unknown"}` },
      id: null,
    });
  }
  return next();
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "每日 Token 统计", version: "1.1.0", timeZone: TIME_ZONE, browserAutoTracking: true });
});

app.get("/api/today", requireLocalHost, async (req, res) => {
  try {
    const date = req.query.date ? validateDateString(String(req.query.date)) : dateInTimeZone(new Date(), TIME_ZONE);
    res.json(await store.getDay(date));
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/usage", requireLocalHost, async (req, res) => {
  try {
    const usage = req.body?.usage ?? req.body ?? {};
    const record = await store.record({
      inputTokens: usage.input_tokens ?? usage.inputTokens ?? 0,
      outputTokens: usage.output_tokens ?? usage.outputTokens ?? 0,
      cachedTokens: usage.input_tokens_details?.cached_tokens ?? usage.cached_tokens ?? usage.cachedTokens ?? 0,
      model: req.body?.model ?? usage.model ?? "unknown",
      source: req.body?.source ?? "openai-api",
      precision: "exact",
      note: req.body?.note ?? "",
    });
    res.status(201).json({ record, summary: await store.getDay(record.date) });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post("/api/track-message", requireLocalHost, async (req, res) => {
  try {
    const role = String(req.body?.role || "").toLowerCase();
    const text = String(req.body?.text || "");
    const eventId = String(req.body?.eventId || "").trim();
    const conversationId = String(req.body?.conversationId || "").slice(0, 300);
    const messageId = String(req.body?.messageId || "").slice(0, 300);

    if (role !== "user" && role !== "assistant") {
      return res.status(400).json({ error: "role must be user or assistant" });
    }
    if (!text.trim()) return res.status(400).json({ error: "text is empty" });
    if (text.length > 2_000_000) return res.status(413).json({ error: "message is too large" });
    if (!eventId || eventId.length > 500) return res.status(400).json({ error: "eventId is required" });

    const tokens = estimateTextTokens(text);
    const record = await store.record({
      inputTokens: role === "user" ? tokens : 0,
      outputTokens: role === "assistant" ? tokens : 0,
      model: String(req.body?.model || "chatgpt-web"),
      source: "chatgpt-browser-auto",
      precision: "estimated",
      eventId,
      note: `自动捕获 ${role}${conversationId ? ` · conversation=${conversationId}` : ""}${messageId ? ` · message=${messageId}` : ""}`,
    });
    const summary = await store.getDay(record.date);
    res.status(record.deduplicated ? 200 : 201).json({
      ok: true,
      deduplicated: Boolean(record.deduplicated),
      recordedTokens: record.deduplicated ? 0 : tokens,
      role,
      record,
      summary,
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/dashboard", requireLocalHost, async (_req, res) => {
  const summary = await store.getDay();
  const esc = (value) => String(value).replace(/[&<>\"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char]));
  res.type("html").send(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>每日 Token 统计</title><style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f5f7fb;margin:0;padding:32px;color:#18212f}.wrap{max-width:860px;margin:auto}.card{background:#fff;border:1px solid #e5e9f0;border-radius:18px;padding:24px;box-shadow:0 8px 30px rgba(20,30,50,.06)}h1{margin:0 0 6px;font-size:28px}.sub{color:#687386;margin-bottom:24px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px}.metric{background:#f8fafc;border-radius:14px;padding:18px}.metric b{display:block;font-size:26px;margin-top:8px}.warn{margin-top:20px;padding:14px 16px;background:#fff8e6;border-radius:12px;color:#6b4f00}.foot{margin-top:18px;color:#687386;font-size:14px}</style></head>
<body><div class="wrap"><div class="card"><h1>每日 Token 统计</h1><div class="sub">${esc(summary.date)} · ${esc(TIME_ZONE)}</div>
<div class="grid"><div class="metric">总 Token<b>${formatNumber(summary.totalTokens)}</b></div><div class="metric">输入<b>${formatNumber(summary.inputTokens)}</b></div><div class="metric">输出<b>${formatNumber(summary.outputTokens)}</b></div><div class="metric">记录数<b>${formatNumber(summary.records)}</b></div></div>
<div class="warn">精确记录：${formatNumber(summary.exactTokens)} · 估算记录：${formatNumber(summary.estimatedTokens)}。估算值不是 ChatGPT 官方账单数据。</div>
<div class="foot">刷新页面即可查看最新记录。MCP 地址：/mcp</div></div></div></body></html>`);
});

app.post("/mcp", async (req, res) => {
  const server = makeServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on("close", () => {
      transport.close();
      server.close();
    });
  } catch (error) {
    console.error("MCP 请求失败:", error);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  }
});

app.get("/mcp", (_req, res) => {
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
});

app.delete("/mcp", (_req, res) => {
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
});

const httpServer = app.listen(PORT, HOST, (error) => {
  if (error) {
    console.error("启动失败:", error);
    process.exit(1);
  }
  console.log(`每日 Token 统计插件已启动: http://${HOST}:${PORT}`);
  console.log(`MCP: http://${HOST}:${PORT}/mcp`);
  console.log(`Dashboard: http://${HOST}:${PORT}/dashboard`);
});

function shutdown() {
  httpServer.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
