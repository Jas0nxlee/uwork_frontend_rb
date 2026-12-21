---
description: "Signed UWork Next downloads"
kind: "package-library"
---

# @deepseek-ai/dsh-uwork-distribution

English | [中文](README.zh.md)

## Summary

Verify signed updates and expert catalogs before activating public content. Use a different Ed25519 key for each channel. The publisher cannot redirect a client to another OSS host.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Use `verifyRelease` with bounded bytes from `downloadPublic`. The release must list the three supported targets and the local preview product. Select one with `selectInstaller`. Use `verifyDocument` and the expert-specific schema for public catalog metadata. For the enterprise catalog, the caller must check that the HTTPS URL belongs to the identity issuer before passing the employee token to `downloadAuthorized`. It omits cookies, refuses redirects, cancels oversized responses and returns only the HTTP status and an optional error code for refusals.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Signature verification covers the original serialized release object. A build pins public keys through the package bundler. An unset key prevents activation. Public downloads omit credentials, refuse redirects, limit decoded bytes and compute SHA-256 while streaming.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Desktop packaging](../../../apps/desktop/packaging/README.md)
- [OSS publisher](../../../.github/scripts/uwork-oss/publisher.mjs)

<a id="model-experience"></a>
## Model Experience

None, as signature checks and transfers add no model input.

#### KV Cache effect

No request prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Rotation requires installing a build containing the new public verification key. A publisher cannot change the key through a manifest.

<a id="dev-note"></a>
### Dev Note

The manifest verifier and publication order adapt the UWork Enterprise MIT implementation. The license files in this package cover the original code.
