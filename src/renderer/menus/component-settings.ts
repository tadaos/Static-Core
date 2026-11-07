import { COMPONENT_SETTINGS_BYTES, componentSettingValid, type ComponentSetting, type ComponentSettingValue, type ComponentSettingValues } from '../../../packages/protocol/components'

// The Configurações tab's fields (plan T7, §6.4 §9): one per setting the manifest declares, by type. A draft is what
// the input holds: text and number as typed, a checkbox's state, a select's option ('' for none). Saving sends the
// whole set (component:settings-set replaces it): a field equal to its default is left out, so it follows the
// manifest's default if that changes; so is an empty one without a default (the component reads null).
export type SettingDraft = string | boolean
const has = (values: ComponentSettingValues, key: string) => Object.hasOwn(values, key)

export function settingDraft(setting: ComponentSetting, saved: ComponentSettingValues): SettingDraft {
  const value = has(saved, setting.key) ? saved[setting.key] : setting.default
  if (setting.type === 'boolean') return value === true
  return value === undefined ? '' : String(value)
}

// The default, as the field shows it next to its label.
export function settingDefaultLabel(setting: ComponentSetting): string {
  if (setting.default === undefined) return setting.type === 'boolean' ? 'padrão: desligado' : 'sem padrão'
  if (setting.type === 'boolean') return setting.default ? 'padrão: ligado' : 'padrão: desligado'
  if (setting.type === 'text' && setting.default === '') return 'padrão: vazio'
  return `padrão: ${setting.default}`
}

export type SettingParse = { ok: true; value: ComponentSettingValue | undefined } | { ok: false; error: string }
const NUMBER = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?$/
// One field: its value to save (undefined: left out) or why it cannot be saved.
export function parseSetting(setting: ComponentSetting, draft: SettingDraft): SettingParse {
  const same = (value: ComponentSettingValue) => value === setting.default
  switch (setting.type) {
    case 'boolean': {
      const value = draft === true
      return { ok: true, value: value === (setting.default ?? false) ? undefined : value }
    }
    case 'text': {
      const value = String(draft)
      if (!componentSettingValid(setting, value)) return { ok: false, error: 'Até 1024 caracteres, sem caracteres de controle.' }
      return { ok: true, value: same(value) || value === '' && setting.default === undefined ? undefined : value }
    }
    case 'number': {
      const text = String(draft).trim()
      if (!text) return { ok: true, value: undefined }
      const value = NUMBER.test(text) ? Number(text.replace(',', '.')) : NaN
      if (!Number.isFinite(value)) return { ok: false, error: 'Digite um número (como 10, -2 ou 1.5).' }
      return { ok: true, value: same(value) ? undefined : value }
    }
    case 'select': {
      const value = String(draft)
      if (!value) return { ok: true, value: undefined }
      if (!componentSettingValid(setting, value)) return { ok: false, error: 'Escolha uma das opções.' }
      return { ok: true, value: same(value) ? undefined : value }
    }
  }
}

// The whole set to save, or each field's problem (and quota when the values pass the 4 KiB main allows).
export function settingsValues(settings: ComponentSetting[], drafts: Record<string, SettingDraft>):
  { ok: true; values: ComponentSettingValues } | { ok: false; errors: Record<string, string>; quota: boolean } {
  const values: ComponentSettingValues = {}, errors: Record<string, string> = {}
  for (const setting of settings) {
    const parsed = parseSetting(setting, has(drafts as ComponentSettingValues, setting.key) ? drafts[setting.key] : settingDraft(setting, {}))
    if (!parsed.ok) errors[setting.key] = parsed.error
    else if (parsed.value !== undefined) values[setting.key] = parsed.value
  }
  if (Object.keys(errors).length) return { ok: false, errors, quota: false }
  if (new TextEncoder().encode(JSON.stringify(values)).length > COMPONENT_SETTINGS_BYTES) return { ok: false, errors, quota: true }
  return { ok: true, values }
}
