import { constants, createReadStream } from 'node:fs'
import { copyFile, link, lstat, mkdir, open, readdir, realpath, unlink, FileHandle } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { FileEntry, Listing, Packet, Transfer } from '../shared/model'
import type { Wire } from './wire'

const block = 64 * 1024
const maxFiles = 5000
const reserved = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i
const transferId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
export function parts(rel: string, allowRoot = false) {
  if (allowRoot && rel === '') return []
  if (typeof rel !== 'string' || rel.length > 3000) throw Error('路径过长或无效')
  const all = rel.split('/')
  if (all.length > 60) throw Error('目录层数过多')
  for (const p of all) {
    if (
      !p ||
      p.startsWith('.') ||
      p.trim() !== p ||
      p.endsWith('.') ||
      reserved.test(p) ||
      Buffer.byteLength(p) > 240 ||
      /[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(p)
    )
      throw Error('不允许隐藏文件、系统保留名或不安全路径')
  }
  return all
}
function sub(root: string, name: string) {
  return root ? root + '/' + name : name
}
export async function directory(root: string, rel: string, create = false) {
  const segments = parts(rel, true)
  if (!root) throw Error('请先设置共享文件夹')
  if (create) await mkdir(root, { recursive: true, mode: 0o700 })
  let path = resolve(root)
  const top = await lstat(path)
  if (top.isSymbolicLink() || !top.isDirectory()) throw Error('共享路径必须是实际文件夹')
  path = await realpath(path)
  for (const segment of segments) {
    path = join(path, segment)
    if (create)
      await mkdir(path, { mode: 0o700 }).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
    const stat = await lstat(path)
    if (stat.isSymbolicLink() || !stat.isDirectory() || (await realpath(path)) !== path)
      throw Error('不能访问链接或特殊目录')
  }
  return path
}
const pageSize = 100
const byName = new Intl.Collator('zh-CN', { numeric: true })
export async function localListing(root: string, rel: string, requested = 0): Promise<Listing> {
  const folder = await directory(root, rel, rel === '')
  const entries: FileEntry[] = []
  const items = (await readdir(folder, { withFileTypes: true })).filter((d) => {
    if (!d.isDirectory() && !d.isFile()) return false
    try {
      parts(d.name)
      return true
    } catch {
      return false
    }
  })
  items.sort(
    (a, b) =>
      Number(b.isDirectory()) - Number(a.isDirectory()) ||
      byName.compare(a.name, b.name) ||
      a.name.localeCompare(b.name),
  )
  const pages = Math.max(1, Math.ceil(items.length / pageSize))
  const page = Number.isSafeInteger(requested) ? Math.max(0, Math.min(requested, pages - 1)) : 0
  for (const d of items.slice(page * pageSize, (page + 1) * pageSize)) {
    try {
      parts(d.name)
      const stat = await lstat(join(folder, d.name))
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))) continue
      entries.push({ name: d.name, folder: stat.isDirectory(), size: stat.size, modified: stat.mtimeMs })
    } catch {}
  }
  return { path: rel, entries, page, pages }
}
async function hashFile(path: string, still: () => boolean) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 512 * 1024 })) {
    if (!still()) throw Error('已取消')
    hash.update(chunk)
  }
  return hash.digest('hex')
}
export async function commitFile(tmp: string, folder: string, name: string) {
  const ext = extname(name)
  for (let i = 0; i < 10000; i++) {
    const item = i ? name.slice(0, name.length - ext.length) + ' (' + i + ')' + ext : name
    const to = join(folder, item)
    try {
      try {
        await link(tmp, to)
      } catch (e: any) {
        if (!['ENOTSUP', 'EPERM', 'EXDEV', 'EOPNOTSUPP', 'ENOSYS'].includes(e.code)) throw e
        await copyFile(tmp, to, constants.COPYFILE_EXCL)
      }
      await unlink(tmp)
      return item
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  throw Error('同名文件过多')
}
function publicError(e: any) {
  if (e?.code === 'ENOSPC') return '磁盘空间不足'
  if (e?.code === 'EACCES' || e?.code === 'EPERM') return '没有目录读写权限'
  if (e?.code === 'ENOENT') return '文件或文件夹已移动'
  if (e?.code) return '文件操作失败（' + e.code + '）'
  return String(e?.message || '文件传输失败').slice(0, 100)
}
type Task = {
  view: Transfer
  path: string
  handle?: FileHandle
  hash?: string
  started: number
  last: number
  offset: number
  resolve?: (result: Packet) => void
  timer?: NodeJS.Timeout
  tmp?: string
  folder?: string
  acked: number
  processing?: boolean
  request?: string
}
export type ExchangeHooks = {
  update: (row: Transfer) => void
  listing: (value: Listing) => void
  notify: (msg: string) => void
}
export class Exchange {
  private tasks = new Map<string, Task>()
  private queue: Task[] = []
  private processing = false
  private closed = false
  private requests = new Map<string, string>()
  private receiving = Promise.resolve()
  private queued = 0
  private listingBusy = false
  private nextList?: Packet
  constructor(
    private wire: Wire,
    private host: boolean,
    private root: string,
    private fingerprint: string,
    private hooks: ExchangeHooks,
  ) {}
  private make(
    name: string,
    size: number,
    path: string,
    direction: 'send' | 'receive',
    id = randomUUID() as string,
  ) {
    if (this.tasks.size >= maxFiles || this.tasks.has(id)) throw Error('正在传输的文件过多或 ID 重复')
    const task: Task = {
      view: { id, name, size, progress: 0, direction, resumed: 0, status: 'queued', speed: 0 },
      path,
      started: 0,
      offset: 0,
      last: 0,
      acked: 0,
    }
    this.tasks.set(id, task)
    this.update(task, true)
    return task
  }
  private live(a: Task) {
    return !this.closed && this.tasks.get(a.view.id) === a
  }
  private update(a: Task, force = false) {
    const now = Date.now()
    if (a.started)
      a.view.speed = (Math.max(0, a.view.progress - a.view.resumed) * 1000) / Math.max(now - a.started, 50)
    if (force || now - a.last > 150) {
      a.last = now
      this.hooks.update({ ...a.view })
    }
  }
  private finish(a: Task, status: Transfer['status'], error?: string) {
    if (!this.tasks.delete(a.view.id)) return
    a.view.status = status
    a.view.error = error
    clearTimeout(a.timer)
    a.resolve?.({ t: 'fstop' })
    a.handle?.close().catch(() => {})
    this.update(a, true)
  }
  cancel(id: string) {
    const a = this.tasks.get(id)
    if (a) {
      this.finish(a, 'canceled')
      this.wire.send({ t: 'fstop', id })
    }
  }
  cancelAll() {
    for (const a of [...this.tasks.values()]) this.cancel(a.view.id)
    this.queue = []
    this.requests.clear()
  }
  close() {
    this.closed = true
    for (const a of this.tasks.values()) this.finish(a, 'canceled', '会话已结束，可重新发送以续传')
    this.requests.clear()
    this.queue = []
  }
  browse(path: string, page = 0) {
    if (this.host || this.closed) return
    parts(path, true)
    this.wire.send({ t: 'flist', path, page })
  }
  download(path: string) {
    if (this.host || this.closed) return
    const name = parts(path).at(-1)!
    if (this.requests.size >= 100) throw Error('下载队列已满')
    const request = randomUUID()
    this.requests.set(request, name)
    this.wire.send({ t: 'fget', path, request })
  }
  async upload(paths: string[], folder: string) {
    if (this.host || this.closed) return
    parts(folder, true)
    for (const path of paths) await this.walk(path, sub(folder, basename(path)), undefined, undefined)
    void this.drain()
  }
  private async walk(path: string, name: string, request?: string, relative?: string) {
    if (this.closed) return
    parts(name)
    const stat = await lstat(path)
    if (this.closed) return
    if (stat.isSymbolicLink()) throw Error('已拦截符号链接')
    if (stat.isDirectory()) {
      this.wire.send({ t: 'fdir', name, request })
      for (const d of await readdir(path, { withFileTypes: true })) {
        if (this.closed) return
        if (!d.isDirectory() && !d.isFile()) continue
        try {
          parts(d.name)
        } catch {
          continue
        }
        const rel = relative === undefined ? undefined : sub(relative, d.name)
        await this.walk(join(path, d.name), sub(name, d.name), request, rel)
      }
    } else if (stat.isFile() && (!this.host || stat.nlink === 1)) {
      const a = this.make(name, stat.size, relative ?? path, 'send')
      a.request = request
      this.queue.push(a)
      void this.drain()
    } else throw Error('不支持链接或特殊文件')
  }
  private async remoteGet(p: Packet) {
    if (!transferId(p.request)) return
    try {
      const names = parts(p.path)
      const name = names.pop()!
      const folder = await directory(this.root, names.join('/'))
      await this.walk(join(folder, name), name, p.request, p.path)
    } catch (e) {
      this.wire.send({ t: 'file-error', message: publicError(e) })
    } finally {
      if (this.closed) return
      const marker = { request: p.request } as Task
      this.queue.push(marker)
      void this.drain()
    }
  }
  private async drain() {
    if (this.processing || this.closed) return
    this.processing = true
    try {
      while (this.queue.length && !this.closed) {
        const a = this.queue.shift()!
        if (!a.view) {
          this.wire.send({ t: 'fendreq', request: a.request })
          continue
        }
        if (!this.live(a)) continue
        try {
          await this.sendFile(a)
        } catch (e) {
          if (this.live(a)) {
            this.wire.send({ t: 'fstop', id: a.view.id, error: publicError(e) })
            this.finish(a, 'failed', publicError(e))
          }
        }
      }
    } finally {
      this.processing = false
    }
  }
  private reply(a: Task) {
    return new Promise<Packet>((res) => {
      a.resolve = (p) => {
        clearTimeout(a.timer)
        a.resolve = undefined
        res(p)
      }
      a.timer = setTimeout(() => a.resolve?.({ t: 'fstop', error: '对端响应超时' }), 90000)
    })
  }
  private async sendFile(a: Task) {
    const { id, name, size } = a.view
    let path = a.path
    if (this.host) {
      const names = parts(a.path),
        base = names.pop()!
      path = join(await directory(this.root, names.join('/')), base)
    }
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size !== size || (this.host && stat.nlink !== 1)) throw Error('源文件已改变')
    a.view.status = 'hashing'
    this.update(a, true)
    const hash = await hashFile(path, () => this.live(a))
    if (!this.live(a)) return
    a.handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    const opened = await a.handle.stat()
    if (
      opened.ino !== stat.ino ||
      opened.dev !== stat.dev ||
      opened.size !== size ||
      opened.mtimeMs !== stat.mtimeMs
    )
      throw Error('源文件已改变')
    if (!this.live(a)) {
      await a.handle.close()
      return
    }
    const ready = this.reply(a)
    this.wire.send({ t: 'foffer', id, name, size, hash, request: a.request })
    const res = await ready
    if (!this.live(a)) return
    if (res.t !== 'fready' || !Number.isSafeInteger(res.offset) || res.offset < 0 || res.offset > size)
      throw Error(res.error || '对端无法接收文件')
    a.offset = a.acked = a.view.resumed = a.view.progress = res.offset
    a.started = Date.now()
    a.view.status = 'active'
    this.update(a, true)
    let last = Date.now()
    const chunk = Buffer.allocUnsafe(block)
    while (this.live(a) && a.offset < size) {
      if (a.offset - a.acked >= block * 8 || this.wire.pending > block * 4) {
        if (Date.now() - last > 60000) throw Error('传输超时，可重试续传')
        await delay(6)
        continue
      }
      const { bytesRead: n } = await a.handle.read(chunk, 0, Math.min(block, size - a.offset), a.offset)
      if (!this.live(a)) return
      if (!n) throw Error('文件已改变')
      this.wire.send({ t: 'fdata', id, at: a.offset }, chunk.subarray(0, n))
      a.offset += n
      last = Date.now()
    }
    if (!this.live(a)) return
    const complete = this.reply(a)
    this.wire.send({ t: 'fend', id })
    const result = await complete
    if (!this.live(a)) return
    if (result.t !== 'fdone') throw Error(result.error || '接收端校验失败')
    a.view.progress = size
    this.finish(a, 'complete')
  }
  private checkDestination(p: Packet) {
    const names = parts(p.name)
    if (!this.host && (!this.requests.has(p.request) || names[0] !== this.requests.get(p.request)))
      throw Error('未请求该文件')
    return names
  }
  private async receive(p: Packet, data: Buffer) {
    if (this.closed) return
    if (p.t === 'fdir') {
      this.checkDestination(p)
      await directory(this.root, p.name, true)
      return
    }
    if (p.t === 'fendreq') {
      this.requests.delete(p.request)
      return
    }
    if (!transferId(p.id)) return
    const id = p.id
    if (p.t === 'foffer') {
      const names = this.checkDestination(p)
      if (
        !Number.isSafeInteger(p.size) ||
        p.size < 0 ||
        typeof p.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(p.hash)
      )
        throw Error('文件信息无效')
      if ([...this.tasks.values()].some((a) => a.view.direction === 'receive'))
        throw Error('上一个文件尚未传输完成')
      names.pop()
      const folder = await directory(this.root, names.join('/'), true)
      const tempKey = createHash('sha256')
        .update(JSON.stringify([this.fingerprint, p.name, p.size, p.hash]))
        .digest('hex')
      const tmp = join(folder, '.linkora-' + tempKey + '.part')
      const handle = await open(
        tmp,
        constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0),
        0o600,
      )
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.nlink !== 1 || (await lstat(tmp)).isSymbolicLink())
          throw Error('临时文件不可用')
        if (stat.size > p.size) await handle.truncate(0)
        const offset = stat.size > p.size ? 0 : stat.size
        if (this.closed) {
          await handle.close()
          return
        }
        const a = this.make(p.name, p.size, tmp, 'receive', id)
        Object.assign(a, { handle, tmp, folder, hash: p.hash, offset, started: Date.now() })
        a.view.resumed = a.view.progress = offset
        a.view.status = 'active'
        this.update(a, true)
        this.wire.send({ t: 'fready', id, offset })
      } catch (e) {
        await handle.close()
        throw e
      }
      return
    }
    const a = this.tasks.get(id)
    if (!a || a.view.direction !== 'receive' || !a.handle) return
    if (p.t === 'fdata') {
      if (
        p.at !== a.offset ||
        data.length === 0 ||
        data.length > block ||
        a.offset + data.length > a.view.size
      )
        throw Error('数据块不完整')
      let n = 0
      while (n < data.length) {
        const result = await a.handle.write(data, n, data.length - n, a.offset + n)
        if (!result.bytesWritten) throw Error('文件写入失败')
        n += result.bytesWritten
      }
      if (!this.live(a)) return
      a.view.progress = a.offset += n
      this.update(a)
      this.wire.send({ t: 'fack', id, at: a.offset })
    } else if (p.t === 'fend') {
      if (a.offset !== a.view.size) throw Error('文件大小不匹配')
      await a.handle.sync()
      await a.handle.close()
      a.handle = undefined
      a.view.status = 'hashing'
      this.update(a, true)
      const actual = await hashFile(a.tmp!, () => this.live(a))
      if (!this.live(a)) return
      if (actual !== a.hash) {
        await unlink(a.tmp!)
        throw Error('SHA-256 校验失败，已丢弃临时文件')
      }
      const names = parts(a.view.name),
        base = names.pop()!
      const folder = await directory(this.root, names.join('/'))
      if (folder !== a.folder) throw Error('接收目录已变化')
      const item = await commitFile(a.tmp!, folder, base)
      a.view.name = sub(names.join('/'), item)
      this.finish(a, 'complete')
      this.wire.send({ t: 'fdone', id })
    }
  }
  handle(p: Packet, data: Buffer) {
    if (this.closed) return
    if (p.t === 'flist' && this.host) {
      if (this.listingBusy) {
        this.nextList = p
        return
      }
      this.listingBusy = true
      void localListing(this.root, p.path, p.page)
        .then((result) => {
          if (this.closed) return
          if (!this.wire.send({ t: 'flisted', ...result }))
            this.wire.send({ t: 'file-error', message: '目录过大，请减少文件数' })
        })
        .catch((e) => this.wire.send({ t: 'file-error', message: publicError(e) }))
        .finally(() => {
          this.listingBusy = false
          const next = this.nextList
          this.nextList = undefined
          if (next) this.handle(next, Buffer.alloc(0))
        })
      return
    }
    if (p.t === 'flisted' && !this.host && Array.isArray(p.entries)) {
      parts(p.path, true)
      const entries: FileEntry[] = p.entries.slice(0, 1000).filter((e: any) => {
        try {
          return (
            parts(e.name).length === 1 &&
            Number.isFinite(e.size) &&
            Number.isFinite(e.modified) &&
            typeof e.folder === 'boolean'
          )
        } catch {
          return false
        }
      })
      const pages = Number.isSafeInteger(p.pages) && p.pages > 0 ? p.pages : 1
      const page = Number.isSafeInteger(p.page) && p.page >= 0 && p.page < pages ? p.page : 0
      this.hooks.listing({ path: p.path, entries, page, pages })
      return
    }
    if (p.t === 'fget' && this.host) {
      this.enqueue(p, data, true)
      return
    }
    if (p.t === 'file-error' && typeof p.message === 'string') {
      this.hooks.notify(p.message.slice(0, 150))
      return
    }
    const a = this.tasks.get(p.id)
    if (p.t === 'fstop') {
      if (a)
        this.finish(
          a,
          p.error ? 'failed' : 'canceled',
          typeof p.error === 'string' ? p.error.slice(0, 120) : undefined,
        )
      return
    }
    if (a?.view.direction === 'send') {
      if (p.t === 'fready' || p.t === 'fdone') a.resolve?.(p)
      if (p.t === 'fack' && Number.isSafeInteger(p.at) && p.at >= a.acked && p.at <= a.offset) {
        a.view.progress = a.acked = p.at
        this.update(a)
      }
      return
    }
    if (['foffer', 'fdata', 'fend', 'fdir', 'fendreq'].includes(p.t)) this.enqueue(p, data, false)
  }
  private enqueue(p: Packet, data: Buffer, get: boolean) {
    if (data.length > block || this.queued >= 256) {
      this.wire.close('文件队列超过限制')
      return
    }
    this.queued++
    this.receiving = this.receiving
      .then(async () => {
        if (this.closed) return
        if (get) await this.remoteGet(p)
        else await this.receive(p, data)
      })
      .catch((e) => {
        const a = this.tasks.get(p.id)
        if (a) this.finish(a, 'failed', publicError(e))
        this.wire.send({ t: 'fstop', id: p.id, error: publicError(e) })
        this.hooks.notify(publicError(e))
      })
      .finally(() => this.queued--)
  }
}
