import { build } from 'esbuild'
import { copyFile, readFile } from 'node:fs/promises'

const license = await readFile(new URL('./LICENSE', import.meta.url), 'utf8')

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  banner: { js: '/*!\n' + license.trimEnd() + '\n*/' },
  external: ['obsidian', 'electron'],
  format: 'cjs',
  loader: { '.svg': 'dataurl' },
  platform: 'browser',
  target: 'es2022',
  logLevel: 'info',
})
await Promise.all(['manifest.json', 'styles.css'].map(file => copyFile(file, 'dist/' + file)))
