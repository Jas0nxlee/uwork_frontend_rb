/** Locale-owned product name; proper brand spelling is shared by all supported locales. */
export const en = { name: 'UWork' } as const
/** Chinese product name. */
export const zh = { name: 'UWork' } as const
/** Japanese product name. */
export const ja = { name: 'UWork' } as const
/** Spanish product name. */
export const es = { name: 'UWork' } as const
/** French product name. */
export const fr = { name: 'UWork' } as const
/** German product name. */
export const de = { name: 'UWork' } as const
/** Russian product name. */
export const ru = { name: 'UWork' } as const
/** Portuguese product name. */
export const pt = { name: 'UWork' } as const

/** Brand copy for the supported application locales. */
export const dictionaries = { en, zh, ja, es, fr, de, ru, pt }

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Product branding used by the UWork sidebar and blank home. */
    uworkBrand: keyof typeof en
  }
}
