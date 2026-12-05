import type { Setting } from 'obsidian'
import { describeSettingRow } from './modals.ts'

export type SettingRow = { name: string; desc?: string; render: (setting: Setting) => void }

export function row(name: string, desc: string | undefined, controls: (setting: Setting) => void): SettingRow {
  return { name, desc, render(setting) {
    controls(setting)
    describeSettingRow(setting.settingEl)
  } }
}
