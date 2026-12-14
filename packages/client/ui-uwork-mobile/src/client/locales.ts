/** Settings and recovery text for the desktop half of the WeCom connection. */
const en = {
  title: 'Mobile control', device: 'This computer', access: 'Allow access from WeCom', loading: 'Checking connection…',
  instructions: 'Open the UWork workbench in WeCom on your phone. Select this computer using the same organization and account.',
  scope: 'Start main assistant tasks, choose a company model, or continue chats you started with experts on this computer.',
  privacy: 'Your phone can see project paths, task titles and recent conversation text. Approvals stay on this computer. Access ends when you turn it off, sign out or quit.',
  signIn: 'Sign in to your enterprise account before connecting a phone.',
  off: 'Off', connecting: 'Connecting…', waiting: 'Waiting for your phone', verifying: 'Verifying account…',
  connected: 'Connected', reconnecting: 'Reconnecting…', failed: 'Connection failed',
  identity: 'Check your organization and account, then try again.',
  directory: 'Could not register this computer. Check your network and try again.',
  relay: 'Connection interrupted. Check your network and turn access on again.',
  session: 'Check your enterprise sign-in and reopen mobile control.',
  unavailable: 'Could not confirm the connection. Refresh before trying again.', retry: 'Refresh',
}
const zh: Record<keyof typeof en, string> = {
  title: '手机远程控制', device: '本机名称', access: '允许通过企业微信连接', loading: '正在检查连接…',
  instructions: '在手机企业微信工作台打开 UWork，使用同一组织和账号，选择下方这台电脑。',
  scope: '手机可以新建主助手任务、选择企业模型，也可以继续在电脑上发起的专家对话。',
  privacy: '手机可查看项目路径、任务标题和近期对话文字。审批仍在电脑上处理。关闭开关、退出账号或退出应用后，连接即失效。',
  signIn: '请先登录企业账号，再连接手机。',
  off: '已关闭', connecting: '正在连接…', waiting: '等待手机连接', verifying: '正在核对账号…',
  connected: '手机已连接', reconnecting: '正在重新连接…', failed: '连接失败',
  identity: '请确认组织和账号一致后重试。', directory: '电脑注册失败，请检查网络后重试。',
  relay: '连接已中断，请检查网络后重新开启。', session: '请检查企业登录状态后重新开启远控。',
  unavailable: '暂时无法确认连接状态，请刷新后重试。', retry: '刷新',
}

/** Localized status names and instructions used by the settings slot. */
export const dictionaries = { en, zh, ja: en, de: en, es: en, fr: en, ru: en, pt: en }

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Mobile control settings. */
    uworkMobile: keyof typeof en
  }
}
