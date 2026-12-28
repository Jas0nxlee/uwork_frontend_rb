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

专家广场会选中默认工作区，即使该工作区已改名。工作区同名时，列表显示主目录中能区分各工作区的末尾几级，悬停可查看完整路径。主目录也相同时，再显示工作区短 ID，前缀重复则显示完整 ID。选择其他工作区后，可查看其中的会话并在那里开始对话。默认工作区或所选工作区不可用时，请先选择一个工作区。可按名称、标签或技能查找专家，打开详情查看示例和会话。先召唤，再开始对话。访问企业专家目录需要登录有权限的企业账号。主动查询联网目录，确认版本后再更新。

在已召唤专家的卡片或详情页点击「取消召唤」，核对专家名称后确认。专家会从「已召唤」和会话下拉菜单中移除。选择「保留召唤」可保持原状。重新召唤同一专家后，可以继续之前的对话。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节，点击展开</summary>

面板调用专家服务和工作区控制器。新对话使用所选专家的受管角色。点击示例只在所选工作区填入可编辑的草稿，已有草稿会保留。继续对话时保留原来的会话编号。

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
