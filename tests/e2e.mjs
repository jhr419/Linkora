import { launch } from './launch.mjs'
import { randomBytes } from 'node:crypto'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, connect } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const allocate = () =>
  new Promise((resolve, reject) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
    server.once('error', reject)
  })
const until = async (fn, timeout = 10000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await wait(100)
  }
  throw Error('Timed out: ' + String(fn).slice(0, 120))
}
let links = [],
  forwarded = 0
const port = await allocate()
const relay = createServer((incoming) => {
  const outgoing = connect({ host: '127.0.0.1', port })
  forwarded++
  links.push(incoming, outgoing)
  incoming.on('error', () => outgoing.destroy())
  outgoing.on('error', () => incoming.destroy())
  incoming.on('close', () => outgoing.destroy())
  outgoing.on('close', () => incoming.destroy())
  incoming.pipe(outgoing).pipe(incoming)
})
await new Promise((res) => relay.listen(0, '127.0.0.1', res))
const host = await launch('host'),
  viewer = await launch('viewer')
const h = host.page,
  v = viewer.page
const call = (page, key, value) => page.evaluate(([k, data]) => window.linkora.call(k, data), [key, value])
try {
  const initial = await host.state(),
    second = await viewer.state()
  assert(!initial.listening && !second.listening)
  assert.notEqual(initial.identity, second.identity)
  await call(h, 'settings', { ...initial.preferences, port, name: '测试文件主机' })
  await h.getByLabel('允许此电脑被控', { exact: true }).click()
  await h.getByText('生成配对码', { exact: true }).click()
  const current = await host.state()
  assert(current.listening && current.pin)
  const invite =
    'linkora://' + current.identity + '/' + current.pin + '?port=' + relay.address().port + '&ip=127.0.0.1'
  await v.getByTestId('peer-id').fill(invite)
  assert.equal(await v.getByTestId('direct-address').inputValue(), '127.0.0.1')
  await v.getByLabel('仅传文件', { exact: true }).check()
  await v.getByTestId('connect').click()
  await h.getByTestId('remember').check()
  assert.equal((await host.state()).incoming.fingerprint, second.fingerprint)
  await h.getByTestId('approve').click()
  await until(async () => (await viewer.state()).session?.onlyFiles)
  const auth = (await host.state()).session
  assert(
    auth.paired && auth.onlyFiles && !auth.grants.control && !auth.grants.clipboard && !auth.grants.audio,
  )
  assert.equal(auth.screens.length, 0)
  const path = join(viewer.profile, '来回校验.txt')
  const content = randomBytes(123456)
  writeFileSync(path, content)
  await call(v, 'upload-paths', { paths: [path], target: '' })
  await until(() => existsSync(join(current.preferences.share, '来回校验.txt')))
  await call(v, 'download', '来回校验.txt')
  await until(() => existsSync(join(second.downloads, '来回校验.txt')))
  assert.deepEqual(readFileSync(join(second.downloads, '来回校验.txt')), content)
  console.log('Two isolated profiles: invite, file-only approval, upload and download OK')
  const sid = (await viewer.state()).session.sid
  links.forEach((socket) => socket.destroy())
  await until(async () => !(await viewer.state()).session)
  await until(async () => (await viewer.state()).session?.onlyFiles, 16000)
  assert.notEqual(sid, (await viewer.state()).session.sid)
  assert.equal(forwarded, 2)
  assert(!(await host.state()).incoming)
  console.log('Forced TCP loss: paired reconnect, no extra approval, file-only scope preserved')
  await v.getByTestId('stop').click()
  await until(async () => !(await host.state()).session)
  await wait(2200)
  assert.equal(forwarded, 2)
  assert(!(await viewer.state()).session)
  console.log('Manual disconnect suppressed retry')
  const verified = (await viewer.state()).devices[0]
  assert(verified.paired && verified.filesOnlyGrant)
  assert.equal(await call(v, 'probe', verified.id), 'ready')
  assert(!(await host.state()).session)
  await assert.rejects(call(v, 'connect', { ...verified, onlyFiles: false }), /仅获准文件传输/)
  assert(!(await host.state()).session)
  console.log('Presence checked without screen access. Desktop blocked for files-only trust.')
  await v.locator('[data-page=devices]').click()
  const newWindow = viewer.app.waitForEvent('window')
  await v.getByLabel('在独立窗口连接', { exact: true }).first().click()
  const extra = await newWindow
  await extra.waitForLoadState('domcontentloaded')
  await until(async () => (await call(extra, 'state')).session?.onlyFiles)
  assert(!(await viewer.state()).session)
  assert((await call(extra, 'state')).auxiliary)
  assert.equal(await call(v, 'probe', verified.id), 'busy')
  await call(extra, 'disconnect')
  await until(async () => !(await host.state()).session)
  await extra.evaluate(() => window.close())
  await until(async () => viewer.app.windows().length === 1)
  assert.equal(await call(v, 'probe', verified.id), 'ready')
  console.log('Independent control window and ready/busy presence OK')
  const beforeRevoke = forwarded
  await v.getByLabel('仅传文件', { exact: true }).first().click()
  await until(async () => (await viewer.state()).session?.onlyFiles)
  assert(!(await host.state()).incoming)
  await h.locator('[data-page=settings]').click()
  await h.getByText(/已授权设备 ·/).click()
  await h.getByRole('button', { name: '管理权限' }).click()
  await h.getByRole('button', { name: '撤销授权' }).click()
  await h.getByRole('button', { name: '再次点击确认撤销' }).click()
  await until(async () => !(await viewer.state()).session)
  assert(!(await host.state()).trusted.length)
  await wait(2100)
  assert.equal(forwarded, beforeRevoke + 1)
  assert(!(await viewer.state()).devices[0].paired)
  console.log('Revocation cleared paired status and suppressed retry')
  await call(h, 'host', false)
  await call(h, 'passcode', 'lab-198725')
  await call(h, 'lock')
  const locked = await host.state()
  assert(locked.locked && locked.audit.length === 0 && !locked.pin)
  await call(h, 'unlock', 'lab-198725')
  assert(!(await host.state()).locked)
  console.log('Trusted reconnect, live revocation, lock/unlock OK')
  for (const dims of [
    [1190, 804],
    [960, 650],
  ]) {
    await viewer.app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
      dims,
    )
    for (const name of ['home', 'devices', 'files', 'terminal', 'forward', 'log', 'settings', 'help']) {
      await v.locator('[data-page=' + name + ']').click()
      await v.waitForTimeout(50)
      const delta = await v.locator('.scroller').evaluate((node) => node.scrollWidth - node.clientWidth)
      assert(delta <= 1, 'Horizontal overflow on ' + name + ' at ' + dims[0] + ' by ' + delta)
      if (process.env.LK_CAPTURE) await viewer.capture(name + '-' + dims[0])
    }
  }
  for (const name of ['本机与连接', '系统权限', '已授权设备', '安全与隐私', '离开前检查']) {
    await v.locator('[data-page=settings]').click()
    await v.getByText(name, { exact: true }).first().click()
    assert(await v.locator('.scroller').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  console.log('All five settings tabs fit the minimum view')
  assert.deepEqual(host.errors, [])
  assert.deepEqual(viewer.errors, [])
  console.log('16 page and window size combinations OK')
} finally {
  await call(h, 'host', false).catch(() => {})
  links.forEach((socket) => socket.destroy())
  relay.close()
  await Promise.all([viewer.close(), host.close()])
}
