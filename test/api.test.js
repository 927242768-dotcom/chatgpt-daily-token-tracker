import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, process) {
  for (let i = 0; i < 40; i += 1) {
    if (process.exitCode !== null) throw new Error(`测试服务提前退出：${process.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("测试服务未按时启动");
}

test("浏览器自动记录 API 可写入并按 eventId 去重", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "token-tracker-api-"));
  const dataFile = path.join(dir, "usage.json");
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: path.resolve("."),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      TOKEN_TRACKER_DATA: dataFile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForHealth(baseUrl, child);
    const payload = {
      role: "user",
      text: "这是浏览器扩展自动统计测试。",
      eventId: "chatgpt-web:test:user:message-1",
      conversationId: "test",
      messageId: "message-1",
    };

    const first = await fetch(`${baseUrl}/api/track-message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.deduplicated, false);
    assert.ok(firstBody.recordedTokens > 0);

    const second = await fetch(`${baseUrl}/api/track-message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.deduplicated, true);
    assert.equal(secondBody.recordedTokens, 0);

    const today = await fetch(`${baseUrl}/api/today`);
    assert.equal(today.status, 200);
    const summary = await today.json();
    assert.equal(summary.records, 1);
    assert.ok(summary.inputTokens > 0);
    assert.equal(summary.outputTokens, 0);
  } finally {
    child.kill();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await rm(dir, { recursive: true, force: true });
  }
});
