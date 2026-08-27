import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UsageStore, dateInTimeZone } from "../src/store.js";
import { estimateConversationTokens, estimateTextTokens } from "../src/tokenizer.js";

test("tokenizer 能估算中英文文本", () => {
  assert.ok(estimateTextTokens("你好，ChatGPT！") > 0);
  const result = estimateConversationTokens({ inputText: "你好", outputText: "世界" });
  assert.ok(result.inputTokens > 0);
  assert.ok(result.outputTokens > 0);
});

test("按天记录并区分精确值与估算值", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "token-tracker-"));
  const filePath = path.join(dir, "usage.json");
  const store = new UsageStore({ filePath, timeZone: "Asia/Shanghai" });

  try {
    await store.record({
      inputTokens: 100,
      outputTokens: 50,
      cachedTokens: 10,
      precision: "exact",
      timestamp: "2026-08-27T10:00:00.000Z",
    });
    await store.record({
      inputTokens: 20,
      outputTokens: 30,
      precision: "estimated",
      timestamp: "2026-08-27T11:00:00.000Z",
    });

    const day = await store.getDay("2026-08-27");
    assert.equal(day.records, 2);
    assert.equal(day.inputTokens, 120);
    assert.equal(day.outputTokens, 80);
    assert.equal(day.totalTokens, 200);
    assert.equal(day.cachedTokens, 10);
    assert.equal(day.exactTokens, 150);
    assert.equal(day.estimatedTokens, 50);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("相同 eventId 只记录一次，避免刷新页面重复累计", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "token-tracker-dedupe-"));
  const filePath = path.join(dir, "usage.json");
  const store = new UsageStore({ filePath, timeZone: "Asia/Shanghai" });

  try {
    const first = await store.record({
      inputTokens: 12,
      precision: "estimated",
      source: "chatgpt-browser-auto",
      eventId: "chatgpt-web:test:user:message-1",
      timestamp: "2026-08-27T12:00:00.000Z",
    });
    const second = await store.record({
      inputTokens: 12,
      precision: "estimated",
      source: "chatgpt-browser-auto",
      eventId: "chatgpt-web:test:user:message-1",
      timestamp: "2026-08-27T12:00:01.000Z",
    });

    assert.equal(first.deduplicated, undefined);
    assert.equal(second.deduplicated, true);
    const day = await store.getDay("2026-08-27");
    assert.equal(day.records, 1);
    assert.equal(day.totalTokens, 12);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("时区日期按 Asia/Shanghai 切日", () => {
  const utcLate = new Date("2026-08-26T17:00:00.000Z");
  assert.equal(dateInTimeZone(utcLate, "Asia/Shanghai"), "2026-08-27");
});
