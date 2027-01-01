// Use two isolated Linux test profiles on an existing private WireGuard test network.
// Only the surrounding lab fixture changes the temporary network. This test never
// executes network administration commands or reads keys.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const urls = [process.env.LK_TEST_CDP, process.env.LK_TEST_CDP2]
assert(urls.every((u) => /^http:\/\/127\.0\.0\.1:\d+$/.test(u)))
const peers = await Promise.all(urls.map((u) => chromium.connectOverCDP(u)))
const [host, viewer] = peers.map((browser) =>
  browser
    .contexts()[0]
    .pages()
    .find((p) => p.url().endsWith('/app.asar/dist/index.html')),
)
const call = (page, key, v) => page.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [key, v])
const state = (p) => call(p, 'state')
const until = async (fn, ms = 12000) => {
  const stop = Date.now() + ms
  while (Date.now() < stop) {
    if (await fn()) return
    await delay(170)
  }
  throw Error('Timed out waiting for ' + String(fn))
}
const image = async (mode) =>
  viewer.evaluate((mode) => {
    const c = document.querySelector('canvas.screen-canvas')
    if (!c || c.width < 240 || !document.querySelector('.desk-foot')?.innerText.includes(mode)) return false
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.drawImage(c, 0, 0, 24, 16)
    return new Set(ctx.getImageData(0, 0, 24, 16).data).size > 10
  }, mode)
const [a, b] = await Promise.all([state(host), state(viewer)])
const address = '10.232.7.1'
assert.equal(a.downloads, '/tmp/linkora-qa/vpn/home1/Linkora/接收')
assert.equal(b.downloads, '/tmp/linkora-qa/vpn/home2/Linkora/接收')
assert([a, b].every((x) => !x.session && !x.listening && !x.locked && !x.trusted.length))
assert(a.addresses.some((x) => x.name === 'wg1' && x.address === address))
assert(b.addresses.some((x) => x.name === 'wg2' && x.address === '10.232.7.2'))
for (const page of [host, viewer]) page.setDefaultTimeout(9000)
const prefs = { ...a.preferences, bind: address, allowRtc: false }
try {
  await call(host, 'settings', prefs)
  await host.getByLabel('允许此电脑被控', { exact: true }).click()
  await until(async () => (await state(host)).listening)
  if (process.env.LK_TEST_VPN_LOSS) {
    console.log('CHECKPOINT address-on')
    await until(async () => {
      const s = await state(host)
      return !s.listening && s.preferences.enabled && !s.addresses.some((x) => x.address === address)
    }, 24000)
    console.log('CHECKPOINT address-off')
    await until(async () => (await state(host)).listening, 24000)
    assert.equal((await state(host)).preferences.bind, address)
    console.log('Automatic bind after returning to the original VPN address OK')
  }
  await host.getByText('生成配对码', { exact: true }).click()
  const s = await state(host)
  const invite = 'linkora://' + s.identity + '/' + s.pin + '?port=' + prefs.port + '&ip=' + address
  await viewer.getByTestId('peer-id').fill(invite)
  assert.equal(await viewer.getByTestId('direct-address').inputValue(), address)
  await viewer.getByTestId('connect').click()
  await host.getByTestId('remember').check()
  const ask = (await state(host)).incoming
  assert.equal(ask.fingerprint, b.fingerprint)
  assert.equal(ask.origin, '10.232.7.2')
  await host.getByTestId('approve').click()
  await until(() => image('TCP · TLS'))
  const first = (await state(viewer)).session
  assert(first.paired && !first.allowRtc && first.mode === 'direct')
  console.log('VPN invitation and pair, received verified pixels over TCP/TLS')
  if (process.env.LK_TEST_VPN_LOSS) {
    console.log('CHECKPOINT tunnel-up')
    await until(async () => !(await state(viewer)).session, 34000)
    console.log('CHECKPOINT tunnel-down')
    await until(async () => (await state(viewer)).session?.paired, 42000)
    await until(() => image('TCP · TLS'))
    const next = (await state(viewer)).session
    assert.notEqual(first.sid, next.sid)
    assert.equal(first.fingerprint, next.fingerprint)
    assert.deepEqual(first.grants, next.grants)
    assert(!(await state(host)).incoming)
    console.log('Paired TCP session recovered after real VPN transport interruption, same grants')
  }
  await call(viewer, 'disconnect')
  await until(async () => !(await state(host)).session && !(await state(viewer)).session)
  const saved = (await state(viewer)).devices.find((x) => x.fingerprint === a.fingerprint)
  assert.equal(saved.address, address)
  assert.equal(await call(viewer, 'probe', saved.id), 'ready')
  await call(host, 'settings', { ...prefs, allowRtc: true })
  await viewer.evaluate(() => localStorage.setItem('realtime', 'true'))
  await call(viewer, 'connect', saved)
  await until(() => image('WebRTC'), 16000)
  assert(!(await state(host)).incoming)
  console.log('VPN presence check and WebRTC over private WireGuard OK')
} finally {
  await call(viewer, 'disconnect').catch(() => {})
  await call(host, 'host', false)
  if ((await state(host)).trusted.some((x) => x.fingerprint === b.fingerprint))
    await call(host, 'trust', { fingerprint: b.fingerprint })
  await call(host, 'settings', a.preferences)
  await Promise.all(peers.map((p) => p.close()))
}
