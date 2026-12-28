---
description: "UWork 桌面端的企微手机远控服务"
kind: "package-reference"
---

# @deepseek-ai/dsh-uwork-mobile

[English](README.md) | 中文

## 概述

电脑端主动开启后才允许手机连接。主机向登录服务核对组织和员工，关闭开关、退出账号、凭据过期或关闭应用时立即撤销访问。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

通过[桌面组合](../../bundle/uwork-desktop/README.zh.md)加载。`deviceName` 可替换本机名称，`primary` 指定主助手模板，`refreshMs` 控制已连接设备的任务刷新间隔。`getState` 只返回安全状态，`setEnabled` 要求操作时显示的员工登录代次。重启后默认关闭。

自动续写时，手机会显示进度，仍可停止当前任务。手机会将已生成的各段合并为一条回复。如果本轮因达到输出上限而结束，可在原对话发送“继续”，让模型接着输出。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节，点击展开</summary>

每次开启都重新生成设备编号和指令记录。手机匹配后需单独验证员工身份，通过后才收发应用消息。替换连接时立即撤销旧终端。企微 V4 页面最多收到 100 条授权直聊任务，每个查看的任务最多返回近期 60 条消息。对于未载入的任务，先核对员工归属，再读取最新记录，不启动智能体。这包含最后一轮之后的改名、模型和权限变更。仅手机标题加专家名前缀。发送前核对原项目、会话、托管模型和需要电脑审批的工作区权限，写入前再次检查身份、角色、智能体和模型路由。只能停止当前人工发起的执行。桌面升级先等待已接收的手机写入完成，再检查运行中的任务。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [直聊任务归属](../uwork-experts/README.zh.md)记录新建会话时的员工。
- [电脑端开关](../../client/ui-uwork-mobile/README.zh.md)提供连接指引和状态。

<a id="model-experience"></a>
## 模型体验

间接影响。会话控制器将手机提交的内容作为普通用户文字消息交给原智能体。

#### KV Cache effect

已接收的消息追加到原会话。连接或浏览不增加请求前缀和工具定义。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 手机通过单个目录识别项目。工作区有多个目录、与其他工作区共用主目录，或当前主目录与对话创建时的目录不一致时，请在电脑端操作。
- 无员工归属的任务、已归档任务和委派子任务不在手机展示。新建专家对话、添加附件和处理审批需要使用电脑。
- 手机每次同步的对话文字最多为 98,304 个 UTF-16 码元，每行最多 32,768 个。超长回复会标明内容有省略，并在能安全显示时保留末尾。完整回复请在电脑上查看。
- 手机视图会过滤已知的凭据格式，但仍可能包含敏感业务文字和项目路径。

<a id="dev-note"></a>
### 开发备注

中继、设备目录和手机验证只使用当前登录服务的源地址。身份或项目状态不明时停止接收操作。
