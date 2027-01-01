import { test } from 'node:test'
import assert from 'node:assert/strict'
import { interpretPad, presets, standardSticks } from '../src/shared/gamepad'
import { defaultScheme, readScheme } from '../src/shared/keymap'

test('Gamepad templates validate and regenerate without modifying shortcuts', () => {
  const schemes = presets()
  assert.equal(new Set(schemes.map((v) => v.name)).size, 6)
  for (const { buttons, sticks } of schemes) {
    const layout = { ...defaultScheme(), buttons, sticks }
    assert.deepEqual(readScheme(JSON.stringify(layout)), layout)
    for (const patch of [
      { left: 'ctrl' },
      { right: 'input' },
      { speed: 0 },
      { speed: 1e8 },
      { dead: 0 },
      { invertY: 1 },
    ])
      assert.throws(() => readScheme(JSON.stringify({ ...layout, sticks: { ...sticks, ...patch } })))
  }
})
test('Stick dead zones, timing, directions and per-button mapping work independently', () => {
  const sample = (axes: number[], options = {}) =>
    interpretPad(
      { axes, buttons: [{ pressed: true, touched: true, value: 1 }] },
      defaultScheme().buttons,
      { ...standardSticks, ...options },
      16,
    )
  const { held, dx, dy } = sample([0.8, -0.8, -1, 1])
  assert.deepEqual([...held].sort(), ['KeyD', 'KeyW', 'Space'])
  assert.equal(dx, -16)
  assert.equal(dy, 16)
  const idle = sample([0, 0, 0.1, -0.15])
  assert.equal(idle.dx, 0)
  assert.equal(idle.dy, 0)
  assert.equal(sample([0, 0, 1, 1], { invertY: true, speed: 50 }).dy, -8)
  assert.equal(sample([0, 0, 1, 1], { right: 'off' }).dx, 0)
  assert.deepEqual([...sample([0, -1], { left: 'arrows' }).held], ['Space', 'ArrowUp'])
  assert.deepEqual([...sample([0, -1], { left: 'off' }).held], ['Space'])
  assert.equal(sample([0, 0, NaN, Infinity]).dy, 0)
})
