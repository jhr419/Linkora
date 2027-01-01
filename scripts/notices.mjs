import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(dirname(dirname(fileURLToPath(import.meta.url))))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages
const licenses = new Map()
const banner = [
  'Linkora Desktop — third-party software notices',
  'The following notices apply to components included in the compiled application or distributed with the source dependencies.',
  'Electron also includes Chromium, Node.js, and related components. See the Electron and Chromium license files in the runtime distribution.',
  'Platform-specific prebuilds of @lydell/node-pty and Koffi are shipped only for the selected operating system and CPU architecture.',
  '',
]
for (const [dir, meta] of Object.entries(lock)) {
  if (!dir || (meta.dev && dir !== 'node_modules/electron') || meta.optional) continue
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const files = readdirSync(dir)
    .filter((f) => /^(?:licen[cs]e|copyrightnotice|notice)(?:\..*)?$/i.test(f))
    .sort()
  if (!files.length) throw Error('Missing license file: ' + dir)
  const text = files
    .map((f) => readFileSync(join(dir, f), 'utf8').trim().replaceAll('\r\n', '\n'))
    .join('\n\n')
  const entries = licenses.get(text) || []
  entries.push([pkg.name, pkg.version, meta.license].join(' '))
  licenses.set(text, entries)
}
const text =
  banner.join('\n') +
  '\n' +
  Array.from(licenses, ([l, n]) => '-'.repeat(75) + '\n' + n.join('\n') + '\n\n' + l).join('\n\n') +
  '\n'
writeFileSync('THIRD-PARTY-NOTICES.txt', text)
console.log('Collected', licenses.size, 'license texts')
