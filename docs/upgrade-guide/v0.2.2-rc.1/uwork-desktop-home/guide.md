---
kind: upgrade-guide
description: "The UWork desktop distribution uses an isolated home, browser storage and external URL scheme."
---

# UWork desktop installation identity

English | [中文](guide.zh.md)

## Change

This fork's desktop distribution is named UWork Next Preview. Its Harness home is `~/.uwork/harness-preview`, replacing Desktop's implicit `~/.dsh` default. Electron, its development launcher and the bundled CLI always use that product home and ignore an inherited `DSH_HOME`; only the product-scoped `DSH_DESKTOP_HOME` overrides it. A separately installed upstream dsh keeps its own `~/.dsh` default and `DSH_HOME` handling. Electron browser storage is isolated under `UWork Next Preview`, and the external open URL is `uwork-next://open`. Model shells run by UWork Next expose `DSH_HOME` as the running Harness's UWork Next home, so a separately installed dsh command launched there uses that home; run it from a regular terminal, or set `DSH_HOME` explicitly, to address its own data.

Existing `.dsh`, old UWork data, browser sessions and credentials are not copied automatically. Separately installed npm dsh keeps its existing defaults. Runtime package versions and Session formats are unchanged.

## Migration

1. Start UWork Next Preview and configure or sign in to providers in its isolated profile. Keep existing applications and data available while evaluating it.
2. If another home is intentionally required for UWork Next, set `DSH_DESKTOP_HOME` explicitly before starting the application, its development launcher or its bundled CLI. An inherited `DSH_HOME`, such as the `~/.dsh` exported by another Harness installation, does not redirect UWork Next. Do not share one writable home between incompatible runtimes.
3. Update desktop-opening integrations to use `uwork-next://open`. The private renderer resource protocol remains unchanged.
4. Confirm new profile data appears under `.uwork/harness-preview/profiles/desktop`; retain old directories for any later explicit import.
