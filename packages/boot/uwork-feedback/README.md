---
description: "Host feedback ticket submission for UWork Next"
kind: "package-reference"
---

# @deepseek-ai/dsh-uwork-feedback

English | [中文](README.zh.md)

## Summary

The Host validates feedback drafts and submits tickets under the signed-in employee’s identity. The Client receives only a ticket summary or a failure reason.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Load this service after `uworkIdentity` in the [UWork desktop bundle](../../bundle/uwork-desktop/README.md). Set `apiBaseUrl` to the same HTTPS origin as the enterprise identity issuer. Startup rejects other origins, credentials, paths, queries and fragments. The default bundle sends feedback to `https://pivot.ucas.com.cn:23090/api/me/feedback` and refuses redirects.

Only **Send feedback** starts a submission. The Host sends a bearer token in the authorization header. The JSON body contains a random request ID, category, description (up to 10,000 UTF-16 code units) and optional contact details (up to 200). Diagnostics are included by default. Unchecking **Send diagnostics with this report** omits both the app and desktop core versions, platform, language, browser user agent and capture time. The other fields and authentication are unchanged.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`ctx.uworkFeedback.submit(draft, signal)` compares `draft.expectedGeneration` with the account generation supplied by `ctx.uworkIdentity.withSession` before sending. A stale generation blocks the request. The generation stays local. Offline verification returns a network failure so the user can wait for automatic recovery. The HTTP deadline (`timeoutMs`, 15 seconds by default) includes reading the reply and excludes account verification. Each diagnostic field is limited to 400 UTF-16 code units. Other diagnostic fields are discarded. The Host stops reading at the first chunk exceeding the 64 KiB response limit. Unloading cancels pending submissions and waits for settlement.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Desktop form](../../client/ui-uwork-feedback/README.md) owns the draft, the diagnostics preview and the ticket display.
- [Enterprise identity](../../credentials/uwork-enterprise/README.md) supplies the session this service posts under.

<a id="model-experience"></a>
## Model Experience

None, as this package adds no tools, model messages or session content.

#### KV Cache effect

This package does not change model request prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The console must expose `POST /api/me/feedback`; an older console answers 404 and the form reports a server failure.
- Screenshots, attachments and a phone/WeCom notification for new tickets are not implemented.
- Rate limiting is enforced by the console per account; the Host does not retry a rate-limited submission.

<a id="dev-note"></a>
### Dev Note

The console assigns the ticket ID. If the response is lost, ticket creation is uncertain. The form reuses the request ID when retrying an unchanged draft so the console can recognize the request.
