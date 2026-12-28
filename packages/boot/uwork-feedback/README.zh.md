---
description: "UWork Next 的 Host 反馈工单提交服务"
kind: "package-reference"
---

# @deepseek-ai/dsh-uwork-feedback

[English](README.md) | 中文

## 概述

Host 校验反馈草稿，以当前登录员工的身份提交工单。Client 只接收工单摘要或失败原因。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步了解](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用此包

在 [UWork 桌面 bundle](../../bundle/uwork-desktop/README.zh.md) 中，将本服务加载在 `uworkIdentity` 之后。`apiBaseUrl` 必须与企业身份签发服务的 HTTPS 源相同。配置中含有不同源、凭据、路径、查询或片段时，服务拒绝启动。默认配置将反馈发送到 `https://pivot.ucas.com.cn:23090/api/me/feedback`，不跟随重定向。

只有点击**提交反馈**才会发起请求。Host 在授权请求头中携带登录令牌。JSON 正文包含随机请求 ID、分类、问题描述（最多 10,000 个 UTF-16 码元）和可选联系方式（最多 200 个码元）。默认附带诊断信息。取消勾选**附带诊断信息**后，应用版本、桌面内核版本、系统平台、语言、浏览器标识与采集时间均不发送，其他字段和身份验证不变。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`ctx.uworkFeedback.submit(draft, signal)` 在发送前核对 `draft.expectedGeneration` 与 `ctx.uworkIdentity.withSession` 提供的账号代次。代次失效时拒绝发送。代次仅用于本地核对。离线验证返回网络错误，以便用户等待自动恢复。HTTP 超时（`timeoutMs`，默认 15 秒）包含读取响应的时间，账号验证单独计时。每个诊断字段最多 400 个 UTF-16 码元，其他诊断字段会被丢弃。读取响应时一旦累计超过 64 KiB，Host 就会停止读取。插件卸载时会取消尚未完成的请求，等它们结束后再退出。

</details>

<a id="further-exploration"></a>
## 进一步了解

- [桌面端表单](../../client/ui-uwork-feedback/README.zh.md) 负责草稿、诊断预览与工单号展示。
- [企业身份](../../credentials/uwork-enterprise/README.zh.md) 提供本服务提交时使用的会话。

<a id="model-experience"></a>
## 模型体验

无：本包不增加工具、模型消息或会话内容。

#### KV Cache 影响

本包不改变模型请求前缀。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- 控制台需要提供 `POST /api/me/feedback`；旧版控制台返回 404，表单会报告服务端失败。
- 截图附件、以及新工单的手机/企业微信通知尚未实现。
- 限流由控制台按账号执行；Host 不会自动重试被限流的提交。

<a id="dev-note"></a>
### 开发备注

工单 ID 由控制台分配。如果响应丢失，工单可能已创建。重试同一份草稿时，表单复用请求 ID，便于控制台识别重复请求。
