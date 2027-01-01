import { tmpdir } from 'node:os'
import { mkdtemp } from 'node:fs/promises'
import { packager } from '@electron/packager'
import { readFile, writeFile, copyFile, rm, mkdir, chmod, readdir, cp } from 'node:fs/promises'
import { existsSync, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { dirname, resolve, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const root = dirname(dirname(fileURLToPath(import.meta.url)))
process.chdir(root)
const pkg = require('../package.json')
const lock = require('../package-lock.json')
const targets = process.argv.slice(2)
if (!targets.length) targets.push(process.platform + '-' + process.arch)
const executable = process.execPath
const run = (bin, args, extra = {}) => execFileSync(bin, args, { stdio: 'inherit', ...extra })
const build = resolve(process.env.LK_BUILD || 'build/package')
const output = resolve(process.env.LK_OUT || 'release')
const cache = join(build, 'cache')
await mkdir(cache, { recursive: true })
await mkdir(output, { recursive: true })
run(executable, ['scripts/notices.mjs'])
run(executable, ['scripts/build.mjs', '--icons'])
// Write the UTF-8 flag for archive names everywhere, including in Windows Explorer.
async function makeWindowsZip(dir, output) {
  const zip = new ZipFile()
  async function visit(root, name) {
    for (const item of await readdir(root, { withFileTypes: true })) {
      const path = join(root, item.name)
      const label = name + '/' + item.name
      if (item.isDirectory()) await visit(path, label)
      else if (item.isFile()) zip.addFile(path, label)
      else throw Error('Unexpected non-file in Windows distribution: ' + path)
    }
  }
  const completed = pipeline(zip.outputStream, createWriteStream(output, { flags: 'wx' }))
  zip.on('error', (err) => zip.outputStream.destroy(err))
  try {
    await visit(dir, basename(dir))
    zip.end()
  } catch (err) {
    zip.outputStream.destroy(err)
  }
  await completed
}
async function native(name, stage) {
  const pkg = lock.packages['node_modules/' + name]
  if (!pkg || !pkg.integrity || !pkg.resolved.startsWith('https://registry.npmjs.org/'))
    throw Error('Missing pinned dependency ' + name)
  const archive = join(cache, name.replaceAll('/', '-') + '-' + pkg.version + '.tgz')
  if (!existsSync(archive)) {
    const response = await fetch(pkg.resolved)
    if (!response.ok) throw Error(response.status + ' fetching ' + name)
    await writeFile(archive, Buffer.from(await response.arrayBuffer()))
  }
  const bytes = await readFile(archive)
  if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== pkg.integrity)
    throw Error('Integrity mismatch ' + name)
  const dest = join(stage, 'node_modules', name)
  await mkdir(dest, { recursive: true })
  run('tar', ['-xzf', archive, '--strip-components', '1', '-C', dest])
}
for (const target of targets) {
  if (!/^(darwin|win32|linux)-(arm64|x64)$/.test(target)) throw Error('Invalid target: ' + target)
  const [platform, arch] = target.split('-')
  const stage = join(build, 'stage-' + target)
  await rm(stage, { recursive: true, force: true })
  await mkdir(stage, { recursive: true })
  const manifest = {
    author: 'Linkora',
    name: pkg.name,
    productName: pkg.productName,
    version: pkg.version,
    description: pkg.description,
    main: pkg.main,
    private: true,
  }
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2))
  await cp('dist', join(stage, 'dist'), { recursive: true })
  const nativePkgs = ['@lydell/node-pty-' + target, '@koromix/koffi-' + target]
  await Promise.all(nativePkgs.map((name) => native(name, stage)))
  for (const dep of ['@lydell/node-pty', 'koffi']) {
    const module = join('node_modules', dep)
    const dest = join(stage, module)
    await mkdir(dest, { recursive: true })
    for (const file of dep === 'koffi'
      ? ['package.json', 'index.cjs', 'src/koffi/index.cjs', 'src/koffi/src/static.cjs']
      : ['package.json', 'index.js']) {
      await mkdir(dirname(join(dest, file)), { recursive: true })
      await copyFile(join(module, file), join(dest, file))
    }
  }
  for (const name of await readdir(join(stage, 'node_modules', nativePkgs[0], 'prebuilds', target)).catch(
    () => [],
  )) {
    const helper = join(stage, 'node_modules', nativePkgs[0], 'prebuilds', target, name)
    if (name === 'spawn-helper') await chmod(helper, 0o755)
    if (name.endsWith('.pdb')) await rm(helper)
  }
  const label = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux'
  const stem = 'Linkora-' + pkg.version + '-' + label + '-' + arch
  const [dest] = await packager({
    dir: stage,
    out: join(build, 'apps'),
    name: 'Linkora',
    platform,
    arch,
    appVersion: pkg.version,
    electronVersion: pkg.devDependencies.electron,
    download: {
      cacheRoot: process.env.electron_config_cache || process.env.ELECTRON_CACHE,
      checksums: JSON.parse(await readFile('node_modules/electron/checksums.json', 'utf8')),
    },
    overwrite: true,
    prune: false,
    asar: { unpackDir: 'node_modules', unpack: '**/portal.py' },
    appBundleId: 'com.linkora.desktop',
    appCategoryType: 'public.app-category.productivity',
    icon:
      platform === 'win32'
        ? resolve('build/Linkora.ico')
        : platform === 'darwin' && existsSync('build/Linkora.icns')
          ? resolve('build/Linkora.icns')
          : undefined,
    ...(platform === 'win32'
      ? {
          win32metadata: {
            CompanyName: 'Linkora',
            ProductName: 'Linkora',
            FileDescription: 'Linkora Remote Desktop',
            InternalName: 'Linkora',
          },
        }
      : {}),
    extendInfo: {
      NSLocalNetworkUsageDescription: '连接你选择的局域网或 VPN 设备。',
      NSAudioCaptureUsageDescription: '经你授权，将系统声音传到已连接的电脑。',
      NSScreenCaptureUsageDescription: '经你授权，向已连接的电脑共享桌面。',
      NSHighResolutionCapable: true,
    },
    osxSign: undefined,
    quiet: true,
  })
  const source =
    platform === 'darwin' ? join(dest, 'Linkora.app', 'Contents', 'Resources') : join(dest, 'resources')
  if (!existsSync(join(source, 'app.asar.unpacked', 'node_modules', nativePkgs[1], 'index.js')))
    throw Error('Native modules missing')
  const docs = join(platform === 'darwin' ? source : dest, 'docs')
  await mkdir(docs, { recursive: true })
  if (existsSync('docs'))
    await cp('docs', docs, { recursive: true, filter: (p) => basename(p) !== '.DS_Store' })
  await writeFile(
    join(docs, 'README.md'),
    (await readFile('README.md', 'utf8')).replaceAll('](docs/', ']('),
  )
  await copyFile('THIRD-PARTY-NOTICES.txt', join(docs, 'THIRD-PARTY-NOTICES.txt'))
  if (platform === 'darwin') {
    if (process.platform !== 'darwin') throw Error('Build macOS releases on macOS for code signing')
    // Cloud-backed Documents folders rewrite Finder metadata on application bundles.
    // Sign our build in a temporary native volume directory and only export the zip.
    const temp = await mkdtemp(join(tmpdir(), 'linkora-sign-'))
    const app = join(temp, 'Linkora.app')
    try {
      run('ditto', ['--norsrc', '--noextattr', join(dest, 'Linkora.app'), app])
      run('codesign', ['--force', '--deep', '--sign', '-', app])
      run('codesign', ['--verify', '--strict', '--deep', app])
      if (process.env.LK_SKIP_ARCHIVE !== '1') {
        const zip = join(output, stem + '.zip')
        await rm(zip, { force: true })
        run('ditto', ['-c', '-k', '--keepParent', '--norsrc', app, zip])
        await rm(app, { recursive: true })
        run('ditto', ['-x', '-k', zip, temp])
        run('codesign', ['--verify', '--strict', '--deep', app])
      }
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  } else if (platform === 'linux') {
    await chmod(join(dest, 'Linkora'), 0o755)
    await copyFile('dist/icon.png', join(dest, 'linkora.png'))
    await copyFile('assets/launcher.py', join(dest, 'launcher.py'))
    await chmod(join(dest, 'launcher.py'), 0o755)
    await cp('assets/linux', dest, {
      recursive: true,
      filter: (p) => !['__pycache__', '.DS_Store'].includes(basename(p)) && !p.endsWith('.pyc'),
    })
    await chmod(join(dest, 'linkora-host'), 0o755)
    if (process.env.LK_SKIP_ARCHIVE !== '1')
      run(
        'tar',
        [
          ...(process.platform === 'darwin' ? ['--no-xattrs', '--no-mac-metadata'] : []),
          '-czf',
          join(output, stem + '.tar.gz'),
          '-C',
          dirname(dest),
          basename(dest),
        ],
        { env: { ...process.env, COPYFILE_DISABLE: '1' } },
      )
  } else if (process.env.LK_SKIP_ARCHIVE !== '1') {
    const zip = join(output, stem + '.zip')
    await rm(zip, { force: true })
    await makeWindowsZip(dest, zip)
  }
  console.log('Packaged ' + stem + ' -> ' + dest)
  await rm(stage, { recursive: true, force: true })
}
