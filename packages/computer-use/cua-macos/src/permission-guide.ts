/** macOS permission guide copy and private native request parameters. */
import { z } from 'zod'
import type { CuaBackend } from '@deepseek-ai/dsh-cua'

/** Native-only fields for opening the selected privacy pane. */
export const PermissionSettingsParameters = z.object({ settingsMessage: z.string().min(1) })
/** Native-only guide fields, validated again by the Swift request parser. */
export const PermissionGuideParameters = PermissionSettingsParameters.extend({
  instruction: z.string().min(1), backLabel: z.string().min(1), finderLabel: z.string().min(1),
  copyPathLabel: z.string().min(1), copiedLabel: z.string().min(1),
  copyFailureMessage: z.string().min(1), dropFailureMessage: z.string().min(1),
  unavailableMessage: z.string().min(1), pollIntervalMs: z.number().int().min(100).max(2 ** 31 - 1),
})

const en = {
  accessibilityGuide: 'In macOS 27.3 or later, click + under System & App Protection Override and choose {application} from Recently Requested. To browse, copy its path, click + and press ⇧⌘G in the file picker.',
  screenRecordingGuide: 'Enable {application} in the upper recording list. If missing, copy its path, click + below that list, press ⇧⌘G and paste.',
  copyPathLabel: 'Copy path',
  copiedLabel: 'Copied',
  copyFailureMessage: 'Could not copy the path. Use Show in Finder.',
  dropFailureMessage: 'Drop not accepted. Use + to select the app.',
  backLabel: 'Back',
  finderLabel: 'Show in Finder',
  unavailableMessage: 'Application unavailable. Enable Computer Use again and retry.',
  settingsMessage: 'Open System Settings > Privacy & Security > {permission} manually.',
  accessibility: 'System & App Protection Override (Accessibility before macOS 27.3)',
  screenRecording: 'Screen & System Audio Recording',
}

const zh = {
  accessibilityGuide: '在“系统与App保护覆盖”（macOS 27.3 起）点“＋”，从“最近请求”选 {application}。未列出时，复制路径，点“＋”选取 App，按 ⇧⌘G 粘贴。',
  screenRecordingGuide: '在“录屏与系统录音”上方列表中开启 {application}。未列出时，先复制路径，点该列表下的“＋”，按 ⇧⌘G 粘贴。',
  copyPathLabel: '复制路径',
  copiedLabel: '已复制',
  copyFailureMessage: '复制失败，请在 Finder 中显示此应用。',
  dropFailureMessage: '系统未接收拖放，请点“＋”添加应用。',
  backLabel: '返回',
  finderLabel: '在 Finder 中显示',
  unavailableMessage: '找不到此应用。请重新启用“自动电脑操作”插件后重试',
  settingsMessage: '请手动打开系统设置 > 隐私与安全 > {permission}',
  accessibility: '系统与App保护覆盖（macOS 27.3 以前为“辅助功能”）',
  screenRecording: '录屏与系统录音（屏幕录制）',
} satisfies typeof en

const ja = {
  accessibilityGuide: '「＋」を押して {application} を選択します。表示されない場合はパスをコピーし、ファイル選択画面で ⇧⌘G を押してペーストします。',
  screenRecordingGuide: '上の画面収録リストで {application} をオンにします。なければパスをコピーし、「＋」を押し、⇧⌘G でペーストします。',
  copyPathLabel: 'パスをコピー',
  copiedLabel: 'コピー済み',
  copyFailureMessage: 'コピーできません。Finder で表示してください。',
  dropFailureMessage: 'ドロップできません。「＋」から追加してください。',
  backLabel: '戻る',
  finderLabel: 'Finder で表示',
  unavailableMessage: 'アプリが見つかりません。Computer Use を再度有効にしてください。',
  settingsMessage: 'システム設定 > プライバシーとセキュリティ > {permission} を開いてください。',
  accessibility: 'アクセシビリティ',
  screenRecording: '画面収録',
} satisfies typeof en

const es = {
  accessibilityGuide: 'Pulsa + y elige {application}. Si no aparece, copia la ruta y pulsa ⇧⌘G en el selector de archivos para pegarla.',
  screenRecordingGuide: 'Activa {application} en la lista superior. Si no aparece, copia la ruta, pulsa + y usa ⇧⌘G para pegarla.',
  copyPathLabel: 'Copiar ruta',
  copiedLabel: 'Copiada',
  copyFailureMessage: 'No se pudo copiar la ruta. Usa Mostrar en Finder.',
  dropFailureMessage: 'No se pudo soltar la app. Pulsa + para añadirla.',
  backLabel: 'Volver',
  finderLabel: 'Mostrar en Finder',
  unavailableMessage: 'Aplicación no disponible. Vuelve a activar Computer Use e inténtalo de nuevo.',
  settingsMessage: 'Abre Configuración del sistema > Privacidad y seguridad > {permission}.',
  accessibility: 'Accesibilidad',
  screenRecording: 'Grabación de pantalla',
} satisfies typeof en

const fr = {
  accessibilityGuide: 'Cliquez sur + et choisissez {application}. Si elle manque, copiez le chemin et appuyez sur ⇧⌘G dans le sélecteur pour le coller.',
  screenRecordingGuide: 'Activez {application} dans la liste du haut. Si elle manque, copiez le chemin, cliquez sur + puis utilisez ⇧⌘G pour le coller.',
  copyPathLabel: 'Copier le chemin',
  copiedLabel: 'Copié',
  copyFailureMessage: 'Copie impossible. Utilisez Afficher dans le Finder.',
  dropFailureMessage: 'Dépôt refusé. Utilisez + pour ajouter l’app.',
  backLabel: 'Retour',
  finderLabel: 'Afficher dans le Finder',
  unavailableMessage: 'Application introuvable. Réactivez Computer Use et réessayez.',
  settingsMessage: 'Ouvrez Réglages Système > Confidentialité et sécurité > {permission}.',
  accessibility: 'Accessibilité',
  screenRecording: "Enregistrement d'écran",
} satisfies typeof en

const de = {
  accessibilityGuide: 'Klicke auf + und wähle {application}. Fehlt die App, kopiere den Pfad und füge ihn mit ⇧⌘G im Dateidialog ein.',
  screenRecordingGuide: 'Aktiviere {application} in der oberen Liste. Fehlt die App, kopiere den Pfad, klicke auf + und füge ihn mit ⇧⌘G ein.',
  copyPathLabel: 'Pfad kopieren',
  copiedLabel: 'Kopiert',
  copyFailureMessage: 'Kopieren fehlgeschlagen. Nutze „Im Finder anzeigen“.',
  dropFailureMessage: 'Ablegen abgelehnt. Füge die App über + hinzu.',
  backLabel: 'Zurück',
  finderLabel: 'Im Finder anzeigen',
  unavailableMessage: 'Anwendung nicht verfügbar. Aktiviere Computer Use erneut.',
  settingsMessage: 'Öffne Systemeinstellungen > Datenschutz & Sicherheit > {permission}.',
  accessibility: 'Barrierefreiheit',
  screenRecording: 'Bildschirmaufzeichnung',
} satisfies typeof en

const ru = {
  accessibilityGuide: 'Нажмите + и выберите {application}. Если приложения нет, скопируйте путь и нажмите ⇧⌘G в окне выбора, чтобы вставить его.',
  screenRecordingGuide: 'Включите {application} в верхнем списке. Если приложения нет, скопируйте путь, нажмите + и вставьте путь через ⇧⌘G.',
  copyPathLabel: 'Скопировать путь',
  copiedLabel: 'Скопировано',
  copyFailureMessage: 'Не удалось скопировать путь. Выберите «Показать в Finder».',
  dropFailureMessage: 'Перетаскивание отклонено. Добавьте приложение через +.',
  backLabel: 'Назад',
  finderLabel: 'Показать в Finder',
  unavailableMessage: 'Приложение недоступно. Снова включите Computer Use и повторите попытку.',
  settingsMessage: 'Вручную откройте Системные настройки > Конфиденциальность и безопасность > {permission}.',
  accessibility: 'Универсальный доступ',
  screenRecording: 'Запись экрана',
} satisfies typeof en

const pt = {
  accessibilityGuide: 'Clique em + e selecione {application}. Se o app não aparecer, copie o caminho e pressione ⇧⌘G no seletor de arquivos para colá-lo.',
  screenRecordingGuide: 'Ative {application} na lista superior. Se não aparecer, copie o caminho, clique em + e pressione ⇧⌘G para colá-lo.',
  copyPathLabel: 'Copiar caminho',
  copiedLabel: 'Copiado',
  copyFailureMessage: 'Falha ao copiar. Use Mostrar no Finder.',
  dropFailureMessage: 'O sistema não aceitou o item. Adicione o app com +.',
  backLabel: 'Voltar',
  finderLabel: 'Mostrar no Finder',
  unavailableMessage: 'Aplicativo indisponível. Ative Computer Use novamente e tente de novo.',
  settingsMessage: 'Abra Ajustes do Sistema > Privacidade e Segurança > {permission}.',
  accessibility: 'Acessibilidade',
  screenRecording: 'Gravação de tela',
} satisfies typeof en

const dictionaries = new Map<string, typeof en>(Object.entries({ en, zh, ja, es, fr, de, ru, pt }))

/**
 * Resolve native permission copy from the Client language; unsupported languages use English.
 * @param pollIntervalMs Interval between native guide permission and position checks.
 * @returns Provider-owned parameters for the selected permission action.
 */
export function createPermissionParameters(pollIntervalMs: number): CuaBackend['permissionParameters'] {
  return (method, permission, locale) => {
    const language = locale.toLowerCase().replace(/-.*/, '')
    const text = dictionaries.get(language) ?? en
    const settingsMessage = text.settingsMessage.replace('{permission}', text[permission])
    if (method === 'openPermissionSettings') return { permission, settingsMessage }
    return { permission, settingsMessage, pollIntervalMs,
      instruction: permission === 'accessibility' ? text.accessibilityGuide : text.screenRecordingGuide,
      copyPathLabel: text.copyPathLabel, copiedLabel: text.copiedLabel,
      copyFailureMessage: text.copyFailureMessage, dropFailureMessage: text.dropFailureMessage,
      backLabel: text.backLabel, finderLabel: text.finderLabel, unavailableMessage: text.unavailableMessage }
  }
}
