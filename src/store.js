import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

function nonNegativeInt(value) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) {
    throw new Error("token 数必须是非负数");
  }
  return Math.round(number);
}

export function dateInTimeZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export class UsageStore {
  constructor({ filePath, timeZone = "Asia/Shanghai" }) {
    this.filePath = filePath;
    this.timeZone = timeZone;
    this.writeQueue = Promise.resolve();
  }

  async readAll() {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.records) ? parsed.records : [];
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  }

  async persist(records) {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    const payload = JSON.stringify({ version: 1, records }, null, 2) + "\n";
    await writeFile(temporary, payload, "utf8");
    await rename(temporary, this.filePath);
  }

  async record({
    inputTokens = 0,
    outputTokens = 0,
    cachedTokens = 0,
    model = "unknown",
    source = "manual",
    precision = "exact",
    note = "",
    eventId = "",
    timestamp = new Date().toISOString(),
  }) {
    const task = async () => {
      const records = await this.readAll();
      const normalizedEventId = String(eventId || "").trim();
      if (normalizedEventId) {
        const existing = records.find((item) => item.eventId === normalizedEventId);
        if (existing) return { ...existing, deduplicated: true };
      }
      const normalizedInput = nonNegativeInt(inputTokens);
      const normalizedOutput = nonNegativeInt(outputTokens);
      const normalizedCached = nonNegativeInt(cachedTokens);
      const instant = new Date(timestamp);
      if (Number.isNaN(instant.getTime())) throw new Error("timestamp 不是有效时间");

      const record = {
        id: randomUUID(),
        timestamp: instant.toISOString(),
        date: dateInTimeZone(instant, this.timeZone),
        inputTokens: normalizedInput,
        outputTokens: normalizedOutput,
        cachedTokens: normalizedCached,
        totalTokens: normalizedInput + normalizedOutput,
        model: String(model || "unknown"),
        source: String(source || "manual"),
        precision: precision === "estimated" ? "estimated" : "exact",
        note: String(note || ""),
        ...(normalizedEventId ? { eventId: normalizedEventId } : {}),
      };
      records.push(record);
      await this.persist(records);
      return record;
    };

    const result = this.writeQueue.then(task, task);
    this.writeQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  summarize(records) {
    const summary = {
      records: records.length,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      exactTokens: 0,
      estimatedTokens: 0,
    };
    for (const record of records) {
      summary.inputTokens += record.inputTokens ?? 0;
      summary.outputTokens += record.outputTokens ?? 0;
      summary.cachedTokens += record.cachedTokens ?? 0;
      summary.totalTokens += record.totalTokens ?? 0;
      if (record.precision === "estimated") summary.estimatedTokens += record.totalTokens ?? 0;
      else summary.exactTokens += record.totalTokens ?? 0;
    }
    return summary;
  }

  async getDay(date = dateInTimeZone(new Date(), this.timeZone)) {
    const records = (await this.readAll()).filter((record) => record.date === date);
    return { date, ...this.summarize(records), entries: records };
  }

  async getRange(startDate, endDate) {
    const records = (await this.readAll()).filter(
      (record) => record.date >= startDate && record.date <= endDate,
    );
    const grouped = new Map();
    for (const record of records) {
      if (!grouped.has(record.date)) grouped.set(record.date, []);
      grouped.get(record.date).push(record);
    }
    const days = [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, dayRecords]) => ({ date, ...this.summarize(dayRecords) }));
    return { startDate, endDate, ...this.summarize(records), days };
  }
}
