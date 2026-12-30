import { isObject } from './model.ts'
import type OpenPomodoro from './main.ts'

type Draft = {
  expected?: string
  text: string
  saving?: boolean
  failed?: boolean
  backupFailed?: boolean
}

const key = (day: string) => 'open-pomodoro:reflection-draft:' + day

/** Only an explicit Save publishes a draft. Device copies survive navigation and restart. */
export class ReflectionDrafts {
  private readonly pending = new Map<string, Draft>()

  constructor(private readonly plugin: OpenPomodoro, private readonly refresh: () => void) {}

  restore(day: string) {
    if (this.pending.has(day)) return
    const value: unknown = this.plugin.app.loadLocalStorage(key(day))
    if (!isObject(value) || typeof value.text !== 'string' ||
      (value.expected !== undefined && typeof value.expected !== 'string')) return
    if (value.text === this.plugin.store?.state.reflections?.[day]) this.checkpoint(day)
    else this.pending.set(day, { expected: value.expected, text: value.text })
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

  edit(day: string, text: string) {
    const draft: Draft = this.pending.get(day) ?? { expected: this.plugin.store?.state.reflections?.[day], text }
    if (draft.saving) return
    draft.text = text
    draft.failed = false
    this.pending.set(day, draft)
    this.checkpoint(day, draft)
    this.refresh()
  }

  async copyAndReload(day: string) {
    const draft = this.pending.get(day)
    if (!draft || draft.saving) return
    const text = draft.text
    await navigator.clipboard.writeText(text)
    if (this.pending.get(day) === draft && draft.text === text) this.cancel(day)
  }

  cancel(day: string) {
    if (this.get(day)?.saving) return
    this.pending.delete(day)
    this.checkpoint(day)
    this.refresh()
  }

  async save(day: string) {
    const draft = this.pending.get(day)
    if (!draft || draft.saving) return
    draft.saving = true
    draft.failed = false
    this.refresh()
    try {
      await this.plugin.run({ type: 'save-reflection', day, expected: draft.expected, text: draft.text })
      this.pending.delete(day)
      this.checkpoint(day)
    } catch {
      draft.failed = true
    } finally {
      draft.saving = false
      this.refresh()
    }
  }
}
