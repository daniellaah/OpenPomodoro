import { type App, Keymap, Notice, TFile, TFolder } from 'obsidian'
import { t } from './locale.ts'

export function openTaskReference(app: App, path: string, event: MouseEvent, heading?: string) {
  const folder = app.vault.getFolderByPath(path)
  if (!folder) return openNote(app, path, event, heading)
  const workspace = app.workspace
  const leaf = workspace.getLeavesOfType('file-explorer')[0]
  const unavailable = () => new Notice(t('Enable the File explorer to reveal this folder.', '请启用文件列表以定位此目录。'))
  if (!leaf) { unavailable(); return }
  // File explorer is optional. Reveal the leaf before querying its lazily loaded view.
  void workspace.revealLeaf(leaf).then(async () => {
    const explorer = leaf.view as typeof leaf.view & { revealInFolder?: (entry: TFolder | TFile) => void }
    if (!explorer.revealInFolder) { unavailable(); return }
    // Revealing a folder alone expands its ancestors. Reveal a child first to open the folder itself.
    const child = folder.children[0]
    if (child instanceof TFile || child instanceof TFolder) await explorer.revealInFolder(child)
    await explorer.revealInFolder(folder)
  }).catch(unavailable)
}

/** Open a linked note beside the plan, or bring it forward when it is already open. A folder opens its README. */
export function openNote(app: App, path: string, event: MouseEvent | KeyboardEvent, heading?: string) {
  let file = app.vault.getAbstractFileByPath(path)
  if (file instanceof TFolder) {
    const readme = file.children.find(child => child instanceof TFile && child.name.toLowerCase() === 'readme.md')
    if (!readme) {
      new Notice('“' + path + t('” has no README to open.', '」没有可打开的 README。'))
      return
    }
    file = readme
  }
  if (!(file instanceof TFile)) {
    new Notice(t('The linked note could not be found: ', '找不到关联笔记：') + path)
    return
  }
  const target = file
  const mod = Keymap.isModEvent(event)
  const shown = mod ? undefined : app.workspace.getLeavesOfType('markdown').find(leaf => leaf.getViewState().state?.file === target.path)
  if (shown && !heading) { void app.workspace.revealLeaf(shown); return }
  const leaf = shown ?? app.workspace.getLeaf(typeof mod === 'string' ? mod : 'tab')
  const state = heading ? { active: true, eState: { subpath: '#' + heading } } : undefined
  void leaf.openFile(target, state).catch(() => new Notice(t('Could not open the linked note.', '无法打开关联笔记。')))
}
