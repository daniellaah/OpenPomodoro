import { UI_ICONS } from './catalog.ts'
import { errorText, t } from './locale.ts'
import { type App, getIcon, type Modal, Notice, Scope, setTooltip, type TooltipOptions } from 'obsidian'
import { MINUTE, localDateTime, shiftDay, wallClock, type Settings, floorMinute, categoryName, specificTask, type Task } from './model.ts'

export function displayCategory(app: App, task: Pick<Task, 'folder'>) {
  if (!task.folder) return t('Other', '其他')
  return task.folder === '/' ? app.vault.getName() : categoryName(task)
}

// SuggestModal intercepts Enter even with no results. Let focused buttons and form fields handle it natively.
export function allowPickerControls(modal: Modal, selector: string) {
  const controls = new Scope(modal.scope)
  controls.register([], 'Enter', () => true)
  modal.modalEl.addEventListener('focusin', event => {
    if ((event.target as HTMLElement).matches(selector)) modal.app.keymap.pushScope(controls)
  })
  const release = () => modal.app.keymap.popScope(controls)
  modal.modalEl.addEventListener('focusout', release)
  return release
}

export function renderFolderTrail(app: App, navigation: HTMLElement, root: string, current: string, navigate: (path: string) => void) {
  const trail = navigation.createDiv({ cls: 'op-path-trail', attr: { role: 'navigation', 'aria-label': t('Folder path', '目录路径') } })
  const crumb = (path: string, name: string) => {
    if (trail.childElementCount) drawIcon(trail.createSpan({ attr: { 'aria-hidden': 'true' } }), UI_ICONS.next)
    const el = path === current ? trail.createSpan({ text: name, attr: { 'aria-current': 'location' } })
      : textButton(trail, name, () => navigate(path))
    el.title = path
  }
  crumb(root, displayCategory(app, { folder: root }))
  let path = root === '/' ? '' : root
  for (const part of current.slice(path.length).split('/').filter(Boolean)) {
    path = path ? path + '/' + part : part
    crumb(path, part)
  }
  return trail
}

export function displayFileTitle(name: string) {
  const problem = /^LeetCode_0*(\d+)_(.+)$/i.exec(name)
  return problem ? problem[1] + ' · ' + problem[2].replaceAll('_', ' ') : name
}

export function planTaskLabel(app: App, task: Task) {
  return (!task.folder && specificTask(task)) || displayCategory(app, task)
}

/** `MM:SS`, rounded up so a countdown shows 25:00 at its start and 00:01 in its last second. */
export function clockText(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
}

/** `+MM:SS` for time counted past a deadline. */
export function overText(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return '+' + [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
}

export function dayClock(time: number, day: string, settings: Settings, precise = false) {
  const date = localDateTime(time, settings).slice(0, 10)
  const label = date === day ? '' : date === shiftDay(day, 1) ? t('Next day ', '次日 ')
    : date === shiftDay(day, -1) ? t('Previous day ', '前一日 ') : date + ' '
  const minute = label + wallClock(time, settings)
  if (!precise) return minute
  const seconds = String(Math.floor(time % MINUTE / 1000)).padStart(2, '0')
  const milliseconds = time % 1000
  return minute + ':' + seconds + (milliseconds ? '.' + String(milliseconds).padStart(3, '0') : '')
}

export function intervalRange(start: number, end: number, day: string, settings: Settings) {
  const precise = end - start < MINUTE
  return dayClock(start, day, settings, precise) + '–' + dayClock(end, day, settings, precise)
}

export function minutesText(ms: number) {
  const minutes = Math.floor(ms / MINUTE)
  if (minutes < 60) return minutes + 'm'
  return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '')
}

/** Row labels use the two displayed minute boundaries. Reports format their summed elapsed time once. */
export function intervalText(start: number, end: number, numeric = false) {
  if (end > start && end - start < MINUTE) return numeric ? '<1' : t('Under 1m', '不足 1m')
  const range = floorMinute(end) - floorMinute(start)
  return numeric ? String(range / MINUTE) : minutesText(range)
}

/** Draw the first of `names` this Obsidian has. */
export function drawIcon(parent: HTMLElement, ...names: string[]) {
  for (const name of names) {
    const icon = getIcon(name)
    if (!icon) continue
    parent.empty()
    parent.appendChild(icon)
    return
  }
}

export function textButton(parent: HTMLElement, label: string, click: (event: MouseEvent) => void, cls?: string) {
  const control = parent.createEl('button', { cls, text: label, attr: { type: 'button' } })
  control.addEventListener('click', click)
  return control
}

/** Obsidian's own icon button, with its name as tooltip and accessible label. */
export function iconButton(parent: HTMLElement, icons: string | string[], label: string, click: (event: MouseEvent) => void, cls?: string, tooltip?: TooltipOptions) {
  const control = parent.createEl('button', { cls: 'clickable-icon' + (cls ? ' ' + cls : ''), attr: { type: 'button', 'aria-label': label } })
  drawIcon(control, ...(typeof icons === 'string' ? [icons] : icons))
  setTooltip(control, label, tooltip)
  control.addEventListener('click', click)
  return control
}

/** DOM event listeners cannot report rejected promises to the user. */
export function runUiAction(action: () => Promise<void>): void {
  void action().catch((error: unknown) => {
    new Notice(error instanceof Error ? errorText(error.message) : t('Could not complete this action.', '无法完成此操作。'))
  })
}

/** Keep a control from being pressed twice while its action is saved. */
export function inFlight(control: HTMLButtonElement, action: () => Promise<unknown>) {
  if (control.disabled) return
  const doc = control.ownerDocument
  const wasFocused = doc.activeElement === control
  control.disabled = true
  void action().finally(() => {
    control.disabled = false
    if (wasFocused && control.isConnected && doc.activeElement === doc.body) control.focus({ preventScroll: true })
  })
}
