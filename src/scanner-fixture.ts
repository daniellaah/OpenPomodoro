import type { PluginSettingTab } from 'obsidian'

export function refreshForScanner(tab: PluginSettingTab): void {
  tab.update()
}
