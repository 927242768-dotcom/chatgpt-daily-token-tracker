const API_BASE = "http://127.0.0.1:8787";

function badgeText(total) {
  const value = Number(total || 0);
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 10_000) return `${Math.round(value / 1_000)}k`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return value > 0 ? String(value) : "";
}

async function updateBadge(summary) {
  try {
    await chrome.action.setBadgeText({ text: badgeText(summary?.totalTokens) });
    await chrome.action.setTitle({ title: `今日约 ${summary?.totalTokens || 0} tokens` });
  } catch {}
}

async function fetchToday() {
  const response = await fetch(`${API_BASE}/api/today`, { cache: "no-store" });
  if (!response.ok) throw new Error(`本地服务返回 ${response.status}`);
  const summary = await response.json();
  await updateBadge(summary);
  return summary;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "track-message") {
    (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/track-message`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(message.payload || {}),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        await updateBadge(data.summary);
        sendResponse({ ok: true, ...data });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }

  if (message.type === "get-today") {
    (async () => {
      try {
        const summary = await fetchToday();
        sendResponse({ ok: true, summary });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }

  if (message.type === "ping-server") {
    (async () => {
      try {
        const response = await fetch(`${API_BASE}/health`, { cache: "no-store" });
        const data = await response.json();
        sendResponse({ ok: response.ok, data });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }

  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  fetchToday().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  fetchToday().catch(() => {});
});
