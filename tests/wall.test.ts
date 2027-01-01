import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Wall } from '../src/main/wall'
import { readOnly, type SessionInfo } from '../src/shared/model'
const view = (): SessionInfo => ({
  sid: 'a',
  role: 'viewer',
  peer: 'Device',
  id: 'abc',
  fingerprint: 'aa',
  os: 'linux',
  paired: true,
  mode: 'ssh',
  grants: readOnly(),
  onlyFiles: false,
  screens: [],
  sharingPaused: false,
})
test('Wall never includes local sharing or file-only sessions, scopes frames to one viewer and request', () => {
  const wall = new Wall()
  const noop = () => {}
  const info = view()
  assert.equal(wall.register({ ...info, role: 'host' }, noop, noop), undefined)
  assert.equal(wall.register({ ...info, onlyFiles: true }, noop, noop), undefined)
  let a = '',
    b = '',
    focused = 0
  const x = wall.register(
    info,
    (v) => (a = v),
    () => focused++,
  )!
  const y = wall.register(view(), (v) => (b = v), noop)!
  assert.equal(wall.listing().length, 2)
  wall.refresh()
  const jpeg = 'data:image/jpeg;base64,dGVzdA=='
  assert(a && b && a !== b)
  assert.equal(wall.accept(x, b, jpeg), undefined)
  assert.equal(wall.accept(y, a, jpeg), undefined)
  assert.equal(wall.accept(x, a, jpeg)?.frame, jpeg)
  assert.equal(wall.accept(x, a, jpeg), undefined)
  assert.equal(wall.accept(y, b, 'data:text/html;base64,dGVzdA=='), undefined)
  wall.focus(x)
  assert.equal(focused, 1)
  wall.remove(x)
  assert.throws(() => wall.focus(x))
  assert.equal(wall.listing().length, 1)
})
test('Wall invalidates delayed frames on pause, timeout and disconnect', () => {
  let time = 0,
    token = ''
  const wall = new Wall(() => time),
    info = view()
  const key = wall.register(
    info,
    (v) => (token = v),
    () => {},
  )!
  const jpeg = 'data:image/jpeg;base64,dGVzdA=='
  wall.refresh()
  assert(token)
  time += 1001
  assert.equal(wall.accept(key, token, jpeg), undefined)
  wall.refresh()
  info.sharingPaused = true
  assert(wall.listing()[0].paused)
  info.sharingPaused = false
  assert.equal(wall.accept(key, token, jpeg), undefined)
  wall.refresh()
  wall.remove(key)
  assert.equal(wall.accept(key, token, jpeg), undefined)
})
