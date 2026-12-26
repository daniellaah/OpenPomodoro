import { type Keymap, Scope } from 'obsidian'
import { t } from './locale.ts'

const byPath = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Keep the search and its results in the settings window, including detached windows. */
export function folderSearch(keymap: Keymap, parent: HTMLElement, paths: () => string[], add: (path: string) => Promise<void>,
  label: (path: string) => string = path => path) {
  const box = parent.createDiv({ cls: 'op-folder-search' })
  const prompt = t('Search folders by name or path', '搜索目录名称或路径')
  const listId = crypto.randomUUID()
  const input = box.createEl('input', { type: 'search', placeholder: prompt, attr: {
    role: 'combobox', 'aria-label': prompt, 'aria-autocomplete': 'list', 'aria-expanded': 'false',
    'aria-controls': listId, autocomplete: 'off', spellcheck: 'false',
  } })
  const list = box.createDiv({ cls: 'op-folder-results', attr: { id: listId, role: 'listbox', 'aria-label': t('Available folders', '可添加的目录') } })
  const message = box.createDiv({ cls: 'op-hint', attr: { role: 'status' } })
  let matches: string[] = []
  let active = -1
  let saving = false
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, ' ').trim()
  let scope: Scope | undefined
  const removal = new MutationObserver(() => { if (!input.isConnected) close() })
  const close = () => {
    if (scope) {
      keymap.popScope(scope)
      scope = undefined
      removal.disconnect()
      input.win.removeEventListener('blur', close)
      input.win.removeEventListener('pagehide', close)
    }
    list.hidden = true
    message.empty()
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
  }
  const highlight = (index: number) => {
    list.children[active]?.setAttribute('aria-selected', 'false')
    active = index
    const option = list.children[active]
    if (option) {
      option.setAttribute('aria-selected', 'true')
      input.setAttribute('aria-activedescendant', option.id)
      option.scrollIntoView({ block: 'nearest' })
    } else input.removeAttribute('aria-activedescendant')
  }
  const select = async (path: string) => {
    if (saving) return
    saving = true
    close()
    try { await add(path) } finally { saving = false }
  }
  const show = () => {
    if (saving || input.ownerDocument.activeElement !== input) return
    if (!scope) {
      // The host dispatches modal shortcuts before the input receives keydown.
      // Inherit the active scope so its other shortcuts still work while searching.
      scope = new Scope((keymap as Keymap & { scope?: Scope }).scope)
      scope.register([], 'Escape', event => {
        if (event.target !== input || event.isComposing) return
        close()
        return false
      })
      keymap.pushScope(scope)
      removal.observe(input.ownerDocument, { childList: true, subtree: true })
      input.win.addEventListener('blur', close)
      input.win.addEventListener('pagehide', close)
    }
    const query = normalize(input.value)
    const words = query.split(' ')
    const rank = (path: string) => {
      const name = normalize(path.split('/').at(-1) || label(path))
      if (name === query) return 0
      if (name.startsWith(query)) return 1
      return name.includes(query) ? 2 : 3
    }
    matches = paths().filter(path => {
      const normalized = normalize(path === '/' ? path + ' ' + label(path) : path)
      return words.every(word => normalized.includes(word))
    }).sort((a, b) => rank(a) - rank(b) || byPath.compare(a, b))
    list.empty()
    active = -1
    matches.forEach((path, i) => {
      const option = list.createDiv({ text: label(path), attr: { role: 'option', id: listId + '-' + i, 'aria-selected': 'false', title: path } })
      option.onmousedown = event => event.preventDefault()
      option.onclick = () => void select(path)
    })
    list.hidden = false
    input.setAttribute('aria-expanded', 'true')
    message.setText(matches.length ? '' : t('No matching folders to add.', '没有匹配的可添加目录。'))
    highlight(matches.length ? 0 : -1)
  }
  close()
  input.onfocus = show
  input.onclick = () => { if (list.hidden) show() }
  input.oninput = show
  input.onblur = close
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (list.hidden) show()
      else if (matches.length) highlight(Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))))
    } else if (event.key === 'Enter' && !list.hidden) {
      event.preventDefault()
      if (matches[active]) void select(matches[active])
    }
  }
  return input
}
