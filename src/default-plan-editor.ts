import type OpenPomodoro from './main.ts'
import { activePlanDay, dailyPlan, defaultPlanOn, defaultRows, MINUTE, planBasis, TITLE_LIMIT, type Plan, type Task } from './model.ts'
import { t } from './locale.ts'
import { moduleTools, planAllocation } from './plan-allocation.ts'
import { confirm } from './modals.ts'
import { drawIcon, iconButton, minutesText, planTaskLabel, runUiAction, textButton } from './ui.ts'

type Draft = { rows: Task[]; fromPlan?: string }
type Sort = (list: HTMLElement, rows: Task[], reorder: (next: Task[]) => void) =>
  (line: HTMLElement, row: Task, name: string) => void

function moduleLabel(plugin: OpenPomodoro, line: HTMLElement, row: Task, name: string, update?: () => void) {
  const label = line.createDiv({ cls: 'op-default-name' })
  if (!row.folder && update) {
    const prompt = t('Custom module name', '自定义模块名称')
    const input = label.createEl('input', { type: 'text', placeholder: prompt, attr: { 'aria-label': prompt, maxlength: TITLE_LIMIT } })
    input.dataset.opFocus = 'default-name-' + row.id
    input.value = row.title
    input.oninput = () => { row.title = input.value; update() }
  } else label.createEl('strong', { text: name })
  if (!row.folder) label.createEl('small', { text: t('Custom module', '自定义模块') })
  else {
    label.title = row.folder
    if (!plugin.moduleAvailable(row)) label.createEl('small', { cls: 'op-default-warning', text: t('Missing folder · ', '目录缺失 · ') + row.folder })
    else if (row.folder.includes('/') && row.folder !== '/') label.createEl('small', { text: row.folder.slice(0, row.folder.lastIndexOf('/')) })
  }
}

function defaultFooter(panel: HTMLElement) {
  panel.createDiv({ cls: 'op-default-footer', text: t('New days only. Today stays unchanged.', '用于新计划，不改动今天的安排。') })
}

export function renderDefaultPreview(plugin: OpenPomodoro, panel: HTMLElement, header: HTMLElement, rows: Task[], edit: () => void) {
  panel.addClass('op-default-preview')
  const button = textButton(header, '', edit, 'op-plan-edit')
  button.dataset.opFocus = 'default-edit'
  const editLabel = t('Edit plan', '编辑计划')
  button.setAttribute('aria-label', editLabel)
  button.title = editLabel
  drawIcon(button.createSpan({ cls: 'op-button-icon' }), 'pencil')
  button.createSpan({ cls: 'op-default-action-label', text: editLabel })
  const body = panel.createDiv({ cls: 'op-default-body' })
  const allocation = planAllocation(body, rows, row => row.estimate ?? 0)
  const list = body.createDiv({ cls: 'op-default-rows', attr: { role: 'list', 'aria-label': t('Modules', '模块') } })
  for (const row of rows) {
    const line = list.createDiv({ cls: 'op-default-row', attr: { role: 'listitem' } })
    allocation.identify(line, row)
    moduleLabel(plugin, line, row, planTaskLabel(plugin.app, row))
    allocation.showShare(line, row)
    line.createSpan({ cls: 'op-default-duration', text: minutesText((row.estimate ?? 0) * MINUTE) })
  }
  allocation.update()
  defaultFooter(panel)
}

/** A view-local draft survives timer redraws without mutating today's modules. */
export class DefaultPlanEditor {
  private basis: string
  private draft: Draft
  private undo?: Draft
  private query = ''
  private saving = false

  constructor(private plugin: OpenPomodoro, private day: string, private redraw: (focus?: string) => void,
    private close: () => void) {
    const rows = defaultPlanOn(plugin.store!.state, day)
    this.basis = JSON.stringify(rows)
    this.draft = { rows }
  }

  references(paths: ReadonlySet<string>) {
    return this.draft.rows.some(row => row.folder && paths.has(row.folder))
  }

  private get dirty() { return this.basis !== JSON.stringify(this.draft.rows) }

  cancel(close = this.close) {
    if (this.saving) return
    runUiAction(async () => {
      if (!this.dirty || await confirm(this.plugin.app, {
        title: t('Discard default plan changes?', '放弃默认计划的修改？'),
        message: t('Your saved default and today’s plan will stay unchanged.', '已保存的默认计划和今日计划会保持原样。'),
        action: t('Discard', '放弃修改'), keep: t('Keep editing', '继续编辑'),
      })) close()
    })
  }

  private importToday() {
    runUiAction(async () => {
      if (!await confirm(this.plugin.app, {
        title: t('Import from today?', '从今日计划导入？'),
        message: t('Replace the draft with today’s modules, order and minutes. Tasks and focus records stay with today.',
          '用今天的模块、顺序和时长替换草稿。任务和专注记录仍保留在今天。'),
        action: t('Import', '导入'), keep: t('Cancel', '取消'),
      })) return
      const state = this.plugin.store!.state
      const today = activePlanDay(state, Date.now())
      if (today !== this.day) return this.redraw()
      const rows = defaultRows(dailyPlan(state, today))
      if (!rows.length) return this.redraw()
      this.undo = this.draft
      this.draft = { rows, fromPlan: planBasis(state, today) }
      this.query = ''
      this.redraw('default-undo')
    })
  }

  private async save() {
    if (this.saving) return
    this.saving = true
    this.redraw()
    let saved = false
    try {
      saved = await this.plugin.act({ type: 'save-default-plan', day: this.day, basis: this.basis, ...this.draft })
    } finally {
      this.saving = false
      if (saved) this.close()
      else this.redraw()
    }
  }

  render(panel: HTMLElement, header: HTMLElement, state: Plan, today: string, sort: Sort) {
    panel.addClass('op-default-editor', 'op-plan-editing')
    panel.inert = this.saving
    const { rows, fromPlan } = this.draft
    const stale = today !== this.day || this.basis !== JSON.stringify(defaultPlanOn(state, today))
    const changed = fromPlan !== undefined && fromPlan !== planBasis(state, today)
    const actions = header.createDiv({ cls: 'op-plan-actions' })
    const copy = textButton(actions, '', () => this.importToday(), 'op-default-import')
    drawIcon(copy.createSpan(), 'copy-plus', 'copy')
    const importLabel = t('Import from today', '从今日计划导入')
    copy.setAttribute('aria-label', importLabel)
    copy.title = importLabel
    copy.createSpan({ cls: 'op-default-action-label', text: importLabel })
    copy.disabled = stale || !dailyPlan(state, today).length
    textButton(actions, t('Cancel', '取消'), () => this.cancel(), 'op-default-cancel')
    const save = textButton(actions, t('Save', '保存'), () => runUiAction(() => this.save()), 'op-default-save mod-cta')
    const body = panel.createDiv({ cls: 'op-default-body' })
    if (stale || changed) {
      const warning = body.createDiv({ cls: 'op-default-warning', attr: { role: 'alert' } })
      warning.createSpan({ text: stale ? t('The day or default changed. Reopen the default plan to continue.', '计划日或默认计划已变更，请重新打开默认计划。')
        : t('Today’s plan changed. Import again or reopen the default plan.', '今日计划已变更，请重新导入或重新打开默认计划。') })
    }
    const allocation = planAllocation(body, rows, row => row.estimate ?? 0)
    if (this.undo) {
      const undo = textButton(allocation.summary, t('Undo import', '撤销导入'), () => {
        this.draft = this.undo!
        this.undo = undefined
        this.redraw('default-tab')
      }, 'op-default-undo')
      undo.dataset.opFocus = 'default-undo'
    }
    const add = (folder: string | null) => {
      const id = crypto.randomUUID()
      rows.push({ id, day: this.day, folder, estimate: 25, title: '', note: null, completedAt: null })
      this.query = ''
      this.redraw((folder ? 'default-minutes-' : 'default-name-') + id)
    }
    const search = moduleTools(this.plugin.app, body, rows, this.query, value => { this.query = value },
      async path => add(path), () => add(null))
    search.dataset.opFocus = 'default-search'
    const list = body.createDiv({ cls: 'op-default-rows' })
    defaultFooter(panel)
    const grip = sort(list, rows, next => { this.draft.rows = next; this.redraw() })
    const update = () => {
      allocation.update()
      save.disabled = stale || changed || !this.dirty || rows.some(row => row.estimate === null || (!row.folder && !row.title.trim()))
    }
    rows.forEach((row, index) => {
      const name = planTaskLabel(this.plugin.app, row)
      const line = list.createDiv({ cls: 'op-default-row' })
      line.dataset.sortId = row.id
      grip(line, row, name)
      allocation.identify(line, row)
      moduleLabel(this.plugin, line, row, name, update)
      const slider = allocation.controls(line, row, name, 'default-slider-' + row.id)
      const budget = line.createEl('label', { cls: 'op-default-budget' })
      const field = budget.createEl('input', { type: 'number', attr: { min: 0, max: 1440, step: 1, required: '', 'aria-label': t('Target minutes · ', '目标分钟 · ') + name } })
      field.dataset.opFocus = 'default-minutes-' + row.id
      field.value = row.estimate?.toString() ?? ''
      budget.createSpan({ text: t('min', '分钟') })
      field.onfocus = () => field.select()
      field.oninput = () => {
        row.estimate = field.validity.valid ? field.valueAsNumber : null
        field.setAttribute('aria-invalid', String(!field.validity.valid))
        update()
      }
      slider.oninput = () => {
        field.value = slider.value
        field.removeAttribute('aria-invalid')
        row.estimate = slider.valueAsNumber
        update()
      }
      iconButton(line, 'trash-2', t('Remove · ', '移除 · ') + name, () => {
        rows.splice(index, 1)
        const next = rows[index] ?? rows.at(-1)
        this.redraw(next ? 'default-minutes-' + next.id : 'default-tab')
      }, 'op-default-remove')
    })
    update()
  }
}
