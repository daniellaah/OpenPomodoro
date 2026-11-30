import { folderSearch } from './settings-folder-search.ts'
import { defaultPlanSetting } from './default-plan-settings.ts'
import { describeSettings } from './modals.ts'
import { errorText, t } from './locale.ts'
import { type App, type DropdownComponent, Notice, PluginSettingTab, Setting } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { displayCategory, minutesText } from './ui.ts'
import { BREAK_OPTIONS, FOCUS_OPTIONS, MINUTE, dayDeadline, deadlineFromClock, estimatedFinish, isZone, localDateTime, wallClock, activePlanDay, dayLocked, type Settings } from './model.ts'

const numbered = (values: number[], unit: string) => Object.fromEntries(values.map(value => [String(value), value + ' ' + unit]))

export class SettingsTab extends PluginSettingTab {
  private readonly plugin: OpenPomodoro

  private lockControls?: (locked: boolean) => void

  private refreshDeadline?: () => void
  private refreshDefaultPlan?: () => void

  refreshPlanControls() {
    if (!this.containerEl.isConnected) return
    this.lockControls?.(!!this.plugin.store?.state.timer)
    this.refreshDeadline?.()
    this.refreshDefaultPlan?.()
  }

  constructor(app: App, plugin: OpenPomodoro) {
    super(app, plugin)
    this.plugin = plugin
  }

  display() {
    const { containerEl } = this
    this.refreshDeadline = undefined
    this.refreshDefaultPlan = undefined
    this.lockControls = undefined
    containerEl.empty()
    containerEl.addClass('op-settings')
    const settings = this.plugin.store?.state.settings
    if (!settings) {
      containerEl.createEl('p', { text: this.plugin.loadError || t('OpenPomodoro is loading.', '正在读取计划…') })
      if (this.plugin.loadError) new Setting(containerEl).addButton(button => button
        .setButtonText(t('Retry loading plan', '重新读取计划')).onClick(async () => {
          button.setDisabled(true)
          try { await this.plugin.retryLoad() } finally { this.display() }
        }))
      return
    }
    // A refused change puts the form back on what is saved.
    const locked = !!this.plugin.store?.state.timer
    const set = (change: Partial<Settings>) => this.plugin.act({ type: 'settings', value: change })
    const numberSetting = (dropdown: DropdownComponent, key: 'focusMinutes' | 'shortBreak' | 'longBreak' | 'longBreakEvery' | 'goalHours') => {
      dropdown.setValue(String(settings[key])).onChange(async value => {
        if (!await set({ [key]: Number(value) }) && dropdown.getValue() === value) {
          dropdown.setValue(String(this.plugin.store!.state.settings[key]))
        }
      })
    }
    const minutes = (name: string, description: string, key: 'focusMinutes' | 'shortBreak' | 'longBreak', values: number[]) =>
      new Setting(containerEl).setName(name).setDesc(description).addDropdown(dropdown =>
        numberSetting(dropdown.addOptions(numbered(values, t('minutes', '分钟'))), key))

    new Setting(containerEl).setName(t('Task modules', '任务模块')).setHeading()
    const folderHint = t('Search by folder name or path. Select a result to add it as a module.',
      '可按目录名或路径搜索，选中结果即可添加模块。')
    const folderSetting = new Setting(containerEl).setName(t('Module folders', '模块目录'))
      .setDesc(settings.moduleFolders.length ? folderHint : t('No modules configured yet. ', '尚未配置任务模块。') + folderHint)
    folderSetting.settingEl.addClass('op-module-setting')
    folderSetting.controlEl.addClass('op-module-controls')
    folderSearch(folderSetting.controlEl, () => {
      const configured = new Set(this.plugin.store!.state.settings.moduleFolders)
      return this.app.vault.getAllFolders(true).map(folder => folder.path).filter(path => !configured.has(path))
    }, async path => {
      const current = this.plugin.store!.state.settings.moduleFolders
      if (!this.app.vault.getFolderByPath(path) || current.includes(path)) return
      if (await set({ moduleFolders: [...current, path] })) {
        this.display()
        containerEl.querySelector<HTMLInputElement>('.op-folder-search input')?.focus({ preventScroll: true })
      }
    })
    for (const path of settings.moduleFolders) {
      const row = new Setting(containerEl).setName(displayCategory({ folder: path }))
      row.nameEl.title = path
      row.settingEl.addClass('op-module-entry')
      if (!this.app.vault.getFolderByPath(path)) row.setDesc(t('Folder missing from this vault', '仓库中找不到此目录'))
      row.addExtraButton(button => button.setIcon('x').setTooltip(t('Remove module · ', '移除模块 · ') + path).onClick(async () => {
        await set({ moduleFolders: this.plugin.store!.state.settings.moduleFolders.filter(folder => folder !== path) })
        this.display()
      }))
    }

    this.refreshDefaultPlan = defaultPlanSetting(containerEl, this.plugin)
    new Setting(containerEl).setName(t('Timer', '计时器')).setHeading()
    minutes(t('Focus', '专注'), t('The length the dial offers first. Change it for one pomodoro with − and + on the dial.', '默认专注时长。可用表盘的 − 和 ＋ 调整单次时长。'), 'focusMinutes', FOCUS_OPTIONS)
    minutes(t('Short break', '短休息'), t('At the bell, choose how to record overtime before the break starts.', '铃响后先选择如何记录超时，再开始休息。'), 'shortBreak', BREAK_OPTIONS)
    minutes(t('Long break', '长休息'), t('Replaces the short break after several pomodoros in a row.', '连续完成指定数量的番茄后使用长休息。'), 'longBreak', BREAK_OPTIONS)
    new Setting(containerEl).setName(t('Long break after', '长休息间隔')).setDesc(t('Ten minutes away from focus begin the count again.', '离开专注十分钟后，连续番茄数重新计算。')).addDropdown(dropdown =>
      numberSetting(dropdown.addOptions(numbered([2, 3, 4, 5, 6], t('pomodoros', '个番茄'))), 'longBreakEvery'))

    new Setting(containerEl).setName(t('Day', '计划日')).setHeading()
    this.addDeadlineSetting()
    new Setting(containerEl).setName(t('Daily focus goal', '每日专注目标')).setDesc(t('Drawn on the timeline.', '目标显示在时间线上。')).addDropdown(dropdown =>
      numberSetting(dropdown.addOption('0', t('None', '无')).addOptions(numbered(Array.from({ length: 12 }, (_, index) => index + 1), t('hours', '小时'))), 'goalHours'))
    const zoneSetting = new Setting(containerEl).setName(t('Time zone', '时区')).setDesc(t('Leave empty to use system time, or enter an IANA zone such as America/Los_Angeles.', '留空跟随系统，也可输入时区名称，例如 Asia/Shanghai。'))
    const error = zoneSetting.settingEl.createDiv({ cls: 'op-field-message', attr: { id: crypto.randomUUID(), role: 'alert' } })
    zoneSetting.setClass('op-zone-setting')
      .addText(text => {
        text.setDisabled(locked).setPlaceholder(Intl.DateTimeFormat().resolvedOptions().timeZone).setValue(settings.timeZone)
        text.inputEl.addEventListener('change', async () => {
          const zone = text.getValue().trim()
          const valid = isZone(zone)
          error.setText(valid ? '' : t('Unknown time zone. Try America/Los_Angeles or Asia/Shanghai.', '无法识别时区。可填写 Asia/Shanghai 或 America/Los_Angeles。'))
          text.inputEl.setAttribute('aria-invalid', String(!valid))
          text.inputEl.setAttribute('aria-describedby', zoneSetting.descEl.id + ' ' + error.id)
          if (valid && !await set({ timeZone: zone }) && text.getValue().trim() === zone) text.setValue(this.plugin.store!.state.settings.timeZone)
        })
      })

    new Setting(containerEl).setName(t('Notifications', '通知')).setHeading()
    const allowed = 'Notification' in window ? Notification.permission : 'denied'
    const notificationSetting = new Setting(containerEl).setName(t('System notifications', '系统通知'))
      .setDesc(allowed === 'denied' ? t('Notifications for Obsidian are turned off in the system settings.', '系统设置已关闭 Obsidian 通知。')
        : t('When a pomodoro or a break is over and Obsidian is in the background.', 'Obsidian 在后台时，专注或休息结束会发出通知。'))
      .addToggle(toggle => toggle.setValue(settings.notifications && allowed === 'granted').setDisabled(allowed === 'denied').onChange(async value => {
        if (value && Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
          new Notice(t('System notification permission was not granted.', '尚未获得系统通知权限。'))
          toggle.setValue(false)
          if (Notification.permission === 'denied') {
            toggle.setDisabled(true)
            notificationSetting.setDesc(t('Notifications for Obsidian are turned off in the system settings.', '系统设置已关闭 Obsidian 通知。'))
          }
          return
        }
        if (!await set({ notifications: value })) toggle.setValue(this.plugin.store!.state.settings.notifications && Notification.permission === 'granted')
      }))
    const lockHint = t(' End the running timer to change this.', ' 请先结束当前计时再修改。')
    const controls = [zoneSetting].map(setting => ({
      field: setting.controlEl.querySelector<HTMLInputElement | HTMLSelectElement>('select, input')!,
      text: setting.descEl.createSpan({ text: lockHint }),
    }))
    this.lockControls = active => {
      for (const { field, text } of controls) {
        field.disabled = active
        text.hidden = !active
      }
    }
    this.lockControls(locked)
    describeSettings(containerEl)
  }

  private addDeadlineSetting() {
    const setting = new Setting(this.containerEl).setName(t('Today’s deadline', '今日截止时间'))
    setting.controlEl.addClass('op-deadline-controls')
    const clock = setting.controlEl.createEl('input', { type: 'time' })
    const date = setting.controlEl.createEl('select', { attr: { 'aria-label': t('Deadline day', '截止日期') } })
    date.createEl('option', { value: 'today', text: t('Same day', '当日') })
    date.createEl('option', { value: 'next', text: t('Next day', '次日') })
    const save = setting.controlEl.createEl('button', { type: 'button', text: t('Save', '保存') })
    const clear = setting.controlEl.createEl('button', { type: 'button', text: t('Clear', '清除') })
    const preview = setting.descEl.createDiv({ attr: { role: 'status' } })
    let shownDay = '', savedStamp: number | null = null
    const refresh = () => {
      const state = this.plugin.store!.state
      const now = Date.now()
      const day = activePlanDay(state, now)
      const cutoff = dayDeadline(state, day)
      const stored = cutoff === null ? '' : wallClock(cutoff, state.settings)
      const savedNext = cutoff !== null && localDateTime(cutoff, state.settings).slice(0, 10) > day
      if (day !== shownDay || cutoff !== savedStamp) {
        clock.value = stored
        date.value = savedNext ? 'next' : 'today'
      }
      shownDay = day
      savedStamp = cutoff
      clock.disabled = date.disabled = dayLocked(state, day, now)
      clear.disabled = clock.disabled || cutoff === null
      save.disabled = clock.disabled || !clock.value || (clock.value === stored && (date.value === 'next') === savedNext)
      preview.setText(t('Applies to this planner day only.', '仅对当前计划日生效。'))
      if (!clock.value) return
      try {
        const stamp = deadlineFromClock(day, clock.value, state.settings, date.value === 'next')
        const end = estimatedFinish(state, day, this.plugin.configuredPlan(state, day), now)
        const finishDate = localDateTime(end, state.settings).slice(0, 10)
        const finish = (finishDate === day ? '' : finishDate + ' ') + wallClock(end, state.settings)
        const delta = Math.round((stamp - end) / MINUTE)
        const timing = delta === 0 ? t('On time', '预计准时完成')
          : (delta > 0 ? t('Time to spare · ', '预计提前 ') : t('Over deadline · ', '预计超时 ')) + minutesText(Math.abs(delta) * MINUTE)
        const parts = [t('Estimated finish with breaks ', '预计完成（含休息）') + finish, timing]
        if (localDateTime(stamp, state.settings).slice(0, 10) !== day) parts.push(t('Deadline is after midnight', '截止时间在次日凌晨'))
        if (!save.disabled && state.timer && stamp <= now) parts.push(t('Saving ends the current timer.', '保存后将结算当前计时。'))
        preview.setText(parts.join(' · '))
      } catch (error) {
        save.disabled = true
        preview.setText(errorText((error as Error).message))
      }
    }
    const commit = async (value: string | null) => {
      await this.plugin.act({ type: 'set-stop', day: shownDay, clock: value, nextDay: date.value === 'next' })
      refresh()
    }
    clock.addEventListener('input', () => {
      date.value = Number(clock.value.slice(0, 2)) < 6 ? 'next' : 'today'
      refresh()
    })
    date.addEventListener('change', refresh)
    clock.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !save.disabled) { event.preventDefault(); save.click() }
    })
    save.onclick = () => void commit(clock.value)
    clear.onclick = () => void commit(null)
    this.refreshDeadline = refresh
    refresh()
  }
}
