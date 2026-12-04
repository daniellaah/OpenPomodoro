// Offline conversion. The optional output must be a new file, so inspecting a vault never replaces its history.
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { categoryName, readStoredPlan, recordDay, timerDay } from '../src/model.ts'
import { taskForPath, taskSnapshot } from '../src/plan-list.ts'

function convertFocus(record, modules) {
  const module = modules.find(row => row.id === record.taskId) ?? modules.find(row => row.folder && row.folder === record.folder)
  const children = module?.children ?? []
  const folder = record.folder === undefined ? module?.folder ?? null : record.folder
  // A removed folderless module may survive only as the record's caption.
  const removedModuleTitle = !module && record.taskId && !record.note ? record.title : ''
  const category = folder ? categoryName({ folder }) : record.activityName || module?.title || removedModuleTitle || ''
  const { planTasks, planTask, additionalTasks, note, links, ...result } = record
  const tasks = new Map()
  for (const saved of planTasks ?? (planTask ? [planTask] : [])) {
    const child = children.find(task => task.id === saved.id)
    tasks.set(saved.id, { ...(child && taskSnapshot(child)), ...saved })
  }

  function add(title, path, comment, index) {
    if (!path && !title) return
    const binding = path ? taskForPath(path, children, tasks.values())
      : { id: 'record:' + record.id + ':' + index, title, standalone: true }
    const previous = tasks.get(binding.id)
    const task = { ...binding }
    // One path can have several historical task captions or remarks. Keep their text under the single binding.
    const remarks = new Set([previous?.comment])
    if (title && title !== category) {
      if (!previous && !children.some(child => child.id === binding.id)) task.title = title
      else if (title !== binding.title && title !== path?.split('/').at(-1)?.replace(/\.md$/i, '')) remarks.add(title)
    }
    remarks.add(comment)
    const combined = [...remarks].filter(Boolean).join('\n')
    if (combined) task.comment = combined
    tasks.set(task.id, task)
  }

  if (note) {
    add(record.title, note, record.comment, 0)
    delete result.comment
  } else if (record.title && ![category, folder, 'Other', '其他'].includes(record.title) && !tasks.size) {
    add(record.title, null, record.comment, 0)
    delete result.comment
  }
  for (const [i, task] of (additionalTasks ?? []).entries()) add(task.title, task.note, task.comment, i + 1)
  const references = []
  for (const link of links ?? []) {
    if (link.path && ([...tasks.values()].some(task => task.path === link.path) || children.some(task => task.path === link.path)
      || (folder && (folder === '/' || link.path === folder || link.path.startsWith(folder + '/'))))) {
      add('', link.path, undefined, 0)
    } else references.push(link)
  }
  result.folder = folder
  result.tasks = [...tasks.values()]
  if (references.length) result.links = references
  if (result.tasks.length) {
    if (!note && record.title && record.title !== category && !result.tasks.some(task => task.title === record.title)) {
      result.comment = [record.title, result.comment].filter(Boolean).join('\n')
    }
    result.title = category
  }
  return result
}

export function repairFocusTasks(data) {
  if (data.version === 11) { readStoredPlan(data); return data }
  if (data.version !== 10) throw new Error('Expected an OpenPomodoro version 10 data file.')
  // Validate the original shape as well as the result. Never discard an unrecognised assignment.
  const snapshot = readStoredPlan({ ...data, version: 11 })
  const validate = record => {
    const old = record.planTasks ?? (record.planTask ? [record.planTask] : [])
    if ((record.planTasks && record.planTask) || !Array.isArray(old) || old.some(task =>
      typeof task?.id !== 'string' || !task.id.trim() || typeof task.title !== 'string' || !task.title.trim())
      || new Set(old.map(task => task.id)).size !== old.length) throw new Error('Invalid task assignment on ' + record.id)
    if ('tasks' in record) throw new Error('Mixed task formats on ' + record.id)
  }
  const convert = record => {
    if (record.kind !== 'focus') return record
    validate(record)
    const day = 'startedAt' in record ? timerDay(snapshot, record) : recordDay(snapshot, record)
    return convertFocus(record, snapshot.days[day] ?? [])
  }
  const next = { ...data, version: 11, records: data.records.map(convert), timer: data.timer && convert(data.timer) }
  readStoredPlan(next)
  return next
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [source, output, ...extra] = process.argv.slice(2)
  if (!source || extra.length) throw new Error('Usage: node scripts/repair-focus-tasks.mjs <data.json> [new-output.json]')
  const original = JSON.parse(await readFile(source, 'utf8'))
  const next = repairFocusTasks(original)
  const focus = next.records.filter(record => record.kind === 'focus')
  console.log(JSON.stringify({ records: next.records.length, focus: focus.length, withTasks: focus.filter(record => record.tasks?.length).length,
    tasks: focus.reduce((sum, record) => sum + (record.tasks?.length ?? 0), 0), changed: next !== original }))
  if (output) await writeFile(output, JSON.stringify(next, null, 2), { flag: 'wx', mode: 0o600 })
}
