---
description: "UWork desktop phone adapter for WeCom"
kind: "package-reference"
---

# @deepseek-ai/dsh-uwork-mobile

English | [中文](README.zh.md)

## Summary

Connect a phone only after the desktop owner opts in. The desktop checks both organization and employee against its identity issuer and revokes access on disable, sign-out, expiration and shutdown.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount with the [desktop bundle](../../bundle/uwork-desktop/README.md). `deviceName` optionally replaces the local hostname, `primary` selects the installed main assistant template and `refreshMs` controls the connected task refresh interval. `getState` returns the safe desktop status. `setEnabled` requires the employee generation shown to the user. The setting does not survive a restart.

During automatic continuation, the phone shows progress and keeps the original turn available to stop. The phone joins the completed segments into one reply. If the turn reaches the output limit with visible reply text, send “继续” in the same conversation to request more text. If the joined reply has no visible text, the phone suggests narrowing the task or switching models on the desktop before retrying.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each opt-in creates a new device id and command history. A matched terminal must verify its own employee credential before any application messages. Socket replacement revokes the previous terminal immediately. The V4 workbench receives up to 100 authorized direct tasks and 60 recent messages per requested task. For a cold task the Host verifies the employee, then reads exact projections without starting an Agent. This covers renames and model or permission changes after the last turn. Expert names decorate phone titles only. A submission requires the original project, Session, managed model and safe workspace permissions with desktop approval. The desktop identity, preset, active Agent and route are checked again immediately before admission. Only the current human turn may be stopped. Desktop installation drains mobile writes before it checks for running tasks.

If the connection drops after the desktop accepts a message, the authorized phone can reconnect during the same opt-in and retry the same command ID. The desktop returns the original receipt without submitting the message twice. It checks the connection and employee authorization again before returning a receipt.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Direct task ownership](../uwork-experts/README.md) records the employee on fresh Sessions.
- [Desktop control](../../client/ui-uwork-mobile/README.md) owns the switch and connection guidance.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the Session controller, which accepts a phone prompt as an ordinary user text message on the existing Agent.

#### KV Cache effect

An accepted prompt appends to the original Session. Browsing or connecting adds no prefix or tool definitions.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Opening a project binds the phone connection and any drafts to that project and its directory. If another project takes the directory, the old connection closes. The phone cannot open the old draft or send a pending message to the new project, even before saving the first draft. Select the intended project and start a new draft. Use the desktop when a workspace has several directories, shares its main directory with another workspace, or starts in a different directory from the conversation.
- If the phone disconnects after the desktop creates a Session but before it accepts the first message, reconnect and resend the draft with a new command id. The original command keeps its receipt. The same desktop opt-in must still own the live blank Session in the original project.
- At the 32-draft limit, a new draft can replace one whose directory now belongs to another project. The desktop keeps drafts that are being sent or whose directory is temporarily unavailable.
- Tasks without employee ownership, archived tasks and delegated children are unavailable on the phone. New expert conversations, file attachments and permission decisions require the desktop.
- Each phone snapshot carries at most 98,304 UTF-16 code units of conversation text, with at most 32,768 per row. For a longer reply the phone marks the omission and shows the end when safe. Read the full reply on the desktop.
- The phone view filters known credential patterns. It may still contain sensitive business text and project paths.

<a id="dev-note"></a>
### Dev Note

Only use the authenticated issuer origin for the relay, directory and phone verification. Stop admission on unknown identity or project state.
