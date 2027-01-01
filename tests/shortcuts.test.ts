import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { readScheme, defaultScheme, runKeys, pressFromEvent, describe } from '../src/shared/keymap'
const ex = {
  name: '保存并切换',
  steps: [
    ['ControlLeft', 'KeyS'],
    ['ControlLeft', 'Tab'],
  ],
  interval: 80,
}
test('key scheme JSON round-trip, whitelist and explicit bounds', () => {
  const p = { ...defaultScheme(), shortcuts: [ex] }
  assert.deepEqual(readScheme(JSON.stringify(p)), p)
  assert.deepEqual(
    pressFromEvent({ code: 'KeyS', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false }),
    ex.steps[0],
  )
  assert.equal(describe(ex.steps), 'Ctrl + S → Ctrl + Tab')
  for (const shortcuts of [
    [{ ...ex, steps: [['cmd', 'run']] }],
    [{ ...ex, steps: [['KeyX', 'KeyZ']] }],
    [{ ...ex, steps: Array(13).fill(['KeyA']) }],
    [{ ...ex, interval: 1 }],
    [ex, ex],
  ]) {
    assert.throws(() => readScheme(JSON.stringify({ ...p, shortcuts })))
  }
  assert.throws(() => readScheme(JSON.stringify({ ...p, buttons: ['KeyA'] })))
})
test('key steps go down, release in reverse order, cancel immediately', async () => {
  const sent: string[] = []
  const send = (c: string, d: boolean) => sent.push((d ? '+' : '-') + c)
  await new Promise<void>((resolve) => runKeys(ex, send, resolve))
  assert.deepEqual(sent, [
    '+ControlLeft',
    '+KeyS',
    '-KeyS',
    '-ControlLeft',
    '+ControlLeft',
    '+Tab',
    '-Tab',
    '-ControlLeft',
  ])
  sent.length = 0
  const cancel = runKeys(ex, send, () => assert.fail('canceled'))
  cancel()
  await pause(130)
  assert.deepEqual(sent, ['+ControlLeft', '+KeyS', '-KeyS', '-ControlLeft'])
})
