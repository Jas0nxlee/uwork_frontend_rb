---
description: "UWork Next 下载签名校验"
kind: "package-library"
---

# @deepseek-ai/dsh-uwork-distribution

[English](README.md) | 中文

## 概述

校验公开下载的升级包和专家目录后再启用。两条通道各用一把 Ed25519 密钥。发布方不能通过清单改变客户端的 OSS 主机。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

用 `downloadPublic` 限制下载大小，交给 `verifyRelease` 校验。清单必须包含 Next 预览版产品和三种目标平台。`selectInstaller` 选择本机安装包。公开专家目录使用 `verifyDocument` 和专用字段校验。访问企业专家目录时，调用方必须先确认 HTTPS 地址与身份签发方同源，再将员工令牌传给 `downloadAuthorized`。该函数不带 Cookie，拒绝跳转，取消超限响应，访问被拒时只返回 HTTP 状态码和可选错误码。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节，点击展开</summary>

验签使用原始 release 对象的序列化内容。构建时由打包器固定公钥，缺少公钥时拒绝启用。公开下载不带凭据，拒绝跳转，限制解码后的大小并在传输时计算 SHA-256。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [桌面打包](../../../apps/desktop/packaging/README.zh.md)
- [OSS 发布脚本](../../../.github/scripts/uwork-oss/publisher.mjs)

<a id="model-experience"></a>
## 模型体验

无，签名校验和传输不增加模型输入。

#### KV Cache effect

请求前缀不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 轮换密钥需要安装包含新公钥的版本，发布方无法通过清单更换公钥。

<a id="dev-note"></a>
### 开发备注

清单校验和发布顺序改编自采用 MIT 许可的 UWork 企业版，本包中的许可文件覆盖原始代码。
