(() => {
  const MESSAGE_SELECTOR = '[data-message-author-role="user"], [data-message-author-role="assistant"]';
  const known = new WeakSet();
  const states = new WeakMap();
  const pendingAssistant = new Map();

  let ready = false;
  let tailElement = null;
  let lastUrl = location.href;
  let baselineTimer = null;

  function conversationId() {
    const match = location.pathname.match(/\/c\/([^/?#]+)/);
    return match?.[1] || location.pathname || "unknown";
  }

  function roleOf(element) {
    return element.getAttribute("data-message-author-role") || "";
  }

  function messageText(element) {
    return (element.innerText || element.textContent || "").trim();
  }

  function messageId(element) {
    const own = element.getAttribute("data-message-id");
    if (own) return own;
    const holder = element.closest("[data-message-id]");
    return holder?.getAttribute("data-message-id") || "";
  }

  function isGenerating() {
    if (document.querySelector('[data-testid="stop-button"]')) return true;
    const buttons = document.querySelectorAll("button");
    for (const button of buttons) {
      const label = `${button.getAttribute("aria-label") || ""} ${button.textContent || ""}`.toLowerCase();
      if (label.includes("stop generating") || label.includes("stop streaming") || label.includes("停止生成") || label.includes("停止回答")) {
        return true;
      }
    }
    return false;
  }

  async function sha256(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
  }

  async function trackElement(element, role, index) {
    const state = states.get(element);
    if (state === "sending" || state === "sent") return;

    const text = messageText(element);
    if (!text) return;

    states.set(element, "sending");
    try {
      const id = messageId(element);
      const digest = await sha256(text);
      const fallbackId = `fallback-${index}-${digest.slice(0, 20)}`;
      const stableMessageId = id || fallbackId;
      const payload = {
        role,
        text,
        conversationId: conversationId(),
        messageId: stableMessageId,
        eventId: `chatgpt-web:${conversationId()}:${role}:${stableMessageId}`,
        model: "chatgpt-web",
      };

      const result = await chrome.runtime.sendMessage({ type: "track-message", payload });
      if (!result?.ok) throw new Error(result?.error || "本地 Token 服务不可用");
      states.set(element, "sent");
      pendingAssistant.delete(element);
    } catch (error) {
      states.set(element, "pending");
      console.debug("[Token Tracker] 自动统计暂时失败：", error);
    }
  }

  function queueAssistant(element, index) {
    if (!pendingAssistant.has(element)) {
      pendingAssistant.set(element, {
        index,
        lastText: messageText(element),
        changedAt: Date.now(),
      });
    }
  }

  function processNewElement(element, index) {
    const role = roleOf(element);
    if (role === "user") {
      trackElement(element, role, index);
    } else if (role === "assistant") {
      queueAssistant(element, index);
    }
  }

  function baseline() {
    const elements = [...document.querySelectorAll(MESSAGE_SELECTOR)];
    for (const element of elements) known.add(element);
    tailElement = elements.at(-1) || null;
    pendingAssistant.clear();
    ready = true;
  }

  function scheduleBaseline(delay = 1200) {
    ready = false;
    pendingAssistant.clear();
    if (baselineTimer) clearTimeout(baselineTimer);
    baselineTimer = setTimeout(baseline, delay);
  }

  function scan() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      scheduleBaseline(1200);
      return;
    }
    if (!ready) return;

    if (tailElement && !document.contains(tailElement)) {
      scheduleBaseline(800);
      return;
    }

    const elements = [...document.querySelectorAll(MESSAGE_SELECTOR)];
    for (let index = 0; index < elements.length; index += 1) {
      const element = elements[index];
      if (known.has(element)) continue;
      known.add(element);

      if (tailElement) {
        const relation = tailElement.compareDocumentPosition(element);
        const isAfterTail = Boolean(relation & Node.DOCUMENT_POSITION_FOLLOWING);
        if (!isAfterTail) continue; // 向上滚动加载出的历史消息，不计入今天。
      }

      tailElement = element;
      processNewElement(element, index);
    }
  }

  const observer = new MutationObserver(() => scan());
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  setInterval(() => {
    scan();

    const generating = isGenerating();
    const now = Date.now();
    for (const [element, pending] of pendingAssistant.entries()) {
      if (!document.contains(element)) {
        pendingAssistant.delete(element);
        continue;
      }

      const currentText = messageText(element);
      if (currentText !== pending.lastText) {
        pending.lastText = currentText;
        pending.changedAt = now;
      }

      if (generating) continue;
      if (!currentText) continue;
      if (now - pending.changedAt < 1800) continue;
      trackElement(element, "assistant", pending.index);
    }
  }, 1000);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "backfill-visible") return false;

    (async () => {
      try {
        const elements = [...document.querySelectorAll(MESSAGE_SELECTOR)];
        let attempted = 0;
        for (let index = 0; index < elements.length; index += 1) {
          const element = elements[index];
          const role = roleOf(element);
          if (role !== "user" && role !== "assistant") continue;
          known.add(element);
          await trackElement(element, role, index);
          attempted += 1;
        }
        tailElement = elements.at(-1) || tailElement;
        sendResponse({ ok: true, attempted });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  });

  scheduleBaseline(1500);
})();
