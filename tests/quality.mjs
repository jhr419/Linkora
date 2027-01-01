// Measures decoded dimensions and live counts on a dedicated 3840×2160 Xorg lab desktop.
// Drawing is confined to this test host application's own renderer.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { launch } from './launch.mjs'
import { setTimeout as wait } from 'node:timers/promises'
const endpoint = process.env.LK_TEST_CDP,
  config = process.env.LK_TEST_CONFIG,
  address = process.env.LK_TEST_HOST
assert(config && address && /^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint))
const vm = await chromium.connectOverCDP(endpoint)
const host = vm
  .contexts()[0]
  .pages()
  .find((p) => p.url().endsWith('app.asar/dist/index.html'))
const call = (p, cmd, v) => p.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [cmd, v])
const state = (p) => call(p, 'state')
const original = await state(host)
assert(
  original.downloads.startsWith('/tmp/linkora-qa/multi-home/') &&
    original.platform === 'linux' &&
    !original.extension &&
    !original.session &&
    !original.locked,
)
const a = await launch('quality', { LINKORA_TEST_SSH_CONFIG: config }),
  page = a.page
const me = await state(page)
const until = async (fn) => {
  const end = Date.now() + 25000
  while (Date.now() < end) {
    if (await fn()) return
    await wait(150)
  }
  throw Error('Timed out: ' + fn.toString())
}
try {
  if (!original.listening) await call(host, 'host', true)
  await call(host, 'pair-code', true)
  const { identity: id, pin, preferences } = await state(host)
  const connection = call(page, 'connect', {
    id,
    pin,
    address,
    port: preferences.port,
    mode: 'ssh',
    sshPort: 0,
  })
  await until(async () => (await state(host)).incoming?.fingerprint === me.fingerprint)
  await call(host, 'approval', {
    fingerprint: me.fingerprint,
    allow: true,
    remember: false,
    grants: { control: false },
  })
  await connection
  const screen = (await state(page)).session.screens[0]
  assert.deepEqual([screen.width, screen.height], [3840, 2160])
  console.log('Source', screen.width, screen.height)
  await host.evaluate(() => {
    const el = document.createElement('div')
    el.id = 'lk-qa-motion'
    el.style.cssText =
      'position:fixed;left:80px;bottom:58px;width:165px;height:90px;background:#2862ff;z-index:99;pointer-events:none'
    document.body.append(el)
    el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(730px)' }], {
      duration: 1350,
      iterations: Infinity,
      direction: 'alternate',
    })
  })
  await page.waitForFunction(() => document.querySelector('canvas.screen-canvas')?.width > 100)
  for (const [width, fps, codec, mbps] of [
    [3840, 30, 'auto', 22],
    [3840, 15, 'full', 30],
    [1280, 144, 'auto', 18],
  ]) {
    const height = (width * 9) / 16
    await page.getByRole('button', { name: '画质与网络' }).click()
    await page.getByLabel('最大宽度').selectOption(String(width))
    await page.getByLabel('目标帧率').selectOption(String(fps))
    await page.getByLabel('码率', { exact: true }).fill(String(mbps))
    await page.getByLabel('编码', { exact: true }).selectOption(codec)
    await page.getByRole('button', { name: '应用画质' }).click()
    console.log('Request', width, height, fps, codec)
    await page.waitForFunction(
      ({ w, h, codec }) => {
        const c = document.querySelector('canvas.screen-canvas')
        const foot = document.querySelector('.desk-foot')?.innerText || ''
        return c?.width === w && c.height === h && (codec !== 'full' || foot.includes('4:4:4'))
      },
      { w: width, h: height, codec },
      { timeout: 30000 },
    )
    await wait(1800)
    const readings = []
    for (let i = 0; i < 6; i++) {
      await wait(1050)
      const foot = await page.locator('.desk-foot').innerText()
      readings.push(Number(foot.match(/(\d+) FPS/)?.[1] || 0))
    }
    assert(readings.some((v) => v > 0))
    console.log('FPS readings', readings)
    await page.getByRole('button', { name: '实时数据' }).click()
    console.log('Stats', (await page.locator('.desk-menu').innerText()).replaceAll('\n', ' '))
    await page.getByRole('button', { name: '实时数据' }).click()
  }
  assert.deepEqual(a.errors, [])
} catch (e) {
  console.log((await page.locator('body').innerText()).slice(-420))
  await a.capture('quality-issue')
  throw e
} finally {
  await host.evaluate(() => document.querySelector('#lk-qa-motion')?.remove()).catch(() => {})
  await call(host, 'disconnect').catch(() => {})
  if (!original.listening) await call(host, 'host', false).catch(() => {})
  await a.close()
  await vm.close()
}
