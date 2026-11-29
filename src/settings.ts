import { describeSettings } from './modals.ts'
import { errorText, t } from './locale.ts'
import { type App, Notice, PluginSettingTab, Setting } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { minutesText } from './ui.ts'
import { BREAK_OPTIONS, FOCUS_OPTIONS, MINUTE, dailyPlan, dayDeadline, deadlineFromClock, estimatedFinish, isZone, localDateTime, wallClock, workDay, type Settings } from './model.ts'

const hour = (value: number) => String(value % 24).padStart(2, '0') + ':00'
const numbered = (values: number[], unit: string) => Object.fromEntries(values.map(value => [String(value), value + ' ' + unit]))

export class SettingsTab extends PluginSettingTab {
  private readonly plugin: OpenPomodoro

  private lockControls?: (locked: boolean) => void

  private refreshDeadline?: () => void

  refreshPlanControls() {
    if (!this.containerEl.isConnected) return
    this.lockControls?.(!!this.plugin.store?.state.timer)
    this.refreshDeadline?.()
  }

  constructor(app: App, plugin: OpenPomodoro) {
    super(app, plugin)
    this.plugin = plugin
  }

  display() {
    const { containerEl } = this
    this.refreshDeadline = undefined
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
    const set = async (change: Partial<Settings>) => {
      const saved = await this.plugin.act({ type: 'settings', value: change })
      if (!saved) this.display()
      return saved
    }
    const minutes = (name: string, description: string, key: 'focusMinutes' | 'shortBreak' | 'longBreak', values: number[]) =>
      new Setting(containerEl).setName(name).setDesc(description).addDropdown(dropdown => dropdown
        .addOptions(numbered(values, t('minutes', '分钟'))).setValue(String(settings[key])).onChange(value => set({ [key]: Number(value) })))

    new Setting(containerEl).setName(t('Timer', '计时器')).setHeading()
    minutes(t('Focus', '专注'), t('The length the dial offers first. Change it for one pomodoro with − and + on the dial.', '默认专注时长。可用表盘的 − 和 ＋ 调整单次时长。'), 'focusMinutes', FOCUS_OPTIONS)
    minutes(t('Short break', '短休息'), t('At the bell, choose how to record overtime before the break starts.', '铃响后先选择如何记录超时，再开始休息。'), 'shortBreak', BREAK_OPTIONS)
    minutes(t('Long break', '长休息'), t('Replaces the short break after several pomodoros in a row.', '连续完成指定数量的番茄后使用长休息。'), 'longBreak', BREAK_OPTIONS)
    new Setting(containerEl).setName(t('Long break after', '长休息间隔')).setDesc(t('Ten minutes away from focus begin the count again.', '离开专注十分钟后，连续番茄数重新计算。')).addDropdown(dropdown => dropdown
      .addOptions(numbered([2, 3, 4, 5, 6], t('pomodoros', '个番茄'))).setValue(String(settings.longBreakEvery)).onChange(value => set({ longBreakEvery: Number(value) })))

    new Setting(containerEl).setName(t('Day', '计划日')).setHeading()
    const before = hour((settings.dayStartHour + 23) % 24).replace(':00', ':59')
    const daySetting = new Setting(containerEl).setName(t('Day starts at', '一天开始于')).setDesc(before + t(' belongs to yesterday; ', ' 属于前一天，') + hour(settings.dayStartHour) + t(' starts today. Time across this boundary is split.', ' 开始新的一天。跨界记录按实际用时拆分。')).addDropdown(dropdown => dropdown
      .addOptions(Object.fromEntries(Array.from({ length: 13 }, (_, value) => [String(value), hour(value)])))
      .setDisabled(locked).setValue(String(settings.dayStartHour)).onChange(async value => {
        const start = Number(value)
        if (await set({ dayStartHour: start })) this.display()
      }))
    this.addDeadlineSetting()
    new Setting(containerEl).setName(t('Daily focus goal', '每日专注目标')).setDesc(t('Drawn on the timeline.', '目标显示在时间线上。')).addDropdown(dropdown => dropdown
      .addOption('0', t('None', '无')).addOptions(numbered(Array.from({ length: 12 }, (_, index) => index + 1), t('hours', '小时')))
      .setValue(String(settings.goalHours)).onChange(value => set({ goalHours: Number(value) })))
    const zoneSetting = new Setting(containerEl).setName(t('Time zone', '时区')).setDesc(t('Leave empty to use system time, or enter an IANA zone such as America/Los_Angeles.', '留空跟随系统，也可输入时区名称，例如 Asia/Shanghai。'))
    const error = zoneSetting.settingEl.createDiv({ cls: 'op-field-message', attr: { id: crypto.randomUUID(), role: 'alert' } })
    zoneSetting
      .addText(text => {
        text.setDisabled(locked).setPlaceholder(Intl.DateTimeFormat().resolvedOptions().timeZone).setValue(settings.timeZone)
        text.inputEl.addEventListener('change', () => {
          const zone = text.getValue().trim()
          const valid = isZone(zone)
          error.setText(valid ? '' : t('Unknown time zone. Try America/Los_Angeles or Asia/Shanghai.', '无法识别时区。可填写 Asia/Shanghai 或 America/Los_Angeles。'))
          text.inputEl.setAttribute('aria-invalid', String(!valid))
          text.inputEl.setAttribute('aria-describedby', zoneSetting.descEl.id + ' ' + error.id)
          if (valid) void set({ timeZone: zone })
        })
      })

    new Setting(containerEl).setName(t('Notifications', '通知')).setHeading()
    const allowed = 'Notification' in window ? Notification.permission : 'denied'
    new Setting(containerEl).setName(t('System notifications', '系统通知'))
      .setDesc(allowed === 'denied' ? t('Notifications for Obsidian are turned off in the system settings.', '系统设置已关闭 Obsidian 通知。')
        : t('When a pomodoro or a break is over and Obsidian is in the background.', 'Obsidian 在后台时，专注或休息结束会发出通知。'))
      .addToggle(toggle => toggle.setValue(settings.notifications && allowed === 'granted').setDisabled(allowed === 'denied').onChange(async value => {
        if (value && allowed !== 'granted' && await Notification.requestPermission() !== 'granted') {
          new Notice(t('System notification permission was not granted.', '尚未获得系统通知权限。'))
          this.display()
          return
        }
        await set({ notifications: value })
      }))
    const lockHint = t(' End the running timer to change this.', ' 请先结束当前计时再修改。')
    const controls = [daySetting, zoneSetting].map(setting => ({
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
    const save = setting.controlEl.createEl('button', { type: 'button', text: t('Save', '保存') })
    const clear = setting.controlEl.createEl('button', { type: 'button', text: t('Clear', '清除') })
    const preview = setting.descEl.createDiv({ attr: { role: 'status' } })
    let shownDay = '', savedTime = ''
    const refresh = () => {
      const state = this.plugin.store!.state
      const now = Date.now()
      const day = workDay(now, state.settings)
      const cutoff = dayDeadline(state, day)
      const stored = cutoff === null ? '' : wallClock(cutoff, state.settings)
      if (day !== shownDay || stored !== savedTime) clock.value = stored
      shownDay = day
      savedTime = stored
      clear.disabled = cutoff === null
      save.disabled = !clock.value || clock.value === stored
      preview.setText(t('Applies to this planner day only.', '仅对当前计划日生效。'))
      if (!clock.value) return
      try {
        const stamp = deadlineFromClock(day, clock.value, state.settings)
        const end = estimatedFinish(state, day, dailyPlan(state, day), now)
        const date = localDateTime(end, state.settings).slice(0, 10)
        const finish = (date === day ? '' : date + ' ') + wallClock(end, state.settings)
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
      await this.plugin.act({ type: 'set-stop', day: shownDay, clock: value })
      refresh()
    }
    clock.addEventListener('input', refresh)
    clock.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !save.disabled) { event.preventDefault(); save.click() }
    })
    save.onclick = () => void commit(clock.value)
    clear.onclick = () => void commit(null)
    this.refreshDeadline = refresh
    refresh()
  }
}
