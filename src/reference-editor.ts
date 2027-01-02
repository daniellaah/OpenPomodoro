import { headingOptions } from './task-headings.ts'
import { Notice, TFile, type TAbstractFile } from 'obsidian'
import { t } from './locale.ts'
import { reference, type Atom } from './task-composer.ts'
import { linkText, partText } from './task-content.ts'
import { textButton } from './ui.ts'
import type OpenPomodoro from './main.ts'

export type Inspection = { index: number; alias: string; search: string }

/** Apply changes to the draft first. The outer Save remains the only plan write. */
export function inspectReference(panel: HTMLElement, plugin: OpenPomodoro, atom: Atom, draft: Inspection,
  apply: (atom: Atom) => void, cancel: () => void) {
  const { vault } = plugin.app
  const file = atom.file
  const missing = !file || vault.getAbstractFileByPath(file.path) !== file
  const path = file?.path ?? atom.ref.path
  const host = panel.createDiv({ cls: 'op-inspection' })
  host.createDiv({ cls: 'op-ref-path' + (missing ? ' is-missing' : ''), text: (missing ? t('Missing · ', '已失效 · ') : '') + linkText(path, atom.ref.heading) })
  const label = host.createEl('label', { text: t('Display name', '显示名称') })
  const alias = label.createEl('input', { type: 'text', placeholder: partText({ type: atom.ref.type, path, heading: atom.ref.heading }),
    attr: { maxlength: 160, 'data-op-focus': 'reference-alias' } })
  alias.value = draft.alias
  alias.oninput = () => { draft.alias = alias.value }
  const search = host.createEl('input', { type: 'search', placeholder: t('Search files, folders or #headings…', '搜索文件、目录或输入 # 选择标题…'),
    attr: { 'aria-label': t('Replace reference', '重新关联'), 'data-op-focus': 'reference-search' } })
  search.value = draft.search
  const list = host.createDiv({ cls: 'op-ref-matches' })
  const finish = (target: TAbstractFile, selected = atom.selected, heading?: string) => {
    if (vault.getAbstractFileByPath(target.path) !== target) {
      new Notice(t('File changed. Search again.', '文件已变更，请重新搜索。'))
      return
    }
    const name = draft.alias.trim()
    apply({ file: target, selected, ref: { ...reference(target), ...(heading && { heading }), ...(name && { alias: name }) } })
  }
  let active = 0
  const highlight = (index: number) => {
    const rows = list.querySelectorAll('button')
    if (!rows.length) return
    active = (index + rows.length) % rows.length
    rows.forEach((button, i) => button.toggleClass('is-active', i === active))
    rows[active].scrollIntoView({ block: 'nearest' })
  }
  const matches = () => {
    list.empty()
    draft.search = search.value
    if (!draft.search.trim()) return
    if (draft.search.startsWith('#') && file instanceof TFile && !missing) {
      for (const option of headingOptions(plugin.app.metadataCache, [file], draft.search.slice(1))) {
        textButton(list, option.detail + ' · ' + option.title, () => finish(file, true, option.heading))
      }
    } else for (const candidate of plugin.notes.find('/', draft.search.trim(), 20)) {
      const target = vault.getAbstractFileByPath(candidate)
      if (!target) continue
      const button = textButton(list, candidate, () => finish(target, true))
      button.title = candidate
    }
    highlight(0)
    if (!list.childElementCount) list.setText(t('No matches', '没有匹配项'))
  }
  search.oninput = matches
  matches()
  const actions = host.createDiv({ cls: 'op-entry-actions' })
  textButton(actions, t('Cancel', '取消'), cancel)
  const done = textButton(actions, t('Apply name', '应用名称'), () => { if (file) finish(file, atom.selected, atom.ref.heading) }, 'mod-cta')
  done.disabled = missing
  host.onkeydown = event => {
    if (event.isComposing) return
    if (event.target === search && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault()
      highlight(active + (event.key === 'ArrowUp' ? -1 : 1))
    }
    if (event.key !== 'Enter') return
    if (event.target === search || event.target === alias) {
      event.preventDefault()
      if (event.target === search) list.querySelector<HTMLButtonElement>('button.is-active')?.click()
      else done.click()
    }
  }
  return missing ? search : alias
}
