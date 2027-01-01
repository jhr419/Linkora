import { app, desktopCapturer, screen, session, systemPreferences, shell, BrowserWindow } from 'electron'
import { DesktopExtension } from './extension'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { accessSync, existsSync, writeFileSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { isIP } from 'node:net'
import { execFile } from 'node:child_process'
import { LocalCheck, Address, SessionInfo, ScreenInfo } from '../shared/model'
import { macDriver, windowsDriver, xDriver, portalDriver, InputEngine, type InputNotice } from './input'

const os = process.platform
export const wayland =
  os === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)
export const extension = new DesktopExtension(os === 'linux' && !wayland && !!process.env.DISPLAY)
export function addresses() {
  const out: Address[] = [{ name: '仅本机 · SSH 隧道', address: '127.0.0.1' }]
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const addr of addresses || []) {
      if (addr.internal || !isIP(addr.address) || addr.address.startsWith('fe80:')) continue
      out.push({ name, address: addr.address })
    }
  }
  return out
}
export function accessStatus() {
  if (os === 'darwin') {
    return {
      display: systemPreferences.getMediaAccessStatus('screen'),
      input: systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied',
      info: '在「系统设置 → 隐私与安全性」中允许屏幕录制和辅助功能。授权录屏后请退出并重新打开应用。',
    }
  }
  if (os === 'win32')
    return {
      display: 'available',
      input: 'available',
      info: '支持当前登录会话。Windows 安全桌面、UAC 提示和高权限窗口可能无法控制。',
    }
  if (wayland)
    return {
      display: 'prompt',
      input: 'prompt',
      info: 'Wayland 通常需现场选择屏幕。首次移动鼠标时还需允许远程交互并选同一块屏幕，依赖 python3-gi。无人值守建议登录 X11。',
    }
  return {
    display: process.env.DISPLAY ? 'available' : 'denied',
    input: process.env.DISPLAY ? 'available' : 'denied',
    info: 'X11 输入需要 libXtst 与有效的图形会话，无法控制登录管理器。',
  }
}
export async function requestAccess(which: string) {
  if (os !== 'darwin') return
  if (which === 'input') {
    systemPreferences.isTrustedAccessibilityClient(true)
    await shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    )
  } else if (which === 'display') {
    await desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .catch(() => {})
    await shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    )
  }
}
// User-initiated check only. Return classification, never a bitmap, path or pixel.
export async function checkDesktop(): Promise<LocalCheck> {
  if (wayland) throw Error('Wayland 需要现场同意。请用另一台电脑发起一次完整连接。')
  const access = accessStatus()
  if (!['available', 'granted'].includes(access.display))
    throw Error('请先在“系统权限”中允许屏幕录制，然后重开应用')
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 160, height: 100 },
  })
  const screens: LocalCheck['screens'] = sources.map((src, i) => {
    const name = '显示器 ' + (i + 1)
    if (src.thumbnail.isEmpty()) return { name, status: 'empty' }
    const b = src.thumbnail.toBitmap()
    const ok = b.some((channel, index) => index % 4 !== 3 && channel > 10)
    return { name, status: ok ? 'ok' : 'dark' }
  })
  if (!screens.length) throw Error('没有可用屏幕，请检查显示器和桌面权限')
  let input = '输入接口可用，未发送按键'
  try {
    const driver = makeInput(
      () => false,
      () => {},
    )
    driver.close()
  } catch {
    input = '无法打开输入接口，请检查权限或安装依赖'
  }
  return { screens, input }
}
export function monitorList(): ScreenInfo[] {
  const main = screen.getPrimaryDisplay()
  if (wayland)
    return [
      {
        id: 'portal',
        name: '系统选择的屏幕',
        width: main.size.width,
        height: main.size.height,
        primary: true,
      },
    ]
  const displays = screen.getAllDisplays()
  const normal = displays
    .slice(0, 12)
    .map((d, i) => ({
      id: String(d.id),
      name: d.label || '显示器 ' + (i + 1),
      width: Math.round(d.size.width * d.scaleFactor),
      height: Math.round(d.size.height * d.scaleFactor),
      primary: d.id === main.id,
    }))
    .sort((a, b) => Number(b.primary) - Number(a.primary))
  return extension.decorate(normal, (id) => {
    const d = displays.find((x) => String(x.id) === id)
    if (d) return { x: Math.round(d.bounds.x * d.scaleFactor), y: Math.round(d.bounds.y * d.scaleFactor) }
  })
}
export function makeInput(allowed: (id: string) => boolean, notify: InputNotice) {
  if (os === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false))
    throw Error('被控 Mac 尚未授予 Linkora 辅助功能权限')
  const platform =
    os === 'darwin'
      ? macDriver()
      : os === 'win32'
        ? windowsDriver()
        : wayland
          ? portalDriver(join(__dirname, 'portal.py').replace('app.asar/', 'app.asar.unpacked/'), notify)
          : xDriver()
  return new InputEngine(platform, (id, x, y) => {
    if (!allowed(id)) return
    if (wayland) return { x, y }
    const d = screen.getAllDisplays().find((d) => String(d.id) === id)
    if (!d) return
    const p = {
      x: d.bounds.x + Math.round(x * (d.bounds.width - 1)),
      y: d.bounds.y + Math.round(y * (d.bounds.height - 1)),
    }
    if (os === 'win32') return screen.dipToScreenPoint(p)
    if (os === 'linux') return { x: Math.round(p.x * d.scaleFactor), y: Math.round(p.y * d.scaleFactor) }
    return p
  })
}
export class CaptureGate {
  private ticket?: {
    sid: string
    id: string
    source: Electron.DesktopCapturerSource
    until: number
    audio: boolean
  }
  private active = new Set<string>()
  private colorBusy = false
  private nextImage = 0
  // Desktop media tracks often begin in I420. For a full-chroma TCP stream,
  // fetch an RGB copy explicitly while the visible capture session is active.
  async colorFrame(sid: string, id: string, width: number) {
    if (wayland || !this.permitted(sid, id) || !this.isActive(id)) return
    if (this.colorBusy || Date.now() < this.nextImage) return { wait: true }
    const display = this.sessionInfo()?.screens.find((d) => d.id === id)
    if (!display || !Number.isFinite(width) || width < 100) return
    const scale = Math.min(
      1,
      width / display.width,
      3840 / Math.max(display.width, display.height),
      Math.sqrt(8500000 / (display.width * display.height)),
    )
    const fit = {
      width: Math.max(2, Math.floor(display.width * scale)),
      height: Math.max(2, Math.floor(display.height * scale)),
    }
    this.colorBusy = true
    this.nextImage = Date.now() + 62
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: fit })
      if (!this.permitted(sid, id) || !this.isActive(id)) return
      const source = id.startsWith('area-')
        ? sources.find((s) => s.id === extension.areaSource(id))
        : sources.find((s) => s.display_id === id) ||
          (sources.length === 1 && this.sessionInfo()?.screens.length === 1 ? sources[0] : undefined)
      if (!source || source.thumbnail.isEmpty()) return
      const { width: w, height: h } = source.thumbnail.getSize()
      if (!w || !h || w * h > 9000000) return
      const data = source.thumbnail.toBitmap({ scaleFactor: 1 })
      if (data.byteLength !== w * h * 4) return
      return { width: w, height: h, data }
    } finally {
      this.colorBusy = false
    }
  }
  constructor(
    private win: BrowserWindow,
    private sessionInfo: () => SessionInfo | undefined,
    viewerOnly = false,
    private muteHost: () => boolean = () => false,
  ) {
    if (viewerOnly) return
    const ses = session.defaultSession
    ses.setDisplayMediaRequestHandler((request, cb) => {
      const t = this.ticket
      this.ticket = undefined
      if (
        !t ||
        t.until < Date.now() ||
        request.frame !== this.win.webContents.mainFrame ||
        !this.permitted(t.sid, t.id) ||
        !request.videoRequested
      ) {
        cb(null)
        return
      }
      const sound = t.audio && request.audioRequested && this.sessionInfo()?.grants.audio
      cb({
        video: t.source,
        ...(sound
          ? {
              audio:
                os === 'win32' && this.muteHost() ? ('loopbackWithMute' as const) : ('loopback' as const),
            }
          : {}),
      })
    })
    ses.setPermissionRequestHandler((contents, permission, callback) => {
      const info = this.sessionInfo()
      callback(
        contents === this.win.webContents &&
          !!info &&
          info.role === 'host' &&
          !info.sharingPaused &&
          !info.onlyFiles &&
          (permission === 'display-capture' || permission === 'media') &&
          this.active.size > 0,
      )
    })
    ses.setPermissionCheckHandler((contents, permission) => {
      const info = this.sessionInfo()
      return (
        contents === this.win.webContents &&
        !!info &&
        info.role === 'host' &&
        !info.sharingPaused &&
        !info.onlyFiles &&
        (permission === 'display-capture' || permission === 'media') &&
        this.active.size > 0
      )
    })
  }
  permitted(sid: string, id: string) {
    const s = this.sessionInfo()
    return (
      !!s &&
      s.sid === sid &&
      s.role === 'host' &&
      !s.onlyFiles &&
      !s.sharingPaused &&
      s.screens.some((d) => d.id === id)
    )
  }
  async prepare(sid: string, id: string, sound: boolean) {
    if (!this.permitted(sid, id)) throw Error('当前未授权传输该屏幕')
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 0, height: 0 },
    })
    if (!this.permitted(sid, id)) throw Error('共享已结束')
    const source = id.startsWith('area-')
      ? sources.find((s) => s.id === extension.areaSource(id))
      : sources.find((s) => s.display_id === id) ||
        (wayland || sources.length === 1
          ? sources[0]
          : sources[this.sessionInfo()!.screens.findIndex((d) => d.id === id)])
    if (!source) throw Error('未找到屏幕。请检查屏幕录制权限或重新选择屏幕')
    const audio = os !== 'linux' && !!this.sessionInfo()?.grants.audio && !!sound
    this.ticket = { id, source, sid, until: Date.now() + 6000, audio }
    this.active.add(id)
    return { source: source.id, audio }
  }
  isActive(id: string) {
    return this.active.has(id)
  }
  release(id: string) {
    this.active.delete(id)
  }
  clear() {
    this.ticket = undefined
    this.active.clear()
  }
}
export function lockDesktop(onError: (msg: string) => void) {
  try {
    if (os === 'darwin') {
      if (!systemPreferences.isTrustedAccessibilityClient(false)) throw Error('自动锁屏需要辅助功能权限')
      const d = macDriver()
      const keys = ['ControlLeft', 'MetaLeft', 'KeyQ']
      for (const k of keys) d.key(k, true)
      for (const k of keys.reverse()) d.key(k, false)
      d.close()
    } else if (os === 'win32') {
      if (!require('koffi').load('user32.dll').func('int LockWorkStation()')())
        throw Error('无法锁定 Windows')
    } else
      execFile('/usr/bin/loginctl', ['lock-session'], (error) => {
        if (error)
          execFile('/usr/bin/xdg-screensaver', ['lock'], (err) => {
            if (err) onError('请检查系统的锁屏服务')
          })
      })
  } catch (e) {
    onError((e as Error).message)
  }
}
function autoPath() {
  return join(
    process.env.XDG_CONFIG_HOME || join(app.getPath('home'), '.config'),
    'autostart',
    'linkora.desktop',
  )
}
export function canAutoStart() {
  if (os === 'linux' && process.env.LINKORA_DESKTOP_KIND === 'virtual') return false
  return app.isPackaged && !(os === 'darwin' && process.execPath.includes('/AppTranslocation/'))
}
export function autostart(enabled: boolean) {
  if (!canAutoStart()) throw Error('请先将应用移到固定的安装位置再设置登录启动')
  if (os !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath })
    return
  }
  const path = autoPath()
  if (existsSync(path) && !readFileSync(path, 'utf8').includes('X-Linkora-Managed=true'))
    throw Error('已有其他同名登录项，请手动检查')
  if (!enabled) {
    if (existsSync(path)) unlinkSync(path)
    return
  }
  accessSync(process.execPath)
  mkdirSync(join(path, '..'), { recursive: true })
  const executable = process.execPath.replace(/[%]/g, '%%').replace(/[\\$"]|\x60/g, '\\$&')
  if (/[\r\n]/.test(executable)) throw Error('应用路径无效')
  writeFileSync(
    path,
    '[Desktop Entry]\nVersion=1.0\nName=Linkora\nType=Application\nX-Linkora-Managed=true\nExec="' +
      executable +
      '"\n',
    { mode: 0o600 },
  )
}
