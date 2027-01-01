import { test } from 'node:test'
import assert from 'node:assert/strict'
import { choices, readLayout, DesktopExtension } from '../src/main/extension'
const sample =
  'Screen 0: minimum 64 x 64, current 1600 x 900, maximum 3600 x 1080\n' +
  'DUMMY0 connected primary 1600x900+0+0 0mm x 0mm\n' +
  '   1600x900  59.95*+\n' +
  '   1280x720  60.01\n' +
  'DUMMY1 disconnected\n' +
  'HDMI-1 disconnected\n' +
  'eDP-1 connected\n' +
  'Virtual-17 connected 1280x800+1600+0 (normal)\n' +
  'VIRTUAL2 connected\n' +
  'Virtual-9 connected\n' +
  'VIRTUAL0.1 disconnected\n' +
  'DUMMY0-other connected\n'
test('X11 extension offers only idle virtual outputs, supported sizes and explicit software area', () => {
  const layout = readLayout(sample)
  assert.deepEqual(choices(layout, false), {
    outputs: ['DUMMY1', 'VIRTUAL2', 'Virtual-9'],
    modes: ['1280x720', '1600x900'],
    width: 1600,
    height: 900,
  })
  assert.deepEqual(choices(layout, true).modes, ['1280x720', '1280x800', '1600x900', '1920x1080'])
  assert(choices(layout, true).outputs.includes('area'))
  assert(!choices({ ...layout, maxWidth: 1600 }, true).modes.length)
  assert.throws(() => readLayout(''))
  assert.throws(() =>
    readLayout('Screen 0: minimum 1 x 1, current 800 x 600, maximum 800 x 600\nHDMI-1 disconnected'),
  )
})
test('Non-X11 desktop cannot invoke display changes or select an unowned output', () => {
  const e = new DesktopExtension(false)
  assert.throws(() => e.create('Dummy1', '1280x720'))
  assert.equal(e.areaSource('area-222'), undefined)
  assert.equal(e.summary, undefined)
  e.remove()
})
