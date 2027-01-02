import { TFolder, type TAbstractFile, type Vault } from 'obsidian'
import { t } from './locale.ts'
import { linkText, partText, type Part, type Reference, type TaskLabel } from './task-content.ts'
import { drawIcon } from './ui.ts'

export type Atom = { ref: Reference; file: TAbstractFile | null; selected?: boolean }
export type Composition = { text: string; atoms?: Atom[]; caret?: number }
const marker = '\uFFFC'

export function reference(file: TAbstractFile): Reference {
  return { type: file instanceof TFolder ? 'folder' : 'file', path: file.path }
}

export function partsOf(item: TaskLabel, vault: Vault): Part[] {
  if (item.content) return item.content
  if (!item.path) return [{ type: 'text', text: item.title }]
  const file = vault.getAbstractFileByPath(item.path)
  const ref: Reference = file ? reference(file) : { type: 'file', path: item.path }
  // Deleted legacy notes often stored the automatic filename including its extension.
  const filename = item.path.split('/').at(-1)
  const custom = item.customTitle || (item.title !== partText(ref) && item.title !== filename)
  return [{ ...ref, ...(custom && { alias: item.title }) }]
}

export function compose(item: TaskLabel, vault: Vault): Composition {
  const atoms: Atom[] = []
  const text = partsOf(item, vault).map(part => {
    if (part.type === 'text') return part.text
    atoms.push({ ref: part, file: vault.getAbstractFileByPath(part.path) })
    return marker
  }).join('')
  return { text, atoms }
}

export function contentOf(draft: Composition): Part[] {
  const parts: Part[] = []
  draft.text.trim().split(marker).forEach((text, i) => {
    const atom = draft.atoms?.[i - 1]
    if (atom) parts.push({ ...atom.ref, path: atom.file?.path ?? atom.ref.path })
    if (text) parts.push({ type: 'text', text })
  })
  return parts
}

/** Count each noneditable reference as one position. No HTML or vault objects are persisted. */
export function composer(field: HTMLElement, draft: Composition, multiline: boolean, change: () => void, inspect: (index: number) => void) {
  const input = field.createDiv({ cls: 'op-composer', attr: { contenteditable: 'true', spellcheck: 'false' } })
  const doc = input.doc
  const atoms = new WeakMap<Node, Atom>()
  const textOf = (node: Node) => atoms.has(node) ? marker : (node.textContent ?? '').replaceAll(marker, '')
  const caret = () => {
    const selection = doc.getSelection()
    if (!selection?.rangeCount || !input.contains(selection.focusNode)) return draft.caret ?? draft.text.length
    const range = selection.getRangeAt(0)
    let offset = 0
    for (const [index, node] of Array.from(input.childNodes).entries()) {
      if (range.startContainer === input && range.startOffset === index) break
      if (range.startContainer === node) return offset + range.startOffset
      offset += textOf(node).length
    }
    return offset
  }
  const place = (at: number) => {
    const range = doc.createRange()
    range.selectNodeContents(input)
    range.collapse(false)
    let pos = at
    for (const node of Array.from(input.childNodes)) {
      const size = textOf(node).length
      if (pos <= size) {
        if (node.nodeType === 3) range.setStart(node, pos)
        else if (pos === 0) range.setStartBefore(node)
        else range.setStartAfter(node)
        break
      }
      pos -= size
    }
    range.collapse(true)
    const selection = doc.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    draft.caret = at
  }
  const render = () => {
    input.empty()
    draft.text.split(marker).forEach((text, i) => {
      const atom = draft.atoms?.[i - 1]
      if (atom) {
        const token = input.createSpan({ cls: 'op-atom', attr: { contenteditable: 'false', title: linkText(atom.file?.path ?? atom.ref.path, atom.ref.heading) } })
        atoms.set(token, atom)
        token.tabIndex = 0
        token.setAttribute('role', 'button')
        token.toggleClass('is-missing', !atom.file)
        const edit = (event: Event) => {
          event.preventDefault()
          event.stopPropagation()
          const index = draft.atoms?.indexOf(atom) ?? -1
          if (index >= 0) inspect(index)
        }
        token.onmousedown = e => e.preventDefault()
        token.onclick = edit
        token.onkeydown = e => {
          if (e.key === 'Enter' || e.key === ' ') edit(e)
          if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault()
            e.stopPropagation()
            const index = draft.atoms?.indexOf(atom) ?? -1
            if (index < 0) return
            const at = draft.text.split(marker).slice(0, index + 1).join(marker).length
            replace(at, at + 1, '')
          }
        }
        drawIcon(token.createSpan(), atom.ref.type === 'folder' ? 'folder' : 'file-text')
        token.appendText(partText({ ...atom.ref, path: atom.file?.path ?? atom.ref.path }))
        const unlink = token.createSpan({ cls: 'op-unlink', attr: { title: t('Unlink', '解除关联') } })
        drawIcon(unlink, 'x')
        unlink.onmousedown = e => e.preventDefault()
        unlink.onclick = e => { e.stopPropagation(); token.replaceWith(doc.createTextNode(partText(atom.ref))); input.focus(); sync(); place(draft.text.length) }
      }
      if (text) input.appendText(text)
    })
  }
  const sync = () => {
    const nodes = Array.from(input.childNodes)
    draft.text = nodes.map(textOf).join('').replaceAll('\u00a0', ' ')
    draft.atoms = nodes.flatMap(node => atoms.get(node) ?? [])
    draft.caret = caret()
    if (!draft.text && input.firstChild) input.empty()
    change()
  }
  const replace = (from: number, to: number, insert: string, atom?: Atom) => {
    const before = draft.text.slice(0, from)
    const index = before.split(marker).length - 1
    const count = draft.text.slice(from, to).split(marker).length - 1
    const items = draft.atoms ??= []
    items.splice(index, count, ...(atom ? [atom] : []))
    draft.text = before + insert + draft.text.slice(to)
    render()
    input.focus()
    place(from + insert.length)
    change()
  }
  input.oninput = sync
  input.onfocus = () => place(draft.caret ?? draft.text.length)
  input.onblur = () => { draft.caret = caret() }
  input.onpaste = event => {
    event.preventDefault()
    const text = event.clipboardData?.getData('text/plain').replaceAll(marker, '').replace(/\r\n?/g, '\n')
    if (!text) return
    const selection = doc.getSelection()
    if (selection?.rangeCount && input.contains(selection.anchorNode)) selection.deleteFromDocument()
    sync()
    replace(caret(), caret(), multiline ? text : text.replaceAll('\n', ' '))
  }
  input.ondrop = event => event.preventDefault()
  input.onbeforeinput = event => {
    if (event.inputType.startsWith('format')) event.preventDefault()
    if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
      event.preventDefault()
      if (multiline) replace(caret(), caret(), '\n')
    }
  }
  input.onkeydown = event => {
    if (event.target !== input || event.isComposing || !doc.getSelection()?.isCollapsed) return
    const pos = caret()
    const start = event.key === 'Backspace' ? pos - 1 : pos
    if ((event.key === 'Backspace' || event.key === 'Delete') && draft.text[start] === marker) {
      event.preventDefault()
      replace(start, start + 1, '')
    }
  }
  render()
  return {
    input, caret,
    insert: () => replace(caret(), caret(), '[['),
    replace,
    link: (from: number, to: number, file: TAbstractFile, alias?: string, heading?: string) =>
      replace(from, to, marker, { ref: { ...reference(file), ...(heading && { heading }), ...(alias && { alias }) }, file, selected: true }),
    update: (index: number, atom: Atom) => {
      if (!draft.atoms?.[index]) return
      draft.atoms[index] = atom
      render()
      input.focus()
      change()
    },
  }
}
