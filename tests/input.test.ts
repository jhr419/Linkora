import test from 'node:test'
import assert from 'node:assert/strict'
import { InputEngine, windowsBindings, macDriver, PortalSequence } from '../src/main/input'
import { magic } from '../src/main/wake'
import { cleanQuality } from '../src/shared/model'
import { TouchPad } from '../src/shared/trackpad'
test('input clamps coordinates, skips unknown keys and releases modifiers on disconnect', () => {
  const events: unknown[] = []
  const input = new InputEngine(
    {
      move: (x, y) => events.push([x, y]),
      key: (code, down) => events.push([code, down]),
      button: (n, d) => events.push([n, d]),
      wheel: (x, y) => events.push([x, y]),
      close: () => events.push('end'),
    },
    (id, x, y) => (id === 's' ? { x: x * 1920 - 1920, y: y * 1080 } : undefined),
  )
  input.feed({ kind: 'move', screen: 's', x: 0.5, y: 3 })
  input.feed({ kind: 'key', code: '__proto__', down: true })
  input.feed({ kind: 'key', code: 'ShiftLeft', down: true })
  input.feed({ kind: 'button', button: 0, screen: 's', x: 0, y: 0, down: true })
  input.feed({ kind: 'wheel', dx: Infinity, dy: 3000 })
  input.feed({ kind: 'move', screen: 'unknown', x: 0, y: 0 })
  input.close()
  assert.deepEqual(events, [
    [-960, 1080],
    ['ShiftLeft', true],
    [-1920, 0],
    [0, true],
    [0, 1200],
    ['ShiftLeft', false],
    [0, false],
    'end',
  ])
})
test('Wake-on-LAN packet consists of sync bytes and 16 MAC copies', () => {
  const p = magic('02:12:34:56:78:9a')
  assert.equal(p.length, 102)
  assert.deepEqual(p.subarray(0, 6), Buffer.alloc(6, 255))
  assert.equal(p.subarray(6).toString('hex'), '02123456789a'.repeat(16))
  assert.throws(() => magic('ff:ff:ff:ff:ff:ff'))
})
test('media settings are capped at the host', () => {
  assert.deepEqual(cleanQuality({ fps: 1000, mbps: NaN, width: 1, codec: 'x' }), {
    fps: 144,
    mbps: 8,
    width: 480,
    adaptive: true,
    codec: 'auto',
  })
})

test('Touchpad clamps pointer position, detects taps, scrolls, and cancels a drag', async () => {
  const events: any[] = []
  const pad = new TouchPad(
    'A',
    (e) => events.push(e),
    () => {},
  )
  pad.down(1, 10, 10)
  pad.up(1)
  assert.deepEqual(
    events.map((e) => [e.button, e.down]),
    [
      [0, true],
      [0, false],
    ],
  )
  pad.down(1, 0, 0)
  pad.down(2, 20, 0)
  pad.up(2)
  pad.up(1)
  assert.equal(events[2].button, 2)
  pad.down(3, 1, 1)
  pad.move(3, -50, 130, 40, 40)
  pad.up(3)
  assert.deepEqual(pad.position, { x: 0, y: 1 })
  pad.down(1, 0, 0)
  pad.down(2, 12, 0)
  pad.move(1, 0, 35, 500, 500)
  pad.up(1)
  pad.up(2)
  assert.equal(events.at(-1).dy, -35)
  pad.down(90, 40, 50)
  await new Promise((resolve) => setTimeout(resolve, 520))
  assert.equal(events.at(-1).down, true)
  pad.cancel()
  assert.equal(events.at(-1).down, false)
})

test('Win32 x64 and ARM64 input records have correct fields, release and extended flags', () => {
  const records: Buffer[] = [],
    pos: number[][] = []
  const api = windowsBindings(
    (x, y) => pos.push([x, y]),
    (n, b, len) => {
      assert.equal(n, 1)
      assert.equal(len, 40)
      assert.equal(b.length, 40)
      records.push(b)
      return 1
    },
    (v) => (v === 0xa3 ? 0x1d : 0),
  )
  api.move(-331, 20)
  api.key('ControlRight', true)
  api.key('ControlRight', false)
  api.key('KeyR', true)
  api.key('BadKey', true)
  api.wheel(0, 120)
  api.button(2, true)
  api.button(2, false)
  api.relative!(-25, 7)
  assert.deepEqual(pos, [[-331, 20]])
  assert.deepEqual(
    records.map((b) => b.readUint32LE(0)),
    [1, 1, 1, 0, 0, 0, 0],
  )
  assert.equal(records[0].readUInt16LE(10), 0x1d)
  assert.equal(records[0].readUInt32LE(12), 9)
  assert.equal(records[1].readUInt32LE(12), 11)
  assert.equal(records[2].readUInt16LE(8), 82)
  assert.equal(records[3].readInt32LE(16), -120)
  assert.deepEqual(
    records.slice(3).map((b) => b.readUInt32LE(20)),
    [0x800, 8, 16, 1],
  )
  assert.equal(records[6].readInt32LE(8), -25)
  const blocked = windowsBindings(
    () => 0,
    () => 0,
    () => 0,
  )
  assert.throws(() => blocked.move(1, 1), /无法移动/)
  assert.throws(() => blocked.key('KeyA', true), /拦截/)
})
test(
  'macOS CoreGraphics entry points resolve without issuing any input events',
  { skip: process.platform !== 'darwin' },
  () => {
    macDriver().close()
  },
)

test('Portal taps wait for a position jump, preserving key order and cancelling pending presses', async () => {
  const out: unknown[] = []
  let t = 0
  const q = new PortalSequence(
    (e) => out.push(e),
    () => t,
  )
  q.send(['m', 0.1, 0.2])
  q.send(['b', 0, 1])
  q.send(['b', 0, 0])
  q.send(['k', 'w', 1])
  q.send(['k', 'w', 0])
  assert.equal(out.length, 1)
  await new Promise((resolve) => setTimeout(resolve, 48))
  assert.deepEqual(out, [
    ['m', 0.1, 0.2],
    ['b', 0, 1],
    ['b', 0, 0],
    ['k', 'w', 1],
    ['k', 'w', 0],
  ])
  t = 50
  q.send(['m', 0.101, 0.2])
  q.send(['b', 0, 1])
  q.send(['b', 0, 0])
  assert.equal(out.length, 8)
  q.send(['m', 0.8, 0.8])
  q.send(['b', 0, 1])
  q.clear()
  await new Promise((resolve) => setTimeout(resolve, 48))
  assert.equal(out.length, 9)
  q.send(['m', 1, 1])
  q.send(['b', 0, 1])
  assert.throws(() => {
    for (let i = 0; i < 100; i++) q.send(['m', 1, 1])
  })
  q.clear()
})
