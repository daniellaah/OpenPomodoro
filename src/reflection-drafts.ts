import { isObject } from './model.ts'
import type OpenPomodoro from './main.ts'

type Draft = {
  expected?: string
  text: string
  timer?: number
  saving?: Promise<void>
  failed?: boolean
  composing?: boolean
  backupFailed?: boolean
}

const key = (day: string) => 'open-pomodoro:reflection-draft:' + day

/** One pending edit per date across planner panes. Only unsaved work needs a device copy. */
export class ReflectionDrafts {
  private readonly pending = new Map<string, Draft>()
  private readonly plugin: OpenPomodoro
  private readonly refresh: () => void

  constructor(plugin: OpenPomodoro, refresh: () => void) {
    this.plugin = plugin
    this.refresh = refresh
  }

  private saved(day: string) { return this.plugin.store?.state.reflections?.[day] }

  restore(day: string) {
    if (this.pending.has(day)) return
    const value: unknown = this.plugin.app.loadLocalStorage(key(day))
    if (!isObject(value) || typeof value.text !== 'string' ||
      (value.expected !== undefined && typeof value.expected !== 'string')) return
    if (value.text === this.saved(day)) this.checkpoint(day)
    else this.pending.set(day, { expected: value.expected, text: value.text, failed: true })
  }

  private checkpoint(day: string, draft?: Draft) {
    try {
      this.plugin.app.saveLocalStorage(key(day), draft ? { expected: draft.expected, text: draft.text } : null)
      if (draft) draft.backupFailed = false
    } catch {
      // Device quota must not prevent the normal data.json save.
      if (draft) draft.backupFailed = true
    }
  }

  get(day: string) { return this.pending.get(day) }

  edit(day: string, text: string, composing: boolean) {
    const draft: Draft = this.pending.get(day) ?? { expected: this.saved(day), text }
    window.clearTimeout(draft.timer)
    draft.text = text
    draft.composing = composing
    draft.failed = false
    this.pending.set(day, draft)
    this.checkpoint(day, draft)
    if (!composing) draft.timer = window.setTimeout(() => void this.flush(day), 600)
    this.refresh()
  }

  async copyAndReload(day: string) {
    const draft = this.pending.get(day)
    if (!draft || draft.saving) return
    const text = draft.text
    await navigator.clipboard.writeText(text)
    if (this.pending.get(day) !== draft || draft.saving || draft.text !== text) return
    this.clear(day, draft)
    this.refresh()
  }

  private clear(day: string, draft: Draft) {
    window.clearTimeout(draft.timer)
    this.pending.delete(day)
    this.checkpoint(day)
  }

  async flush(day: string, retry = false) {
    const draft = this.pending.get(day)
    if (!draft || draft.composing || (draft.failed && !retry)) return
    if (draft.saving) return draft.saving
    window.clearTimeout(draft.timer)
    draft.failed = false
    draft.saving = this.save(day, draft).catch(() => {
      draft.failed = true
      this.checkpoint(day, draft)
    }).finally(() => {
      draft.saving = undefined
      this.refresh()
    })
    return draft.saving
  }

  private async save(day: string, draft: Draft) {
    // A slow save can finish after further typing or a date change. Drain the
    // latest text against the version just saved, always on the original day.
    while (!draft.composing) {
      const { text, expected } = draft
      await this.plugin.run({ type: 'save-reflection', day, expected, text })
      if (text === draft.text) return this.clear(day, draft)
      draft.expected = text
      this.checkpoint(day, draft)
    }
  }
}
