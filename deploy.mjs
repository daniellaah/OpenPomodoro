import { copyFile, mkdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const [, , input, configDir = '.obsidian'] = process.argv
if (!input || !configDir || configDir === '.' || /[\\/]/.test(configDir) || configDir === '..') {
  throw new Error('Usage: npm run deploy -- <vault path> [config directory name]')
}
const config = join(resolve(input), configDir)
if (!(await stat(config)).isDirectory()) throw new Error('Vault configuration directory not found.')

const files = ['main.js', 'manifest.json', 'styles.css']
await Promise.all(files.map(file => stat(new URL('./dist/' + file, import.meta.url))))
const target = join(config, 'plugins', 'open-pomodoro')
await mkdir(target, { recursive: true })
await Promise.all(files.map(file => copyFile(new URL('./dist/' + file, import.meta.url), join(target, file))))
console.log(target)
