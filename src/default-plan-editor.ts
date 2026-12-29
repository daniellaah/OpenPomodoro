import { pathTip, planIcon, planTip } from './plan-tooltip.ts'
import type OpenPomodoro from './main.ts'
import { activePlanDay, dailyPlan, defaultPlanOn, defaultRows, MINUTE, planBasis, TITLE_LIMIT, type Plan, type Task } from './model.ts'
import { t } from './locale.ts'
import { folderSearch } from './folder-search.ts'
import { confirm } from './modals.ts'
import { displayCategory, drawIcon, minutesText, planTaskLabel, runUiAction, textButton } from './ui.ts'

type Draft = { rows: Task[]; fromPlan?: string }
type Sort = (list: HTMLElement, rows: Task[], reorder: (next: Task[]) => void) =>
  (line: HTMLElement, row: Task, name: string) => void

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

  cancel() {
    if (this.saving) return
    runUiAction(async () => {
      if (this.basis === JSON.stringify(this.draft.rows) || await confirm(this.plugin.app, {
        title: t('Discard default plan changes?', '放弃默认计划的修改？'),
        message: t('Your saved default and today’s plan will stay unchanged.', '已保存的默认计划和今日计划会保持原样。'),
        action: t('Discard', '放弃修改'), keep: t('Keep editing', '继续编辑'),
      })) this.close()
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
    panel.addClass('op-default-editor')
    panel.inert = this.saving
    const { rows, fromPlan } = this.draft
    const stale = today !== this.day || this.basis !== JSON.stringify(defaultPlanOn(state, today))
    const changed = fromPlan !== undefined && fromPlan !== planBasis(state, today)
    const copy = textButton(header, '', () => this.importToday(), 'op-default-import')
    drawIcon(copy.createSpan(), 'copy-plus', 'copy')
    copy.createSpan({ text: t('Import from today', '从今日计划导入') })
    copy.disabled = stale || !dailyPlan(state, today).length
    const body = panel.createDiv({ cls: 'op-default-body' })
    if (stale || changed) {
      const warning = body.createDiv({ cls: 'op-default-warning', attr: { role: 'alert' } })
      warning.createSpan({ text: stale ? t('The day or default changed. Reopen the default plan to continue.', '计划日或默认计划已变更，请重新打开默认计划。')
        : t('Today’s plan changed. Import again or reopen the default plan.', '今日计划已变更，请重新导入或重新打开默认计划。') })
    }
    const summary = body.createDiv({ cls: 'op-default-summary' })
    const total = summary.createEl('strong', { attr: { 'aria-live': 'polite' } })
    summary.createSpan({ text: t('Total planned', '计划总时长') })
    summary.createSpan({ text: rows.length + t(rows.length === 1 ? ' module' : ' modules', ' 个模块') })
    if (this.undo) {
      const undo = textButton(summary, t('Undo import', '撤销导入'), () => {
        this.draft = this.undo!
        this.undo = undefined
        this.redraw('default-tab')
      }, 'op-default-undo')
      undo.dataset.opFocus = 'default-undo'
    }
    const bar = summary.createDiv({ cls: 'op-default-bar', attr: { 'aria-hidden': 'true' } })
    const tools = body.createDiv({ cls: 'op-default-tools' })
    const add = (folder: string | null) => {
      const id = crypto.randomUUID()
      rows.push({ id, day: this.day, folder, estimate: 25, title: '', note: null, completedAt: null })
      this.query = ''
      this.redraw((folder ? 'default-minutes-' : 'default-name-') + id)
    }
    const vault = this.plugin.app.vault
    const search = folderSearch(this.plugin.app.keymap, tools, () => {
      const used = new Set(rows.map(row => row.folder))
      return vault.getAllFolders(true).map(folder => folder.path).filter(path => !used.has(path))
    }, async path => {
      if (vault.getFolderByPath(path) && !rows.some(row => row.folder === path)) add(path)
    }, path => path === '/' ? vault.getName() : path)
    search.dataset.opFocus = 'default-search'
    search.value = this.query
    search.addEventListener('input', () => { this.query = search.value })
    textButton(tools, t('+ Custom module', '＋ 自定义模块'), () => add(null), 'op-default-add')
    const list = body.createDiv({ cls: 'op-default-rows' })
    const footer = panel.createDiv({ cls: 'op-default-footer' })
    footer.createSpan({ text: t('New days only. Today stays unchanged.', '用于新计划，不改动今天的安排。') })
    textButton(footer, t('Cancel', '取消'), () => this.cancel(), 'op-default-cancel')
    const save = textButton(footer, t('Save default plan', '保存默认计划'), () => runUiAction(() => this.save()), 'op-default-save mod-cta')
    const grip = sort(list, rows, next => { this.draft.rows = next; this.redraw() })
    const shares: ((sum: number) => void)[] = []
    const update = () => {
      const sum = rows.reduce((value, row) => value + (row.estimate ?? 0), 0)
      total.setText(minutesText(sum * MINUTE))
      shares.forEach(show => show(sum))
      save.disabled = stale || changed || rows.some(row => row.estimate === null || (!row.folder && !row.title.trim()))
    }
    rows.forEach((row, index) => {
      const name = planTaskLabel(this.plugin.app, row)
      const color = 'var(--op-share-' + (index % 6) + ')'
      const segment = bar.createSpan()
      segment.setCssProps({ '--op-share': color })
      const line = list.createDiv({ cls: 'op-default-row' })
      line.dataset.sortId = row.id
      line.setCssProps({ '--op-share': color })
      grip(line, row, name)
      line.createSpan({ cls: 'op-default-dot' })
      const label = line.createDiv({ cls: 'op-default-name' })
      if (row.folder) {
        pathTip(label, row.folder)
        label.createEl('strong', { text: displayCategory(this.plugin.app, row) })
        if (!this.plugin.moduleAvailable(row)) label.createEl('small', { cls: 'op-default-warning', text: t('Missing folder · ', '目录缺失 · ') + row.folder })
        else if (row.folder.includes('/') && row.folder !== '/') label.createEl('small', { text: row.folder.slice(0, row.folder.lastIndexOf('/')) })
      } else {
        const prompt = t('Custom module name', '自定义模块名称')
        const input = label.createEl('input', { type: 'text', placeholder: prompt, attr: { maxlength: TITLE_LIMIT } })
        planTip(input, prompt)
        input.dataset.opFocus = 'default-name-' + row.id
        input.value = row.title
        input.oninput = () => { row.title = input.value; update() }
        label.createEl('small', { text: t('Custom module', '自定义模块') })
      }
      const slider = line.createEl('input', { type: 'range', attr: { min: 0, step: 1 } })
      planTip(slider, t('Adjust minutes', '调整分钟'), name)
      slider.dataset.opFocus = 'default-slider-' + row.id
      const share = line.createSpan({ cls: 'op-default-share' })
      const budget = line.createEl('label', { cls: 'op-default-budget' })
      const field = budget.createEl('input', { type: 'number', attr: { min: 0, max: 1440, step: 1, required: '' } })
      planTip(field, t('Target minutes', '目标分钟'), name)
      field.dataset.opFocus = 'default-minutes-' + row.id
      field.value = row.estimate?.toString() ?? ''
      budget.createSpan({ text: t('min', '分钟') })
      const sync = () => {
        slider.max = String(Math.max(360, Math.ceil((row.estimate ?? 0) / 60) * 60))
        slider.value = String(row.estimate ?? 0)
        slider.disabled = (row.estimate ?? 0) > 1440
      }
      sync()
      field.oninput = () => {
        row.estimate = field.validity.valid ? field.valueAsNumber : null
        field.setAttribute('aria-invalid', String(!field.validity.valid))
        sync()
        update()
      }
      slider.oninput = () => {
        field.value = slider.value
        field.removeAttribute('aria-invalid')
        row.estimate = slider.valueAsNumber
        update()
      }
      shares.push(sum => {
        const value = row.estimate ?? 0
        share.setText((sum ? Math.round(value * 100 / sum) : 0) + '%')
        segment.hidden = !value
        segment.setCssProps({ '--op-share-minutes': String(value) })
        slider.setCssProps({ '--op-filled': 100 * slider.valueAsNumber / Number(slider.max) + '%' })
      })
      planIcon(line, 'trash-2', t('Remove module', '移除模块'), () => {
        rows.splice(index, 1)
        const next = rows[index] ?? rows.at(-1)
        this.redraw(next ? 'default-minutes-' + next.id : 'default-tab')
      }, 'op-default-remove', name)
    })
    update()
  }
}
