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

打开**设置 → 帮助与反馈**，选择分类、描述问题并按需填写联系方式。默认附带诊断信息，展开后可预览应用版本、系统平台、语言、浏览器标识与采集时间。取消勾选**附带诊断信息**即可省略这些字段。点击**提交反馈**后，[Host](../../boot/uwork-feedback/README.zh.md#use-this-package) 会以你的企业账号提交工单，表单会显示返回的工单号。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

该分区注册在 `settings.section` 插槽，排序值为 `30`。表单在内存中保留草稿与诊断预览，直到提交成功或关闭面板。提交失败会保留草稿并显示本地化提示，不展示服务端的原始错误响应。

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

重试时，如果规范化后的字段不变，表单会复用上次的 `requestId` 和采集时间。分类、去除首尾空白后的描述或联系方式、诊断勾选状态有变化时，表单会生成新请求。提交成功后会重置请求 ID 并刷新预览。
