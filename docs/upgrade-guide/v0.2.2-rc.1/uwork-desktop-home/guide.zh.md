---
kind: upgrade-guide
description: "UWork 桌面发行使用独立的数据根、浏览器存储和外部 URL 协议。"
---

# UWork 桌面安装身份

[English](guide.md) | 中文

## 变更

此 fork 的桌面发行名为 UWork Next Preview。其 Harness 数据根为 `~/.uwork/harness-preview`，替代 Desktop 隐式的 `~/.dsh` 默认值。Electron、其开发启动器和捆绑 CLI 始终使用该产品数据根，并忽略继承来的 `DSH_HOME`；只有产品作用域的 `DSH_DESKTOP_HOME` 可以覆盖它。单独安装的上游 dsh 保留自己的 `~/.dsh` 默认值和 `DSH_HOME` 处理方式。Electron 浏览器存储隔离在 `UWork Next Preview` 下，外部打开 URL 为 `uwork-next://open`。UWork Next 运行的模型 shell 将 `DSH_HOME` 暴露为正在运行的 Harness 的 UWork Next 数据根，因此在其中执行单独安装的 dsh 命令会使用该数据根；要操作它自己的数据，请从普通终端运行，或显式设置 `DSH_HOME`。

已有 `.dsh`、旧 UWork 数据、浏览器会话和凭证不会自动复制。单独安装的 npm dsh 保留已有默认值。运行时包版本和 Session 格式不变。

## 迁移

1. 启动 UWork Next Preview，在独立 profile 中配置或登录模型提供方。评估期间保留已有应用和数据。
2. 如确需为 UWork Next 指定其他数据根，在启动应用、其开发启动器或捆绑 CLI 前显式设置 `DSH_DESKTOP_HOME`。继承来的 `DSH_HOME`（例如另一套 Harness 安装导出的 `~/.dsh`）不会改变 UWork Next 的数据根。不兼容的运行时不要共用可写数据根。
3. 将桌面打开集成更新为 `uwork-next://open`。私有 Renderer 资源协议不变。
4. 确认新 profile 数据出现在 `.uwork/harness-preview/profiles/desktop` 下；保留旧目录，供后续显式导入。
