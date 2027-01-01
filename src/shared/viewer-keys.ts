// macOS can deliver Command-modified presses without the matching key-up.
// Forward those shortcuts as complete taps. Ordinary movement keys stay held.
type KeyState = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'repeat'>
const flags = [
  ['Control', 'ctrlKey'],
  ['Alt', 'altKey'],
  ['Shift', 'shiftKey'],
  ['Meta', 'metaKey'],
] as const
const modifier = /^(Meta|Control|Alt|Shift)(Left|Right)$/
function mapped(code: string, swap: boolean) {
  if (!swap) return code
  if (code.startsWith('Meta')) return code.replace('Meta', 'Control')
  if (code.startsWith('Control')) return code.replace('Control', 'Meta')
  return code
}

export class ViewerKeys {
  private held = new Set<string>()
  private tapped = new Set<string>()
  constructor(
    private mac: boolean,
    private swap: boolean,
    private send: (code: string, down: boolean) => void,
  ) {}
  private key(code: string, down: boolean) {
    this.send(mapped(code, this.swap), down)
    if (down) this.held.add(code)
    else this.held.delete(code)
  }
  reset() {
    this.held.clear()
    this.tapped.clear()
  }
  feed(e: KeyState, down: boolean) {
    const code = e.code
    if (!code) return
    const isMod = modifier.test(code)
    if (e.repeat && isMod) return
    if (this.mac) {
      // Reconcile missed modifier releases after an OS or menu shortcut.
      for (const [key, flag] of flags) {
        if (e[flag] || code.startsWith(key)) continue
        for (const side of ['Left', 'Right']) {
          const name = key + side
          if (this.held.has(name)) this.key(name, false)
        }
      }
    }
    if (!down) {
      if (this.tapped.delete(code)) return
      if (this.held.has(code)) this.key(code, false)
      return
    }
    if (this.mac && !isMod && e.metaKey) {
      const synthetic: string[] = []
      for (const [key, flag] of flags) {
        if (!e[flag] || this.held.has(key + 'Left') || this.held.has(key + 'Right')) continue
        this.key(key + 'Left', true)
        synthetic.push(key + 'Left')
      }
      this.key(code, true)
      this.key(code, false)
      this.tapped.add(code)
      for (const mod of synthetic.reverse()) this.key(mod, false)
      return
    }
    this.tapped.delete(code)
    if (isMod && this.held.has(code)) return
    this.key(code, true)
  }
}
