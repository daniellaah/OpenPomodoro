/** Content is optional on legacy tasks. A single path remains available to older focus tools. */
export type Reference = { type: 'file' | 'folder'; path: string; heading?: string; alias?: string }
export type Part = { type: 'text'; text: string } | Reference
export type TaskLabel = { title: string; path?: string | null; content?: Part[]; customTitle?: true }

export function linkText(path: string, heading?: string) {
  return heading ? path + '#' + heading : path
}

export function partText(part: Part) {
  if (part.type === 'text') return part.text
  const name = part.path.split('/').at(-1)!
  return part.alias ?? (part.type === 'folder' ? name : linkText(name.replace(/\.md$/i, ''), part.heading))
}

export function references(content: Part[]) {
  return content.filter((part): part is Reference => part.type !== 'text')
}

/** A path may be linked independently by several rows in one plan draft. */
export function bindingKey(module: string, task: string, lesson: string | undefined, path: string) {
  return JSON.stringify([module, task, lesson, path])
}

export function pathsOf(task: TaskLabel): string[] {
  return task.content ? references(task.content).map(ref => ref.path) : task.path ? [task.path] : []
}

export function labelOf(content: Part[]) {
  const refs = references(content)
  const title = content.map(partText).join('').trim()
  return {
    title,
    ...(refs.length && { content }),
    ...(refs.length === 1 && { path: refs[0].path }),
    ...(refs.length === 1 && (content.length > 1 || refs[0].alias || refs[0].heading) && { customTitle: true as const }),
  }
}

export function validContent(item: Record<string, unknown>) {
  if (item.content === undefined) return true
  const parts = item.content
  if (!Array.isArray(parts) || !parts.length || !parts.every(part => {
    if (!part || typeof part !== 'object') return false
    if (part.type === 'text') return typeof part.text === 'string'
    return (part.type === 'file' || part.type === 'folder') && typeof part.path === 'string' && !!part.path.trim()
      && (part.heading === undefined || (part.type === 'file' && typeof part.heading === 'string' && !!part.heading.trim() && !/[\r\n]/.test(part.heading)))
      && (part.alias === undefined || (typeof part.alias === 'string' && !!part.alias.trim()))
  })) return false
  const label = labelOf(parts)
  return !!label.content && item.title === label.title && (item.path ?? undefined) === label.path
}

/** Recompute only automatic display names. Explicit aliases and neighboring prose are immutable. */
export function moveContent<T extends TaskLabel>(task: T, rename: (path: string) => string): T {
  if (!task.content) return task
  let changed = false
  const content = task.content.map(part => {
    if (part.type === 'text') return part
    const path = rename(part.path)
    if (part.path === path) return part
    changed = true
    return { ...part, path }
  })
  return changed ? { ...task, ...labelOf(content) } : task
}
