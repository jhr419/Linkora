import { gameDefault, readSticks, type Sticks } from './gamepad'
// A scheme contains only finite key presses. Parsing never generates input.
export type Shortcut = { name: string; steps: string[][]; interval: number }
export type KeyScheme = { format: 1; buttons: string[]; shortcuts: Shortcut[]; sticks?: Sticks }
export const defaultScheme = (): KeyScheme => ({ format: 1, buttons: [...gameDefault], shortcuts: [] })
const known =
  /^(?:Key[A-Z]|Digit[0-9]|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Enter|Decimal)|F(?:[1-9]|1[0-9]|2[0-4])|(?:Shift|Control|Alt|Meta)(?:Left|Right)|Arrow(?:Left|Right|Up|Down)|Enter|Space|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Pause|PrintScreen|BracketLeft|BracketRight|Comma|Period|Minus|Equal|Slash|Backslash|Quote|Semicolon|Backquote)$/u
const modifier = /^(?:Shift|Control|Alt|Meta)(?:Left|Right)$/
export function validPadCode(c: unknown): c is string {
  return typeof c === 'string' && (!c || known.test(c) || /^Mouse[012]$/.test(c))
}
const names: Record<string, string> = {
  ControlLeft: 'Ctrl',
  ShiftLeft: 'Shift',
  AltLeft: 'Alt',
  MetaLeft: 'Win/⌘',
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
}
export function keyText(code: string) {
  return names[code] || code.replace(/^(Key|Digit)/, '')
}
export function describe(steps: string[][]) {
  return steps.map((s) => s.map(keyText).join(' + ')).join(' → ')
}
export function pressFromEvent(e: {
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}) {
  if (!known.test(e.code) || modifier.test(e.code)) return
  const press: string[] = []
  if (e.ctrlKey) press.push('ControlLeft')
  if (e.altKey) press.push('AltLeft')
  if (e.shiftKey) press.push('ShiftLeft')
  if (e.metaKey) press.push('MetaLeft')
  return [...press, e.code]
}
export function cleanShortcut(raw: any): Shortcut {
  if (
    !raw ||
    typeof raw.name !== 'string' ||
    !raw.name.trim() ||
    raw.name.length > 22 ||
    /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(raw.name)
  )
    throw Error('按键名称应为 1 到 22 个可见字符')
  if (!Array.isArray(raw.steps) || !raw.steps.length || raw.steps.length > 12)
    throw Error('每个按键需要 1 到 12 步')
  const steps = raw.steps.map((chord: any) => {
    if (
      !Array.isArray(chord) ||
      chord.length < 1 ||
      chord.length > 5 ||
      new Set(chord).size !== chord.length ||
      !chord.every(
        (value: unknown, i: number) =>
          typeof value === 'string' && known.test(value) && modifier.test(value) === i < chord.length - 1,
      )
    )
      throw Error('组合键中含有不支持的按键')
    return [...chord]
  })
  if (!Number.isInteger(raw.interval) || raw.interval < 60 || raw.interval > 2000)
    throw Error('按键间隔应为 60 到 2000 毫秒')
  return { name: raw.name.trim(), steps, interval: raw.interval }
}
export function readScheme(text: string): KeyScheme {
  if (typeof text !== 'string' || text.length > 32768) throw Error('按键方案超过长度限制')
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    throw Error('请粘贴完整的 JSON 按键方案')
  }
  if (
    raw?.format !== 1 ||
    !Array.isArray(raw.buttons) ||
    raw.buttons.length !== 16 ||
    !raw.buttons.every(validPadCode)
  )
    throw Error('无法识别手柄按键方案')
  if (!Array.isArray(raw.shortcuts) || raw.shortcuts.length > 12) throw Error('最多保存 12 个自定义按键')
  const shortcuts: Shortcut[] = raw.shortcuts.map(cleanShortcut)
  if (new Set(shortcuts.map((v) => v.name)).size !== shortcuts.length) throw Error('自定义按键名称不能重复')
  return {
    format: 1,
    buttons: [...raw.buttons],
    shortcuts,
    ...(raw.sticks === undefined ? {} : { sticks: readSticks(raw.sticks) }),
  }
}
export function runKeys(keys: Shortcut, send: (code: string, down: boolean) => void, done: () => void) {
  const validated = cleanShortcut(keys)
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: string[] = [],
    index = 0,
    canceled = false
  function release() {
    for (const key of active.reverse()) send(key, false)
    active = []
  }
  function advance() {
    if (canceled) return
    active = [...validated.steps[index++]]
    for (const key of active) send(key, true)
    timer = setTimeout(() => {
      release()
      if (index >= validated.steps.length) {
        done()
        return
      }
      timer = setTimeout(advance, validated.interval - 35)
    }, 35)
  }
  advance()
  return () => {
    canceled = true
    clearTimeout(timer)
    release()
  }
}
