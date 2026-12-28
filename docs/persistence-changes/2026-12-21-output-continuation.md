---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-21-output-continuation

English | [中文](2026-12-21-output-continuation.zh.md)

## Summary

Adds output-continuation as the source of an automatically admitted user-role reminder after an output cutoff.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The writer uses an ordinary user/message with text content. Existing readers preserve a nonempty source kind and its text as context. No new inbox item, developer message or executable action is introduced. The shared source union also occurs in the inbox, developer and title request types. New readers retain prior sources and only schedule a continuation from a live provider finish.

<a id="verification"></a>
## Verification

The agent-loop loop.spec.ts suite passes 91 tests, including interrupted admission, tool safety and manual follow-up. Keyless max-tokens snapshots cover the automatic step and existing SDK behavior.

<a id="dev-note"></a>
## Dev Note

None.
