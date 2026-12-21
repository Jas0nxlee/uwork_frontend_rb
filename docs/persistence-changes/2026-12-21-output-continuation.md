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
## Compatibility

The writer uses an ordinary user/message with text content. Existing readers preserve a nonempty source kind and its text as context. No new inbox item, developer message or executable action is introduced. The shared source union also occurs in the inbox, developer and title request types. New readers retain prior sources and only schedule a continuation from a live provider finish.

<a id="verification"></a>
## Verification

The agent-loop loop.spec.ts suite passes 91 tests, including interrupted admission, tool safety and manual follow-up. Keyless max-tokens snapshots cover the automatic step and existing SDK behavior.

<a id="dev-note"></a>
## Dev Note

None.
