---
title: UWork Desktop 合并 DSH 0.4.0-rc.1 上游集成报告
owner: gkhy
status: active
updated: 2026-12-28
tags: [uwork, desktop, upstream, merge, verification]
x-work-item: UWK-10
x-baseline: UWork master before the merge
x-upstream: dsh-v0.4.0-rc.1
---

# UWork Desktop 合并 DSH 0.4.0-rc.1 上游集成报告

## 范围与开工复核

本报告记录在独立干净工作区 `/Users/xin/orca/workspaces/desktop/desktop-dsh-upstream-rc1`、分支 `ModestXin/desktop-dsh-upstream-rc1` 上真实合并 upstream `deepseek-ai/deepseek-harness` 的 `dsh-v0.4.0-rc.1` 及回归结果。开工时工作区干净、`HEAD` 与 `Jas0nxlee/uwork_frontend_rb` 的 `master` 相同，且等于本地记录的 UWork 合并前基线；远端复核得到 `deepseek-ai/deepseek-harness` 的 `HEAD`、`refs/heads/master` 与标签 `dsh-v0.4.0-rc.1` 指向同一合并上游提交，与任务预期一致。精确对象 ID 可按文末命令从 Git 历史复取。`botOwner` 沿用 Orca 工作区上下文，未修改个人 Bot 原工作区、PR 3 与 PR 4。

## 合并提交与祖先核验

- 合并提交：PR #5（`https://github.com/Jas0nxlee/uwork_frontend_rb/pull/5`）的第二层提交，提交说明以 `Merge commit` 开头并引用第二亲与 `ModestXin/desktop-dsh-upstream-rc1`；精确 SHA 可由 `git log --merges -1 --format=%H` 取得。
- 双亲：第一亲是合并前 UWork 基线（合并前 `HEAD` 与目标 `origin/master` 一致，等于本地备份分支 `backup/before-upstream-rc1-merge`），第二亲是标签 `dsh-v0.4.0-rc.1` 指向的上游提交；`git show -s --format='%H%n%P' HEAD` 复核出两个亲，`git rev-list --parents -n1 HEAD` 得到三列（提交加两亲）。
- 祖先：`git merge-base --is-ancestor` 同时通过标签 `dsh-v0.4.0-rc.1` 与 UWork 合并前基线两个祖先检查；合并后 `git merge-base HEAD dsh-v0.4.0-rc.1` 等于上游提交本身。
- 工作树：`git status --porcelain=v1` 为空；`git diff --check` 通过；本地保留了合并前备份分支 `backup/before-upstream-rc1-merge`。
- 规模：相对 UWork 合并前基线累计 5262 个文件变化（157393 行新增、81134 行删除，包含上游基线历史差异）；相对上游 `dsh-v0.4.0-rc.1`，`git rev-list --left-right --count origin/master...HEAD` 显示左侧（目标 master）落后 0、右侧领先 875。

## 冲突与模块策略

真实 `git merge --no-ff` 进入 108 个冲突路径，逐模块处理策略如下：

| 模块 | 保留的 UWork 定制与上游适配 |
| --- | --- |
| Desktop 打包与发布（`apps/desktop`、`apps/desktop-publisher`） | 保留 UWork Next `dshDesktopProduct` 与独立 feed/origin/artifactStem 校验，同时吸收上游 Win ARM64、`target`/`desktopTargetPlatform` 抽象、`win-unpacked`/`win-arm64-unpacked` 路径、`prepare-windows-installer.ps1` 参数、`desktopUpdatePayloadFilename` 的 `win-*` 判断和 `desktopPublicationSummary` 无 Git tag 行的上游行为；`apps/desktop/package.json`、`apps/desktop-host/package.json`、`ui-model-selection` 的 inject 合并为上游 `dsh-client-commands` 加 UWork `ui-conversation` 与 `credentials-local`。桌面更新确认保留 UWork `nextUpdateTitle`/`nextWaitForIdle` 键与 `desktopUpdateWarning` 提示，锁定后仍有活动任务在 UWork Next 发行下抛出 `DesktopUpdatePreparationError`（上游已移除 `tasks-changed` 失败种类，映射到 `tasks-unavailable` 并携带 `nextWaitForIdle` 文案）；保留 `stillActive !== null` 的 `preparingRestart` 语义。 |
| Desktop 更新任务控制（`apps/desktop-host/src/update-tasks.ts`、`tests/host-update-tasks.spec.ts`） | 保留 `uwork-mobile/write` 准入锁与 phone 写入排空，叠加到上游新增的 `desktopActiveWork`（`'session' \| 'background' \| null`）与有界 `REQUEST_DRAIN_MS`/`IDLE_GRACE_MS` 实现；测试断言由布尔改为 `'session'`。 |
| 会话与模型（`api/session-controller`、`api/settings-controller`） | 保留 UWork `initialModel` 与 `resetSelection` 校验、`requirePromptModel`、`queueText`/`api-session/creating`，同时采用上游 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 取代旧 `workspace.path`、`SessionSearchFrame` 流式搜索与 `auxiliary-model` 目录合并；`session-models.host.spec.ts` 适配新 `AgentFactory.start(ownerCtx, {kind:'create'})` 接口；移除了不再使用的 `WorkspaceId` 导入。 |
| 客户端 UI（`ui-chat`、`ui-conversation`、`ui-model-selection`、`ui-settings-models`、`ui-sidebar-right`、`ui-sidebar`、`ui-workspace`、`ui-agent-preset`） | 保留 UWork 输出续写（`message.continuation.*`、`hasAssistantReplyContent`、`TurnMaxTokensNodeView`）、模型预览（`preview.group`、`previewOption`、`routable`）、`allowDraft` 阻塞语义、专家 `switchPreset`/`preserveSelection` 与 `uwork-expert-` 跳过规则、`automaticModelMetadata`；同时采用上游 `remote:session` 冒号服务键、`pickerGroups`、`sidebar.frame` HOC 透传、`SearchResultItem` 拆分到独立文件、`InputBar` 成功续写/`resumeQueue`、`SidebarRightTabNavigation extends TabNavigation`、`ui-model-selection` 的 `catalog.load()` 与 `releases` 清理。`ui-sidebar` 快照按新结构重新生成。`InputBar` 中把残留的 `disabled` 引用改为 `submitDisabled`。`ui-model-selection` 的 `ModelSelect.tsx` 将 UWork 预览分支与上游 `pickerGroups` 合并。 |
| UWork 专属包（`uwork-*`、`native-authorization`、`ui-uwork-*`） | 保留全部企业身份、网关、专家、公司市场、移动端、受管模型与展示层包；`uwork-mobile` 的 `Workspace.path`/`status()` 用法改为 `environments.mainDirectory(defaultEnvironmentId)` 与 `environments.unavailable(...)`；客户端 `ctx.inject(['remote.<name>'])` 迁移为上游 colon 形式 `remote:<name>`；19 个 UWork 包版本从 `0.3.0-rc.4` 提升到根版本 `0.4.0-rc.1` 以满足约束门禁；`ui-uwork-experts/tests/workspace.client.spec.tsx` 补 `defaultEnvironmentId`。 |
| 持久化、文档与目录（`docs/*`、`packages/extensions/*`、`pnpm-lock.yaml`） | 生成器重新生成 `docs/capability-seams*`、`docs/config-catalog*`、`docs/persistence-catalog*`、`docs/persistence-schema.json`、`docs/tool-catalog*`、`docs/subsystems/*`、`cordis-host-runner/api-catalog.ts`、`cordis-client-runner/api-catalog.ts` 与 `slot-catalog.ts`，同时保留 UWork 类型等价块（`ModelCatalogVisibility`、`modelIds`、`reasoningLevels`）、`llm-pi-ai/discovery-signal` 与 `request-signal` 说明和 `ctx.uworkModelProvisioning` 生成区；`docs/capability-seams.zh.md` 按英文生成结构补齐 UWork 行并保留中文说明。`docs/persistence-changes/2026-12-21-output-continuation` 记录的原父指向 `2026-11-25` 与上游新增 `2026-12-16` 记录形成分叉，改为指向 `2026-12-16-browser-screenshot-css-viewport` 后重新生成快照与摘要；`snapshots/web/minimal-compact/session.v4.jsonl` 保持 UWork `maxTokens: 8192` 并吸收上游压缩摘要新格式。`pnpm-lock.yaml` 由 pnpm 11.28.5 在合并后的 manifest 上重新生成。 |
| 计算机使用（`computer-use/*`、`cua-macos`） | 保留 UWork 的权限引导复制路径、`permission-guide` 文案与 `cua.client.locales`、`app-cast` 原生构建共享 SDK 逻辑，并叠加到上游新的 `sourceSigning`/`buildTimeoutMs` 兼容字段、`simulateUserInput`、scoped-repl PTC 与执行路由说明；`app-cast` README 合并为 C++20 与 `@deepseek-ai/dsh-cua-windows` 发布路径；`cua-macos` README 保留路径复制/图标不可拖动说明。`desktop/tests/runtime-file-policy.spec.ts` 保留 undici `.gitkeep` 规则并加入 cua-macos 目标架构排除。 |
| 构建测试夹具（`prepare-runtime-patches.spec.ts`、`ptc-runtime.spec.ts`、`core-package-set.spec.ts`） | 补齐上游新增的 `dshmarket` 共享 patch（UWork 定制）、scoped-repl 无顶层 `return` 的程序完成形式，以及 `createRuntimeProjectMetadata` 显式传入 `bundles`，并清理重复导入与未用变量。 |

## 门禁与测试结果

以下命令均在合并提交上执行并通过（Node 24.22.3，pnpm 11.28.5）：

- `pnpm run typecheck`：5 个 gate 全部通过。
- `pnpm run build:artifacts`：10 个 gate 通过，记录 576 个客户端产物；`pnpm run build:check`：2 个 gate 通过。
- `pnpm run lint`：0 warning、0 error；`pnpm run constraints`；`pnpm run verify-package-dependencies`；`pnpm run duplication`；`pnpm run hygiene`：36 个 gate 通过。
- `pnpm run doc-sync`：43 个 gate 通过；`pnpm run verify-translation-pairing`：1329 对一致。
- `pnpm exec vitest run` 覆盖：`packages/api/session-controller/tests packages/api/settings-controller/tests packages/core/agent-loop/tests/loop.spec.ts`（56 文件、1306 测试）；客户端 UI 系列（202 文件、4332 测试，含 `ui-sidebar` 快照重生成）；`apps/desktop/tests apps/desktop-host/tests`（185 文件、2507 测试）；UWork 全包（30 文件、449 测试）；宽范围会话/持久化/调度/凭据/工作区/作业/子代理/MCP/插件市场/设置包（466 文件、15552 测试）；`apps/cli/tests/profiles/sdk`（9 测试）。
- `pnpm run test:snapshot`：4 文件、308 测试通过（含 `uwork-max-tokens-continue` 与 `minimal-compact`）；`pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/minimal-preset.snapshot.ts`：13 测试通过。
- `pnpm run build:native-system`：构建本机 `system.node` 供测试使用。

## 个人 Bot 未提交成果隔离复验

原工作区 `/Users/xin/orca/workspaces/desktop/desktop-personal-bot` 的 30 个已修改跟踪文件、`packages/boot/uwork-bot/`、`packages/client/ui-uwork-bot/` 及 5 份任务文档全程只读采集，未提交、未推送、未清理。另在 `/private/tmp/rc1-bot-check`（后已删除）复制合并后源码与 Bot 改动后复验：`packages/boot/uwork-bot`、`packages/client/ui-uwork-bot`、`packages/bundle/uwork-desktop` 与 `uwork-mobile` 共 6 文件 50 测试通过；`pnpm run typecheck`、`pnpm run build:artifacts`、`pnpm run constraints`、`pnpm run verify-cordis-catalog`、`verify-client-catalog`、`verify-cordis-inspect-catalog`、`verify-config-catalog` 通过，`verify-md-wrap`、`verify-doc-budgets` 通过。仅两个 `.i18n.yaml` 需在副本中按新结构重新记录 pairing（`docs/capability-seams.i18n.yaml`、`packages/client/README.i18n.yaml`），未回写原工作区；Bot 两新包版本在副本中改为 `0.4.0-rc.1` 以满足约束。

## 基线差异、风险与回退

- 相对目标 master（合并前基线）的差异：5262 个文件变化（157393 新增、81134 删除），主体为上游 874 个提交带来的全仓演进，加上 UWork 定制保留与适配。
- 风险：合并同步了上游 `remote:` 冒号服务键、`Workspace` 路径 API、`AgentFactory.start`、`SessionEventMap` 新事件和持久化类型链；企业真实登录、真实网关/付费模型、签名与公证、两平台安装升级、真实 Electron GUI 与旧 UWork 会话迁移无法在本机无凭据条件下验证，按不可测项保留。UWork 依赖的上游行为若有隐藏耦合，需在真实联调中复核。
- 回退：合并提交为普通双亲合并，未强推、未覆盖共享 master、未发布；回退可使用本地备份分支 `backup/before-upstream-rc1-merge`（仅本地集成分支）。已通过既有个人 fork `ModestXin/uwork_frontend_rb` 普通推送分支并开 PR #5，不合并、不强推、不发布。

## 目标分支实际状态与 PR 跟进

`Jas0nxlee/uwork_frontend_rb` 的 `origin/master` 未改变；个人 fork `ModestXin/uwork_frontend_rb` 已通过普通推送包含分支 `ModestXin/desktop-dsh-upstream-rc1`，并已创建集成 PR #5（`https://github.com/Jas0nxlee/uwork_frontend_rb/pull/5`，base `master`）；PR 3 与 PR 4 保持原状。未强推、未修改共享主分支、未合并或发布。

PR 创建后首轮 CI 暴露并已修复的合并适配问题：

- `apps/desktop` 与 `ci.yml` 的 fork 适配：参考 `node-24-typecheck-cross-check` 恢复 `github.event.repository.fork && 'ubuntu-24.04'` 回退；5 个 UWork workflow 顶层补齐 `DSH_LEGACY_TYPESCRIPT_COMPILER` 变量；`build-preview-cloudflare.yml` 移除组织私有的 `api-map` reusable job 并为 preview 作业加 fork runner 回退，使 fork 上 Build PR preview 由启动失败恢复为通过。
- 运行时依赖兼容：将 `dshmarket` 从 `1.88.2` 升到 `1.88.11` 并把 UWork patch 三方迁移到 `patches/dshmarket@1.88.11.patch`（零上下文补丁），避免打包市场在 `dsh 0.4.0-rc.1` 启动时被版本检查自动禁用；同步更新 lockfile、`runtime-patch-policy.ts`、`prepare-runtime-patches.spec.ts` 与 `THIRD_PARTY_NOTICES.md`。
- 测试期望对齐：`gen-tool-catalog.spec.ts` 补 `delegate_expert`、`api-catalog.client.spec.ts` 接受 `WorkspaceOpenOptions`、`max-tokens-notice` golden 改为分支续写文案（`Output limit reached` + 无 hint）、`live-interactions` continued golden 记录 `role=status` 的续写回执、`uwork-experts.e2e.ts` 使用上游改名后的 `Select folder`、`uwork-workbench.e2e.ts` 使用新 PDF viewer 的 `region` 与 `.textLayer`、liveshare 降级用例配合 UWork `allowDraft` 保留草稿语义。
- 门禁对齐：`tasks/upstream-rc1-merge-report.md` 去掉提交哈希以满足 `verify-repository-references`；新增 `preview-workflow.spec.ts` fork 形态断言。

截至最后一次可见运行，PR #5 的检查大多通过，失败项集中在 fork 环境或既有基线问题：`node 24 / benchmarks 1/2`（session-corpus 搜索预算，fork 的 Xeon 机器耗时约 60–100s，预算 46s；PR 3/4 同机器上也失败）、`node 24 / coverage 1/2`（`markdown-math` 解析时间在 CI 上偶尔超过 3s，本机多次通过）、`node 24 / web snapshots 1/2` 与 `2/2`（`uwork-mobile` 冷启动状态轮询偶发、`chat-long-interactions`/`agent-preset-selection` 等 UI hover 遮挡偶发，本机多次重跑通过；PR 3/4 基线也有同类失败）、`darwin-arm64`/`darwin-x64`/`publisher-isolated (macos)`（fork 上 macOS runner 被自动取消，无步骤执行）、以及由上述失败派生的 `all checks passed`/`windows checks passed`。`node 24 / static`、`typecheck`、`lint`、`build`、`snapshots and artifacts`、`cloudflare pages preview`、`CI Python`、`Release (dsh)`、`Release (vendor)` 等均已通过。`declarations (before)`/`(after)`（`plugin-compat`）在 fork 上持续排队后被取消：该 job 的 `runs-on` 只指向组织自托管 `dsh-ubuntu-24-04-16core`，与本次合并无关（PR 3/4 基线同样失败/取消），未改动组织 workflow 的 runner 约定。

补充核对：合并提交为真实双亲合并（merge 提交第二亲为上游 `dsh-v0.4.0-rc.1`，第一亲为基线 `backup/before-upstream-rc1-merge`），两份报告提交（`docs(upstream): record the DSH 0.4.0-rc.1 merge verification report` 与其去哈希修订）均为单亲普通提交、只新增/修改本报告文件；当前集成 HEAD 为 `ModestXin/desktop-dsh-upstream-rc1` 最新提交。

## 补充验收：最新 Bot 联通与 PR 3、PR 4 合并兼容（隔离副本，无写回）

### 个人 Bot 最新成果与实际集成 HEAD 联通

- 证据来源：`/Users/xin/orca/workspaces/desktop/uwk9-integration-verification`（分支 `ModestXin/uwk9-integration-verification`，HEAD 仍为基线 `backup/before-upstream-rc1-merge`，30 个已修改跟踪文件 + 53 个未跟踪文件；含 `packages/client/ui-uwork-bot/tests/connectivity.client.spec.tsx`），全程只读，未提交、未推送、未清理。
- 隔离副本：`/private/tmp/rc1-bot-connect` 由集成 HEAD 的 `git archive` 导出，叠加该工作区 `git diff` 与 `packages/boot/uwork-bot`、`packages/client/ui-uwork-bot` 两个包及 `tasks/uwork-bot-*.md`；补丁唯一拒绝块是 `packages/client/README.i18n.yaml` 的 pairing 哈希（源工作区在基线上记录），按合并后的两份 README 重新 `verify-translation-pairing --write` 后全量配对 1331 对一致。
- 兼容适配（只在该副本内）：两个 Bot 包版本从 `0.3.0-rc.4` 改为 `0.4.0-rc.1` 以满足工作区版本约束（`constraints` 由两处报错变为通过）；`pnpm install --no-frozen-lockfile --ignore-scripts` 重新链接后 `pnpm run typecheck` 5 个 gate 全部通过。
- 测试：`pnpm exec vitest run packages/client/ui-uwork-bot/tests/connectivity.client.spec.tsx packages/boot/uwork-bot packages/client/ui-uwork-bot packages/bundle/uwork-desktop/tests packages/boot/uwork-mobile/tests` → 14 个文件、102 个测试全部通过。`connectivity.client.spec.tsx` 的 1 个端到端用例覆盖：真实本地 Bot 面板经生成的 Remote 贡献保存计划 → Host Gateway/Connection 分派给真实 `UWorkBot` 服务 → Host 定时器做一次只读检查 → 面板展示条目与提醒；Host 重启后保留 1 个条目与 1 条提醒且同一观察不重复提醒（`notificationCount: 1`、`lastNotifiedKey/At` 持久化并在重启后保留）。
- 迁移：`packages/boot/uwork-bot` 的 `query.spec.ts` 用 version-1 旧文件读取后按原样保留、改动后写入 version-3；`ownership.ts` 对 version 1/2 文件只读解析并内存转换、不重写文件。这两项在集成 HEAD 上均通过（`service/query/schedule` 36 例）。未发现需要额外数据迁移的破坏性变更；建议 Bot 分支落地时补 version-2 → version-3 的显式读写用例（当前规格仅有 version-1 用例）。
- 其他门禁：`verify-cordis-catalog`、`verify-client-catalog`、`verify-cordis-inspect-catalog`、`verify-config-catalog`、`verify-md-wrap`、`verify-doc-budgets` 通过；`verify-repository-references` 与 `constraints` 在该副本无 `.git` 与已由版本修正后分别受限/通过（在仓库内工作树复核时以主工作树为准）。

### PR 3 与 PR 4 对集成 HEAD 的无写回合并兼容检查

用 `git merge-tree --write-tree --messages <集成 HEAD> <PR 头>` 读取式检查，并在 `/private/tmp/rc1-pr3-check`、`/private/tmp/rc1-pr4-check` 两个 detached 临时 worktree（指向集成 HEAD）执行 `git merge --no-ff --no-commit` 模拟与冲突解决复验；完成后两个临时 worktree 已删除，主工作区与两个源工作区均未改写，PR 3/4 分支与远端未改动。

- PR 3（分支 `feat/uwork-feedback-and-wecom-login`，merge-base 为基线）：对集成 HEAD 可合并，仅 2 处冲突，均为 `.i18n.yaml` pairing 记录：`docs/capability-seams.i18n.yaml`、`packages/client/README.i18n.yaml`。处理：取集成侧记录后对两对 README 重新 `verify-translation-pairing --write`，全量 1331 对一致。`constraints` 报 PR 3 新增的两个包 `dsh-uwork-feedback`、`dsh-client-ui-uwork-feedback` 版本仍为 `0.3.0-rc.4`，改为 `0.4.0-rc.1` 后通过。`pnpm run typecheck` 5 gate 通过；`pnpm exec vitest run packages/boot/uwork-feedback packages/client/ui-uwork-feedback apps/desktop/tests/authorization-view.spec.ts` 4 文件 41 测试通过。其余 79 个改动文件自动合并，未触碰 UWork 移动端/专家/企业等既有改动。
- PR 4（分支 `fix-uwork-quota-classification`，merge-base 为基线）：对集成 HEAD 可合并，5 处冲突：`packages/llm/llm-deepseek/README.i18n.yaml`、`packages/llm/llm-pi-ai/README.i18n.yaml`、`packages/llm/llm-pi-ai/README.md`、`packages/llm/llm-pi-ai/README.zh.md`、`packages/llm/llm-retry/tests/retry.spec.ts`。原因均为上游 rc.1 同时改动了同一行：README 的失败分类条目（上游加了 `schema_enforcement_failed`「五种失败」规则，PR 4 加了 HTTP 402 与结构化配额 `code/type` 优先于 401/403 的规则），以及 `llm-retry` 用例（上游改为 `createTestAgent` + `RequestFinishAction`，PR 4 改为 `it.each` 三种码）。`packages/llm/llm/src/error.ts`、`packages/llm/llm-pi-ai/src/stream.ts`、`packages/llm/llm-deepseek/src/transport.ts` 均无冲突自动合并，且合并结果同时包含两侧规则。
- PR 4 冲突解决复验：README 取 PR 4 文案并合入上游第五条 `schema_enforcement_failed`（中英同步，保留 `HTTP 402` 与配额优先级）；`retry.spec.ts` 保留 `it.each(['AUTH','QUOTA','ACCOUNT_QUOTA'])` 并把上游的 `createTestAgent` 调用与其 `retry-${code}` id 合并；两份 README 重新记录 pairing（1329 对一致）。`pnpm run typecheck` 5 gate 通过；`pnpm exec vitest run packages/llm/llm-retry/tests/retry.spec.ts packages/llm/llm-pi-ai/tests packages/llm/llm-deepseek/tests packages/llm/llm/tests/service.spec.ts packages/llm/llm-deepseek-account/tests/account-quota.spec.ts packages/client/ui-chat/tests/chat-view.client.spec.tsx` 57 文件 1818 测试全部通过。
- 后续处理建议：PR 3 落地时只需 bump 两个新包版本并重新记录两份 pairing 记录；PR 4 落地时按上述规则合并 README 与 `retry.spec.ts`（否则会丢掉上游 `schema_enforcement_failed` 文案/测试或 PR 4 的 402 配额优先级说明），并重新记录两份 README pairing。两者都不需要改动集成分支代码；若先合 PR 3/4 再合集成 PR，可按相同规则在集成分支上解决。
- 限制：临时 worktree 为新检出，`scripts/migrate-sessions-to-v4.spec.ts`（7 例）与 `scripts/client-bundle-chunk-deps.client.spec.ts`（1 例）在该环境失败（依赖既有构建产物/临时目录状态，主工作树同命令通过或为基线既有失败），与 PR 3/4 冲突解决无关；未运行真实 provider、真实企业账号与 macOS 平台测试。

## 覆盖率缺口归属量化与恢复门禁方案

对原始 `node 24 / coverage report` 失败日志（`/tmp/covreport.log`；该次 head 与当前执行 head 之间只改动 `.github/workflows/build-preview-cloudflare.yml` 与 `tasks/upstream-rc1-merge-report.md`，5 个相关代码文件逐字节相同）做逐行归属：把每个未覆盖位置映射到文件行号后，与相对目标基线、相对上游 rc.1 的新增行集合求交，再用 `git blame` 判断引入提交是否为基线祖先。结果详见 `/tmp/coverage-attribution.json`：

- 门禁现状：48 个文件、147 条 per-file 100% 阈值错误、2227 个未覆盖位置、1122 个未覆盖行（行数按文件去重）。其中 38 个文件相对目标基线无改动，完全属于基线覆盖债；10 个文件相对基线有改动，其中 5 个含本次合并解决冲突时引入且未覆盖的行，另 5 个（`api/session-controller/src/index.ts`、`client/ui-agent-preset/src/client/index.ts`、`client/ui-settings-general/src/client/DesktopUpdateIndicator.tsx`、`client/ui-uwork-enterprise/src/client/index.ts`、`preset/agent-preset-registry/src/index.ts`）虽相对基线有改动，但未覆盖行全部是基线已存在的行。
- 按行归属：`baseline`（相对目标基线未改动的行）1091 行；`merge_new`（同时出现在相对基线与相对上游新增集合中的行，即本次合并手工解决冲突时落笔的行）31 行、75 个位置，分布在 5 个文件；`upstream_new`（本次合并从 rc.1 引入且未覆盖的行）0 行。剩余缺口里约 97.2% 是基线既有债，2.8% 是本次合并新增行。
- `merge_new` 未覆盖行清单（本次新增测试已全部覆盖这 31 行）：
  - `packages/boot/uwork-mobile/src/tasks.ts`：20 行（`50,51,54,55,56,57,61,62,151,152,153,154,163,164,186,267,314,316,341,342`）——合并把 `workspace.path` 改为 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`，涉及 `workspaceDirectory` / `workspaceAvailable` / `workspaceContains` / `projects` / `current` / `describe` 的 cwd 校验 / `refresh` 的可用性过滤 / `submit` 与 `verify` 的目录比对。
  - `packages/client/ui-uwork-experts/src/client/RecallDialog.tsx`：8 行（`17,18,19,21,23,24,25,26`）——合并把原内联三元提取为 `offerName()` 与 `descriptionKey()`。
  - `packages/client/ui-uwork-experts/src/client/index.ts`：1 行（`30`，`ctx.inject(['remote:uworkExperts'], ...)`，上游 colon 服务键迁移）。
  - `packages/client/ui-uwork-mobile/src/client/index.ts`：1 行（`23`，`ctx.inject(['remote:uworkMobile'], ...)`）。
  - `packages/client/ui-workspace/src/client/navigation.ts`：1 行（`409`，`switchPreset` 的 `throw new Error(...'draft.workspaceRequired')` 行，合并只补 `/* plain-error: ... */` 注释）。
- 其余 135 条阈值错误与 1091 行属于基线（43 个文件）；按包汇总全部未覆盖行（1025 行基线，31 行 merge_new），`boot/uwork-mobile` 668、`boot/uwork-experts` 189、`client/ui-uwork-experts` 123、`client/ui-uwork-mobile` 62、`llm/uwork-model-provisioning` 17，其余各包 1-13 行，另含共享文件的基线缺口（`api/session-controller/src/index.ts` 的 `queueText`、`preset/agent-preset-registry/src/index.ts`、`ui-workspace/src/client/navigation.ts` 的 `openFresh`/`openWorkspace` 等）。

### 本次补充的测试（均已实际运行）

- `packages/boot/uwork-mobile/tests/tasks.spec.ts`（新增，10 例）：用最小 fake `Context` 构造真实 `MobileTasks`，覆盖环境主目录解析、注册表记录删除/改名后的过滤、`current()` 的目录与归档校验、`refresh()` 的不可用目录过滤与失败清理、`submit` 新建前确认目录与成员关系、现有任务经 Workspace 记录续写、目录不可用与 Agent 目录不符时拒绝、失败清理。实跑 `npx vitest run packages/boot/uwork-mobile/tests/tasks.spec.ts` → 10 passed；带 v8 覆盖报告逐行核对 `tasks.ts` 全部 20 个 merge_new 行的语句与分支计数均非零。
- `packages/client/ui-uwork-experts/tests/recall-dialog.client.spec.tsx`（新增，10 例）：渲染真实 `RecallDialog` 覆盖 closed/loading/confirm/saving/error 五个相位、中英文名称选择、`descriptionKey` 三分支、按钮禁用与文案切换、状态订阅更新。实跑 → 10 passed；`RecallDialog.tsx` 语句 15/15，8 个 merge_new 行全覆盖。
- `packages/client/ui-uwork-experts/tests/registration.client.spec.ts`（新增，1 例）：真实 `apply` + `SlotRegistry`，验证等待 `remote:uworkExperts` 命名空间注入、`shell.overlay`/`main`/`sidebar.panellist` 三类注册与 locale 标签、`agent-preset/recall-requested` 事件驱动控制器、dispose 后释放。实跑 → 1 passed；`index.ts` 无未覆盖语句或分支。
- `packages/client/ui-uwork-mobile/tests/registration.client.spec.ts`（新增，1 例）：真实 `apply` 验证等待 `remote:uworkMobile`、`settings.section` 注册（`id`/`order`/标签）与释放。实跑 → 1 passed；`index.ts` 无未覆盖语句或分支。
- `packages/client/ui-workspace/tests/workspaces-service.client.spec.ts`（新增 2 例于 `expert conversation navigation`）：`switchPreset` 在没有包含该会话的项目、以及全局会话没有默认项目时抛出本地化 `Choose a workspace first.`，不创建会话。实跑整文件 → 137 passed；`navigation.ts` 的 409 行已覆盖（该文件其余未覆盖行为基线缺口）。
- 测试基础设施修复：`vitest.config.ts` 的 `testPlugins()` 追加 `sourceRemotePlugin(..., '@deepseek-ai/dsh-uwork-experts')` 与 `sourceRemotePlugin(..., '@deepseek-ai/dsh-uwork-mobile')`。原因：这两个客户端入口静态导入各自的 `/remote` 生成模块，二者此前未注册 source remote 插件，干净检出（无 `lib/`）时 Vite 转换入口会因解析失败而无法导入；迁移上游 remote 服务键后新增的 `remote:<name>` 注入行正好位于这两个入口。追加后隐藏两个包的 `lib/` 目录复验：两个 registration spec 均通过（2 passed），补测不再依赖构建产物。`scripts/vitest-source-remote.spec.ts`（5 例）与 `scripts/ci-workflow.spec.ts`（135 例，含对 `vitest.config.ts` 的 pool 与 lane budget 断言）均通过。
- 质量门：`tsc -p tsconfig.host.json --noEmit` 与 `tsc -p tsconfig.client.json --noEmit` 零错误；`run-oxlint.ts` 修改文件 0 warning / 0 error；`verify-no-unknown-casts`、`verify-typed-errors`、`verify-empty-catch`、`verify-no-nested-ternary`、`verify-export-jsdoc`、`verify-client-packages`、`verify-package-dependencies` 通过；`verify-md-wrap`、`verify-doc-budgets`、`verify-repository-references` 通过。未降低覆盖率阈值、未改 benchmarks 预算、未改组织 workflow。

### 首次推送后的 CI 复核

首个测试提交推送后，`node 24 / coverage 1/2` 与 `2/2` 均转绿并通过；`node 24 / coverage report` 仍失败，但阈值错误从 147 条降到 135 条、涉及文件从 48 个降到 44 个：`packages/client/ui-uwork-experts/src/client/RecallDialog.tsx`、`packages/client/ui-uwork-experts/src/client/index.ts`、`packages/client/ui-uwork-mobile/src/client/index.ts`、`packages/client/ui-uwork-mobile/src/client/locales.ts` 四个文件已完全满足 per-file 100% 要求。按同一归属方法对新的 coverage report 日志复核：未覆盖位置 1743 个、未覆盖行 915 个、涉及 44 个文件；其中 merge_new 只剩 `packages/boot/uwork-mobile/src/tasks.ts:341` 一个分支路径（`verify` 的拒绝分支），其余 914 行全部属于基线。随后追加的续写与拒绝用例覆盖了该分支与 315 行的现有任务分支。最终测试状态下 CI 的 `node 24 / coverage 1/2` 与 `2/2` 仍为 SUCCESS，`node 24 / coverage report` 的阈值错误稳定为 135 条、44 个文件、1707 个未覆盖位置、896 个未覆盖行；按同一归属方法复核，`merge_new` 与 `upstream_new` 均为 0 行，剩余 896 行全部属于基线，5 个含合并新增行的文件不再贡献任何阈值错误。本地定向 v8 报告同时确认 5 个文件对 merge_new 行已无语句或分支缺口。

### 12-28 共享包补测批次（当前 head 的 CI 复核）

按 12-28 排期先处理影响 PR 5 门禁的共享包，已按包拆 5 个提交普通推送（不合并、不发布、不改阈值与 benchmarks 预算）：

- `test(session-controller)`：新增 `packages/api/session-controller/tests/queue-text.host.spec.ts` 并扩展 `fork-source.host.spec.ts`，覆盖 `queueText` 的空白文本拒绝（同步 `RemoteError('gateway/bad-request')`）与已认证纯文本入队，以及公开 `forkSession` 门面。定向 v8：`packages/api/session-controller/src/index.ts` 语句/分支/函数/行均 100%，53 个测试文件 1184 例通过。
- `test(agent-preset-registry)`：在 `registry.spec.ts` 追加 2 例，覆盖托管变体的模板派生（省略行、作用域贡献）、`resolve('variant')` 仅返回 `{id}`、roster 中托管项带 name/description、`registerVariant('absent')` 拒绝；定向 v8 该文件 100%，6 文件 69 例通过。
- `test(ui-workspace)`：在 `workspaces-service.client.spec.ts` 的 `expert conversation navigation` 追加 7 例，覆盖无记录模型的预设切换、`initializeDefault` 期间的导航打断、`preserveSelection` 专家路径（带/不带 `beforeOpen`）、无 `conversation` 服务的草稿失败、显式专家启动；并把 `openFresh` 的 `agentPreset` 参数由 `string | undefined` 收窄为 `string`（所有调用点都传字符串，`undefined` 分支不可达且无调用者需要），以删除不可达分支而非添加豁免。定向 v8：`navigation.ts` 100/100/100/100，20 文件 717 例通过。
- `test(ui-agent-preset)`：在 `components.client.spec.tsx` 追加专家 recall 行与选择兄弟、仅专家分组无分隔标题、托管项无 name 时回退 id；在 `apply.client.spec.ts` 追加 recall 事件发布、非 Error 拒绝文本、托管角色锁定与非锁定专家会话；在 `settings-store.client.spec.ts` 追加 roster 解锁后清空托管态。定向 v8：该包 4 个文件（`AgentPresetSeat.tsx`、`PresetPicker.tsx`、`index.ts`、`seat-store.ts`）全部 100%。
- `test(ui-settings-general)`：在 `desktop-update.client.spec.tsx` 追加 `ready` 相位的 install-and-restart 与 show-installer 双语标签。定向 v8：`DesktopUpdateIndicator.tsx` 100%。

基线对照与归属（同一环境、`/tmp/rc1-base` 工作树 detached 在合并前基线）：上述 8 个共享文件的全部未覆盖行均存在于基线（`session-controller` 的 `queueText` 335-339、`agent-preset-registry` 的 `registerVariant` 137-147、`navigation.ts` 的 draft/openFresh 分支、`ui-agent-preset` 的 recall/managed 分支、`DesktopUpdateIndicator` 的 `ready` 三元），在本轮补测后本地定向 100%；`merge_new` 归属不变，仍为 0 行未覆盖。剩余缺口全部在 UWork 扩展包（`boot/uwork-mobile`、`boot/uwork-experts`、`client/ui-uwork-experts`、`client/ui-uwork-mobile`、`llm/uwork-model-provisioning`、`credentials/uwork-enterprise`、`util/uwork-distribution`、`client/ui-uwork-enterprise`、`client/ui-uwork-company-market`），按 12-29 排期推进。

### 现有环境的 macOS / 性能 / declarations 替代验证（与正式 CI 单列）

本机 macOS arm64（Apple M5，Node v24.22.3）在干净 HEAD 工作树复现的、与 fork 上排队/取消项等价的可执行部分：

- native addon（对应 `Node Addon System` 的 darwin-arm64 腿）：在 `native/system` 执行 `pnpm build:ts`、`pnpm typecheck`、`pnpm build:native`（生成 `darwin-arm64/bin/system.node`）、`node ./test/entry.test.js`、`node ./scripts/pack-release.mjs .release/npm --current-platform-only`、`node ./scripts/verify-packed-install.mjs .release/npm --current-platform-only`、`pnpm test:packaging`（31 例）、`pnpm build:test-oracle`、`pnpm test:flock`（23 例），全部通过。`darwin-x64` 无 x86_64 主机，未实测。
- publisher-isolated（macos 腿）：在干净 HEAD 工作树按 job 步骤顺序执行 `node apps/desktop-publisher/tests/preinstall.mjs`、`--filter @deepseek-ai/dsh-desktop-publisher install --prod --frozen-lockfile --ignore-scripts`、`node --import tsx tests/isolated-install.mjs`，全部通过（且 `electron`/`electron-builder`/`react`/`vite`/`typescript` 不可解析、`desktop/node_modules` 不存在）。
- declarations（`plugin-compat` 的 `types` 作业）：按同一 `types` 矩阵的 `before/after` 对应，在干净 HEAD 与合并前基线两棵工作树分别执行 `pnpm run typecheck`（5 gate），均通过；并用 `scripts/export-api-evidence.ts` 在合并前基线与 HEAD 各导出一次 source evidence（`typert-source-evidence/1`，face `host` 27099/`client` 20072 declarations），确认 HEAD 可完整分析。未取得私有组织 action `deepseek-harness/deepseek-harness-check/plugin-compat@master` 的实现，无法执行其 community 分析阶段；也未生成其 before/after 声明差异报告。正式结论仍以 unfork 后的 CI 为准。
- benchmarks（`node 24 / benchmarks 1/2`、`2/2`）：本机 macOS arm64 执行两个 phase，`first` phase 18 例全部通过（含 `session-corpus/search`，本机 `completeMs` 远低于预算）；`last` phase 159 例中 2 例失败：`agent-continuation/profile-continuation` 中位数 10 040 ms > 7 000（首样本 5 586、后四次 6 484–10 568，属持续 I/O 负载下波动）、`transcript-restyle-browser` 的 "restyle and evaluate only what they are meant to" 报 Tooltip `:has()` 规则多评估 2 次且窗口 resize 布局 160 > 150。这两个基准文件以及 `benchmarks/agent-continuation`、`benchmarks/transcript-restyle-browser` 相对上游 rc.1 均无改动，`Tooltip.module.css`/`Tooltip.tsx` 相对基线与上游均无改动；失败与本 fork 代码无关，是机器负载与布局计数对环境的敏感性。CI 当前 `benchmarks 1/2` 在 `session-corpus/search` 以 64 187/64 366 > 46 250 失败，与先前一致。
- 未实测项目与所需条件：`darwin-x64`（需 x86_64 macOS runner）、`Node Addon System linux-arm64`（需 arm64 Linux）、Windows 原生矩阵、`declarations` 私有 action 的 community 分析与官方 before/after 报告、benchmarks 在 CI 的 vCPU 配额与布局计数（需上游 `dsh-ubuntu-24-04-16core` 或 blacksmith 池）。上游仓库管理员若要消除这些 fork 固有限制：`plugin-compat.yml` 的 `types`/`analyze` 需要可用的 16 核 Linux runner 及对私有 action 仓库的读权限；`ci.yml` 的 benchmarks 在 fork 上默认落 `ubuntu-24.04`，需 `DSH_CI_FAILOVER_LINUX` 变量或调整预算/池；`macOS` 腿需要可调度的 `macos-latest`/`macos-15-intel`。

### 12-28 下午批次：UWork 扩展包与其余共享缺口补测（第二波）

在共享包批次之后继续按包补测，仍只新增测试并做两处不可达分支收窄，未改阈值、预算或 workflow：

- `client/ui-uwork-experts`、`client/ui-uwork-mobile`、`client/ui-uwork-enterprise`、`client/ui-uwork-company-market`：新增 `controller.client.spec.ts`、`plaza.client.spec.tsx`、`store.client.spec.ts`、`section.client.spec.tsx`、`entry.client.spec.ts`，并扩展 enterprise resource/registration 用例。受控按钮的守卫使用带理由的 `/* v8 ignore if -- ... */`（禁用态点击在 jsdom 中不可达）。
- `llm/uwork-model-provisioning`、`credentials/uwork-enterprise`、`util/uwork-distribution`：扩展 `service.spec.ts`、`transaction.spec.ts`、`identity.spec.ts`、`distribution.spec.ts`，覆盖刷新与登出竞态、恢复与存储失败、转移清理失败。
- `boot/uwork-mobile`：新增/扩展 `control.spec.ts`、`connection.spec.ts`、`commands.spec.ts`、`data.spec.ts`、`redact.spec.ts`、`wire-codec.spec.ts`、`wire-frames.spec.ts`、`tasks-routing.spec.ts`、`tasks-lifecycle.spec.ts`，并把 `redact.ts` 中由正则与调用方保证的分支改写为 `assignedText()`、收窄类型参数、简化 `earliestUnsafeOffset`；`wireCodec.ts` 的 `int32()` 改为四步循环加末字节溢出检查以删除不可达的 `return invalid()`；`tasks.ts` 删除 `this.current()` 已保证非空后的 `?? denied()` 回退。`catalog.ts`、`wireFrames.ts`、`controller.ts`、`index.ts` 各加一条带理由的 `v8 ignore`。
- `boot/uwork-experts`：新增 `plaza.spec.ts`、`runtime.spec.ts`、`catalog.spec.ts`，扩展 `ownership.spec.ts`、`enterprise-experts.spec.ts`；`index.ts` 的 `recall` 已记录修订守卫与 `runtime.ts` 的委托计数回退各加一条带理由的 `v8 ignore`。
- 测试中出现的嵌套条件表达式改写为语句或辅助函数，`verify-no-nested-ternary` 通过。
- 本地定向 v8 结果：`boot/uwork-mobile` 19 个文件、`boot/uwork-experts` 5 个文件、`client/ui-uwork-*` 目标文件、`llm/uwork-model-provisioning`、`credentials/uwork-enterprise`、`util/uwork-distribution` 全部 100% 语句/分支/函数/行；`tsc -p tsconfig.host.json` 与 `tsconfig.client.json` 均 0 错误；`run-oxlint.ts` 0 错误；`verify-no-unknown-casts`、`verify-empty-catch`、`verify-no-nested-ternary`、`verify-md-wrap`、`verify-repository-references`、`verify-doc-budgets` 通过；各相关测试套件全绿（`uwork-mobile` 233、`uwork-experts` 94、`ui-uwork-*` 合计 220）。

### 12-28 收尾：覆盖率门禁已恢复（正式 CI 复核）

本地补齐 36 个缺口文件所在包的全部缺口后推送，正式 CI 的 `node 24 / coverage report` 已转为 SUCCESS：合并 2 个覆盖率分片的报告日志中不再出现任何 per-file 100% 阈值错误（`grep -c 'threshold (100%)'` 为 0），全部 3530 个测试文件、73405 例在覆盖率 lane 通过；`node 24 / coverage 1/2` 与 `2/2` 亦为 SUCCESS。此前 44 文件 135 条、36 文件 114 条阈值错误的基线覆盖债至此清零，`vitest.config.ts` 的 `perFile: true` 与 100% 阈值保持不变，benchmarks 预算、workflow 与组织配置未改。

补测过程中在 `credentials/uwork-enterprise` 的 `identity.spec.ts` 里发现一处既有测试的时钟边界不稳定（`token()` 在断言点重新按当前秒计算 `exp`，跨秒时与先前铸出的 token 不等），已把 `exp` 固定在测试文件加载时计算，消除该处不稳定。该修复后的 head 上覆盖率 lane 仅因既有不稳定用例（`experimental/liveshare` 的 `viewer-shell-artifact` 120s 超时、`client/ui-primitives` 的 `markdown-math` 计时、`experimental/exec-host-local` 的 loader 用例）未能完成合并报告；这些问题在前几轮 CI 中均有记录，与本轮改动无关。

该 head 上剩余未通过的检查均属 fork 环境固有限制，与代码无关：`node 24 / benchmarks 1/2` 与 `2/2`（托管 2 核 runner 上 `session-corpus/search`、`session-open`、`web-startup`、`conversation-fold` 等预算超时）、`publisher-isolated (macos)` 取消（macOS runner 分配）、`node 24 / web snapshots 2/2`（`chat-long-interactions.e2e.ts` 中 `Turn navigation` 的 hover 被已存在 popover 遮挡，该测试本机单跑通过，另一 shard 与其余 146 个文件通过）以及由这些派生的 `all checks passed`。`publisher-isolated (linux)`、`node 24 / static`、`node 24 / lint`、`node 24 / build`、`node 24 / snapshots and artifacts`、`node 24 / typecheck (other TypeScript major)`、`node 26`、`node 24.22.3`、`node 24 / coverage 1/2`、`node 24 / coverage 2/2`、`node 24 / coverage report`、`node 24 / benchmark report`、`Release (vendor)` 等均为 SUCCESS。

### 12-28 补充验收：Windows coverage 2/2 与 session-corpus 性能失败复核（当前 head）

被测 head 为 `ModestXin/desktop-dsh-upstream-rc1` 推送本报告提交之前的提交（在本报告提交上运行 `git rev-parse HEAD^` 复取），与 PR #5 的 CI 运行一致；本轮只复核日志与本地复现，未改阈值、预算、workflow 或任何测试/产品源码。

- Windows `coverage 2/2`（[job 161478956583](https://github.com/Jas0nxlee/uwork_frontend_rb/actions/runs/52218572451/job/161478956583)）：失败。分片 2/4 的 `packages/experimental/liveshare/tests/viewer-fork-artifact.client.spec.tsx` 以 `Error: Test timed out in 180000ms.` 失败（181676ms，栈停在用例定义处）；分片 3/4 的 `packages/experimental/liveshare/tests/viewer-global-privacy-artifact.client.spec.tsx` 两例均失败：`keeps 'loopback' ...` 为 `Error: Test timed out in 180000ms.`（181191ms，栈停在 `it.each` 定义行），`keeps 'public' ...` 在 `spec.tsx:212` 的 `screen.getByRole('button', { name: stopLabel })` 报 `TestingLibraryElementError: Unable to find an accessible element with the role "button" and name "停止生成"`（17625ms）。分片汇总为 `Test Files 1 failed | 427 passed | 3 skipped (431)`、`Tests 2 failed | 7804 passed | 32 skipped (7838)`（失败重试输出相同）。用法：`gh api --allow-escape-sequences repos/Jas0nxlee/uwork_frontend_rb/actions/jobs/161478956583/logs > /tmp/win-cov2.log`（已去色为 12104 行，public 失败块在原日志 6068–8667 行）。
- 同一 head 的 Windows `coverage 1/2`（[job 161478956410](https://github.com/Jas0nxlee/uwork_frontend_rb/actions/runs/52218572451/job/161478956410)）为 SUCCESS（47m09s）：日志含 `viewer-shell-artifact.client.spec.tsx (1 test) 80576ms`、`Test Files 561 passed | 13 skipped (574)`、`Tests 10353 passed | 148 skipped (10501)`（另有 572/575 与 570/574 两个汇总，最终 `run-gates: PASS test:coverage (2730.92s)`）。`viewer-global-privacy-artifact` 与 `viewer-fork-artifact` 只落在分片的 2/2 作业里，未在 1/2 中运行。
- 按钮确切名称与 DOM 状态：spec 断言的中文名是 `停止生成`（`locale === 'zh'`，对应 `packages/client/ui-conversation` 词典 `input.stop` 的 `停止生成`；英文例为 `Stop generating`），名称本身没有写错。失败时 public 例的 DOM dump 中输入栏主按钮的可访问名为 `排队发送`（`aria-label="排队发送"`，词典 `input.send.queue`），textbox 存在（`contenteditable="true" data-composer-input="true" role="textbox"`）；`已停止`（`data-turn-process="72"`）与多处 `已完成，用时 4秒/5秒`、`在新对话中分支`、`重试` 来自 fixture 的 75 轮历史与后续已完成轮次，不是本次 turn 的状态。`InputBar.tsx` 中主按钮仅在 `primaryStops = running && steeringAvailable && !sending && (empty || blocked !== undefined)` 时显示 `停止生成`；running 状态下草稿非空时主按钮改名为 `排队发送`（`input.send.queue`），因此找不到 `停止生成`。
- 前例超时的因果：`viewer-global-privacy-artifact` 的 `it.each` 两例在同一 jsdom 文件内共享 `localStorage`。loopback 例在 `input.send` 前通过真实的 `SessionInput` 写入草稿 `privacy loopback: real input sender remains granted` 并持久化到 `dsh.conversation.fx-alpha`，随后在 180s 处超时；其 `onTestFinished` 清理仅移除 DOM、全局 stub 与 URL，不清空存储。public 例启动时 `readConversationDraft` 恢复这份非空草稿，页面处于 running + 非空草稿状态，主按钮即为 `排队发送`，于是 `getByRole('button', { name: '停止生成' })` 失败。本地复现：在 loopback 例的 `setDraft` 后人为挂起让用例超时，public 例立刻复现同一错误与同一 `排队发送` 主按钮；正常顺序、单独 `-t "keeps 'public'"` 与完整文件在本机 macOS arm64 均通过（完整文件 2 passed / 9.3s，public 单跑 7.2s，`viewer-fork-artifact` 8.4s）。
- 归属结论：`viewer-global-privacy-artifact.client.spec.tsx`、`viewer-fork-artifact.client.spec.tsx`、`viewer-fixture.client.ts`、`viewer-input-fixture.client.ts`、`viewer-page.client.ts` 与上游 `dsh-v0.4.0-rc.1` 无差异；相对合并前基线只有上游带入的 import/类型断言与文案 2 处小差异；草稿持久化链路（`ui-conversation` 的 `readConversationDraft`/`bindDraftPersistence`）与 `InputBar` 的主按钮状态机在基线同样存在（`git diff` 对比基线与上游）。同一 head 的 Linux coverage 报告中这三个文件全部通过（`viewer-global-privacy-artifact` 2 例 113963ms、`viewer-fork-artifact` 83625ms、`viewer-shell-artifact` 73290ms）；Windows 历史运行中同批用例多次在 120s/180s 超时（含 `viewer-shell-artifact` 与 `viewer-global-privacy-artifact` loopback），也有多次通过。结论：不是本次合并引入的代码回归，是 Windows 慢 runner 上已有超时脆弱性与该 spec 共享 `localStorage` 的组合触发的次生失败；未修改上游 spec 或超时。
- 首个阻塞与未实测项：本环境不能调度 Windows `windows-2025` runner，`gh` 只能下载日志、无法重跑 Windows job（重跑需项目经理协调）；未实测 Windows 复跑仅为确认（Linux 与本地均通过已闭环归属）。若上游维护者希望在不改门禁的前提下消除该次生失败，可在该 spec 的 `onTestFinished` 清空存储或把两个 authority 拆为独立文件；这属于上游测试稳定化改动，未在本合并 PR 中变更。
- benchmarks `1/2`（[job 161479997878](https://github.com/Jas0nxlee/uwork_frontend_rb/actions/runs/52218572390/job/161479997878)，head 同上）：失败两例。`benchmarks/session-corpus/projection-list.bench.ts` 的 `serves the cheap projection list without monopolizing the Host queue`：中位数 `440.589418` > 375ms，重试 `448.856116` > 375ms（预算 `listAndJsonMs: 375`，来自 `ceil(150 × CI_TIME_SCALE 2 × PERFORMANCE_BUDGET_HEADROOM 1.25)`）。`benchmarks/session-corpus/session-corpus.bench.ts` 的 `searches 1000 Sessions with a cold and then a built content index`：`completeMs 92697.020157`（重试 `93251.719804`）> 46250ms（预算 `completeMs: 46250`，来自上游 `EXPECTED_CI_MS.searchComplete 37000` 乘 `PERFORMANCE_BUDGET_HEADROOM 1.25`）。环境为 `Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz`、`availableParallelism 4`、`linux-x64`、`node v24.22.3`；同 head 的 benchmarks `2/2`（[job 161479997828](https://github.com/Jas0nxlee/uwork_frontend_rb/actions/runs/52218572390/job/161479997828)）SUCCESS。本机 macOS arm64（Apple M5，Node v24.22.3）同一 first phase 两项通过：`projection-list-cheap` 71.2/65.3ms < 375ms、`session-corpus/search` `completeMs 33211ms` < 46250ms。
- 基准归属：`benchmarks/session-corpus/*`、`benchmarks/support/calibration.ts`、`packages/experimental/session-search`、`packages/session-search/session-search-sqlite`、`packages/session/session-persistence-jsonl`、`packages/session/session-projection-cache`、`packages/session/session-store`、`packages/session/session-data-persisted`、`packages/session/session-format-catalog`、`packages/api/remote-access` 与上游 `dsh-v0.4.0-rc.1` 无差异（`git diff` 为空；`packages/api/session-controller` 的差异是 `queueText`/`initialModel` 等客户端与命令接口，不含基准使用的列表/搜索/投影路径）。`session-corpus/search` 的 `completeMs` 指标与 46250ms 预算由上游 rc.1 引入（合并前基线测的是旧搜索路径 `firstMs`/`repeatMs` 与 181250/4375ms 预算），不是本 PR 的代码修改；该指标在 fork 的 4 vCPU 托管 runner 上历次运行均为 60–100s，高于按上游 16 核企业池标定的预算。未改预算；要转绿需上游 runner 池，或由维护者调整该基准/预算。

### 优先级与恢复门禁方案

- P0（本次已完成，`merge_new` 5 文件）：5 个文件剩余的 31 个 merge_new 行已全部被新增测试覆盖，本地定向 v8 报告对 merge_new 行无语句/分支缺口。
- P1（共享包的基线缺口，与本次合并无关但影响 `coverage` job 转绿；12-28 已全部补齐并使该作业转绿）：`packages/api/session-controller/src/index.ts`（`queueText`）、`packages/client/ui-workspace/src/client/navigation.ts`（`openFresh`/`openWorkspace`/`switchPreset` 的 draft 分支）、`packages/preset/agent-preset-registry/src/index.ts`、`packages/client/ui-agent-preset/src/client/*`、`packages/client/ui-settings-general/src/client/DesktopUpdateIndicator.tsx`。
- P2（UWork 扩展包基线覆盖债；12-28 已补齐其余全部缺口文件所在包并使 `coverage report` 转绿）：`packages/boot/uwork-experts`、`packages/boot/uwork-mobile`、`packages/client/ui-uwork-experts`、`packages/client/ui-uwork-mobile`、`packages/client/ui-uwork-enterprise`、`packages/client/ui-uwork-company-market`、`packages/llm/uwork-model-provisioning`、`packages/credentials/uwork-enterprise`、`packages/util/uwork-distribution`。
- 恢复门禁不降低阈值的做法：本次只新增测试，不抬高也不放宽 `vitest.config.ts` 的 `perFile: true` 100% 阈值；补完 P0 后 `node 24 / coverage report` 仍会因 P1/P2 的基线缺口失败，后续需按包拆分 PR 逐步补齐，或按仓库既有豁免政策（`vitest.config.ts` 的 `exclude` 清单，每项带理由）由维护者显式豁免；除此之外 `merge_new` 不再贡献任何阈值错误。
- 可复核命令：
  - 147 条阈值错误计数：`sed -e 's/\x1b\[[0-9;]*m//g' /tmp/covreport.log | grep -c 'threshold (100%)'`。
  - 跨基线/上游新增行交集得到 merge_new 行：对每个文件取 `git diff -U0 <目标基线> HEAD -- <file>` 与 `git diff -U0 <上游 rc.1> HEAD -- <file>` 的新增行集合，与日志的未覆盖行号求交；本次结果落盘为 `/tmp/coverage-attribution.json` 的 `merge_lines`。
  - 归属核对：`git blame -L <line>,<line> HEAD -- <file>` 的引入提交若是基线祖先则为 `baseline`；`git merge-base --is-ancestor <commit> <目标基线>` 复核。
  - 定向覆盖复验（示例）：`npx vitest run packages/boot/uwork-mobile/tests/tasks.spec.ts --coverage --coverage.include='packages/boot/uwork-mobile/src/tasks.ts' --coverage.reporter=json`，再核对 `coverage-final.json` 中 merge_new 行号的语句与分支计数均非零。


## 精确对象复取命令

维护源码不得内嵌 Git 提交哈希，因此本报告引用标签与分支名；需要精确对象时运行：

```sh
git log --merges -1 --format='%H %P' HEAD        # 合并提交与双亲
git rev-parse backup/before-upstream-rc1-merge   # UWork 合并前基线
git rev-parse dsh-v0.4.0-rc.1                    # 上游 rc.1 提交
git merge-base --is-ancestor dsh-v0.4.0-rc.1 HEAD
git merge-base --is-ancestor backup/before-upstream-rc1-merge HEAD
```
