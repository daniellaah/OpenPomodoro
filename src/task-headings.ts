import { stripHeadingForLink, type MetadataCache, type TFile } from 'obsidian'

type HeadingOption = { file: TFile; heading: string; detail: string; title: string }

/** Use Obsidian's outline so fenced code is ignored and Setext headings work too. */
export function headingOptions(cache: MetadataCache, files: TFile[], query: string) {
  const results: HeadingOption[] = []
  const needle = query.trim().toLowerCase()
  const nested = needle.includes('#')
  for (const file of files) {
    const headings = cache.getFileCache(file)?.headings
    if (!headings) continue
    const parents: string[] = []
    const seen = new Set<string>()
    for (const { heading: title, level } of headings) {
      parents.length = level - 1
      parents.push(title)
      const lower = title.toLowerCase()
      const repeated = seen.has(lower)
      seen.add(lower)
      if (!nested && !lower.includes(needle)) continue
      // Qualify repeated subheadings by their parents so the link reaches the right section.
      const name = stripHeadingForLink(title).trim()
      if (!name) continue
      const heading = nested || repeated ? parents.map(stripHeadingForLink).filter(Boolean).join('#') : name
      if (nested && !heading.toLowerCase().includes(needle)) continue
      results.push({ file, heading, title: repeated ? heading : title, detail: 'H' + level })
      if (results.length === 100) return results
    }
  }
  return results
}
