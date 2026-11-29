/** Keep a sorted snapshot until the vault's paths change. A folder occupies one contiguous range. */
export class NoteIndex {
  private entries?: { path: string; search: string }[]

  private readonly files: () => readonly { path: string }[]

  constructor(files: () => readonly { path: string }[]) {
    this.files = files
  }

  invalidate() { this.entries = undefined }

  find(folder: string | null, query: string, limit: number): string[] {
    if (!this.entries) {
      this.entries = this.files().map(file => ({ path: file.path, search: file.path.toLocaleLowerCase() }))
        .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    }
    const prefix = folder && folder !== '/' ? folder + '/' : ''
    let low = 0, high = this.entries.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (this.entries[mid].path < prefix) low = mid + 1
      else high = mid
    }
    const needle = query.toLocaleLowerCase(), matches: string[] = []
    for (let i = low; i < this.entries.length && matches.length < limit; i++) {
      const entry = this.entries[i]
      if (!entry.path.startsWith(prefix)) break
      if (entry.search.includes(needle)) matches.push(entry.path)
    }
    return matches
  }
}
