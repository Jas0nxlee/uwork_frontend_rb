/** Native permission preparation belongs to the macOS provider. */
import { expect, it } from 'vitest'
import { CuaConfig } from '@deepseek-ai/dsh-cua'
import { Config } from '../src/index.ts'
import { createPermissionParameters, PermissionGuideParameters, PermissionSettingsParameters } from '../src/permission-guide.ts'

it('keeps the guide interval in macOS configuration and rejects invalid bounds', () => {
  expect(CuaConfig({})).not.toHaveProperty('permissionPollIntervalMs')
  expect(Config({}).permissionPollIntervalMs).toBe(1000)
  expect(Config({ permissionPollIntervalMs: 250 }).permissionPollIntervalMs).toBe(250)
  for (const permissionPollIntervalMs of [99, 100.5, 2 ** 31]) expect(() => Config({ permissionPollIntervalMs })).toThrow()
})

it.each(['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])('prepares both permissions in %s without sending settings-only callers guide fields', (locale) => {
  const parameters = createPermissionParameters(250)
  for (const permission of ['accessibility', 'screenRecording'] as const) {
    const guide = parameters('requestPermission', permission, locale)
    expect(PermissionGuideParameters.parse(guide)).toMatchObject({ pollIntervalMs: 250 })
    expect(guide.instruction).toContain('{application}')
    expect(guide.instruction).not.toContain('{permission}')
    expect(guide.instruction).toContain('⇧⌘G')
    expect(guide.instruction).not.toContain('拖入')
    const settings = parameters('openPermissionSettings', permission, locale)
    expect(settings).toEqual({ permission, settingsMessage: guide.settingsMessage })
    expect(PermissionSettingsParameters.parse(settings)).toEqual({ settingsMessage: guide.settingsMessage })
  }
})

it('matches language variants and falls back to English for unsupported languages', () => {
  const parameters = createPermissionParameters(2000)
  expect(parameters('requestPermission', 'accessibility', 'ZH-CN')).toEqual({
    permission: 'accessibility', pollIntervalMs: 2000,
    instruction: '在“系统与App保护覆盖”（macOS 27.3 起）点“＋”，从“最近请求”选 {application}。未列出时，复制路径，点“＋”选取 App，按 ⇧⌘G 粘贴。',
    copyPathLabel: '复制路径',
    copiedLabel: '已复制',
    copyFailureMessage: '复制失败，请在 Finder 中显示此应用。',
    dropFailureMessage: '系统未接收拖放，请点“＋”添加应用。',
    backLabel: '返回', finderLabel: '在 Finder 中显示',
    unavailableMessage: '找不到此应用。请重新启用“自动电脑操作”插件后重试',
    settingsMessage: '请手动打开系统设置 > 隐私与安全 > 系统与App保护覆盖（macOS 27.3 以前为“辅助功能”）',
  })
  expect(parameters('requestPermission', 'screenRecording', 'zh').instruction).toContain('“录屏与系统录音”上方列表')
  expect(parameters('requestPermission', 'screenRecording', 'it')).toEqual(parameters('requestPermission', 'screenRecording', 'en'))
  expect(() => PermissionGuideParameters.parse({ ...parameters('requestPermission', 'accessibility', 'en'), pollIntervalMs: 0 })).toThrow()
  expect(() => PermissionSettingsParameters.parse({ settingsMessage: '' })).toThrow()
})
