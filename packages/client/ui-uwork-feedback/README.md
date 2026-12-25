---
description: "Help and feedback settings for UWork Next"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-uwork-feedback

English | [中文](README.zh.md)

## Summary

Adds **Help & feedback** to Settings. The user picks a category, describes the problem, optionally leaves a contact line, previews the diagnostics, and receives a ticket number. The panel never sees the sign-in token: the Host Remote owns the request.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Open **Settings → Help & feedback**. Choose what the report is about — something is broken, how do I use it, a feature suggestion, account or quota, model or network is slow, or something else. Write what you did and what happened; the contact line is optional. Diagnostics are attached by default and can be expanded to read before sending, or switched off. **Send feedback** returns a ticket number that the console's operator sees.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The section registers in the `settings.section` slot at order `30`, after general settings, models and agent presets, so it sits at the bottom of the settings list. It keeps the draft, the selected category and an idempotency key in local state; a failed submission keeps all three so a retry returns the same ticket. Diagnostics are built in the browser from `process.env.DSH_CLIENT_VERSION`, `navigator.platform`, `navigator.language`, the user agent and the capture time. Host failure reasons are mapped to one localized sentence each, and an unknown failure never shows a raw server message.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Feedback Host service](../../boot/uwork-feedback/README.md) validates the draft and posts the ticket under the signed-in employee.
- [Enterprise account](../../client/ui-uwork-enterprise/README.md) sits above this section in Settings.

<a id="model-experience"></a>
## Model Experience

None, as the settings panel sends a form to the Host Remote and contributes no model context or tools.

#### KV Cache effect

Opening or submitting the form leaves model request prefixes unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Screenshots, file attachments and a list of earlier tickets are not implemented yet.
- The section is reachable only from Settings; there is no sidebar entry or `/feedback` command.
- Approvals, account changes and quota requests still go through their own settings pages.

<a id="dev-note"></a>
### Dev Note

The form reuses the same `requestId` after a network failure and mints a new one only after a ticket is accepted.

The form reuses the same `requestId` after a network failure and mints a new one only after a ticket is accepted.
