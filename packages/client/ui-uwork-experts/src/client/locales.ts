/** Locale-owned expert navigation, actions and recovery instructions. */
const en = {
  title: 'Experts', subtitle: 'Summon an expert to chat directly or delegate a task from your main conversation.',
  local: 'On this device', online: 'Get online', mine: 'Summoned', refresh: 'Refresh',
  search: 'Search experts, skills or tags', all: 'All tags', loading: 'Loading experts…', empty: 'No matching experts',
  clear: 'Clear filters', summon: 'Summon', update: 'Update', chat: 'Start chat', details: 'Details',
  project: 'Workspace', latest: 'Current workspace', back: 'All experts', skills: 'Assigned skills',
  examples: 'Try asking', tasks: 'Conversations in this workspace', untitled: 'Untitled task', joined: 'Summoned',
  waiting: 'Please wait…', confirm: 'Confirm update', cancel: 'Cancel', rev: 'Revision {revision}',
  confirmDetail: 'Apply revision {revision}? Your conversations, workspace, selected model and pins will stay in place.',
  busy: 'This expert is still working. Wait for the task to finish and try again.',
  changed: 'The account or expert revision changed. Refresh the list.',
  unavailable: 'The online catalog is unavailable. You can still use experts on this device.',
  integrity: 'The expert or a required skill could not be verified. The installed version stays in use.',
  unconfigured: 'This build has no public catalog key. Use the experts on this device.',
  activation: 'Could not activate this expert. Check the configured preset and try again.',
  storage: 'Could not save the expert library. Check permissions and available space.',
  workspace: 'Add a workspace in the sidebar before starting a conversation.',
  retry: 'Retry', useLocal: 'Browse local experts', promptHint: 'Choose an example to draft a message. Review it before sending.',
}
const zh: Record<keyof typeof en, string> = {
  title: '专家广场', subtitle: '召唤专家后，可直接对话，也可以在主助手对话中委派任务。',
  local: '本地专家', online: '联网获取', mine: '已召唤', refresh: '刷新',
  search: '搜索专家、技能或标签', all: '全部标签', loading: '正在加载专家…', empty: '没有匹配的专家',
  clear: '清除筛选', summon: '召唤', update: '更新', chat: '开始对话', details: '查看详情',
  project: '项目', latest: '当前项目', back: '全部专家', skills: '配套技能',
  examples: '可以这样问', tasks: '这个项目中的对话', untitled: '未命名任务', joined: '已召唤',
  waiting: '处理中…', confirm: '确认更新', cancel: '取消', rev: '版本 {revision}',
  confirmDetail: '更新至版本 {revision}？原有对话、项目、模型选择和置顶状态都会保留。',
  busy: '专家正在执行任务，请等任务结束后再更新。',
  changed: '账号或专家版本已变化，请刷新列表。',
  unavailable: '暂时无法获取联网目录，仍可使用本地专家。',
  integrity: '专家或所需技能未通过校验，已安装的版本仍可使用。',
  unconfigured: '当前版本未配置公开目录验签公钥，请先使用本地专家。',
  activation: '无法启用该专家，请检查角色预设后重试。',
  storage: '无法保存专家信息，请检查目录权限和剩余空间。',
  workspace: '请先从侧栏添加项目，再开始对话。',
  retry: '重试', useLocal: '查看本地专家', promptHint: '选择示例后会填入草稿，确认内容后再发送。',
}

/** Chinese and English role content are supplied by the catalog. */
export const dictionaries = { en, zh, ja: en, de: en, es: en, fr: en, ru: en, pt: en }

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Expert plaza navigation and role controls. */
    uworkExperts: keyof typeof en
  }
}
