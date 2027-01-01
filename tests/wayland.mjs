// Semi-manual test. Requires two disposable Wayland desktops. Portal choices
// are deliberately left to a tester at the host. No root permission or drivers.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const urls = [process.env.LK_TEST_CDP, process.env.LK_TEST_CDP2]
assert(urls.every((u) => /^http:\/\/127\.0\.0\.1:\d+$/.test(u)))
const clients = await Promise.all(urls.map((url) => chromium.connectOverCDP(url)))
const [host, viewer] = clients.map((c) =>
  c
    .contexts()[0]
    .pages()
    .find((p) => p.url().endsWith('/app.asar/dist/index.html')),
)
const call = (p, cmd, v) => p.evaluate(([x, y]) => window.linkora.call(x, y), [cmd, v])
const state = (p) => call(p, 'state')
const wait = async (fn, ms = 120000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await delay(300)
  }
  throw Error('timeout ' + String(fn).slice(0, 100))
}
const a = await state(host),
  b = await state(viewer)
assert(
  [a, b].every(
    (s) =>
      s.access.display === 'prompt' &&
      !s.session &&
      !s.listening &&
      s.downloads.startsWith('/tmp/linkora-qa/way/'),
  ),
)
assert(!a.trusted.some((t) => t.fingerprint === b.fingerprint))
for (const p of [host, viewer]) {
  p.on('console', (m) => {
    if (m.text().includes('PORTAL-QA')) console.log(p === host ? 'H' : 'V', m.text().slice(0, 250))
  })
  await p.evaluate(() => {
    window.qaUnsub?.()
    window.qaMsgs = []
    window.qaUnsub = window.linkora.on('notice', (msg) => {
      window.qaMsgs.push(msg)
      console.log('PORTAL-QA', msg)
    })
  })
}
try {
  await call(host, 'host', true)
  await call(host, 'pair-code', true)
  const connect = call(viewer, 'connect', {
    mode: 'direct',
    address: '127.0.0.1',
    port: a.preferences.port,
    id: a.identity,
    sshPort: 0,
    pin: (await state(host)).pin,
  })
  await wait(async () => (await state(host)).incoming?.fingerprint === b.fingerprint, 10000)
  await call(host, 'approval', {
    fingerprint: b.fingerprint,
    allow: true,
    remember: false,
    grants: { control: true },
  })
  await connect
  const session = (await state(viewer)).session
  assert(!session.paired && session.grants.control)
  console.log('Please select the dedicated test screen at the host.')
  await wait(() =>
    viewer.evaluate(() => {
      const c = document.querySelector('canvas.screen-canvas')
      if (!c || c.width < 240) return false
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(c, 0, 0, 24, 16)
      return new Set(ctx.getImageData(0, 0, 24, 16).data).size > 10
    }),
  )
  await delay(1100)
  console.log('Wayland screenshot stream OK', await viewer.locator('.desk-foot').innerText())
  assert.equal((await state(viewer)).session.inputState, 'prompt')
  const sid = session.sid,
    screen = session.screens[0].id
  const send = (e) => viewer.evaluate(([sid, ev]) => window.linkora.input(sid, ev), [sid, e])
  await send({ kind: 'move', x: 0.5, y: 0.5, screen })
  console.log(
    'Please approve keyboard and mouse on the same test screen, then focus the maximized Linkora window.',
  )
  const denied = process.env.LK_DENY_INPUT === '1'
  if (denied) console.log('For this negative test choose Cancel in the remote interaction portal.')
  await wait(() =>
    host.evaluate(
      (d) => window.qaMsgs.some((s) => s.includes(d ? '输入已结束或被拒绝' : '输入已获授权')),
      denied,
    ),
  )
  await delay(1300)
  assert.equal((await state(viewer)).session.inputState, denied ? 'denied' : 'ready')
  if (denied) assert.match(await viewer.locator('.desk-foot').innerText(), /仅观看/)
  const pos = async (selector) =>
    host.locator(selector).evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return {
        x: (rect.left + rect.width / 2) / screen.width,
        y: (rect.top + rect.height / 2 + screen.height - innerHeight) / screen.height,
      }
    })
  const click = async (sel) => {
    const point = await pos(sel)
    for (const down of [true, false]) await send({ kind: 'button', button: 0, down, screen, ...point })
  }
  if (denied) {
    await host.evaluate(() => {
      window.deniedChecks = 0
      for (const k of ['pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup'])
        document.addEventListener(k, () => window.deniedChecks++, true)
    })
    await click('[data-page=devices]')
    await send({ kind: 'key', code: 'KeyW', down: true })
    await send({ kind: 'key', code: 'KeyW', down: false })
    await delay(1100)
    assert.equal(await host.evaluate(() => window.deniedChecks), 0)
    assert(!(await host.locator('.search input').isVisible()))
    assert((await state(viewer)).session)
    console.log('Portal declined, only video remains. No key or click events reached the host.')
  } else {
    await click('[data-page=devices]')
    await wait(() => host.locator('.search input').isVisible(), 6000)
    await click('.search input')
    await delay(250)
    for (const code of ['KeyW', 'KeyA', 'Digit9'])
      for (const down of [true, false]) await send({ kind: 'key', code, down })
    await wait(async () => (await host.locator('.search input').inputValue()) === 'wa9', 5000)
    console.log('Wayland RemoteDesktop portal input OK')
  }
} finally {
  await call(viewer, 'disconnect').catch(() => {})
  await call(host, 'host', false)
  await Promise.all(clients.map((c) => c.close()))
}
