import { build } from 'esbuild'
import { readFile, writeFile, mkdir, copyFile, rm } from 'node:fs/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import pngToIco from 'png-to-ico'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(dirname(dirname(fileURLToPath(import.meta.url))))
await rm('dist', { recursive: true, force: true })
await mkdir('dist', { recursive: true })
const common = {
  bundle: true,
  legalComments: 'eof',
  logLevel: 'warning',
  target: 'es2023',
  define: { 'process.env.NODE_ENV': '"production"' },
}
await Promise.all([
  build({
    ...common,
    platform: 'node',
    format: 'cjs',
    entryPoints: ['src/main/app.ts'],
    outfile: 'dist/main.cjs',
    external: ['electron', '@lydell/node-pty', 'koffi'],
  }),
  build({
    ...common,
    platform: 'node',
    format: 'cjs',
    entryPoints: ['src/main/preload.ts'],
    outfile: 'dist/preload.cjs',
    external: ['electron'],
  }),
  build({
    ...common,
    platform: 'browser',
    external: ['*.svg'],
    jsx: 'automatic',
    entryPoints: ['src/ui/app.tsx'],
    outfile: 'dist/app.js',
    minify: true,
    loader: { '.woff2': 'file' },
  }),
  ...['index.html', 'curtain.html', 'landscape.svg', 'logo.svg', 'portal.py', 'sound.js'].map((f) =>
    copyFile('assets/' + f, 'dist/' + f),
  ),
])
const svg = await readFile('assets/logo.svg', 'utf8')
async function render(file, size, source = svg) {
  const buf = Buffer.from(
    source.replace(/width="512" height="512"/, 'width="' + size + '" height="' + size + '"'),
  )
  const img = await loadImage(buf)
  const canvas = createCanvas(size, size)
  canvas.getContext('2d').drawImage(img, 0, 0, size, size)
  await writeFile(file, canvas.toBuffer('image/png'))
}
await render('dist/icon.png', 512)
await render(
  'dist/tray.png',
  36,
  svg
    .replace(/<rect [^>]+\/>/g, '')
    .replaceAll('fill="white"', 'fill="black"')
    .replaceAll('stroke="white"', 'stroke="black"'),
)
if (process.argv.includes('--icons')) {
  await mkdir('build/Linkora.iconset', { recursive: true })
  const iconFiles = []
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const file = 'build/Linkora.iconset/icon_' + size + 'x' + size + (scale === 1 ? '' : '@2x') + '.png'
      await render(file, size * scale)
      if (scale === 1 && size < 512) iconFiles.push(file)
    }
  }
  await writeFile('build/Linkora.ico', await pngToIco(iconFiles.reverse()))
  if (process.platform === 'darwin')
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', 'build/Linkora.iconset', '-o', 'build/Linkora.icns'])
}
console.log('Linkora built in dist/')
