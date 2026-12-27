---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-output-continuation

[English](2026-12-21-output-continuation.md) | 中文

## 概述

模型输出截断后，自动接纳的续写提示使用 output-continuation 来源。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-output-continuation
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "a4c859e2420f5dc4f9606d37638af30337d3723b0ca548ad8606d4dfccf3cf70"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "abdd1a433c4676cf149f02f7120693f2687bb4546bb24cd62c0cf6d3ab4a43b9"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "0334b6f545f004c5bc0817fe93b3e8a23a59191678e65538639ccc93ff1833ea"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "11815a68e474c065b388ade7b0fec071c071fadeb5e2f6fa2eba2ad600623162"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

写入端使用普通 user/message 和文本内容。原有读取端会保留非空来源标识及其文本上下文。续写不新增收件箱条目、开发者消息或可执行操作。共享的来源联合类型也用于收件箱、开发者消息和标题请求。新读取端保留既有来源，仅根据实时模型结束原因安排续写。

<a id="verification"></a>
## 验证

agent-loop 的 loop.spec.ts 共 91 项测试通过，覆盖接纳中断、工具调用和手动继续。max-tokens 无密钥快照覆盖自动续写和既有 SDK 行为。

<a id="dev-note"></a>
## 开发备注

无。
