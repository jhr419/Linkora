import { BrowserWindow, globalShortcut, screen } from 'electron'
import { release } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const shortcut = 'Control+Alt+Shift+P'
// A visible, local-only privacy cover. Never inhibit physical keyboard/mouse
// input. Both emergency accelerators must be available before any display is covered.
export const canCover = () => process.platform === 'win32' && Number(release().split('.')[2]) >= 19041
export class Curtain {
  private covers: BrowserWindow[] = []
  private registered = false
  private token = 0
  private shown = false
  constructor(private report: (message: string) => void) {}
  get visible() {
    return this.shown
  }
  close() {
    this.token++
    const previous = this.covers
    this.covers = []
    if (this.registered) globalShortcut.unregister(shortcut)
    this.registered = false
    for (const w of previous) if (!w.isDestroyed()) w.destroy()
    if (this.shown) {
      this.shown = false
      this.report('隐私遮罩已关闭')
    }
  }
  async show(disconnectAvailable: boolean) {
    if (!canCover() || !disconnectAvailable) {
      this.report('无法开启隐私遮罩。请确认 Windows 版本和本机紧急断开快捷键。')
      return
    }
    if (this.registered) return
    const generation = ++this.token
    try {
      this.registered = globalShortcut.register(shortcut, () => this.close())
      if (!this.registered) throw Error('无法保留关闭快捷键')
      const displays = screen.getAllDisplays()
      if (!displays.length) throw Error('无显示器')
      await Promise.all(
        displays.map(async (d) => {
          const w = new BrowserWindow({
            ...d.bounds,
            show: false,
            title: 'Linkora 正在共享桌面',
            backgroundColor: '#080f1e',
            frame: false,
            focusable: false,
            skipTaskbar: true,
            resizable: false,
            fullscreenable: false,
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              devTools: false,
            },
          })
          this.covers.push(w)
          w.setIgnoreMouseEvents(true)
          w.setContentProtection(true)
          w.setAlwaysOnTop(true, 'screen-saver')
          w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
          w.webContents.on('will-navigate', (e) => e.preventDefault())
          const dismissed = () => {
            if (this.token === generation) this.close()
          }
          w.once('closed', dismissed)
          w.webContents.once('render-process-gone', dismissed)
          await w.loadFile(join(__dirname, 'curtain.html'))
          if (!w.isContentProtected()) throw Error('窗口保护不可用')
        }),
      )
      await delay(175)
      if (generation !== this.token) return
      for (const w of this.covers) w.showInactive()
      this.shown = true
      this.report('本机已显示隐私遮罩。按 Ctrl + Alt + Shift + P 关闭。')
    } catch {
      if (generation !== this.token) return
      this.close()
      this.report('隐私遮罩不可用，已保留本机画面。请检查显示器和快捷键。')
    }
  }
}
