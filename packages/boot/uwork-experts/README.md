---
description: "UWork expert library, scoped skills and delegation"
kind: "package-reference"
---

# @deepseek-ai/dsh-uwork-experts

English | [中文](README.zh.md)

## Summary

The UWork desktop bundle supplies six offline experts. Each employee or personal profile summons a role once. Installed revisions support direct conversations and delegation from the main assistant.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Browse offline with `list(false)`, fetch the selected catalog with `list(true)` and confirm the source, expert id and revision with `summon`. The default `online.source` is `oss`. For `enterprise`, set `online.baseUrl` to the sign-in issuer’s HTTPS origin, including any nonstandard port. The Host derives each preset from `template` (default `standard`). An absolute `directory` overrides the profile’s `experts` directory. Without either location, installations last for the Host lifetime. `timeoutMs` bounds catalog operations.

UWork Next selects the enterprise catalog by default. Checking for updates sends the current employee token to `https://pivot.ucas.com.cn:23090/api/client/experts/`. Installing or updating an online expert also requests the selected expert id and revision. Browse and summon bundled experts locally to avoid those requests. Offline receipts store the catalog, pack, issuer origin and a digest of the organization and employee ids without the token.

Call `recall` with the account-specific preset and installed revision to withdraw an idle expert from direct selection and delegation. Busy roles and stale confirmations are rejected. A failed index write restores the previous roster. Session logs and workspace membership survive recall. Summon the same expert to resume its conversations. Online-only packs require a fresh download.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host verifies the catalog schema, each selected digest and the exact skill list. Unmarked receipts always require the OSS signature under the build-pinned key, even when the enterprise catalog is selected. Enterprise downloads use the authenticated connection. Their receipts restore offline only for the original issuer and employee. Switching to OSS leaves those receipts on disk and the roles inactive. Updating an idle role holds each Agent in maintenance until its Sessions rebind under the same preset id and the replacement is saved. Pending input waits for the update or rollback. An activation or storage failure restores the previous composition. Direct Session creation also records the authenticated employee in a local receipt, separate from public content.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Desktop packaging](../../../apps/desktop/packaging/README.md) covers public distribution and signing.
- [Expert plaza](../../client/ui-uwork-experts/README.md) owns selection and confirmation.

<a id="model-experience"></a>
## Model Experience

### Expert persona and skills

#### What the model sees

Each direct or delegated expert receives its installed identity and instructions literally, followed by `Assigned skills: {names}` with comma-separated skill ids. The skill service supplies those skills from the verified pack.

#### Token effect

Only the selected expert adds its variable instructions and skill descriptions. Reading a skill adds its content.

#### KV Cache effect

The role prefix repeats within a revision. Updated instructions or skills can replace earlier request tokens at the next turn.

### Delegating a task

#### What the model sees

The [delegation schema](../../../docs/tool-catalog.md#deepseek-aidsh-uwork-experts) lists the currently summoned roles. The result reads `Started {expert} as {name}`. The child receives the task and returns a separate completion message to the parent.

#### Token effect

The tool is absent for an empty library. Its description and enum grow with the roster. Each launch adds a tool result and an independent child request.

#### KV Cache effect

A roster change can replace earlier tool definitions. Results and completion messages append to the parent history. The child has its own request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The anonymous OSS catalog needs a build with a pinned public catalog key; the enterprise catalog does not. Existing local roles remain available without network access.

<a id="dev-note"></a>
### Dev Note

Keep the stable preset id independent of the revision. Only the deployed template can specify plugin rows.
