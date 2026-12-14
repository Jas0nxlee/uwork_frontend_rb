---
description: "UWork 专家广场"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-uwork-experts

[English](README.md) | 中文

## 概述

专家广场展示本地专家、可联网获取的专家和已召唤的专家。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

选择项目，可按名称、标签或技能查找专家。打开详情可查看示例和会话。先召唤，再开始对话。主动查询联网目录，确认版本后再更新。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节，点击展开</summary>

面板调用专家服务和项目控制器。新对话使用所选专家的受管角色。点击示例只填入草稿，允许修改。继续对话时保留原来的会话编号。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [专家库](../../boot/uwork-experts/README.zh.md)管理角色和经过验证的内容。

<a id="model-experience"></a>
## 模型体验

无。浏览器只选择角色并填写草稿，不组装模型请求。

#### KV Cache effect

打开详情或编辑草稿不改变请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 公开专家提供中英文介绍，其他语言显示英文介绍。

<a id="dev-note"></a>
### 开发备注

取消已被替代的目录请求，面板关闭后忽略旧响应。
