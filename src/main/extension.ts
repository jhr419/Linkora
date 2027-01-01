import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ExtensionChoices, ExtensionSummary, ScreenInfo } from '../shared/model'

// Explicitly initiated on the local Linux desktop. Never reconfigure an active
// connector, a physical output, or a display with an unknown layout.
const synthetic = /^((?:DUMMY|VIRTUAL|Virtual|HEADLESS|Headless)[-_]?\d+)$/
const areaName = 'Linkora-Extension'
const sizes = ['1280x720', '1280x800', '1600x900', '1920x1080', '2560x1440']
type Output = { name: string; active: string; modes: string[] }
export type Layout = {
  width: number
  height: number
  maxWidth: number
  maxHeight: number
  outputs: Output[]
}
export function readLayout(data: string): Layout {
  const dimensions = data.match(/current (\d+) x (\d+), maximum (\d+) x (\d+)/)
  if (!dimensions) throw Error('无法读取 X11 桌面大小')
  const [width, height, maxWidth, maxHeight] = dimensions.slice(1).map(Number)
  const outputs: Output[] = []
  let output: Output | undefined
  for (const line of data.split('\n')) {
    const name = line.match(/^(\S+)\s+(?:dis)?connected\b/)
    if (name) {
      const active = line.match(/\b(\d+x\d+[+-]\d+[+-]\d+)\b/)?.[1] || ''
      output = { name: name[1], active, modes: [] }
      outputs.push(output)
    } else if (!/^\s/.test(line)) output = undefined
    else if (output) {
      const mode = line.match(/^\s+(\d+x\d+)\s+/)
      if (mode) output.modes.push(mode[1])
    }
  }
  if (!width || !height || !outputs.some((d) => d.active)) throw Error('没有活动的 X11 输出')
  return { width, height, maxWidth, maxHeight, outputs }
}
export function choices(layout: Layout, logical: boolean): ExtensionChoices {
  const outputs = layout.outputs.filter((d) => !d.active && synthetic.test(d.name)).map((d) => d.name)
  if (logical) outputs.push('area')
  const modes = sizes.filter((size) => {
    const [w, h] = size.split('x').map(Number)
    return (
      layout.width + w <= layout.maxWidth &&
      h <= layout.maxHeight &&
      (logical || layout.outputs.some((d) => d.modes.includes(size)))
    )
  })
  return { outputs, modes, width: layout.width, height: layout.height }
}
function occupied(l: Layout, except: string) {
  return l.outputs
    .filter((x) => x.active && x.name !== except)
    .map((x) => [x.name, x.active].join(':'))
    .sort()
    .join('|')
}
function run(bin: string, args: string[]) {
  return execFileSync('/usr/bin/' + bin, args, {
    encoding: 'utf8',
    timeout: 2800,
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, LC_ALL: 'C' },
  })
}
function randr(...args: string[]) {
  return run('xrandr', args)
}
function current() {
  return readLayout(randr('--query'))
}
type Owned = ExtensionSummary & {
  original: Layout
  geometry: string
  linked: boolean
  atom?: string
}
export class DesktopExtension {
  private owned?: Owned
  constructor(readonly supported: boolean) {}
  get summary(): ExtensionSummary | undefined {
    if (!this.owned) return
    const { output, width, height } = this.owned
    return { output, width, height }
  }
  options() {
    if (!this.supported || !existsSync('/usr/bin/xrandr')) throw Error('仅适用于已安装 xrandr 的 X11 环境')
    const available = choices(current(), existsSync('/usr/bin/xlsatoms'))
    if (!available.outputs.length) throw Error('没有可用的虚拟输出，软件扩展区域还需要 xlsatoms')
    if (!available.modes.length) throw Error('驱动允许的桌面尺寸不足或没有合适的分辨率')
    return available
  }
  create(output: string, mode: string) {
    if (this.owned) throw Error('已有一块扩展屏')
    const opts = this.options()
    if (!opts.outputs.includes(output) || !opts.modes.includes(mode)) throw Error('所选输出或尺寸不可用')
    const [width, height] = mode.split('x').map(Number)
    const original = current()
    if (opts.width !== original.width || opts.height !== original.height)
      throw Error('桌面布局已变化，请重新选择')
    const desktop = original.width + width + 'x' + Math.max(height, original.height)
    const geometry = mode + '+' + original.width + '+0'
    const record: Owned = { output, width, height, geometry, original, linked: false }
    if (output === 'area') {
      if (randr('--listmonitors').includes(areaName)) throw Error('已有同名扩展区，请先在系统中关闭')
      this.owned = record
      try {
        randr('--fb', desktop)
        const mm = (px: number) => Math.round((px * 25.4) / 96)
        const desc = width + '/' + mm(width) + 'x' + height + '/' + mm(height) + '+' + original.width + '+0'
        randr('--setmonitor', areaName, desc, 'none')
        record.linked = true
        const atom = run('xlsatoms', ['-name', areaName])
          .trim()
          .match(/^(\d+)\s+Linkora-Extension$/)
        if (!atom || !randr('--listmonitors').includes(desc)) throw Error('extension did not appear')
        record.atom = atom[1]
      } catch {
        this.remove()
        throw Error('此 X11 驱动或窗口管理器不支持软件扩展区域')
      }
    } else {
      const slot = original.outputs.find((d) => d.name === output)
      if (!slot || slot.active || !synthetic.test(slot.name)) throw Error('虚拟输出已在使用或不可用')
      if (!original.outputs.some((d) => d.modes.includes(mode)))
        throw Error('没有可用的同名模式，请换一个分辨率')
      this.owned = record
      try {
        if (!slot.modes.includes(mode)) {
          randr('--addmode', output, mode)
          record.linked = true
        }
        randr('--output', output, '--mode', mode, '--pos', original.width + 'x0', '--fb', desktop)
        if (!current().outputs.some((d) => d.name === output && d.active === geometry))
          throw Error('extension did not appear')
      } catch {
        this.remove()
        throw Error('虚拟输出未能启用，请检查驱动与分辨率')
      }
    }
    return this.summary
  }
  remove() {
    const rec = this.owned
    if (!rec) return
    const { output, width, height, original, geometry } = rec
    const layout = current()
    const altered = occupied(layout, output) !== occupied(original, output)
    const totalWidth = width + original.width,
      totalHeight = Math.max(height, original.height)
    const previous = original.width + 'x' + original.height
    const expanded = layout.width === totalWidth && layout.height === totalHeight
    const changed =
      altered || (!expanded && (layout.width !== original.width || layout.height !== original.height))
    if (changed) throw Error('检测到其他显示器布局更改。为避免覆盖，请在系统显示设置中恢复')
    if (output === 'area') {
      if (rec.linked) {
        const line = randr('--listmonitors')
          .split('\n')
          .find((l) => l.includes(' ' + areaName + ' '))
        if (line) {
          if (!line.replace(/\/\d+/g, '').includes(' ' + geometry))
            throw Error('软件扩展区域已变化，未移除')
          randr('--delmonitor', areaName)
        }
      }
      if (expanded) randr('--fb', previous)
    } else {
      const slot = layout.outputs.find((d) => d.name === output)
      if (slot?.active) {
        if (slot.active !== geometry) throw Error('虚拟输出位置已变化，请在系统设置中手动关闭')
        randr('--output', output, '--off', '--fb', previous)
      }
      if (rec.linked && slot) {
        try {
          randr('--delmode', output, width + 'x' + height)
        } catch {
          /* driver may already have dropped the mode */
        }
      }
    }
    this.owned = undefined
  }
  // A logical RandR monitor has no physical connector or Electron Display ID.
  // Chromium identifies it by the X atom. Never fall back to a physical screen.
  decorate(screens: ScreenInfo[], bounds: (id: string) => { x: number; y: number } | undefined) {
    const ext = this.owned
    if (!ext) return screens
    if (ext.output === 'area' && ext.atom && screens.length < 12) {
      return [
        ...screens,
        {
          id: 'area-' + ext.atom,
          name: '扩展区 · 仅观看',
          width: ext.width,
          height: ext.height,
          primary: false,
          viewOnly: true,
        },
      ]
    }
    return screens.map((s) => {
      const b = bounds(s.id)
      if (
        !s.primary &&
        b?.x === ext.original.width &&
        b.y === 0 &&
        s.width === ext.width &&
        s.height === ext.height
      )
        return { ...s, name: '扩展屏 · ' + ext.output }
      return s
    })
  }
  areaSource(id: string) {
    const atom = this.owned?.atom
    return atom && id === 'area-' + atom ? 'screen:' + atom + ':0' : undefined
  }
}
