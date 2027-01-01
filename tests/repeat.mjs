// Repeat paired sessions and verify both handshakes and decoded frames in an isolated X11 lab.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const urls = [process.env.LK_TEST_CDP, process.env.LK_TEST_CDP2]
assert(urls.every((x) => /^http:\/\/127\.0\.0\.1:\d+$/.test(x)))
const clients = await Promise.all(urls.map((u) => chromium.connectOverCDP(u)))
const [host, viewer] = clients.map((c) =>
  c
    .contexts()[0]
    .pages()
    .find((p) => p.url().endsWith('app.asar/dist/index.html')),
)
const call = (p, cmd, v) => p.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [cmd, v])
const state = (p) => call(p, 'state')
const wait = async (fn) => {
  const end = Date.now() + 18500
  while (Date.now() < end) {
    if (await fn()) return
    await delay(125)
  }
  throw Error('Timeout ' + fn.toString())
}
const [h, v] = await Promise.all([state(host), state(viewer)])
assert(
  [h, v].every((x) => x.downloads.startsWith('/tmp/linkora-qa/') && !x.locked && !x.session) &&
    h.preferences.bind === '127.0.0.1',
)
assert(!h.trusted.some((t) => t.fingerprint === v.fingerprint))
const cycles = Number(process.env.LK_TEST_CYCLES || 6)
assert(Number.isInteger(cycles) && cycles > 0 && cycles <= 80)
const track = async () =>
  await viewer.evaluate(() => {
    const c = document.querySelector('.screen-canvas')
    const foot = document.querySelector('.desk-foot')?.innerText
    return c?.width > 2 && foot && Number(foot.match(/(\d+) FPS/)?.[1]) > 0 ? foot.split('\n')[1] : ''
  })
try {
  if (!h.listening) await call(host, 'host', true)
  await call(host, 'pair-code', true)
  const dest = {
    mode: 'direct',
    address: '127.0.0.1',
    port: h.preferences.port,
    id: h.identity,
    sshPort: 0,
  }
  await viewer.evaluate(() => {
    localStorage.setItem('realtime', 'true')
    localStorage.removeItem('quality')
  })
  for (let i = 0; i < cycles; i++) {
    const rtc = i % 2 === 1
    await call(host, 'settings', { ...h.preferences, allowRtc: rtc })
    if (i === 0) {
      const p = call(viewer, 'connect', { ...dest, pin: (await state(host)).pin })
      await wait(async () => (await state(host)).incoming?.fingerprint === v.fingerprint)
      await call(host, 'approval', {
        fingerprint: v.fingerprint,
        allow: true,
        remember: true,
        grants: { control: false },
      })
      await p
    } else await call(viewer, 'connect', dest)
    assert.equal((await state(viewer)).session.allowRtc, rtc)
    await wait(track)
    await delay(i === 0 ? Number(process.env.LK_TEST_RUN_MS || 12000) : 1400)
    const status = await track()
    await call(host, 'pause', true)
    await wait(async () => (await state(viewer)).session.sharingPaused)
    assert.equal(await viewer.locator('canvas.screen-canvas').count(), 0)
    await call(host, 'pause', false)
    await wait(track)
    console.log(i + 1, rtc ? 'WebRTC' : 'TCP', status, 'recovered', await track())
    await call(viewer, 'disconnect')
    await wait(async () => !(await state(host)).session && !(await state(viewer)).session)
    assert.equal(await viewer.locator('canvas.screen-canvas').count(), 0)
    await delay(500)
  }
  console.log(cycles, 'paired sessions passed with pause, resume and clean teardown')
} finally {
  await call(host, 'disconnect').catch(() => {})
  if ((await state(host)).trusted.some((t) => t.fingerprint === v.fingerprint))
    await call(host, 'trust', { fingerprint: v.fingerprint })
  if (!h.listening) await call(host, 'host', false)
  await call(host, 'settings', h.preferences)
  await Promise.all(clients.map((c) => c.close()))
}
