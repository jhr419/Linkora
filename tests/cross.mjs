import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { launch, artifact } from './launch.mjs'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const endpoint = process.env.LK_TEST_CDP
const alias = process.env.LK_TEST_HOST
const config = process.env.LK_TEST_CONFIG
assert(
  /^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint) && config && alias,
  'Provide the dedicated guest CDP endpoint, test SSH alias and test config',
)
const vm = await chromium.connectOverCDP(endpoint)
const host = vm
  .contexts()[0]
  .pages()
  .find((p) => p.url().endsWith('app.asar/dist/index.html'))
if (!host) throw Error('No packaged guest')
host.setDefaultTimeout(10000)
host.on('console', (entry) => {
  if (entry.type() === 'error' || entry.type() === 'warning')
    console.log('Guest:', entry.text().slice(0, 680))
})
host.on('pageerror', (e) => console.log('Guest error:', e.message))
const a = await launch('controller', { LINKORA_TEST_SSH_CONFIG: config })
const page = a.page
const call = (page, cmd, v) => page.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [cmd, v])
const info = (p) => call(p, 'state')
const state = async (p) => {
  const x = await info(p)
  return [x.listening, x.incoming?.id, x.session?.role, x.session?.screens, x.session?.grants]
}
const until = async (fn, ms = 12000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await delay(110)
  }
  throw Error('Timed out waiting for ' + String(fn).slice(0, 140))
}
const capture = async (label) => {
  await a.capture(label)
  await host.screenshot({ path: join(artifact, label + '-guest.png') })
}
const screenshot = async () =>
  page.evaluate(() => {
    const c = document.querySelector('.screen-canvas')
    if (!c || c.width < 2) return
    const cv = document.createElement('canvas')
    cv.width = 32
    cv.height = 18
    const ctx = cv.getContext('2d')
    ctx.drawImage(c, 0, 0, 32, 18)
    const pixels = ctx.getImageData(0, 0, 32, 18).data
    return {
      w: c.width,
      h: c.height,
      colors: new Set(Array.from(pixels)).size,
      foot: document.querySelector('.desk-foot')?.innerText,
    }
  })
const untilImage = () =>
  until(async () => {
    const x = await screenshot()
    return x?.colors > 12 ? x : undefined
  }, 24000)
const delayed = process.env.LK_DELAYED === 'yes'
const paired = delayed || process.env.LK_DIRECT_TEST === 'yes'
let pathProxy
let sshSwitch
let fingerprint
try {
  await page.getByTestId('peer-id').waitFor()
  host.on('console', (e) => {
    if (e.text().startsWith('LK-NOTICE')) console.log(e.text())
  })
  page.on('console', (e) => {
    if (e.text().startsWith('LK-NOTICE')) console.log(e.text())
  })
  await host.evaluate(() => {
    window.linkora.on('notice', (m) => console.log('LK-NOTICE guest', m))
  })
  await page.evaluate(() => {
    window.linkora.on('notice', (m) => console.log('LK-NOTICE local', m))
  })
  const first = await info(host)
  if (first.session) await call(host, 'disconnect')
  await call(host, 'settings', { ...first.preferences, name: '工作室 · Debian' })
  await call(page, 'settings', { ...(await info(page)).preferences, name: 'MacBook Air' })
  await host.locator('[data-page=home]').click()
  if (!first.listening) await call(host, 'host', true)
  await call(host, 'pair-code', true)
  const setup = await info(host)
  const local = await a.state()
  fingerprint = local.fingerprint
  console.log('Testing', setup.platform, '<->', local.platform, 'via', paired ? 'TCP forward' : 'OpenSSH')
  if (paired) {
    if (delayed)
      pathProxy = await (await import('./latency.mjs')).delayedPath(alias, config, setup.preferences.port)
    await page.getByTestId('mode-direct').click()
    await page.getByTestId('direct-address').fill('127.0.0.1')
    await page.getByText('高级设置', { exact: true }).click()
    if (delayed) await page.getByLabel('直连时尝试 WebRTC').click()
    await page
      .getByLabel('Linkora 端口')
      .fill(pathProxy ? String(pathProxy.port) : process.env.LK_GUEST_PORT)
  } else {
    await page.getByTestId('ssh-address').fill(alias)
    if (process.env.LK_TEST_INTERRUPT) {
      assert.equal(alias, 'lima-q')
      sshSwitch = await (await import('./ssh-interruption.mjs')).makeSwitch(config)
      await page.getByText('高级设置', { exact: true }).click()
      await page.getByLabel('SSH 端口', { exact: true }).fill(String(sshSwitch.port))
    }
  }
  await page.getByTestId('peer-id').fill(setup.identity)
  await page.getByTestId('peer-pin').fill(setup.pin)
  await page.getByTestId('connect').click()
  await host.getByTestId('remember').waitFor()
  assert.equal((await info(host)).incoming.fingerprint, local.fingerprint)
  console.log('First pairing reached guest')
  await host.getByTestId('remember').check()
  for (const name of ['双向文件传输', '文本剪贴板']) await host.getByLabel(name, { exact: true }).check()
  await capture('approval')
  await host.getByTestId('approve').click()
  await until(async () => (await a.state()).session?.role === 'viewer')
  console.log('Host session', await state(host))
  console.log('Viewer session', await state(page))
  if (!paired) assert.equal((await a.state()).session.allowRtc, false)
  const firstImage = await untilImage()
  console.log('First remote desktop', firstImage)
  await delay(1800)
  await capture('session')
  console.log('Second remote desktop', await screenshot())
  if (sshSwitch) {
    const sid = (await a.state()).session.sid
    sshSwitch.stop()
    await until(async () => !(await a.state()).session)
    await delay(3500)
    assert(!(await a.state()).session)
    await sshSwitch.resume()
    await until(async () => (await a.state()).session?.paired, 23000)
    await untilImage()
    assert.notEqual(sid, (await a.state()).session.sid)
    assert(!(await info(host)).incoming)
    console.log('Real SSH tunnel dropped, first retry refused, second recovered with paired identity')
  }
  if (pathProxy) {
    const control = page.getByRole('button', { name: '实时数据' })
    await until(async () => parseInt(await control.innerText()) >= 100, 8000)
    console.log('Emulated network (110 ms / 6 Mbps each way), measured RTT:', await control.innerText())
    const sid = (await a.state()).session.sid
    pathProxy.cut()
    await until(async () => !(await a.state()).session, 8500)
    await until(async () => (await a.state()).session?.paired, 26000)
    await untilImage()
    assert.notEqual(sid, (await a.state()).session.sid)
    console.log('Connection dropped and desktop recovered without new PIN')
  }
  if (process.env.LK_SHORT_TEST === 'yes') {
    console.log('Short round trip OK')
  } else {
    // Navigate the actual Linux app via mouse coordinates sent through the guest OS.
    const display = (await info(host)).session.screens[0]
    const at = await host.locator('[data-page=devices]').boundingBox()
    const pos = await host.evaluate(() => ({
      x: screenX + (outerWidth - innerWidth) / 2,
      y: screenY + (outerHeight - innerHeight) - (outerWidth - innerWidth) / 2,
    }))
    const dest = await page.locator('.screen-canvas').boundingBox()
    const point = {
      x: dest.x + (dest.width * (pos.x + at.x + at.width / 2)) / display.width,
      y: dest.y + (dest.height * (pos.y + at.y + at.height / 2)) / display.height,
    }
    console.log('Input coordinates', at, pos, dest, point)
    console.log(
      'Target dom',
      await page.evaluate((p) => document.elementFromPoint(p.x, p.y)?.className, point),
    )
    await page.mouse.click(point.x, point.y)
    await delay(450)
    console.log('Focus', await page.evaluate(() => document.activeElement.className))
    await until(
      () => host.locator('[data-page=devices]').evaluate((el) => el.classList.contains('active')),
      4500,
    )
    console.log('Native XTest pointer OK')
    const search = host.locator('.search input')
    const field = await search.boundingBox()
    await page.mouse.click(
      dest.x + (dest.width * (pos.x + field.x + 56)) / display.width,
      dest.y + (dest.height * (pos.y + field.y + 16)) / display.height,
    )
    await page.keyboard.type('linkora817', { delay: 60 })
    await until(async () => (await search.inputValue()) === 'linkora817', 3000)
    console.log('Native XTest keyboard OK')
    await capture('input')
    await page.getByRole('button', { name: '键盘与快捷键' }).click()
    await page.getByRole('button', { name: '自定义按键与方案' }).click()
    await page.getByLabel('按键名称').fill('选中并替换')
    await page.getByLabel('录入按键').press('Control+a')
    await page.getByLabel('录入按键').press('x')
    await page.getByRole('button', { name: '保存按键' }).click()
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await page.getByRole('button', { name: '键盘与快捷键' }).click()
    await page.getByRole('button', { name: /选中并替换/ }).click()
    await until(async () => (await search.inputValue()) === 'x', 4500)
    console.log('Custom shortcut and two-step sequence OK')
    await page.getByRole('button', { name: '手柄映射' }).click()
    const layout = page.getByLabel('选择手柄布局')
    await layout.selectOption({ label: '平台跳跃' })
    await page.locator('.pad-header button').click()
    const padA = page.getByLabel('绑定手柄 A / ×')
    assert.equal(await padA.inputValue(), 'Z')
    await padA.click()
    await page.locator('.pad-bind').getByText('右键', { exact: true }).click()
    assert.equal(await padA.inputValue(), '右键')
    await page.locator('.pad-sticks summary').click()
    await page.locator('.pad-sticks select').first().selectOption('off')
    await page.locator('.pad-sticks input[type="range"]').first().fill('120')
    const currentKeys = () => page.evaluate(() => JSON.parse(localStorage.getItem('linkora-scheme')))
    assert.equal((await currentKeys()).sticks.speed, 120)
    assert.equal((await currentKeys()).shortcuts.length, 1)
    await page.getByText('撤销布局替换', { exact: true }).click()
    assert.equal(await padA.inputValue(), 'Space')
    assert.equal((await currentKeys()).sticks.speed, 100)
    await page.getByRole('button', { name: '手柄映射' }).click()
    console.log('Custom gamepad layout, mouse binding, sticks and undo OK')
    // Exercise the full transfer stack over the SSH tunnel.
    const path = join(
      a.profile,
      process.env.LK_TEST_EXAMPLE ? '跨平台校验样本.bin' : 'demo-' + Date.now() + '.bin',
    )
    const data = randomBytes(1777777)
    writeFileSync(path, data)
    const openFiles = async () => {
      if (!(await page.locator('.explorer').isVisible())) {
        await page.getByLabel('文件传输', { exact: true }).first().click()
        await page.locator('.explorer').waitFor()
      }
    }
    await openFiles()
    const upload = () => call(page, 'upload-paths', { paths: [path], target: '' })
    if (pathProxy) {
      const sid = (await a.state()).session.sid
      await page.evaluate(() => {
        window.linkora.on('transfer', (row) => {
          if (row.direction === 'send') window.sentFile = row
        })
      })
      await upload()
      const confirmed = await until(() =>
        page.evaluate(() => {
          const row = window.sentFile
          return row?.status === 'active' && row.progress >= 131072 && row.progress < row.size
            ? row.progress
            : 0
        }),
      )
      pathProxy.cut()
      await until(async () => !(await a.state()).session, 8500)
      await until(async () => (await a.state()).session?.paired, 26000)
      assert.notEqual(sid, (await a.state()).session.sid)
      await untilImage()
      await openFiles()
      await upload()
      const offset = await until(() => page.evaluate(() => window.sentFile?.resumed))
      assert(offset >= confirmed && offset < data.length)
      console.log('Interrupted upload: acknowledged', confirmed, 'bytes, resumed from', offset)
    } else await upload()
    await until(() => page.locator('.task[data-status=complete]').count())
    const name = path.split('/').at(-1)
    await until(() =>
      page
        .getByText(name, { exact: true })
        .count()
        .then((n) => n >= 2),
    )
    await call(page, 'download', name)
    const file = join(local.downloads, name)
    await until(() => existsSync(file))
    assert.deepEqual(readFileSync(file), data)
    console.log('SSH file round trip: 1,777,777 bytes identical')
    await capture('files')
    await host.getByText('暂停', { exact: true }).click()
    await until(async () => (await a.state()).session?.sharingPaused)
    await host.getByText('继续', { exact: true }).click()
    await until(async () => !(await a.state()).session?.sharingPaused)
    await page.getByTestId('stop').click()
    await until(async () => !(await info(host)).session && !(await a.state()).session)
    await page.locator('[data-page=devices]').click()
    await page.getByTestId('reconnect').click()
    const again = await untilImage()
    assert((await a.state()).session?.paired)
    assert(!(await info(host)).incoming)
    console.log('Unattended reconnect OK', again)
    await call(host, 'trust', { fingerprint: local.fingerprint })
    await until(async () => !(await a.state()).session)
    console.log('Revocation disconnected both sides')
    const revoked = (await a.state()).devices[0]
    assert.equal(revoked.paired, false)
    await assert.rejects(call(page, 'connect', revoked), /授权|配对码/)
    assert(!(await info(host)).session)
    console.log('Revoked client correctly denied')
    assert.deepEqual(a.errors, [])
  }
} catch (e) {
  console.log('HOST', await state(host).catch(() => null))
  console.log('VIEWER', await state(page).catch(() => null))
  console.log(
    'Visible status',
    await page
      .locator('body')
      .innerText()
      .then((s) => s.slice(-520))
      .catch(() => null),
  )
  await capture('error').catch(() => {})
  throw e
} finally {
  pathProxy?.close()
  sshSwitch?.stop()
  await call(host, 'disconnect').catch(() => {})
  if (fingerprint) await call(host, 'trust', { fingerprint }).catch(() => {})
  await call(host, 'pair-code', false).catch(() => {})
  await a.close()
  await vm.close()
}
