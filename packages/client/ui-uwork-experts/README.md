---
description: "UWork expert plaza"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-uwork-experts

English | [中文](README.zh.md)

## Summary

The Experts panel lists local specialists, online offers and summoned roles.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The panel selects the default workspace, including after a rename. When names match, the list shows the part of the primary directory that distinguishes each workspace. Hover for the full path. Matching paths also show a short workspace ID or the full ID if the prefixes match. Choose another workspace to see its conversations and start chats there. If the default or selected workspace is unavailable, choose a workspace before starting a chat. Search names, tags or skills and open a card for examples and conversations. Summon an expert before starting a conversation. Sign in with an eligible employee account for the company catalog. Check the online catalog explicitly and confirm the displayed revision to update.

Choose **Unsummon** on a summoned card or its detail page and confirm the expert name. The expert leaves the summoned list and the conversation menu. Choose **Keep summoned** to keep the expert active. Summon the same expert again to continue its previous conversations.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The panel uses the generated expert Remote and the workspace controller. Starting a conversation opens the exact managed preset. Selecting an example drafts an editable message in the same workspace and preserves any existing draft. Existing conversations use their original Session ids.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Expert library](../../boot/uwork-experts/README.md) owns roles and verified content.

<a id="model-experience"></a>
## Model Experience

None, as the browser selects a preset and drafts text without assembling model requests.

#### KV Cache effect

Opening a card or editing a draft leaves the request prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Public entries provide Chinese and English descriptions. Other locales show the English descriptions.

<a id="dev-note"></a>
### Dev Note

Cancel superseded catalog requests and ignore replies after disposal.
