---
description: "UWork Next 的帮助与反馈设置页"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-uwork-feedback

[English](README.md) | 中文

## 概述

在「设置」里增加**帮助与反馈**。用户选择分类、描述问题、可选留联系方式、展开预览诊断信息，提交后拿到工单号。面板看不到登录令牌：请求由 Host Remote 发出。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步了解](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用此包

打开**设置 → 帮助与反馈**。先选问题类型——功能出故障、不会用、功能建议、账号与额度、模型或网络很慢、其他；写下你做了什么、发生了什么，联系方式可留空。诊断信息默认附带，可以展开先看一眼再提交，也可以取消勾选；点**提交反馈**后展示控制台操作员能看到工单号。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

该分区注册到 `settings.section` 插槽，order 为 `30`，排在通用设置、模型与 Agent 预设之后，位于设置列表底部。草稿、所选分类与幂等键保存在组件本地状态里；提交失败时三者都保留，重试会拿回同一张工单。诊断信息在浏览器内由 `process.env.DSH_CLIENT_VERSION`、`navigator.platform`、`navigator.language`、UA 与采集时间组成。Host 失败原因各自映射成一句本地化提示，未知失败不会直接展示服务端原文。

</details>

<a id="further-exploration"></a>
## 进一步了解

- [反馈 Host 服务](../../boot/uwork-feedback/README.zh.md) 校验草稿并以当前登录员工身份提交工单。
- [企业账号](../../client/ui-uwork-enterprise/README.zh.md) 在设置里排在本分区之前。

<a id="model-experience"></a>
## 模型体验

无：本设置面板只把表单交给 Host Remote，不增加模型上下文或工具。

#### KV Cache 影响

打开或提交表单不改变模型请求前缀。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- 截图/文件附件、历史工单列表尚未实现。
- 目前只能从「设置」进入；还没有侧栏入口或 `/feedback` 命令。
- 审批、账号变更与额度申请仍走各自原有的设置页。

<a id="dev-note"></a>
### 开发备注

网络失败后表单沿用同一个 `requestId`，只有工单被受理后才换新的幂等键。

网络失败后表单沿用同一个 `requestId`，只有工单被受理后才换新的幂等键。
