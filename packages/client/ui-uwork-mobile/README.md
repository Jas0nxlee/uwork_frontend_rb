---
description: "Mobile control in UWork settings"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-uwork-mobile

English | [中文](README.zh.md)

## Summary

The desktop owner controls WeCom access from Settings. The panel displays the computer name and connection phase.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Sign in to an enterprise account, open **Settings → Mobile control** and turn on **Allow access from WeCom**. In the WeCom workbench select the same computer. Review the visible project paths, titles and conversation text before enabling access. Disable the switch to disconnect the phone.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The panel polls the generated Remote while open. Mutation requests include the displayed account generation. Navigating away discards stale responses and leaves the user's choice active for the current application process.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Mobile service](../../boot/uwork-mobile/README.md) verifies the employee and owns relay cleanup.

<a id="model-experience"></a>
## Model Experience

None, as the settings panel displays status and changes connection consent only.

#### KV Cache effect

Inspecting or switching access leaves model request prefixes unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- This panel does not modify the WeCom workbench. The phone requires a compatible workbench and an online desktop.

<a id="dev-note"></a>
### Dev Note

Keep credentials, pairing material and transport errors off the settings surface.
