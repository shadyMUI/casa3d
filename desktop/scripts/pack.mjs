// Prepara il pacchetto: copia `../dist` (build di Vite) in `app/` e costruisce
// l'installer Windows con electron-builder.
//
//   npm run pack        → release/Casa3D-Setup-0.2.0.exe

import { cp, rm, mkdir, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktop = path.resolve(here, '..')
const dist = path.resolve(desktop, '..', 'dist')
const target = path.join(desktop, 'app')

if (!existsSync(path.join(dist, 'index.html'))) {
  console.error('Manca ../dist: lancia prima `npm run build` in planimetria3d/.')
  process.exit(1)
}

await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
await cp(dist, target, { recursive: true })

// icona dell'app: la stessa della PWA
const icon = path.resolve(desktop, '..', 'public', 'icon-512.png')
if (existsSync(icon)) {
  await mkdir(path.join(desktop, 'build'), { recursive: true })
  await copyFile(icon, path.join(desktop, 'build', 'icon.png'))
}

console.log('app/ pronta:', target)

const builder = process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
const child = spawn(path.join(desktop, 'node_modules', '.bin', builder), ['--win', 'nsis'], {
  cwd: desktop,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

child.on('exit', (code) => process.exit(code ?? 1))
