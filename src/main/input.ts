import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process'
import { clamp, InputEventData } from '../shared/model'
export type Point = { x: number; y: number }
export type Driver = {
  move: (x: number, y: number) => void
  button: (b: number, down: boolean, atPointer?: boolean) => void
  wheel: (x: number, y: number) => void
  key: (code: string, down: boolean) => void
  close: () => void
  relative?: (x: number, y: number) => void
}
type Table = Record<string, number>
const mac: Table = {
  KeyA: 0,
  KeyS: 1,
  KeyD: 2,
  KeyF: 3,
  KeyH: 4,
  KeyG: 5,
  KeyZ: 6,
  KeyX: 7,
  KeyC: 8,
  KeyV: 9,
  KeyB: 11,
  KeyQ: 12,
  KeyW: 13,
  KeyE: 14,
  KeyR: 15,
  KeyY: 16,
  KeyT: 17,
  Digit1: 18,
  Digit2: 19,
  Digit3: 20,
  Digit4: 21,
  Digit6: 22,
  Digit5: 23,
  Equal: 24,
  Digit9: 25,
  Digit7: 26,
  Minus: 27,
  Digit8: 28,
  Digit0: 29,
  BracketRight: 30,
  KeyO: 31,
  KeyU: 32,
  BracketLeft: 33,
  KeyI: 34,
  KeyP: 35,
  Enter: 36,
  KeyL: 37,
  KeyJ: 38,
  Quote: 39,
  KeyK: 40,
  Semicolon: 41,
  Backslash: 42,
  Comma: 43,
  Slash: 44,
  KeyN: 45,
  KeyM: 46,
  Period: 47,
  Tab: 48,
  Space: 49,
  Backquote: 50,
  Backspace: 51,
  Escape: 53,
  MetaRight: 54,
  MetaLeft: 55,
  ShiftLeft: 56,
  CapsLock: 57,
  AltLeft: 58,
  ControlLeft: 59,
  ShiftRight: 60,
  AltRight: 61,
  ControlRight: 62,
  NumpadDecimal: 65,
  NumpadMultiply: 67,
  NumpadAdd: 69,
  NumLock: 71,
  NumpadDivide: 75,
  NumpadEnter: 76,
  NumpadSubtract: 78,
  NumpadEqual: 81,
  Numpad0: 82,
  Numpad1: 83,
  Numpad2: 84,
  Numpad3: 85,
  Numpad4: 86,
  Numpad5: 87,
  Numpad6: 88,
  Numpad7: 89,
  Numpad8: 91,
  Numpad9: 92,
  F5: 96,
  F6: 97,
  F7: 98,
  F3: 99,
  F8: 100,
  F9: 101,
  F11: 103,
  F13: 105,
  F16: 106,
  F14: 107,
  F10: 109,
  F12: 111,
  F15: 113,
  Insert: 114,
  Home: 115,
  PageUp: 116,
  Delete: 117,
  F4: 118,
  End: 119,
  F2: 120,
  PageDown: 121,
  F1: 122,
  ArrowLeft: 123,
  ArrowRight: 124,
  ArrowDown: 125,
  ArrowUp: 126,
}
const win: Table = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  NumpadEnter: 13,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  PrintScreen: 44,
  Insert: 45,
  Delete: 46,
  MetaLeft: 91,
  MetaRight: 92,
  ContextMenu: 93,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 111,
  NumLock: 144,
  ScrollLock: 145,
  ShiftLeft: 160,
  ShiftRight: 161,
  ControlLeft: 162,
  ControlRight: 163,
  AltLeft: 164,
  AltRight: 165,
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
  IntlBackslash: 226,
}
const x11: Record<string, string> = {
  Backspace: 'BackSpace',
  Tab: 'Tab',
  Enter: 'Return',
  Escape: 'Escape',
  Space: 'space',
  PageUp: 'Prior',
  PageDown: 'Next',
  End: 'End',
  Home: 'Home',
  ArrowLeft: 'Left',
  ArrowUp: 'Up',
  ArrowRight: 'Right',
  ArrowDown: 'Down',
  Insert: 'Insert',
  Delete: 'Delete',
  MetaLeft: 'Super_L',
  MetaRight: 'Super_R',
  ContextMenu: 'Menu',
  NumLock: 'Num_Lock',
  CapsLock: 'Caps_Lock',
  ShiftLeft: 'Shift_L',
  ShiftRight: 'Shift_R',
  ControlLeft: 'Control_L',
  ControlRight: 'Control_R',
  AltLeft: 'Alt_L',
  AltRight: 'Alt_R',
  Semicolon: 'semicolon',
  Equal: 'equal',
  Comma: 'comma',
  Minus: 'minus',
  Period: 'period',
  Slash: 'slash',
  Backquote: 'grave',
  BracketLeft: 'bracketleft',
  Backslash: 'backslash',
  BracketRight: 'bracketright',
  Quote: 'apostrophe',
  NumpadEnter: 'KP_Enter',
  NumpadMultiply: 'KP_Multiply',
  NumpadAdd: 'KP_Add',
  NumpadSubtract: 'KP_Subtract',
  NumpadDecimal: 'KP_Decimal',
  NumpadDivide: 'KP_Divide',
  PrintScreen: 'Print',
  Pause: 'Pause',
  ScrollLock: 'Scroll_Lock',
}
for (let i = 0; i < 26; i++) {
  const key = 'Key' + String.fromCharCode(65 + i)
  win[key] = i + 65
  x11[key] = String.fromCharCode(97 + i)
}
for (let i = 0; i < 10; i++) {
  win['Digit' + i] = 48 + i
  win['Numpad' + i] = 96 + i
  x11['Digit' + i] = String(i)
  x11['Numpad' + i] = 'KP_' + i
}
for (let i = 1; i <= 24; i++) {
  win['F' + i] = 111 + i
  x11['F' + i] = 'F' + i
}
const modifiers: Table = {
  ShiftLeft: 1 << 17,
  ShiftRight: 1 << 17,
  ControlLeft: 1 << 18,
  ControlRight: 1 << 18,
  AltLeft: 1 << 19,
  AltRight: 1 << 19,
  MetaLeft: 1 << 20,
  MetaRight: 1 << 20,
}
function ffi(): typeof import('koffi') {
  return require('koffi')
}

export function macDriver(): Driver {
  const k = ffi()
  const cg = k.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
  const cf = k.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
  const point = k.struct({ x: 'double', y: 'double' })
  const mouse = cg.func('CGEventCreateMouseEvent', 'void *', ['void *', 'int', point, 'int'])
  const create = cg.func('void *CGEventCreate(void *)')
  const position = cg.func('CGEventGetLocation', point, ['void *'])
  const keyboard = cg.func('void *CGEventCreateKeyboardEvent(void *, uint16_t, bool)')
  const wheel = cg.func(
    'void *CGEventCreateScrollWheelEvent2(void *, int, uint32_t, int32_t, int32_t, int32_t)',
  )
  const post = cg.func('void CGEventPost(int, void *)')
  const release = cf.func('void CFRelease(void *)')
  const flags = cg.func('void CGEventSetFlags(void *, uint64_t)')
  const setInt = cg.func('void CGEventSetIntegerValueField(void *, int, int64_t)')
  const keys = new Set<string>(),
    held = new Set<number>()
  let pos = { x: 0, y: 0 },
    lastClick = 0,
    lastPos = { x: 0, y: 0 },
    count = 1,
    lastButton = -1
  function send(e: any) {
    if (!e) throw Error('无法创建系统输入事件')
    let bits = 0
    for (const key of keys) bits |= modifiers[key] || 0
    flags(e, bits)
    post(0, e)
    release(e)
  }
  return {
    move(x, y) {
      const b = held.has(0) ? 0 : held.has(2) ? 2 : held.has(1) ? 1 : -1
      const event = mouse(null, b === -1 ? 5 : [6, 27, 7][b], { x, y }, b < 0 ? 0 : [0, 2, 1][b])
      if (!event) throw Error('无法创建鼠标事件')
      setInt(event, 4, x - pos.x)
      setInt(event, 5, y - pos.y)
      send(event)
      pos = { x, y }
    },
    relative(x, y) {
      const current = create(null)
      if (!current) return
      const { x: cx, y: cy } = position(current)
      release(current)
      pos = { x: cx, y: cy }
      this.move(cx + x, cy + y)
    },
    button(b, down, atPointer) {
      const current = atPointer ? create(null) : null
      if (current) {
        pos = position(current)
        release(current)
      }
      const event = mouse(null, (down ? [1, 25, 3] : [2, 26, 4])[b], pos, [0, 2, 1][b])
      if (down) {
        const now = Date.now()
        count =
          b === lastButton && now - lastClick < 420 && Math.hypot(pos.x - lastPos.x, pos.y - lastPos.y) < 5
            ? Math.min(count + 1, 3)
            : 1
        lastClick = now
        lastPos = pos
        lastButton = b
        held.add(b)
      } else held.delete(b)
      if (!event) throw Error('无法创建鼠标事件')
      setInt(event, 1, count)
      send(event)
    },
    wheel(x, y) {
      send(wheel(null, 0, 2, -y, -x, 0))
    },
    key(code, down) {
      if (Object.hasOwn(mac, code)) {
        if (down) keys.add(code)
        else keys.delete(code)
        send(keyboard(null, mac[code], down))
      }
    },
    close() {
      keys.clear()
      held.clear()
    },
  }
}
export function windowsDriver(): Driver {
  const user = ffi().load('user32.dll')
  const setPos = user.func('int SetCursorPos(int, int)')
  const send = user.func('uint32_t SendInput(uint32_t, void *, int)')
  const mapKey = user.func('uint32_t MapVirtualKeyW(uint32_t, uint32_t)')
  return windowsBindings(setPos, send, mapKey)
}
// The ABI is the same for the Windows x64 and arm64 distributions.
// Keep serialization independently testable without injecting any OS events.
export function windowsBindings(
  setPos: (x: number, y: number) => number,
  send: (items: number, record: Buffer, size: number) => number,
  mapKey: (vk: number, how: number) => number,
): Driver {
  const extended =
    /^(?:Arrow|Home|Page|End|Delete|Insert|ControlRight|AltRight|Meta|NumpadEnter|NumpadDivide|PrintScreen|NumLock)/
  const emit = (b: Buffer) => {
    if (!send(1, b, 40)) throw Error('Windows 已拦截输入，请检查目标窗口权限')
  }
  function mouse(flags: number, data = 0, x = 0, y = 0) {
    // INPUT is 40 bytes on both x64 and ARM64, union offset 8.
    const b = Buffer.alloc(40)
    b.writeInt32LE(x, 8)
    b.writeInt32LE(y, 12)
    b.writeInt32LE(data, 16)
    b.writeUInt32LE(flags, 20)
    emit(b)
  }
  return {
    move(x, y) {
      if (!setPos(x, y)) throw Error('Windows 无法移动指针，请确认当前桌面允许操作')
    },
    relative(x, y) {
      mouse(1, 0, x, y)
    },
    button(b, d) {
      mouse((d ? [2, 32, 8] : [4, 64, 16])[b])
    },
    wheel(x, y) {
      if (y) mouse(0x0800, -y)
      if (x) mouse(0x1000, x)
    },
    key(code, down) {
      if (!Object.hasOwn(win, code)) return
      const b = Buffer.alloc(40),
        vk = win[code]
      const scan = mapKey(vk, 0)
      b.writeUInt32LE(1, 0)
      b.writeUInt16LE(scan ? 0 : vk, 8)
      b.writeUInt16LE(scan, 10)
      b.writeUInt32LE((down ? 0 : 2) | (extended.test(code) ? 1 : 0) | (scan ? 8 : 0), 12)
      emit(b)
    },
    close() {},
  }
}
export function xDriver(): Driver {
  const k = ffi(),
    x = k.load('libX11.so.6'),
    xt = k.load('libXtst.so.6')
  const display = x.func('void *XOpenDisplay(const char *)')(null)
  if (!display) throw Error('无法打开当前 X11 桌面')
  const close = x.func('int XCloseDisplay(void *)')
  const flush = x.func('int XFlush(void *)')
  const symbol = x.func('unsigned long XStringToKeysym(const char *)')
  const toCode = x.func('uint8_t XKeysymToKeycode(void *, unsigned long)')
  const key = xt.func('int XTestFakeKeyEvent(void *, unsigned int, int, unsigned long)')
  const motion = xt.func('int XTestFakeMotionEvent(void *, int, int, int, unsigned long)')
  const rel = xt.func('int XTestFakeRelativeMotionEvent(void *, int, int, unsigned long)')
  const click = xt.func('int XTestFakeButtonEvent(void *, unsigned int, int, unsigned long)')
  let accX = 0,
    accY = 0
  return {
    move(x, y) {
      motion(display, -1, x, y, 0)
      flush(display)
    },
    relative(x, y) {
      rel(display, x, y, 0)
      flush(display)
    },
    key(code, down) {
      if (!Object.hasOwn(x11, code)) return
      const kc = toCode(display, symbol(x11[code]))
      if (kc) {
        key(display, kc, Number(down), 0)
        flush(display)
      }
    },
    button(b, d) {
      click(display, b + 1, Number(d), 0)
      flush(display)
    },
    wheel(x, y) {
      accX += x
      accY += y
      const pair = (n: number) => {
        click(display, n, 1, 0)
        click(display, n, 0, 0)
      }
      while (Math.abs(accY) >= 70) {
        pair(accY > 0 ? 5 : 4)
        accY -= Math.sign(accY) * 70
      }
      while (Math.abs(accX) >= 70) {
        pair(accX > 0 ? 7 : 6)
        accX -= Math.sign(accX) * 70
      }
      flush(display)
    },
    close() {
      close(display)
    },
  }
}
type PortalEvent = ['m' | 'r' | 'b' | 'w', number, number] | ['k', string, number]
// Mutter may pick the surface under the old cursor when a tap jumps to a different
// position and presses in the same compositor tick. Keep continuous motion instant.
// Delay only a press right after a jump, and keep its drag and release in order.
export class PortalSequence {
  private cursor?: Point
  private readyAt = 0
  private timer?: NodeJS.Timeout
  private queue: PortalEvent[] = []
  constructor(
    private write: (e: PortalEvent) => void,
    private now = () => performance.now(),
  ) {}
  send(event: PortalEvent) {
    if (this.timer) {
      if (this.queue.length >= 96) {
        this.clear()
        throw Error('Wayland 输入排队过多，已停止控制。请暂停共享后再恢复。')
      }
      this.queue.push(event)
      return
    }
    if (event[0] === 'm') {
      const [, x, y] = event
      if (!this.cursor || Math.hypot(this.cursor.x - x, this.cursor.y - y) > 0.004)
        this.readyAt = this.now() + 32
      this.cursor = { x, y }
    } else if (event[0] === 'r') {
      this.cursor = undefined
      this.readyAt = 0
    } else if (event[0] === 'b' && event[2] && this.readyAt > this.now()) {
      const delay = Math.ceil(this.readyAt - this.now())
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.write(event)
        for (const pending of this.queue.splice(0)) this.send(pending)
      }, delay)
      return
    }
    this.write(event)
  }
  clear() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.cursor = undefined
    this.readyAt = 0
    this.queue = []
  }
}
export type InputNotice = (message: string, state: 'waiting' | 'ready' | 'denied') => void
export function portalDriver(script: string, notify: InputNotice): Driver {
  // Wayland: only request input via the compositor's consent UI. No uinput or root access.
  const proc: ChildProcessWithoutNullStreams = spawn('/usr/bin/python3', ['-I', script], { stdio: 'pipe' })
  let ready = false,
    closed = false
  const queue = new PortalSequence((msg) => {
    if (!closed && ready && proc.stdin.writable) proc.stdin.write(JSON.stringify(msg) + '\n')
  })
  proc.stdout.on('data', (b) => {
    if (String(b).includes('READY')) {
      ready = true
      if (!closed) notify('Wayland 输入已获授权', 'ready')
    }
  })
  proc.on('error', () => notify('请安装 Python 3 与 python3-gi 以使用 Wayland 输入', 'denied'))
  proc.on('exit', () => {
    queue.clear()
    if (!closed)
      notify('Wayland 输入已结束或被拒绝。可继续观看，需要重新申请时请在被控机暂停共享再恢复。', 'denied')
    ready = false
  })
  proc.stdin.on('error', () => {})
  notify('请在被控机允许远程交互（Allow Remote Interaction），选择正在共享的屏幕', 'waiting')
  const send = (msg: PortalEvent) => {
    if (!closed && ready) queue.send(msg)
  }
  return {
    move(x, y) {
      send(['m', x, y])
    },
    button(b, d) {
      send(['b', b, +d])
    },
    wheel(x, y) {
      send(['w', x, y])
    },
    relative(x, y) {
      send(['r', x, y])
    },
    key(c, d) {
      if (Object.hasOwn(x11, c)) send(['k', x11[c], +d])
    },
    close() {
      closed = true
      queue.clear()
      proc.kill()
    },
  }
}
export class InputEngine {
  private keys = new Set<string>()
  private buttons = new Set<number>()
  private last: Point = { x: 0, y: 0 }
  constructor(
    private driver: Driver,
    private toPoint: (id: string, x: number, y: number) => Point | undefined,
  ) {}
  feed(ev: InputEventData) {
    if (!ev || typeof ev !== 'object') return
    if (ev.kind === 'release') {
      this.release()
      return
    }
    if (ev.kind === 'key') {
      if (typeof ev.code !== 'string' || !Object.hasOwn(win, ev.code) || typeof ev.down !== 'boolean')
        return
      if (!ev.down && !this.keys.has(ev.code)) return
      this.driver.key(ev.code, ev.down)
      if (ev.down) this.keys.add(ev.code)
      else this.keys.delete(ev.code)
    } else if (ev.kind === 'move' || ev.kind === 'button') {
      if (!Number.isFinite(ev.x) || !Number.isFinite(ev.y)) return
      const point = this.toPoint(ev.screen, clamp(ev.x, 0, 1, 0), clamp(ev.y, 0, 1, 0))
      if (!point) return
      if (ev.kind !== 'button' || !ev.atPointer) {
        this.driver.move(point.x, point.y)
        this.last = point
      }
      if (ev.kind === 'button' && [0, 1, 2].includes(ev.button) && typeof ev.down === 'boolean') {
        if (!ev.down && !this.buttons.has(ev.button)) return
        this.driver.button(ev.button, ev.down, ev.atPointer)
        if (ev.down) this.buttons.add(ev.button)
        else this.buttons.delete(ev.button)
      }
    } else if (ev.kind === 'wheel' || ev.kind === 'relative') {
      const x = Math.round(clamp(ev.dx, -1200, 1200, 0)),
        y = Math.round(clamp(ev.dy, -1200, 1200, 0))
      if (ev.kind === 'wheel') this.driver.wheel(x, y)
      else if (this.driver.relative) this.driver.relative(x, y)
      else this.driver.move((this.last.x += x), (this.last.y += y))
    }
  }
  release() {
    for (const k of this.keys)
      try {
        this.driver.key(k, false)
      } catch {}
    for (const b of this.buttons)
      try {
        this.driver.button(b, false)
      } catch {}
    this.keys.clear()
    this.buttons.clear()
  }
  close() {
    this.release()
    this.driver.close()
  }
}
