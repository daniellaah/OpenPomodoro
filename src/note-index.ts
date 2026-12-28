// Both arguments are lowercase. Prefer the last matching path segment so a
// repeated ancestor prefix cannot mask an exact suffix such as ch02/lesson.
export function referenceOffset(path: string, needle: string) {
  if (!needle.includes('/')) return path.indexOf(needle, path.lastIndexOf('/') + 1)
  const boundary = path.lastIndexOf('/' + needle)
  return boundary < 0 ? path.indexOf(needle) : boundary + 1
}

export function referenceRank(path: string, needle: string) {
  if (!needle) return 0
  const at = referenceOffset(path, needle)
  if (at < 0) return -1
  const end = path.endsWith('.md') && !needle.endsWith('.md') ? path.length - 3 : path.length
  if (at + needle.length > end) return -1
  if (at !== 0 && path[at - 1] !== '/') return 2
  return at + needle.length === end ? 0 : 1
}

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
      this.entries = this.files().map(file => ({ path: file.path, search: file.path.toLowerCase() }))
        .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    }
    const prefix = folder && folder !== '/' ? folder + '/' : ''
    let low = 0, high = this.entries.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (this.entries[mid].path < prefix) low = mid + 1
      else high = mid
    }
    const needle = query.trim().toLowerCase()
    // Bound each group separately so a late exact match can displace earlier substrings.
    const matches: string[][] = [[], [], []]
    for (let i = low; i < this.entries.length && matches[0].length < limit; i++) {
      const entry = this.entries[i]
      if (!entry.path.startsWith(prefix)) break
      const group = matches[referenceRank(entry.search, needle)]
      if (group && group.length < limit) group.push(entry.path)
    }
    return matches.flat().slice(0, limit)
  }
}
