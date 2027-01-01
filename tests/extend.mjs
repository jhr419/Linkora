// Isolated Xorg DUMMY configuration only. No daily desktop or real outputs.
import { chromium } from 'playwright'
import { launch, artifact } from './launch.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const url = process.env.LK_TEST_CDP,
  address = process.env.LK_TEST_HOST,
  config = process.env.LK_TEST_CONFIG
assert(config && address && /^http:\/\/127\.0\.0\.1:\d+$/.test(url))
const client = await chromium.connectOverCDP(url)
const host = client
  .contexts()[0]
  .pages()
  .find((p) => p.url().endsWith('app.asar/dist/index.html'))
const call = (p, cmd, v) => p.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [cmd, v])
const state = (p) => call(p, 'state')
const until = async (fn, ms = 17000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const result = await fn()
    if (result) return result
    await delay(110)
  }
  throw Error('Timeout ' + String(fn).slice(0, 160))
}
const original = await state(host)
assert(
  original.downloads.startsWith('/tmp/linkora-qa/multi-home/') &&
    original.platform === 'linux' &&
    !original.extension &&
    !original.session &&
    !original.locked &&
    original.canExtend,
)
const orig = await call(host, 'extension-options')
assert(orig.width === 1600 && orig.height === 900 && orig.outputs.includes('DUMMY1'))
const a = await launch('multi', { LINKORA_TEST_SSH_CONFIG: config }),
  page = a.page
const info = await state(page)
const readFrames = () =>
  page.locator('.screen-canvas').evaluateAll((cs) =>
    cs.map((c) => {
      const small = document.createElement('canvas')
      small.width = 48
      small.height = 24
      const ctx = small.getContext('2d')
      ctx.drawImage(c, 0, 0, 48, 24)
      const colors = ctx.getImageData(0, 0, 48, 24).data
      return [c.width, c.height, new Set(colors).size]
    }),
  )
const waitForVideo = async (n) =>
  until(async () => {
    const frames = await readFrames()
    return frames.length === n && frames.every((row) => row[0] > 1 && row[2] > 8) && frames
  }, 20000)
try {
  await host.locator('[data-page=settings]').click()
  await host.getByRole('button', { name: '离开前检查' }).click()
  await host.getByRole('button', { name: '测试本机画面' }).click()
  await host.getByText(/已读到画面。输入接口可用/).waitFor({ timeout: 5000 })
  const check = await call(host, 'check-desktop')
  assert.deepEqual(check.screens, [{ name: '显示器 1', status: 'ok' }])
  assert(check.input.includes('未发送按键'))
  console.log('Local readiness check returns screen status and input availability only')
  if (!original.listening) await call(host, 'host', true)
  await call(host, 'settings', { ...original.preferences, name: 'Linux 工作站' })
  await call(page, 'settings', { ...info.preferences, name: 'MacBook Air' })
  await assert.rejects(call(host, 'extension', { output: 'DUMMY0', mode: '1280x720' }))
  await assert.rejects(call(host, 'extension', { output: 'HDMI-0', mode: '1280x720' }))
  for (const output of ['DUMMY1', 'area']) {
    await host.locator('[data-page=settings]').click()
    await host.getByRole('button', { name: '系统权限', exact: true }).click()
    await host.getByRole('button', { name: '设置扩展屏' }).click()
    await host.getByLabel('扩展屏输出').selectOption(output)
    await host.getByLabel('扩展屏分辨率').selectOption('1280x720')
    await host.getByRole('button', { name: '创建扩展屏' }).click()
    await until(async () => (await state(host)).extension?.output === output)
    await delay(950)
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
    await until(async () => (await state(host)).incoming?.fingerprint === info.fingerprint)
    await call(host, 'approval', {
      fingerprint: info.fingerprint,
      allow: true,
      remember: false,
      grants: { control: true },
    })
    await connection
    const monitors = (await state(page)).session.screens
    console.log(
      'Monitors',
      output,
      monitors.map((v) => [v.id, v.name, v.width, v.height]),
    )
    assert.equal(monitors.length, 2)
    assert.equal(!!monitors[1].viewOnly, output === 'area')
    await assert.rejects(call(host, 'extension', false))
    await assert.rejects(call(host, 'check-desktop'))
    await waitForVideo(1)
    const button = page.getByRole('button', { name: '选择显示器' })
    await button.click()
    await page.getByRole('button', { name: /平铺前五个屏幕/ }).click()
    console.log('Tiled streams', await waitForVideo(2))
    await delay(700)
    await page.screenshot({ path: join(artifact, 'extend-' + output + '.png') })
    await button.click()
    await page.locator('.menu-line').filter({ hasText: /扩展/ }).first().click()
    const screen = await waitForVideo(1)
    assert.deepEqual(screen[0].slice(0, 2), [1280, 720])
    const interactive = await page.locator('.canvas-box.interactive').count()
    assert.equal(interactive, output === 'DUMMY1' ? 1 : 0)
    if (interactive) {
      const b = await page.locator('.screen-canvas').boundingBox()
      await page.mouse.move(b.x + b.width * 0.41, b.y + b.height * 0.56)
      await delay(750)
    }
    console.log('Remote secondary only', screen, interactive ? 'interactive' : 'view-only')
    await call(page, 'disconnect')
    await until(async () => !(await state(host)).session)
    await call(host, 'extension', false)
    await delay(550)
    const final = await call(host, 'extension-options')
    assert.equal(final.width, orig.width)
    assert.equal(final.height, orig.height)
    console.log('Restored original desktop after', output)
  }
  assert.deepEqual(a.errors, [])
} catch (e) {
  console.log('Host status', (await state(host)).extension)
  console.log('Current streams', await readFrames(), (await page.locator('body').innerText()).slice(-320))
  await page.screenshot({ path: join(artifact, 'extend-error.png') }).catch(() => {})
  throw e
} finally {
  await call(host, 'disconnect').catch(() => {})
  await call(host, 'pair-code', false).catch(() => {})
  if ((await state(host)).extension) await call(host, 'extension', false).catch(() => {})
  if (!original.listening) await call(host, 'host', false).catch(() => {})
  await call(host, 'settings', original.preferences).catch(() => {})
  await a.close()
  await client.close()
}
