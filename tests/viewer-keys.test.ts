import test from 'node:test'
import assert from 'node:assert/strict'
import { ViewerKeys } from '../src/shared/viewer-keys'

function keyboard(mac = true, swap = true) {
  const events: string[] = []
  const keys = new ViewerKeys(mac, swap, (k, d) => events.push((d ? '+' : '-') + k))
  const input = (code: string, down: boolean, modifiers = '') =>
    keys.feed(
      {
        code,
        ctrlKey: modifiers.includes('C'),
        metaKey: modifiers.includes('M'),
        altKey: modifiers.includes('A'),
        shiftKey: modifiers.includes('S'),
        repeat: modifiers.includes('R'),
      },
      down,
    )
  return { events, input, keys }
}
test('Command Option T arrives as complete Ctrl Alt T even if macOS omits KeyT keyup', () => {
  const { input, events } = keyboard()
  input('MetaLeft', true, 'M')
  input('AltLeft', true, 'MA')
  input('KeyT', true, 'MA')
  input('AltLeft', false, 'M')
  input('MetaLeft', false)
  assert.deepEqual(events, ['+ControlLeft', '+AltLeft', '+KeyT', '-KeyT', '-AltLeft', '-ControlLeft'])
  input('KeyT', false)
  assert.equal(events.length, 6)
  input('KeyT', true)
  input('KeyT', false)
  assert.deepEqual(events.slice(6), ['+KeyT', '-KeyT'])
})
test('macOS flag-only menu events synthesize and release only the missing modifiers', () => {
  const { input, events } = keyboard()
  input('KeyT', true, 'MA')
  input('KeyT', false)
  assert.deepEqual(events, ['+AltLeft', '+ControlLeft', '+KeyT', '-KeyT', '-ControlLeft', '-AltLeft'])
  input('MetaRight', true, 'M')
  input('KeyC', true, 'M')
  input('KeyA', true)
  assert.deepEqual(events.slice(6), ['+ControlRight', '+KeyC', '-KeyC', '-ControlRight', '+KeyA'])
})
test('normal holds, typematic presses, focus loss, and non-Mac modifiers stay independent', () => {
  const { input, events, keys } = keyboard()
  input('KeyW', true)
  input('KeyW', true, 'R')
  input('KeyA', true)
  assert.deepEqual(events, ['+KeyW', '+KeyW', '+KeyA'])
  keys.reset()
  input('KeyW', false)
  input('KeyA', false)
  assert.equal(events.length, 3)
  const pc = keyboard(false, false)
  pc.input('MetaLeft', true, 'M')
  pc.input('KeyA', true, 'M')
  pc.input('MetaLeft', false)
  pc.input('KeyA', false)
  assert.deepEqual(pc.events, ['+MetaLeft', '+KeyA', '-MetaLeft', '-KeyA'])
})
