---
description: "UWork 设置中的手机远控"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-uwork-mobile

[English](README.md) | 中文

## 概述

电脑端用户在设置中控制企业微信访问，面板显示本机名称和连接状态。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

登录企业账号，打开**设置 → 手机远程控制**。确认手机可查看的项目路径、标题和对话文字后，开启**允许通过企业微信连接**，在企微工作台选择同一台电脑。关闭开关即可断开手机。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节，点击展开</summary>

面板打开期间通过生成的接口查询状态。开关请求携带界面显示的登录代次。离开面板时丢弃过期响应，本次启动期间保留用户选择。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [手机远控服务](../../boot/uwork-mobile/README.zh.md)核对员工并清理中继连接。

<a id="model-experience"></a>
## 模型体验

无。设置面板只显示状态并变更连接授权。

#### KV Cache effect

查看或切换访问权限不会改变模型请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 此面板不修改企微工作台。手机需要兼容的工作台版本，电脑需要在线。

<a id="dev-note"></a>
### 开发备注

设置界面不展示凭据、配对数据和底层连接错误。
