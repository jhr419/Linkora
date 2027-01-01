// Linux-only integration test. Run against two disposable profiles on isolated displays.
// Starts no operating system services. Requires an external test harness to restart the two apps.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { artifact } from './launch.mjs'
const [a, b] = [process.env.LK_TEST_CDP, process.env.LK_TEST_CDP2]
assert([a, b].every((url) => /^http:\/\/127\.0\.0\.1:\d+$/.test(url)))
const pass = process.env.LK_TEST_UNLOCK
assert(pass?.length >= 10)
const file = join(artifact, 'restart-identities.json')
const browsers = await Promise.all([a, b].map((url) => chromium.connectOverCDP(url)))
const [host, client] = browsers.map((b) =>
  b
    .contexts()[0]
    .pages()
    .find((p) => p.url().endsWith('app.asar/dist/index.html')),
)
const call = (page, cmd, v) => page.evaluate(([cmd, v]) => window.linkora.call(cmd, v), [cmd, v])
const state = (page) => call(page, 'state')
async function waitFor(fn, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await delay(160)
  }
  throw Error('Timeout: ' + String(fn).slice(0, 160))
}
const remote = await state(host),
  local = await state(client)
assert(remote.platform === 'linux' && local.platform === 'linux' && remote.identity !== local.identity)
assert(
  /^\/tmp\/linkora-qa\//.test(remote.downloads) && /^\/tmp\/linkora-qa\//.test(local.downloads),
  'Use the isolated QA guest only',
)
const identities = [remote.fingerprint, local.fingerprint]
try {
  if (process.argv.includes('--prepare')) {
    assert(!remote.locked && !remote.preferences.deviceLock && !remote.session && !local.session)
    if (remote.trusted.some((t) => t.fingerprint === local.fingerprint))
      await call(host, 'trust', { fingerprint: local.fingerprint })
    if (!remote.listening) await call(host, 'host', true)
    await call(host, 'pair-code', true)
    const connecting = call(client, 'connect', {
      address: '127.0.0.1',
      mode: 'direct',
      id: remote.identity,
      pin: (await state(host)).pin,
      port: remote.preferences.port,
      sshPort: 0,
    })
    await waitFor(async () => (await state(host)).incoming)
    await call(host, 'approval', {
      allow: true,
      remember: true,
      fingerprint: local.fingerprint,
      grants: { control: true },
    })
    await connecting
    await call(client, 'disconnect')
    await waitFor(async () => !(await state(host)).session)
    await call(host, 'passcode', pass)
    writeFileSync(file, JSON.stringify(identities))
    console.log('Prepared. Paired profiles, host listening, local management code set.')
  } else {
    assert.deepEqual(identities, JSON.parse(readFileSync(file, 'utf8')))
    try {
      assert(remote.locked && remote.listening && !remote.pin)
      const paired = local.devices.find((d) => d.fingerprint === remote.fingerprint)
      assert(paired?.paired && !paired.pin)
      assert.equal(await call(client, 'probe', paired.id), 'ready')
      await call(client, 'connect', paired)
      const status = await state(host)
      assert(status.locked && !status.incoming && status.session.paired)
      assert.deepEqual(status.session.grants, {
        control: true,
        clipboard: false,
        audio: false,
        files: false,
      })
      await waitFor(
        () =>
          client.evaluate(() => {
            const c = document.querySelector('.screen-canvas')
            if (!c || c.width < 10) return false
            const sample = document.createElement('canvas').getContext('2d')
            sample.drawImage(c, 0, 0, 32, 18)
            return new Set(sample.getImageData(0, 0, 32, 18).data).size > 8
          }),
        22000,
      )
      console.log(
        'PASS after both apps restarted. Both identities unchanged. Listening resumed, no PIN, visible desktop, grant preserved, local UI still locked.',
      )
    } finally {
      await call(client, 'disconnect').catch(() => {})
      if ((await state(host)).locked) await call(host, 'unlock', pass)
      await call(host, 'passcode', '')
      if ((await state(host)).trusted.some((t) => t.fingerprint === local.fingerprint))
        await call(host, 'trust', { fingerprint: local.fingerprint })
      rmSync(file, { force: true })
    }
  }
} finally {
  for (const b of browsers) await b.close()
}
