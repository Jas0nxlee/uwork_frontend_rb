/** Settings and submission text for the UWork feedback form. */
export const en = {
  title: 'Help & feedback',
  intro: 'Tell us what went wrong or what you would like to see. Your message and the diagnostics below go to your organization\'s UWork console as a ticket.',
  category: 'What is this about?',
  categoryBug: 'Something is broken',
  categoryUsage: 'How do I use it',
  categorySuggestion: 'Feature suggestion',
  categoryAccount: 'Account or quota',
  categoryModel: 'Model or network is slow',
  categoryOther: 'Something else',
  description: 'Describe the problem',
  descriptionPlaceholder: 'What did you do, what did you expect, and what happened instead?',
  descriptionRequired: 'Describe the problem before sending.',
  descriptionTooLong: 'The description is too long. Shorten it and try again.',
  contact: 'Contact (optional)',
  contactPlaceholder: 'WeCom name, email address, or phone number',
  diagnostics: 'Send diagnostics with this report',
  diagnosticsHint: 'Version, platform, language, and session error details. Never your password, sign-in token, API key, or conversation text.',
  diagnosticsPreview: 'Preview diagnostics',
  submit: 'Send feedback',
  sending: 'Sending…',
  sent: 'Sent. Your ticket number is {ticket}. Keep this number when you follow up.',
  failedIdentity: 'Sign in to your enterprise account, then send it again. Your draft is kept.',
  failedInvalid: 'Check the description and contact fields, then send it again. Your draft is kept.',
  failedRateLimited: 'Too many reports in a short time. Wait a few minutes, then send it again. Your draft is kept.',
  failedNetwork: 'Could not reach the UWork console. Check your network, then send it again. Your draft is kept.',
  failedTimeout: 'The UWork console did not answer in time. Try again in a moment. Your draft is kept.',
  failedServer: 'The UWork console could not accept the report right now. Try again later. Your draft is kept.',
  failedUnavailable: 'The feedback form is not available on this computer. Try again after signing in again.',
  tooLong: 'Characters: {count} / {max}',
}
const zh: Record<keyof typeof en, string> = {
  title: '帮助与反馈',
  intro: '遇到问题或者想要什么功能，可以在这里告诉我们。描述和下面的诊断信息会以工单的形式提交到你所在组织的 UWork 控制台。',
  category: '这是哪类问题？',
  categoryBug: '功能出故障',
  categoryUsage: '不会用',
  categorySuggestion: '功能建议',
  categoryAccount: '账号与额度',
  categoryModel: '模型或网络很慢',
  categoryOther: '其他',
  description: '问题描述',
  descriptionPlaceholder: '你刚才做了什么？期望看到什么？实际发生了什么？',
  descriptionRequired: '请先填写问题描述再提交。',
  descriptionTooLong: '描述太长了，请精简后再提交。',
  contact: '联系方式（可选）',
  contactPlaceholder: '企业微信名、邮箱或手机号',
  diagnostics: '附带诊断信息',
  diagnosticsHint: '包含版本、系统、语言与会话的错误摘要。绝不会包含密码、登录令牌、API 密钥或对话正文。',
  diagnosticsPreview: '展开查看诊断信息',
  submit: '提交反馈',
  sending: '正在提交…',
  sent: '已提交，工单号 {ticket}。后续跟进时请提供这个编号。',
  failedIdentity: '请先登录企业账号再提交；草稿已保留。',
  failedInvalid: '请检查问题描述和联系方式后再提交；草稿已保留。',
  failedRateLimited: '短时间提交太频繁，请几分钟后再试；草稿已保留。',
  failedNetwork: '连不上 UWork 控制台，请检查网络后再试；草稿已保留。',
  failedTimeout: 'UWork 控制台响应超时，请稍后再试；草稿已保留。',
  failedServer: 'UWork 控制台暂时无法受理这条反馈，请稍后再试；草稿已保留。',
  failedUnavailable: '当前电脑上的反馈服务不可用，请重新登录后再试。',
  tooLong: '已输入 {count} / {max} 字',
}

/** Localized labels used by the settings slot. Other languages fall back to English for now. */
export const dictionaries = { en, zh, ja: en, de: en, es: en, fr: en, ru: en, pt: en }

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Help and feedback settings. */
    uworkFeedback: keyof typeof en
  }
}
