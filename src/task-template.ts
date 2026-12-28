import { labelOf, type Part, type Reference } from './task-content.ts'

export type Format = { before: string; after: string }

export function validFormat({ before, after }: Format) {
  return [before, after].every(text => text.length <= 160 && !text.includes('[[') && !/[\uFFFC\r\n]/.test(text))
}

export function recentFormats(value: unknown, add?: Format): Format[] {
  const formats = new Map<string, Format>()
  for (const item of [add, ...(Array.isArray(value) ? value : [])]) {
    if (!item || typeof item.before !== 'string' || typeof item.after !== 'string') continue
    const { before, after } = item
    if (!(before + after).trim() || !validFormat(item)) continue
    formats.set(JSON.stringify([before, after]), { before, after })
    if (formats.size === 5) break
  }
  return [...formats.values()]
}

export function formatTask(ref: Reference, format: Format) {
  const parts: Part[] = []
  if (format.before.trimStart()) parts.push({ type: 'text', text: format.before.trimStart() })
  parts.push(ref)
  if (format.after.trimEnd()) parts.push({ type: 'text', text: format.after.trimEnd() })
  return labelOf(parts)
}
