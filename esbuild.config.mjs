import { build } from 'esbuild'
import { copyFile } from 'node:fs/promises'

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  external: ['obsidian', 'electron'],
  format: 'cjs',
  loader: { '.svg': 'dataurl' },
  platform: 'browser',
  target: 'es2022',
  logLevel: 'info',
})
await Promise.all(['manifest.json', 'styles.css'].map(file => copyFile(file, 'dist/' + file)))
