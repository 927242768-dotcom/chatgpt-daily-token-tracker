import { getEncoding } from "js-tiktoken";

// GPT-4o/5 系列使用的现代编码族。这里用于“文本估算”，不是 ChatGPT 官方计费数据。
const encoding = getEncoding("o200k_base");

export function estimateTextTokens(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  return encoding.encode(text).length;
}

export function estimateConversationTokens({ inputText = "", outputText = "" }) {
  return {
    inputTokens: estimateTextTokens(inputText),
    outputTokens: estimateTextTokens(outputText),
  };
}
