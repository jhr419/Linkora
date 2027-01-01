// Normalized coordinates keep trackpad behavior independent of the viewer's DPI.
import { InputEventData, clamp } from './model'
type Point = { x: number; y: number }
export class TouchPad {
  private touches = new Map<number, Point>()
  private count = 0
  private drag = false
  private hold?: ReturnType<typeof setTimeout>
  private start = 0
  private distance = 0
  position: Point = { x: 0.5, y: 0.5 }
  constructor(
    private screen: string,
    private send: (event: InputEventData) => void,
    private draw: (p: Point) => void,
  ) {}
  button(button: number, down: boolean) {
    this.send({ kind: 'button', button, down, screen: this.screen, ...this.position })
  }
  tap(button: number) {
    this.button(button, true)
    this.button(button, false)
  }
  down(id: number, x: number, y: number) {
    if (this.touches.size === 0) {
      this.count = 0
      this.start = Date.now()
      this.distance = 0
      this.hold = setTimeout(() => {
        if (this.count === 1 && this.distance < 7 && this.touches.size === 1) {
          this.drag = true
          this.button(0, true)
        }
      }, 480)
    } else {
      clearTimeout(this.hold)
      if (this.drag) {
        this.button(0, false)
        this.drag = false
      }
    }
    this.touches.set(id, { x, y })
    this.count = Math.max(this.count, this.touches.size)
  }
  move(id: number, x: number, y: number, width: number, height: number) {
    const previous = this.touches.get(id)
    if (!previous || width <= 0 || height <= 0) return
    const dx = x - previous.x,
      dy = y - previous.y
    this.touches.set(id, { x, y })
    this.distance += Math.hypot(dx, dy)
    if (this.count > 1) {
      if (this.touches.size === 2) this.send({ kind: 'wheel', dx: -dx, dy: -dy })
      return
    }
    this.position = {
      x: clamp(this.position.x + (dx * 1.35) / width, 0, 1, 0.5),
      y: clamp(this.position.y + (dy * 1.35) / height, 0, 1, 0.5),
    }
    this.draw(this.position)
    this.send({ kind: 'move', screen: this.screen, ...this.position })
  }
  up(id: number) {
    if (!this.touches.delete(id)) return
    clearTimeout(this.hold)
    if (this.touches.size) return
    if (this.drag) {
      this.button(0, false)
      this.drag = false
      return
    }
    if (this.count <= 2 && this.distance < 7 && Date.now() - this.start < 470)
      this.tap(this.count === 1 ? 0 : 2)
  }
  cancel() {
    clearTimeout(this.hold)
    this.touches.clear()
    if (this.drag) this.button(0, false)
    this.drag = false
  }
}
