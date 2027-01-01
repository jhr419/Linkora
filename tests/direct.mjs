// Dedicated isolated on-guest applications, not the user's browser or desktop.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { artifact } from './launch.mjs'
const endpoints = [process.env.LK_TEST_CDP, process.env.LK_TEST_CDP2]
for (const url of endpoints) assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(url))
const clients = await Promise.all(endpoints.map((endpoint) => chromium.connectOverCDP(endpoint)))
const [host, client] = clients.map((browser) =>
  browser
    .contexts()[0]
    .pages()
    .find((p) => p.url().endsWith('app.asar/dist/index.html')),
)
const call = (page, cmd, v) => page.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [cmd, v])
const state = (page) => call(page, 'state')
const waitUntil = async (fn, ms = 10000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const done = await fn()
    if (done) return done
    await delay(170)
  }
  throw Error('Timeout: ' + String(fn).slice(0, 170))
}
const image = async () =>
  client.evaluate(() => {
    const c = document.querySelector('.screen-canvas')
    if (!c || c.width < 2) return
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.drawImage(c, 0, 0, 24, 16)
    return {
      width: c.width,
      height: c.height,
      colors: new Set(ctx.getImageData(0, 0, 24, 16).data).size,
      transport: document.querySelector('.desk-foot')?.innerText,
    }
  })
for (const p of [host, client]) {
  p.setDefaultTimeout(7000)
  p.on('console', (e) => {
    if (e.type() === 'error' || e.text().includes('LK_TRACE'))
      console.log(p === host ? 'Host' : 'Client', e.text().slice(0, 240))
  })
  p.on('pageerror', (e) => console.log('Page error', e.message))
  await p.evaluate(() => {
    if (!window.watched) {
      window.watched = true
      window.linkora.on('notice', (text) => console.log('LK_TRACE notice', text))
      window.linkora.on('desk', (event) =>
        console.log('LK_TRACE event', event.t, event.kind || '', event.rtc || ''),
      )
    }
  })
}
const remote = await state(host),
  local = await state(client)
const target = {
  address: '127.0.0.1',
  port: remote.preferences.port,
  sshPort: 0,
  id: remote.identity,
  mode: 'direct',
}
try {
  await call(client, 'disconnect')
  if (remote.trusted.find((t) => t.fingerprint === local.fingerprint))
    await call(host, 'trust', { fingerprint: local.fingerprint })
  await call(host, 'settings', { ...remote.preferences, allowRtc: true })
  if (!remote.listening) await call(host, 'host', true)
  await call(host, 'pair-code', true)
  const code = (await state(host)).pin
  await client.evaluate(() => {
    localStorage.setItem('realtime', 'true')
    localStorage.removeItem('quality')
  })
  const connecting = call(client, 'connect', { ...target, pin: code })
  await waitUntil(async () => (await state(host)).incoming)
  await call(host, 'approval', {
    fingerprint: local.fingerprint,
    allow: true,
    remember: true,
    grants: { control: true, files: true, audio: true, clipboard: true },
  })
  await connecting
  const first = await waitUntil(async () => {
    const f = await image()
    return f?.colors > 10 && f
  }, 21000)
  console.log('Initial stream', first)
  await delay(1600)
  console.log('Frame rate', await image())
  await client.screenshot({ path: join(artifact, 'direct.png') })
  await client.getByRole('button', { name: '实时数据' }).click()
  await waitUntil(async () => (await client.locator('.desk-menu').innerText()).includes('视频丢包'), 7500)
  console.log('WebRTC stats', await client.locator('.desk-menu').innerText())
  await client.getByRole('button', { name: '实时数据' }).click()

  if (process.env.LK_TEST_SOUND) {
    await client.evaluate(() => {
      const info = (window.qaSound = { packets: 0, peak: 0 })
      const decoder = new AudioDecoder({
        output: (frame) => {
          const pcm = new Float32Array(frame.numberOfFrames)
          frame.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' })
          info.peak = Math.max(info.peak, ...pcm)
          info.packets++
          frame.close()
        },
        error: (e) => console.log('LK_TRACE audio decode:', e.message),
      })
      decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
      const off = window.linkora.on('media', ({ header, bytes }) => {
        if (header.t === 'audio')
          decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: header.at, data: bytes }))
      })
      window.closeSound = () => {
        off()
        decoder.close()
      }
    })
    await client.getByRole('button', { name: '播放系统声音' }).click()
    await waitUntil(
      () => client.evaluate(() => window.qaSound.packets > 10 && window.qaSound.peak > 0.01),
      14000,
    )
    console.log('PulseAudio output decoded via Opus', await client.evaluate(() => window.qaSound))
    await client.getByRole('button', { name: '静音', exact: true }).click()
    await delay(1100)
    const before = await client.evaluate(() => window.qaSound.packets)
    await delay(500)
    assert.equal(before, await client.evaluate(() => window.qaSound.packets))
    await client.evaluate(() => window.closeSound())
    console.log('Mute stopped remote audio delivery')
  }
  await client.getByRole('button', { name: '画质与网络' }).click()
  const switcher = client.getByLabel('实时直连')
  if ((await switcher.getAttribute('aria-checked')) === 'true') await switcher.click()
  await client.getByLabel('编码', { exact: true }).selectOption('vp8')
  await client.getByLabel('最大宽度', { exact: true }).selectOption('1280')
  await client.getByText('应用画质', { exact: true }).click()
  const frame = await waitUntil(async () => {
    const f = await image()
    return f?.colors > 10 && f.width === 1280 && f.transport.includes('VP8') && f
  }, 16000)
  console.log('TCP and quality change OK', frame)
  await client.getByRole('button', { name: '画质与网络' }).click()
  await client.getByLabel('编码', { exact: true }).selectOption('full')
  await client.getByText('应用画质', { exact: true }).click()
  const full = await waitUntil(async () => {
    const f = await image()
    return f?.colors > 10 && f.transport.includes('4:4:4') && f
  }, 16000)
  console.log('Full chroma decoded', full)
  await delay(1300)
  await client.getByRole('button', { name: '实时数据' }).click()
  console.log('TCP stats', await client.locator('.desk-menu').innerText())
  assert((await client.locator('.desk-menu').innerText()).includes('BGRA / I444'))
  await client.getByRole('button', { name: '实时数据' }).click()
  await client.getByRole('button', { name: '仅观看', exact: true }).first().click()
  assert((await image()).transport.includes('仅观看'))
  await client.getByRole('button', { name: '仅观看', exact: true }).first().click()
  const sent = '跨平台 Linkora test ' + Date.now()
  await call(client, 'text', { sid: (await state(client)).session.sid, text: sent, paste: false })
  await delay(800)
  await call(client, 'desk', { sid: (await state(client)).session.sid, p: { t: 'clip-request' } })
  await waitUntil(
    async () =>
      (await client
        .locator('dialog textarea')
        .inputValue({ timeout: 1000 })
        .catch(() => '')) === sent,
  )
  console.log('UTF-8 text clipboard round trip OK')
  await client.getByText('忽略', { exact: true }).click()
  await call(host, 'pause', true)
  await waitUntil(async () => (await state(client)).session.sharingPaused)
  await call(host, 'pause', false)
  await waitUntil(async () => (await image())?.colors > 10)
  console.log('Pause and continue OK')
  await call(client, 'disconnect')
  await waitUntil(async () => !(await state(host)).session)
  await call(client, 'connect', { ...target, onlyFiles: true })
  const info = (await state(host)).session
  assert.equal(info.onlyFiles, true)
  assert.deepEqual(info.screens, [])
  assert.deepEqual(info.grants, { control: false, files: true, clipboard: false, audio: false })
  console.log('Paired file-only session OK')
  await call(client, 'disconnect')
  await waitUntil(async () => !(await state(host)).session)
  await call(host, 'settings', { ...remote.preferences, allowRtc: false })
  await client.evaluate(() => {
    localStorage.setItem('realtime', 'true')
    localStorage.removeItem('quality')
  })
  await call(client, 'connect', { ...target, viewOnly: true })
  const limited = (await state(host)).session
  assert.equal(limited.grants.control, false)
  const view = await waitUntil(async () => (await image())?.colors > 10, 20000)
  assert(view)
  assert.equal(limited.allowRtc, false)
  assert.equal((await state(client)).session.allowRtc, false)
  assert.match((await image()).transport, /TCP/)
  console.log('View-only session OK. Host fixed TCP prevents an RTC offer.')
  await call(host, 'trust', { fingerprint: local.fingerprint })
  await waitUntil(async () => !(await state(client)).session)
  console.log('Direct desktop test PASS')
} catch (error) {
  console.log('Status:', (await client.locator('body').innerText()).slice(-380))
  await client.screenshot({ path: join(artifact, 'direct-error.png') })
  throw error
} finally {
  await call(host, 'disconnect').catch(() => {})
  if ((await state(host)).trusted.some((t) => t.fingerprint === local.fingerprint))
    await call(host, 'trust', { fingerprint: local.fingerprint })
  await call(host, 'settings', remote.preferences).catch(() => {})
  for (const c of clients) await c.close()
}
