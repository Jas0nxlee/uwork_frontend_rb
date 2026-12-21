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
    previous: "2026-11-25-latest-reminder-source"
    after: "106aef1f105823cb0716e3cfbf8ee8d3297baca231877835bcbc6c81bb665233"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "fa61d9a6df27c9a7e8b3ecc7bc9ae669409ebf6af308c6cf70c7ea6ed14eb906"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "3196107d51c5a614cbd913d5a8e80fb0cddd01ad83fab79141becbfb96b5b1bd"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "c47a2858b4c9f660bf04654e09fc6acf316cbb20202c1779a7ce40519f483917"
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
