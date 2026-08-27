const byId = (id) => document.getElementById(id);
const fmt = (value) => new Intl.NumberFormat("zh-CN").format(Number(value || 0));

async function load() {
  const status = byId("status");
  try {
    const result = await chrome.runtime.sendMessage({ type: "get-today" });
    if (!result?.ok) throw new Error(result?.error || "无法连接本地服务");
    const summary = result.summary || {};
    byId("date").textContent = `${summary.date || "今天"} · 自动统计已启用`;
    byId("total").textContent = fmt(summary.totalTokens);
    byId("input").textContent = fmt(summary.inputTokens);
    byId("output").textContent = fmt(summary.outputTokens);
    byId("estimated").textContent = fmt(summary.estimatedTokens);
    byId("records").textContent = fmt(summary.records);
    status.className = "status ok";
    status.textContent = "● 本地 Token 服务在线，ChatGPT 新消息会自动累计。";
  } catch (error) {
    status.className = "status bad";
    status.textContent = `● 本地服务未连接：${error?.message || error}`;
  }
}

byId("backfill").addEventListener("click", async () => {
  const button = byId("backfill");
  const status = byId("status");
  button.disabled = true;
  button.textContent = "正在回填…";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("没有找到当前 ChatGPT 标签页");
    const result = await chrome.tabs.sendMessage(tab.id, { type: "backfill-visible" });
    if (!result?.ok) throw new Error(result?.error || "回填失败");
    status.className = "status ok";
    status.textContent = `● 已扫描当前对话 ${result.attempted || 0} 条可见消息，重复项会自动去重。`;
    await new Promise((resolve) => setTimeout(resolve, 500));
    await load();
  } catch (error) {
    status.className = "status bad";
    status.textContent = `● 回填失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
    button.textContent = "回填当前对话（可选）";
  }
});

load();
