import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  rmSync,
  readdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { directory, parts, Exchange, localListing } from '../src/main/files'
import { Packet, Listing, Transfer } from '../src/shared/model'
import { Wire } from '../src/main/wire'
import { downloadBase, loadStore, Profile } from '../src/main/profile'

const until = async (fn: () => boolean, timeout = 5000) => {
  const end = Date.now() + timeout
  while (!fn() && Date.now() < end) await wait(15)
  assert(fn(), 'transfer timed out')
}
function pair(root: string, onWritten?: (offset: number) => void) {
  const rows = new Map<string, Transfer>(),
    other = new Map<string, Transfer>(),
    errors: string[] = []
  let listing: Listing | undefined
  let host: Exchange, viewer: Exchange
  const pipe = (toHost: boolean) =>
    ({
      pending: 0,
      send(h: Packet, b?: Uint8Array) {
        if (!toHost && h.t === 'fack') onWritten?.(h.at)
        const data = Buffer.from(b || [])
        setImmediate(() => (toHost ? host : viewer).handle(structuredClone(h), data))
        return true
      },
      close() {
        throw Error('closed unexpectedly')
      },
    }) as unknown as Wire
  host = new Exchange(pipe(false), true, join(root, 'host'), 'viewer', {
    listing() {},
    notify: (m) => errors.push(m),
    update: (a) => {
      other.set(a.id, a)
    },
  })
  viewer = new Exchange(pipe(true), false, join(root, 'viewer'), 'host', {
    listing: (l) => (listing = l),
    notify: (m) => errors.push(m),
    update: (a) => rows.set(a.id, a),
  })
  return {
    host,
    viewer,
    rows,
    other,
    errors,
    listing: () => listing,
    close() {
      host.close()
      viewer.close()
    },
  }
}

test('Without OS Downloads, file paths stay separate and saved shares are never changed', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'linkora-no-downloads-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'profile'),
    config = join(dir, 'settings.json')
  const usual = join(root, 'system-downloads')
  assert.equal(
    downloadBase(dir, () => usual),
    usual,
  )
  const fallback = downloadBase(dir, () => {
    throw Error('unavailable')
  })
  assert.equal(fallback, join(dir, 'downloads'))
  assert.equal(
    downloadBase(dir, () => ''),
    fallback,
  )
  assert.equal(
    downloadBase(dir, () => 'not-absolute'),
    fallback,
  )
  const defaults = loadStore(config, fallback)
  assert.deepEqual(defaults.trusted, [])
  assert.equal(defaults.preferences.enabled, false)
  assert.equal(defaults.preferences.share, join(fallback, 'Linkora', '共享'))
  assert.notEqual(defaults.preferences.share, join(fallback, 'Linkora', '接收'))
  const existing = new Profile(config, usual)
  existing.prefs.share = join(root, 'my-saved-share')
  existing.write()
  const after = loadStore(config, fallback)
  assert.equal(after.preferences.share, existing.prefs.share)
  assert.deepEqual(readdirSync(dir), ['settings.json'])
})

test('upload, nested directories, Unicode, empty file, download, no overwrite', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lkfiles-'))
  const a = pair(root)
  t.after(() => {
    a.close()
    rmSync(root, { recursive: true, force: true })
  })
  const path = join(root, '文档')
  mkdirSync(join(path, '空目录'), { recursive: true })
  const data = randomBytes(994322)
  writeFileSync(join(path, '示例.txt'), data)
  writeFileSync(join(path, 'empty'), Buffer.alloc(0))
  await a.viewer.upload([path], '')
  const complete = () => [...a.rows.values()].filter((r) => r.status === 'complete').length
  await until(() => complete() === 2)
  assert.deepEqual(readFileSync(join(root, 'host', '文档', '示例.txt')), data)
  assert.deepEqual(readdirSync(join(root, 'host', '文档', '空目录')), [])
  a.viewer.browse('文档')
  await until(() => a.listing()?.entries.length === 3)
  a.viewer.download('文档')
  await until(() => complete() === 4)
  assert.deepEqual(readFileSync(join(root, 'viewer', '文档', '示例.txt')), data)
  a.viewer.download('文档')
  await until(() => complete() === 6)
  assert.deepEqual(readFileSync(join(root, 'viewer', '文档', '示例 (1).txt')), data)
  assert.deepEqual(a.errors, [])
})
test('interruption and reconnect resume only for same identity and content', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lkfiles-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let interrupted = false
  const a = pair(root, (offset) => {
    if (!interrupted && offset >= 131072) {
      interrupted = true
      a.close()
    }
  })
  const path = join(root, 'archive.data')
  const data = randomBytes(10 * 1024 * 1024)
  writeFileSync(path, data)
  await a.viewer.upload([path], '')
  await until(() => interrupted)
  await wait(30)
  const b = pair(root)
  await b.viewer.upload([path], '')
  await until(() => [...b.rows.values()][0]?.status === 'complete')
  const info = [...b.rows.values()][0]
  assert.equal(info.resumed, 131072)
  assert.deepEqual(readFileSync(join(root, 'host', 'archive.data')), data)
  assert.deepEqual(b.errors, [])
  b.close()
})
test('path guard, symlinks, hidden files and reserved names', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lkfiles-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const bad of [
    '',
    '/absolute',
    '../x',
    'x/../../z',
    'b\\..\\c',
    'x:y',
    'aux.txt',
    'CON',
    'LPT3.txt',
    'z/..',
    'a//b',
    'a/',
    'abc.',
    '.ssh',
    'abc\0efg',
  ])
    assert.throws(() => parts(bad))
  const sub = join(root, 'share')
  mkdirSync(sub)
  try {
    symlinkSync(root, join(sub, 'alias'), 'dir')
  } catch (e: any) {
    if (process.platform !== 'win32' || e.code !== 'EPERM') throw e
    symlinkSync(root, join(sub, 'alias'), 'junction')
  }
  writeFileSync(join(sub, '.secret'), 'private')
  await assert.rejects(directory(sub, 'alias'))
  assert.deepEqual((await localListing(sub, '')).entries, [])
  const a = pair(root)
  const attack = { t: 'foffer', name: 'unrequested.txt', id: 'f'.repeat(36), size: 0, hash: 'a'.repeat(64) }
  a.viewer.handle(attack, Buffer.alloc(0))
  await until(() => a.errors.length > 0)
  assert.equal(a.rows.size, 0)
  a.close()
})

test('File browser paginates large directories in stable natural order', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lk-page-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (let i = 0; i < 601; i++) writeFileSync(join(root, '资料-' + i + '.txt'), '')
  writeFileSync(join(root, '.hidden'), '')
  const names: string[] = []
  for (let i = 0; i < 7; i++) {
    const set = await localListing(root, '', i)
    assert.equal(set.page, i)
    assert.equal(set.pages, 7)
    names.push(...set.entries.map((d) => d.name))
  }
  assert.equal(names.length, 601)
  assert.equal(names[600], '资料-600.txt')
  assert.equal(new Set(names).size, 601)
  assert.equal((await localListing(root, '', 100)).page, 6)
})
