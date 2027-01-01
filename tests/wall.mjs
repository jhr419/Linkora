// Two separately isolated Linux/X11 hosts and a single macOS QA app over real SSH.
// Deliberately require throwaway guest profiles. No local desktop capture.
import { chromium } from 'playwright'
import { launch, artifact } from './launch.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
const config = process.env.LK_TEST_CONFIG,
  address = process.env.LK_TEST_HOST
const endpoints = [process.env.LK_TEST_CDP, process.env.LK_TEST_CDP2]
assert(config && address && endpoints.every((x) => /^http:\/\/127\.0\.0\.1:\d+$/.test(x)))
const clients = await Promise.all(endpoints.map((url) => chromium.connectOverCDP(url)))
const hosts = clients.map((c) =>
  c
    .contexts()[0]
    .pages()
    .find((p) => p.url().endsWith('app.asar/dist/index.html')),
)
const call = (page, cmd, v) => page.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [cmd, v])
const state = (page) => call(page, 'state')
const until = async (fn) => {
  const end = Date.now() + 19000
  while (Date.now() < end) {
    if (await fn()) return
    await wait(130)
  }
  throw Error('Timeout: ' + fn.toString().slice(0, 150))
}
const initial = await Promise.all(hosts.map(state))
assert(
  initial.every(
    (s) =>
      s.downloads.startsWith('/tmp/linkora-qa/') &&
      !s.session &&
      !s.locked &&
      s.preferences.bind === '127.0.0.1',
  ),
)
const a = await launch('wall', { LINKORA_TEST_SSH_CONFIG: config }),
  main = a.page
const me = await a.state()
try {
  await call(main, 'settings', { ...me.preferences, name: 'MacBook Air' })
  await call(main, 'new-window')
  const aux = await (async () => {
    await until(async () => a.app.windows().length === 2)
    return a.app.windows().find((w) => w !== main)
  })()
  await aux.getByTestId('peer-id').waitFor()
  for (const [i, host] of hosts.entries()) {
    const port = initial[0].preferences.port + i
    if (i === 1 && initial[i].listening) await call(host, 'host', false)
    await call(host, 'settings', {
      ...initial[i].preferences,
      port,
      name: i ? '书房 · Linux' : '工作室 · Debian',
    })
    if (!(await state(host)).listening) await call(host, 'host', true)
    await host.locator(i ? '[data-page=help]' : '[data-page=home]').click()
    await call(host, 'pair-code', true)
    const { identity: id, pin } = await state(host)
    const viewer = i ? aux : main
    const connected = call(viewer, 'connect', {
      address,
      mode: 'ssh',
      port,
      sshPort: 0,
      id,
      pin,
      viewOnly: !!i,
    })
    await until(async () => (await state(host)).incoming?.fingerprint === me.fingerprint)
    await call(host, 'approval', {
      fingerprint: me.fingerprint,
      allow: true,
      remember: false,
      grants: { control: !i },
    })
    await connected
    await viewer.waitForFunction(() => document.querySelector('canvas.screen-canvas')?.width > 50)
    await viewer.getByRole('button', { name: '返回连接中心' }).click()
    if (i) await host.locator('[data-page=help]').click()
  }
  assert.deepEqual((await state(aux)).wall, [])
  await main.locator('[data-page=devices]').click()
  await main.locator('.wall-tab').click()
  const tiles = main.locator('.wall-tile')
  await until(async () => (await tiles.count()) === 2)
  const images = main.locator('.wall-tile img')
  await until(
    async () =>
      await images.evaluateAll((els) => els.length === 2 && els.every((img) => img.naturalWidth >= 300)),
  )
  assert.notEqual(await images.nth(0).getAttribute('src'), await images.nth(1).getAttribute('src'))
  await wait(340)
  await main.screenshot({ path: join(artifact, 'wall.png') })
  console.log('Two real simultaneous SSH desktops, decoded previews, distinct frames OK')
  await call(hosts[1], 'pause', true)
  await until(async () => (await images.count()) === 1)
  assert((await tiles.nth(1).innerText()).includes('暂停'))
  await call(hosts[1], 'pause', false)
  await until(async () => (await images.count()) === 2)
  console.log('Pause clears preview. Resume restores it.')
  await tiles.nth(1).click()
  await aux.locator('.screen-canvas').waitFor({ state: 'visible' })
  await call(hosts[1], 'disconnect')
  await until(async () => (await tiles.count()) === 1)
  await tiles.first().click()
  await main.locator('.screen-canvas').waitFor({ state: 'visible' })
  assert.deepEqual(a.errors, [])
  console.log('Switched via wall into each viewer. Remote stop removes its tile.')
} finally {
  for (const [i, host] of hosts.entries()) {
    await call(host, 'disconnect').catch(() => {})
    await call(host, 'host', false).catch(() => {})
    await call(host, 'settings', initial[i].preferences).catch(() => {})
    if (initial[i].listening) await call(host, 'host', true).catch(() => {})
  }
  await a.close()
  await Promise.all(clients.map((c) => c.close()))
}
