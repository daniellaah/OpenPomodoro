import { Modal, Setting } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { activePlanDay, defaultPlanOn, specificTask, TITLE_LIMIT } from './model.ts'
import { t } from './locale.ts'
import { folderSearch } from './settings-folder-search.ts'
import { displayCategory, planTaskLabel, iconButton, inFlight, textButton } from './ui.ts'

export function defaultPlanSetting(parent: HTMLElement, plugin: OpenPomodoro) {
  const setting = new Setting(parent).setName(t('Default plan', '默认计划'))
    .addButton(button => button.setButtonText(t('Edit default plan', '编辑默认计划')).onClick(() => editDefaultPlan(plugin)))
  const refresh = () => {
    const state = plugin.store!.state
    const rows = defaultPlanOn(state, activePlanDay(state, Date.now()))
    const summary = rows.map(row => planTaskLabel(row) + ' · ' + (row.estimate ?? 0) + t(' min', ' 分钟')).join('\n')
      || t('No default modules yet.', '尚未设置默认模块。')
    if (setting.descEl.textContent !== summary) setting.setDesc(summary)
  }
  setting.descEl.addClass('op-default-summary')
  refresh()
  return refresh
}

function editDefaultPlan(plugin: OpenPomodoro) {
  const state = plugin.store!.state
  const day = activePlanDay(state, Date.now())
  const original = defaultPlanOn(state, day)
  const basis = JSON.stringify(original)
  const rows = original.map(row => ({ ...row }))
  const modal = new Modal(plugin.app)
  modal.setTitle(t('Edit default plan', '编辑默认计划'))
  const body = modal.contentEl
  body.createEl('p', { cls: 'setting-item-description', text: t('New plans inherit these modules, their order and their target minutes.', '新计划会沿用这些模块、排列顺序和目标分钟。') })
  const list = body.createDiv({ cls: 'op-default-rows' })
  const available = () => plugin.moduleFolders().filter(path => !rows.some(row => row.folder === path))
  const search = folderSearch(body, available, async folder => {
    if (!available().includes(folder)) return
    rows.push({ id: crypto.randomUUID(), day, folder, estimate: 25, title: '', note: null, completedAt: null })
    search.value = ''
    render()
    focusRow(rows.length - 1)
  }, folder => displayCategory({ folder }))
  search.placeholder = t('Search configured modules', '搜索已配置的模块')
  search.setAttribute('aria-label', search.placeholder)
  const focusRow = (index: number) => (list.children[index]?.querySelector('input') ?? search).focus()
  textButton(body, t('+ Add Other', '＋ 添加其他'), () => {
    rows.push({ id: crypto.randomUUID(), day, folder: null, estimate: 25, title: '', note: null, completedAt: null })
    render()
    focusRow(rows.length - 1)
  })
  const actions = body.createDiv({ cls: 'modal-button-container' })
  textButton(actions, t('Cancel', '取消'), () => modal.close())
  const save = textButton(actions, t('Save default plan', '保存默认计划'), () => inFlight(save, async () => {
    const current = plugin.store!.state
    if (day !== activePlanDay(current, Date.now()) || basis !== JSON.stringify(defaultPlanOn(current, day))) {
      stale.hidden = false
      return
    }
    if (await plugin.act({ type: 'save-default-plan', day, basis, rows: rows.map(row => ({ ...row })) })) modal.close()
  }), 'mod-cta')
  const stale = body.createDiv({ attr: { role: 'alert' } })
  stale.hidden = true
  stale.createEl('p', { text: t('The default plan changed. Reopen it to edit the latest version.', '默认计划已更新，请重新打开最新版本后编辑。') })
  textButton(stale, t('Load current default', '载入最新默认计划'), () => { modal.close(); editDefaultPlan(plugin) })
  function render() {
    list.empty()
    const configured = new Set(plugin.moduleFolders())
    const updateSave = () => { save.disabled = rows.some(row => row.estimate === null || (row.folder ? !configured.has(row.folder) : !specificTask(row).trim())) }
    rows.forEach((row, index) => {
      const name = displayCategory(row)
      const setting = new Setting(list).setName(name)
      if (!row.folder) {
        const input = setting.controlEl.createEl('input', { type: 'text', placeholder: t('Specific task', '具体任务'),
          attr: { 'aria-label': t('Other · specific task', '其他 · 具体任务'), maxlength: TITLE_LIMIT } })
        input.value = specificTask(row)
        input.oninput = () => { row.title = input.value; row.note = null; updateSave() }
      } else setting.nameEl.title = row.folder
      if (row.folder && !configured.has(row.folder)) setting.setDesc(t('Module unavailable. Remove it or restore its folder in settings.', '该模块不可用，请移除它或在设置中恢复模块目录。'))
      const field = setting.controlEl.createEl('input', { type: 'number', attr: { min: 0, max: 1440, step: 1, required: '', 'aria-label': t('Target minutes · ', '目标分钟 · ') + name } })
      field.value = row.estimate?.toString() ?? ''
      field.oninput = () => {
        row.estimate = field.validity.valid ? field.valueAsNumber : null
        field.setAttribute('aria-invalid', String(!field.validity.valid))
        updateSave()
      }
      setting.controlEl.createSpan({ text: t('min', '分钟') })
      const move = (step: number) => {
        rows.splice(index + step, 0, ...rows.splice(index, 1))
        render()
        focusRow(index + step)
      }
      iconButton(setting.controlEl, 'arrow-up', t('Move up · ', '上移 · ') + name, () => move(-1)).disabled = index === 0
      iconButton(setting.controlEl, 'arrow-down', t('Move down · ', '下移 · ') + name, () => move(1)).disabled = index === rows.length - 1
      iconButton(setting.controlEl, 'trash-2', t('Remove · ', '移除 · ') + name, () => {
        rows.splice(index, 1)
        render()
        focusRow(Math.min(index, rows.length - 1))
      })
    })
    search.disabled = !available().length
    updateSave()
  }
  render()
  modal.open()
}
