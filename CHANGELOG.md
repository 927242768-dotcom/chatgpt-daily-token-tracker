# Changelog

## 1.1.0 - 2026-08-28

- 增加 Edge / Chrome Manifest V3 自动统计扩展。
- 新增 ChatGPT 网页可见消息自动 Token 估算。
- 新增 `eventId` 去重，避免刷新页面重复累计。
- 新增“回填当前对话”功能。
- 新增本机 `/api/track-message` 自动记录接口。
- 将自动写入接口限制为本机访问。
- 增加 ngrok 固定开发域名与 Windows 开机自启支持。
- 增加 Microsoft Store ngrok 别名兼容与项目本地 `bin/ngrok.exe` 方案。
- 增加固定地址自启动修复脚本。
- 增加端到端 API 测试。

## 1.0.0 - 2026-08-27

- 初始 MCP Server。
- 支持每日 / 日期区间 Token 汇总。
- 支持精确 API usage 记录与文本 Token 估算。
- 增加本地仪表盘。
- 增加临时 HTTPS 隧道连接方案。
