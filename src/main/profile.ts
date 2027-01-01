import { existsSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { Preferences, Trusted, AuditEntry, Device, cleanName, PORT } from '../shared/model'
import { savePrivate } from './identity'
// A relocated or unmapped system Downloads folder may throw during getPath.
// Keep file operations isolated from settings, identity and any saved share.
export function downloadBase(profileDir: string, systemDownloads: () => string) {
  try {
    const path = systemDownloads()
    if (isAbsolute(path)) return path
  } catch {
    // Use an app-owned directory when the shell cannot resolve Downloads.
  }
  return join(profileDir, 'downloads')
}
export type Store = {
  preferences: Preferences
  devices: Device[]
  trusted: Trusted[]
  audit: AuditEntry[]
  pass?: { salt: string; hash: string }
}
export function loadStore(path: string, downloads: string): Store {
  const saved = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  const preferences: Preferences = {
    name: cleanName(hostname().replace(/\.local$/, '')),
    bind: '127.0.0.1',
    port: PORT,
    enabled: false,
    share: join(downloads, 'Linkora', '共享'),
    autoStart: false,
    standby: false,
    allowRtc: false,
    cover: false,
    muteHost: false,
    reconnect: true,
    keepAwake: true,
    lockOnEnd: false,
    keepInTray: false,
    deviceLock: false,
    accelerator: 'CommandOrControl+Alt+Shift+Escape',
    ...saved.preferences,
  }
  return {
    preferences,
    devices: saved.devices || [],
    trusted: saved.trusted || [],
    audit: saved.audit || [],
    pass: saved.pass,
  }
}
export class Profile {
  readonly data: Store
  locked = false
  private fails = 0
  private next = 0
  constructor(
    private path: string,
    downloads: string,
  ) {
    this.data = loadStore(path, downloads)
    this.locked = !!this.data.pass
  }
  get prefs() {
    return this.data.preferences
  }
  write() {
    savePrivate(this.path, this.data)
  }
  log(event: string, detail = '') {
    this.data.audit.unshift({ at: Date.now(), event, detail })
    this.data.audit = this.data.audit.slice(0, 240)
    this.write()
  }
  setPass(pass: string) {
    if (this.locked) throw Error('请先解锁')
    if (pass) {
      if (pass.length < 6 || pass.length > 128) throw Error('本机安全码长度应为 6 至 128 位')
      const salt = randomBytes(16).toString('hex')
      this.data.pass = { salt, hash: scryptSync(pass, salt, 32).toString('hex') }
    } else delete this.data.pass
    this.prefs.deviceLock = !!pass
    this.write()
  }
  unlock(pass: string) {
    const record = this.data.pass
    if (!record) return
    if (this.next > Date.now()) throw Error('尝试过于频繁，请稍后再试')
    if (
      typeof pass !== 'string' ||
      pass.length > 128 ||
      !timingSafeEqual(Buffer.from(record.hash, 'hex'), scryptSync(pass, record.salt, 32))
    ) {
      this.next = Date.now() + Math.min(30000, 500 * 2 ** this.fails++)
      throw Error('安全码不正确')
    }
    this.next = 0
    this.fails = 0
    this.locked = false
  }
}
