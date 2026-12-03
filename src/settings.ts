import { isGapLabel, MAX_GAP_LABELS } from './activity-types.ts'
import { RECORD_TYPES } from './catalog.ts'
import { folderSearch } from './settings-folder-search.ts'
import { defaultPlanSetting } from './default-plan-settings.ts'
import { describeSettingRow } from './modals.ts'
import { errorText, t } from './locale.ts'
import { type App, Notice, PluginSettingTab, requireApiVersion, Setting } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { displayCategory, minutesText, runUiAction } from './ui.ts'
import { BREAK_OPTIONS, FOCUS_OPTIONS, MINUTE, gapLabelDefaults, focusHoursOn, focusHoursEffectiveDay, validateFocusHours, focusTimeOnDate, estimatedFinish, isZone, localDateTime, wallClock, activePlanDay, shiftDay, dayLocked, type FocusHours, type Settings } from './model.ts'

export const LONG_OTHER_MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120]

const numbered = (values: number[], unit: string) => Object.fromEntries(values.map(value => [String(value), value + ' ' + unit]))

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

export class SettingsTab extends PluginSettingTab {
  private readonly plugin: OpenPomodoro
  private indexedFolders?: string[]
  private lockControls?: (locked: boolean) => void
  private savingZone?: { value: string; fields: Set<HTMLInputElement> }
  private refreshGapDefaults?: () => void
  private refreshFocusHours?: () => void
  private refreshDefaultPlan?: () => void

  constructor(app: App, plugin: OpenPomodoro) {
    super(app, plugin)
    this.plugin = plugin
  }

  refreshPlanControls() {
    // Structural changes must also refresh the search index while the tab is closed.
    const folders = this.plugin.store?.state.settings.moduleFolders
    if (folders?.length !== this.indexedFolders?.length || folders?.some((path, i) => path !== this.indexedFolders?.[i])) {
      this.refreshDefinitions()
      return
    }
    if (!this.containerEl.isConnected) return
    this.lockControls?.(!!this.plugin.store?.state.timer)
    this.refreshGapDefaults?.()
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
    if (!settings) {
      return [group('', [row('OpenPomodoro', this.plugin.loadError || t('OpenPomodoro is loading.', '正在读取计划…'), setting => {
        if (this.plugin.loadError) setting.addButton(button => button.setButtonText(t('Retry loading plan', '重新读取计划')).onClick(async () => {
          button.setDisabled(true)
          await this.plugin.retryLoad()
          if (!this.plugin.store) this.refreshDefinitions()
        }))
      })])]
    }

    const numeric = (key: 'focusMinutes' | 'shortBreak' | 'longBreak' | 'longBreakEvery' | 'goalHours', name: string, desc: string, options: Record<string, string>) =>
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
    const minutes = t('minutes', '分钟')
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
        numeric('focusMinutes', t('Focus', '专注'), t('The length the dial offers first. Change it for one pomodoro with − and + on the dial.', '默认专注时长。可用表盘的 − 和 ＋ 调整单次时长。'), numbered(FOCUS_OPTIONS, minutes)),
        numeric('shortBreak', t('Short break', '短休息'), t('The default break after a pomodoro. Adjust the current break with − and + on the dial.', '每个番茄结束后默认的休息时长，休息中可用表盘上的 − 和 + 调整。'), numbered(BREAK_OPTIONS, minutes)),
        numeric('longBreak', t('Long break', '长休息'), t('Replaces the short break after several pomodoros in a row.', '连续完成指定数量的番茄后使用长休息。'), numbered(BREAK_OPTIONS, minutes)),
        numeric('longBreakEvery', t('Long break after', '长休息间隔'), t('Ten minutes away from focus begin the count again.', '离开专注十分钟后，连续番茄数重新计算。'), numbered([2, 3, 4, 5, 6], t('pomodoros', '个番茄'))),
      ]),
      group(t('Day', '计划日'), [
        row(t('Daily focus hours', '每日专注时段'), t('Set the hours when focus can start each day.', '设置每天可以开始专注的时段。'),
          setting => this.addFocusHoursSetting(setting)),
        numeric('goalHours', t('Daily focus goal', '每日专注目标'), t('Drawn on the timeline.', '目标显示在时间线上。'),
          { ...numbered(Array.from({ length: 12 }, (_, index) => index + 1), t('hours', '小时')), '0': t('None', '无') }),
        row(t('Long Other time threshold', '其他时间高亮阈值'),
          t('Highlight Other time records of at least this length on this device. Sleep is excluded.',
            '在此设备上，高亮达到该时长的其他时间记录，睡眠除外。'), setting => {
            setting.addDropdown(dropdown => dropdown.addOptions(numbered(LONG_OTHER_MINUTES, minutes))
              .setValue(String(this.plugin.longOtherMinutes)).onChange(value => this.plugin.setLongOtherMinutes(Number(value))))
          }),
        row(t('Default gap labels', '默认空档标签'),
          t('Fill unused timeline suggestions in this order. Choose an existing label to swap positions, or None to remove it.',
            '按此顺序补足时间线建议。选择已有标签可交换位置，选择「无」可移除。'), setting => this.addGapDefaults(setting)),
        row(t('Time zone', '时区'), t('Leave empty to use system time, or enter an IANA zone such as America/Los_Angeles.', '留空跟随系统，也可输入时区名称，例如 Asia/Shanghai。'),
          setting => this.addTimeZoneSetting(setting)),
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

  private addGapDefaults(setting: Setting) {
    setting.controlEl.addClass('op-gap-defaults')
    const options = RECORD_TYPES.filter(type => isGapLabel(type.id))
    const fields: HTMLSelectElement[] = []
    let saving = false
    const refresh = () => {
      const labels = gapLabelDefaults(this.plugin.store!.state.settings)
      fields.forEach((field, index) => {
        field.value = labels[index] ?? ''
        field.disabled = saving || index > labels.length
      })
    }
    for (let index = 0; index < MAX_GAP_LABELS; index++) {
      setting.addDropdown(dropdown => {
        const field = dropdown.selectEl
        field.setAttribute('aria-label', t('Default gap label ', '默认空档标签 ') + (index + 1))
        fields.push(field)
        dropdown.addOption('', t('None', '无'))
        for (const type of options) dropdown.addOption(type.id, type.name)
        dropdown.onChange(async value => {
          const labels = [...gapLabelDefaults(this.plugin.store!.state.settings)]
          const previous = labels.indexOf(value)
          if (previous >= 0) labels[previous] = labels[index] ?? ''
          labels[index] = value
          saving = true
          fields.forEach(field => { field.disabled = true })
          try {
            await this.set({ gapLabelDefaults: labels.filter(Boolean) })
          } finally {
            saving = false
            refresh()
          }
        })
      })
    }
    this.refreshGapDefaults = refresh
    refresh()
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

    const lockHint = zoneSetting.descEl.createSpan({ text: t(' End the running timer to change this.', ' 请先结束当前计时再修改。') })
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
    setting.controlEl.addClass('op-focus-hours-controls')
    const timeField = (name: string) => {
      const label = setting.controlEl.createEl('label')
      label.createSpan({ text: name })
      return label.createEl('input', { type: 'time', attr: { 'aria-label': name } })
    }
    const start = timeField(t('Start time', '开始时间'))
    const end = timeField(t('End time', '结束时间'))
    const actions = setting.controlEl.createDiv({ cls: 'op-focus-hours-actions' })
    const save = actions.createEl('button', { type: 'button', text: t('Save', '保存') })
    const clear = actions.createEl('button', { type: 'button', text: t('Clear', '清除') })
    const status = setting.descEl.createDiv({ attr: { role: 'status' } })
    let shownDay = '', storedStart = '', storedEnd = ''
    const refresh = () => {
      const state = this.plugin.store!.state
      const now = Date.now()
      const day = activePlanDay(state, now)
      const from = focusHoursEffectiveDay(state, day, now)
      const hours = focusHoursOn(state, from)
      if (day !== shownDay || storedStart !== (hours?.start ?? '') || storedEnd !== (hours?.end ?? '')) {
        start.value = storedStart = hours?.start ?? ''
        end.value = storedEnd = hours?.end ?? ''
        shownDay = day
      }
      const future = from !== day
      clear.disabled = !future && !hours
      save.disabled = !start.value || !end.value || (!future && start.value === storedStart && end.value === storedEnd)
      const messages: string[] = []
      if (future) {
        if (dayLocked(state, day, now)) messages.push(t('Today has ended.', '今天已结束。'))
        else if (state.stops[day] !== undefined) messages.push(t('This planner day keeps its saved deadline.', '当前计划日保留原截止时间。'))
        messages.push(from === shiftDay(day, 1) ? t('Changes apply from the next day.', '更改从次日起生效。')
          : t(`Changes apply from ${from}.`, `更改从 ${from} 起生效。`))
      }
      if (start.value || end.value) {
        try {
          validateFocusHours({ start: start.value, end: end.value })
          if (!future) {
            const opens = focusTimeOnDate(day, start.value, state.settings)
            const cutoff = focusTimeOnDate(day, end.value, state.settings)
            const finish = estimatedFinish(state, day, this.plugin.configuredPlan(state, day), state.timer ? now : Math.max(now, opens))
            const date = localDateTime(finish, state.settings).slice(0, 10)
            messages.push(t('Estimated finish with breaks ', '预计完成（含休息）') + (date === day ? '' : date + ' ') + wallClock(finish, state.settings))
            const delta = Math.round((cutoff - finish) / MINUTE)
            messages.push(delta === 0 ? t('On time', '预计准时完成')
              : (delta > 0 ? t('Time to spare · ', '预计提前 ') : t('Over deadline · ', '预计超时 ')) + minutesText(Math.abs(delta) * MINUTE))
            if (!save.disabled && state.timer && cutoff <= now) messages.push(t('Saving ends the current timer.', '保存后将结算当前计时。'))
          }
        } catch (error) {
          save.disabled = true
          messages.push(errorText((error as Error).message))
        }
      }
      status.setText(messages.join(' · '))
    }
    const commit = async (hours: FocusHours | null) => {
      if (await this.plugin.act({ type: 'set-focus-hours', day: shownDay, hours })) shownDay = ''
      refresh()
    }
    for (const input of [start, end]) {
      input.addEventListener('input', refresh)
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !save.disabled) { event.preventDefault(); save.click() }
      })
    }
    save.onclick = () => void commit({ start: start.value, end: end.value })
    clear.onclick = () => void commit(null)
    this.refreshFocusHours = refresh
    refresh()
  }
}
