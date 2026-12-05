import { isGapLabel, MAX_GAP_LABELS } from './activity-types.ts'
import { RECORD_TYPES, typeName } from './catalog.ts'
import { folderSearch } from './settings-folder-search.ts'
import { defaultPlanSetting } from './default-plan-settings.ts'
import { describeSettingRow } from './modals.ts'
import { errorText, t } from './locale.ts'
import { type App, FuzzySuggestModal, Notice, PluginSettingTab, requireApiVersion, Setting } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { displayCategory, runUiAction } from './ui.ts'
import { BREAK_OPTIONS, FOCUS_OPTIONS, gapLabelDefaults, focusHoursOn, nextOpenFocusHoursDay, focusHoursIssue, isZone, activePlanDay, type Settings } from './model.ts'

export const LONG_OTHER_MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120]

const numbered = (values: number[], unit: string) => Object.fromEntries(values.map(value => [String(value), value + unit]))

type SettingRow = { name: string; desc?: string; render: (setting: Setting) => void }

function row(name: string, desc: string | undefined, controls: (setting: Setting) => void): SettingRow {
  return { name, desc, render(setting) {
    controls(setting)
    describeSettingRow(setting.settingEl)
  } }
}

function group(heading: string, items: SettingRow[]) {
  return { type: 'group' as const, cls: 'op-settings', heading, items }
}

class GapLabelPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private selected: string[], private choose: (id: string) => void) {
    super(app)
    this.setPlaceholder(t('Search labels', '搜索标签'))
  }

  getItems() { return RECORD_TYPES.map(type => type.id).filter(id => isGapLabel(id) && !this.selected.includes(id)) }
  getItemText(id: string) { return typeName(id) }
  onChooseItem(id: string) { this.choose(id) }
}

export class SettingsTab extends PluginSettingTab {
  private readonly plugin: OpenPomodoro
  private indexedFolders?: string[]
  private lockControls?: (locked: boolean) => void
  private savingZone?: { value: string; fields: Set<HTMLInputElement> }
  private indexedGapLabels: string[] = []
  private gapLabelWrites = Promise.resolve()
  private refreshFocusHours?: () => void
  private refreshDefaultPlan?: () => void

  constructor(app: App, plugin: OpenPomodoro) {
    super(app, plugin)
    this.plugin = plugin
  }

  refreshPlanControls() {
    // Structural changes must also refresh the search index while the tab is closed.
    const settings = this.plugin.store?.state.settings
    const folders = settings?.moduleFolders
    const labels = settings ? gapLabelDefaults(settings) : []
    if (labels.length !== this.indexedGapLabels.length || labels.some((id, i) => id !== this.indexedGapLabels[i])
      || folders?.length !== this.indexedFolders?.length || folders?.some((path, i) => path !== this.indexedFolders?.[i])) {
      this.refreshDefinitions()
      return
    }
    if (!this.containerEl.isConnected) return
    this.lockControls?.(!!this.plugin.store?.state.timer)
    this.refreshFocusHours?.()
    this.refreshDefaultPlan?.()
  }

  private refreshDefinitions() {
    if (requireApiVersion('1.13.0')) this.update()
    else if (this.containerEl.isConnected) this.renderLegacy()
  }

  private set(change: Partial<Settings>) {
    return this.plugin.act({ type: 'settings', value: change })
  }

  getSettingDefinitions() {
    const settings = this.plugin.store?.state.settings
    this.indexedFolders = settings?.moduleFolders
    this.indexedGapLabels = settings ? gapLabelDefaults(settings) : []
    if (!settings) {
      return [group('', [row('OpenPomodoro', this.plugin.loadError || t('OpenPomodoro is loading.', '正在读取计划…'), setting => {
        if (this.plugin.loadError) setting.addButton(button => button.setButtonText(t('Retry loading plan', '重新读取计划')).onClick(async () => {
          button.setDisabled(true)
          await this.plugin.retryLoad()
          if (!this.plugin.store) this.refreshDefinitions()
        }))
      })])]
    }

    const numeric = (key: 'focusMinutes' | 'shortBreak' | 'longBreak' | 'longBreakEvery', name: string, desc: string, options: Record<string, string>) =>
      row(name, desc, setting => {
        setting.addDropdown(dropdown => {
          dropdown.addOptions(options).setValue(String(this.plugin.store!.state.settings[key])).onChange(async value => {
            if (!await this.set({ [key]: Number(value) }) && dropdown.getValue() === value) {
              dropdown.setValue(String(this.plugin.store!.state.settings[key]))
            }
          })
        })
      })
    const folderHint = t('Search by folder name or path. Select a result to add it as a module.', '可按目录名或路径搜索，选中结果即可添加模块。')
    return [
      group(t('Task modules', '任务模块'), [
        row(t('Module folders', '模块目录'), settings.moduleFolders.length ? folderHint : t('No modules configured yet. ', '尚未配置任务模块。') + folderHint,
          setting => this.addFolderSearch(setting)),
        ...settings.moduleFolders.map(path => row(t('Module folder · ', '模块目录 · ') + path, undefined, setting => {
          setting.setName(displayCategory({ folder: path }))
          setting.nameEl.title = path
          setting.settingEl.addClass('op-module-entry')
          if (!this.app.vault.getFolderByPath(path)) setting.setDesc(t('Folder missing from this vault', '仓库中找不到此目录'))
          setting.addExtraButton(button => button.setIcon('x').setTooltip(t('Remove module · ', '移除模块 · ') + path).onClick(() =>
            this.set({ moduleFolders: this.plugin.store!.state.settings.moduleFolders.filter(folder => folder !== path) })))
        })),
        row(t('Default plan', '默认计划'), undefined, setting => { this.refreshDefaultPlan = defaultPlanSetting(setting, this.plugin) }),
      ]),
      group(t('Timer', '计时器'), [
        numeric('focusMinutes', t('Focus', '专注'), t('The length the dial offers first. Change it for one pomodoro with − and + on the dial.', '默认专注时长。可用表盘的 − 和 ＋ 调整单次时长。'), numbered(FOCUS_OPTIONS, 'm')),
        numeric('shortBreak', t('Short break', '短休息'), t('The default break after a pomodoro. Adjust the current break with − and + on the dial.', '每个番茄结束后默认的休息时长，休息中可用表盘上的 − 和 + 调整。'), numbered(BREAK_OPTIONS, 'm')),
        numeric('longBreak', t('Long break', '长休息'), t('Replaces the short break after several pomodoros in a row.', '连续完成指定数量的番茄后使用长休息。'), numbered(BREAK_OPTIONS, 'm')),
        numeric('longBreakEvery', t('Long break after', '长休息间隔'), t('The count resets after 10m away from focus.', '离开专注 10m 后，连续番茄数重新计算。'), numbered([2, 3, 4, 5, 6], t(' pomodoros', ' 个番茄'))),
      ]),
      group(t('Day', '计划日'), [
        row(t('Daily focus hours', '每日专注时段'), undefined,
          setting => this.addFocusHoursSetting(setting)),
        row(t('Time zone', '时区'), undefined,
          setting => this.addTimeZoneSetting(setting)),
      ]),
      group(t('Timeline', '时间线'), [
        row(t('Long Other time threshold', '其他时间高亮阈值'), undefined, setting => {
          setting.addDropdown(dropdown => dropdown.addOptions(numbered(LONG_OTHER_MINUTES, 'm'))
            .setValue(String(this.plugin.longOtherMinutes)).onChange(value => this.plugin.setLongOtherMinutes(Number(value))))
        }),
        ...this.gapLabelRows(this.indexedGapLabels),
      ]),
      group(t('Notifications', '通知'), [
        row(t('System notifications', '系统通知'), t('Notify when focus or break time is up while Obsidian is in the background.', 'Obsidian 在后台时，专注或休息时间到会发出通知。'),
          setting => this.addNotificationSetting(setting)),
      ]),
    ]
  }

  // Obsidian before 1.13 calls display() directly. Render the same rows there.
  display() { this.renderLegacy() }

  private renderLegacy() {
    const { containerEl } = this
    containerEl.empty()
    containerEl.addClass('op-settings')
    for (const section of this.getSettingDefinitions()) {
      if (section.heading) new Setting(containerEl).setName(section.heading).setHeading()
      for (const item of section.items) {
        const setting = new Setting(containerEl).setName(item.name)
        if (item.desc) setting.setDesc(item.desc)
        item.render(setting)
      }
    }
  }

  // Apply each edit to the last saved order, including clicks made during a write.
  private editGapLabels(edit: (labels: string[]) => string[]) {
    this.gapLabelWrites = this.gapLabelWrites.then(async () => {
      const current = gapLabelDefaults(this.plugin.store!.state.settings)
      const next = edit(current)
      if (next !== current) await this.set({ gapLabelDefaults: next })
    })
  }

  private gapLabelRows(labels: string[]) {
    const move = (id: string, step: number) => this.editGapLabels(current => {
      const from = current.indexOf(id)
      const to = from + step
      if (from < 0 || to < 0 || to >= current.length) return current
      const next = [...current]
      next.splice(from, 1)
      next.splice(to, 0, id)
      return next
    })
    return [
      row(t('Default gap labels', '默认空档标签'), undefined, setting => {
        setting.setHeading().addButton(button => button.setButtonText(t('Add label', '添加标签'))
          .setDisabled(labels.length >= MAX_GAP_LABELS).onClick(() => {
            new GapLabelPicker(this.app, labels, id => this.editGapLabels(current =>
              current.length >= MAX_GAP_LABELS || current.includes(id) ? current : [...current, id])).open()
          }))
      }),
      ...labels.map((id, i) => row((i + 1) + ' · ' + typeName(id), undefined, setting => {
        const name = ' · ' + typeName(id)
        setting.addExtraButton(button => button.setIcon('arrow-up').setTooltip(t('Move up', '上移') + name)
          .setDisabled(i === 0).onClick(() => move(id, -1)))
        setting.addExtraButton(button => button.setIcon('arrow-down').setTooltip(t('Move down', '下移') + name)
          .setDisabled(i === labels.length - 1).onClick(() => move(id, 1)))
        setting.addExtraButton(button => button.setIcon('x').setTooltip(t('Remove', '移除') + name)
          .onClick(() => this.editGapLabels(current => current.filter(label => label !== id))))
      })),
    ]
  }

  private addFolderSearch(setting: Setting) {
    setting.settingEl.addClass('op-module-setting')
    setting.controlEl.addClass('op-module-controls')
    folderSearch(this.app.keymap, setting.controlEl, () => {
      const configured = new Set(this.plugin.store!.state.settings.moduleFolders)
      return this.app.vault.getAllFolders(true).map(folder => folder.path).filter(path => !configured.has(path))
    }, async path => {
      const current = this.plugin.store!.state.settings.moduleFolders
      if (!this.app.vault.getFolderByPath(path) || current.includes(path)) return
      if (await this.set({ moduleFolders: [...current, path] })) {
        this.containerEl.querySelector<HTMLInputElement>('.op-folder-search input')?.focus({ preventScroll: true })
      }
    })
  }

  private addTimeZoneSetting(zoneSetting: Setting) {
    zoneSetting.setClass('op-zone-setting')
    const error = zoneSetting.settingEl.querySelector<HTMLElement>(':scope > .op-field-message') ?? zoneSetting.settingEl.createDiv({ cls: 'op-field-message', attr: { id: crypto.randomUUID(), role: 'alert' } })
    error.empty()
    zoneSetting
      .addText(text => {
        text.setDisabled(!!this.plugin.store?.state.timer).setPlaceholder(Intl.DateTimeFormat().resolvedOptions().timeZone).setValue(this.plugin.store!.state.settings.timeZone)
        this.bindTimeZone(text.inputEl, error, zoneSetting.descEl)
      })

    const lockHint = zoneSetting.descEl.createSpan({ text: t('End the running timer to change this.', '请先结束当前计时再修改。') })
    const field = zoneSetting.controlEl.querySelector('input')!
    this.lockControls = locked => {
      field.disabled = locked
      lockHint.hidden = !locked
    }
    this.lockControls(!!this.plugin.store?.state.timer)
  }

  private bindTimeZone(input: HTMLInputElement, error: HTMLElement, description: HTMLElement) {
    const showPending = () => {
      if (!this.savingZone) return false
      this.savingZone.fields.add(input)
      input.value = this.savingZone.value
      input.readOnly = true
      return true
    }
    showPending()
    input.addEventListener('change', () => runUiAction(async () => {
      if (showPending()) return
      const zone = input.value.trim()
      const valid = isZone(zone)
      error.setText(valid ? '' : t('Unknown time zone. Try America/Los_Angeles or Asia/Shanghai.', '无法识别时区。可填写 Asia/Shanghai 或 America/Los_Angeles。'))
      input.setAttribute('aria-invalid', String(!valid))
      input.setAttribute('aria-describedby', description.id + ' ' + error.id)
      if (!valid) return

      const fields = new Set([input])
      this.savingZone = { value: zone, fields }
      input.readOnly = true
      try {
        await this.set({ timeZone: zone })
      } finally {
        this.savingZone = undefined
        // Search and the settings tab can rebuild a field during the same write.
        for (const field of fields) {
          field.readOnly = false
          field.value = this.plugin.store!.state.settings.timeZone
        }
      }
    }))
  }

  private addNotificationSetting(setting: Setting) {
    const denied = t('Notifications for Obsidian are turned off in the system settings.', '系统设置已关闭 Obsidian 通知。')
    const allowed = 'Notification' in window ? Notification.permission : 'denied'
    if (allowed === 'denied') setting.setDesc(denied)
    setting.addToggle(toggle => toggle.setValue(this.plugin.store!.state.settings.notifications && allowed === 'granted').setDisabled(allowed === 'denied').onChange(async value => {
      if (value && Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
        new Notice(t('System notification permission was not granted.', '尚未获得系统通知权限。'))
        toggle.setValue(false)
        if (Notification.permission === 'denied') {
          toggle.setDisabled(true)
          setting.setDesc(denied)
        }
        return
      }
      if (!await this.set({ notifications: value })) toggle.setValue(this.plugin.store!.state.settings.notifications && Notification.permission === 'granted')
    }))
  }

  private addFocusHoursSetting(setting: Setting) {
    setting.setClass('op-focus-hours-setting')
    setting.controlEl.addClass('op-focus-hours-controls')
    const timeField = (name: string) => {
      const label = setting.controlEl.createEl('label')
      label.createSpan({ text: name })
      return label.createEl('input', { type: 'time', attr: { 'aria-label': name } })
    }
    const start = timeField(t('Start time', '开始时间'))
    const end = timeField(t('End time', '结束时间'))
    const feedback = setting.settingEl.querySelector<HTMLElement>(':scope > .op-field-message')
      ?? setting.settingEl.createDiv({ cls: 'op-field-message', attr: { id: crypto.randomUUID(), role: 'status' } })
    end.setAttribute('aria-errormessage', feedback.id)
    let shownDay = '', storedStart = '', storedEnd = ''
    let timeout: number | undefined
    let pendingWrites = 0
    let revision = 0

    const validate = () => {
      const issue = start.value && end.value ? focusHoursIssue({ start: start.value, end: end.value }) : null
      const message = issue ? errorText(issue) : ''
      if (feedback.textContent !== message) feedback.setText(message)
      end.setAttribute('aria-invalid', String(!!issue))
      return !issue
    }
    const refresh = () => {
      const state = this.plugin.store!.state
      const now = Date.now()
      const day = activePlanDay(state, now)
      const hours = focusHoursOn(state, nextOpenFocusHoursDay(state, day, now))
      const savedStart = hours?.start ?? ''
      const savedEnd = hours?.end ?? ''
      // A slow write can finish while the user is already editing the next value.
      if (day !== shownDay || (!pendingWrites && (storedStart !== savedStart || storedEnd !== savedEnd))) {
        window.clearTimeout(timeout)
        timeout = undefined
        start.value = savedStart
        end.value = savedEnd
        shownDay = day
      }
      storedStart = savedStart
      storedEnd = savedEnd
      validate()
    }
    const save = async () => {
      if (timeout === undefined) return
      window.clearTimeout(timeout)
      timeout = undefined
      if (!pendingWrites && start.value === storedStart && end.value === storedEnd) return
      const edit = revision
      const hours = start.value ? { start: start.value, end: end.value } : null
      pendingWrites++
      try {
        const saved = await this.plugin.act({ type: 'set-focus-hours', day: shownDay, hours })
        if (!saved && edit === revision) shownDay = ''
      } finally {
        pendingWrites--
        refresh()
      }
    }
    const edited = () => {
      revision++
      window.clearTimeout(timeout)
      timeout = undefined
      if (!validate() || start.validity.badInput || end.validity.badInput || !!start.value !== !!end.value) return
      timeout = window.setTimeout(save, 600)
    }
    for (const input of [start, end]) {
      input.addEventListener('input', edited)
      input.addEventListener('blur', event => {
        if (event.relatedTarget !== start && event.relatedTarget !== end) void save()
      })
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') void save()
      })
    }
    this.refreshFocusHours = refresh
    refresh()
  }
}
