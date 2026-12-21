---
description: "UWork 专家库、专属技能与任务委派"
kind: "package-reference"
---

# @deepseek-ai/dsh-uwork-experts

[English](README.md) | 中文

## 概述

UWork 桌面版预置六位离线专家。每名员工和个人配置可分别召唤专家，召唤后可直接对话，也可由主助手委派任务。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

`list(false)` 浏览本地专家，`list(true)` 查询选定的在线目录。调用 `summon` 时确认来源、专家编号和版本。`online.source` 默认为 `oss`。选择 `enterprise` 时，`online.baseUrl` 必须与登录服务的 HTTPS 源地址一致，包括非默认端口。`template` 默认为 `standard`。`directory` 可用绝对路径覆盖当前配置下的 `experts` 目录。两者均无可用目录时，安装只在本次运行中保留。`timeoutMs` 限制请求时长。

UWork Next 默认使用企业专家目录。主动检查更新时，客户端将当前员工令牌发送至 `https://pivot.ucas.com.cn:23090/api/client/experts/`。安装或更新在线专家时还会请求选定的专家编号和版本。仅在本地浏览和召唤预置专家不会发起这些请求。离线回执保存目录、专家包、登录服务源地址和组织与员工编号的摘要，不保存令牌。

调用 `recall` 时提供当前账号的预设标识和已安装版本。召回后，专家不再出现在可选和可委派的名单中。正在执行或排队的任务会阻止召回，过期的确认也会被拒绝。写入安装索引失败时恢复原名单。原会话记录和工作区关联保留，重新召唤同一专家后可继续对话。仅在线提供的专家需要重新下载。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节，点击展开</summary>

主机验证目录结构、所选包的摘要和技能清单。即使当前选择企业目录，未标注来源的安装回执也始终使用构建时固定的 OSS 公钥验签。企业通道通过已认证的连接下载专家，仅允许原登录服务下的原员工账号离线恢复。切换到 OSS 后，企业安装回执保留在磁盘上，对应专家暂停使用。专家空闲时才更新。所有相关智能体进入维护状态，沿用原角色编号和会话，保存新版或回退完成后才处理排队的新消息。激活或保存失败时恢复旧版。新建直聊会话时，主机单独记录已登录的员工归属，不将其放入公开包。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [桌面打包](../../../apps/desktop/packaging/README.zh.md)介绍公开分发和签名。
- [专家广场](../../client/ui-uwork-experts/README.zh.md)负责选择和确认。

<a id="model-experience"></a>
## 模型体验

### 专家身份和技能

#### 模型看到什么

直聊和受委派的专家都收到已安装的身份说明和指令原文，随后是 `Assigned skills: {names}`，其中技能编号以逗号分隔。技能服务从已验证的包中提供这些技能。

#### Token 影响

仅所选专家增加对应的身份说明、指令和技能描述。读取技能时再加入正文。

#### KV Cache 影响

同一版本的角色前缀保持稳定。更新指令或技能可能在下一轮替换之前的请求内容。

### 委派任务

#### 模型看到什么

[委派工具定义](../../../docs/tool-catalog.zh.md#deepseek-aidsh-uwork-experts)列出当前已召唤专家。工具返回 `Started {expert} as {name}`。子会话接收任务，完成后另发消息给主会话。

#### Token 影响

未召唤专家时不提供该工具。描述和枚举随专家数量增加。每次委派增加工具结果和独立的子请求。

#### KV Cache 影响

名单变化可能替换之前的工具定义。结果和完成消息追加到主会话，子会话使用独立的请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 匿名 OSS 目录需要构建时固定验签公钥；企业目录不需要。断网后仍可使用已安装和预置的本地专家。

<a id="dev-note"></a>
### 开发备注

角色编号与版本号分开管理。只有本地部署的模板可以指定插件列表。
