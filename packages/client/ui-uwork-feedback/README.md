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

Sign in to your enterprise account and open **Settings → Help & feedback**. Choose a category, describe the issue and optionally add contact details. Diagnostics are included by default. Expand the preview to see the app version, desktop core version when available, platform, language, browser user agent and capture time. Uncheck **Send diagnostics with this report** to omit those fields. **Send feedback** asks the [Host](../../boot/uwork-feedback/README.md#use-this-package) to submit the report under your enterprise account and displays the returned ticket number.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Within one open Settings dialog, each employee in each organization has a separate draft, preview and retry key in memory. These survive navigation and signing in again. The form stays hidden while account verification is pending, unavailable or offline. A successful submission clears that employee’s draft. Closing Settings clears all drafts. Desktop previews and sends the installed version as `appVersion` and the DSH build version as `coreVersion`. Without an installed version, the build version supplies `appVersion` alone.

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

Retrying the same normalized fields reuses the previous `requestId` and capture time. Changing the category, trimmed description, trimmed contact details or diagnostics selection starts a new request. A successful submission resets the key and refreshes the preview.
