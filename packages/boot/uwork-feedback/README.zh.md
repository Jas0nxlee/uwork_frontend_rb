---
description: "UWork Next 的 Host 反馈工单提交服务"
kind: "package-reference"
---

# @deepseek-ai/dsh-uwork-feedback

[English](README.md) | 中文

## 概述

UWork Next「帮助与反馈」表单的 Host 半边。Client 通过生成的 Remote 发送草稿；本服务负责校验，从 `uworkIdentity` 取当前登录员工的会话，然后把一条工单向控制台提交。账号令牌只留在 Host 回调里。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步了解](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)


<a id="use-this-package"></a>
## 使用此包

随 [UWork 桌面 bundle](../../bundle/uwork-desktop/README.zh.md) 在 `uworkIdentity` 之后挂载。`apiBaseUrl` 填控制台源站，例如 `https://pivot.ucas.com.cn:23090`；只接受纯 HTTPS 源站，接口固定为 `/api/me/feedback`。`timeoutMs` 限制单次提交（含响应体读取）的时长。

`ctx.uworkFeedback.submit(draft, signal)` 接收客户端生成的 `requestId`、`bug` / `usage` / `suggestion` / `account` / `model` / `other` 之一、≤10,000 字的描述、可选联系方式和可选诊断信息。用同一 `requestId` 重试会拿回同一张工单，响应丢失也不会建第二条。返回工单号、状态、分类、id 与创建时间。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

服务在 `ctx.uworkIdentity.withSession` 内发起 POST，因此登录过期或被撤销会先得到 `identity` 失败，不会建单。超长草稿在本机就直接拒绝；诊断信息中键名像凭据的字段在发送前丢弃。控制台状态映射为安全原因：`identity`(401/403)、`invalid`(400/422)、`rate-limited`(429)、`server`(其他非 2xx 或回复格式不对)，传输失败映射为 `network`、`timeout` 或 `cancelled`。没有从控制台拿到格式正确的工单，就不会报告成功。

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

工单号由控制台生成；本包只发草稿并读回摘要。
