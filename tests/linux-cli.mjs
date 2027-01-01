// Run against a disposable Linux guest only. No debug endpoint on the host is needed.
import { launch } from './launch.mjs'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const config = process.env.LK_TEST_CONFIG
const alias = process.env.LK_TEST_HOST
const mode = process.env.LK_CLI_MODE
const interactive = process.env.LK_INTERACTIVE === 'yes'
const soundTest = mode === 'virtual' && process.env.LK_CLI_SOUND === 'yes'
const withAudio = soundTest ? ' --audio' : ''
const fileTest = process.env.LK_CLI_FILES === 'yes'
assert(config && existsSync(config) && /^lab-(ubu|deb)$/.test(alias))
assert(['desktop', 'virtual'].includes(mode))
const params = [
  '-F',
  config,
  '-o',
  'BatchMode=yes',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'ConnectTimeout=15',
]
async function ssh(cmd) {
  const { stdout } = await promisify(execFile)('/usr/bin/ssh', [...params, alias, cmd], { timeout: 45000 })
  return stdout.trim()
}
assert.equal(await ssh('test -e ~/lab/cli-test-machine && hostname'), 'lk-' + alias.slice(4))
async function remote(command) {
  assert(/^[a-zA-Z0-9 -]+$/.test(command))
  return JSON.parse(await ssh('linkora-host ' + command + ' --' + mode + ' --json'))
}
async function status() {
  return (await remote('status')).instances[mode]
}
async function until(fn, ms = 45000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await delay(240)
  }
  throw Error('Timeout ' + String(fn).slice(0, 138))
}
const initial = await status()
assert(
  initial.listening &&
    initial.bind === '127.0.0.1' &&
    !initial.session &&
    !initial.pending &&
    !initial.locked,
)
assert(!('pin' in initial) && !('invite' in initial) && !('fingerprint' in initial))
console.log('READY', alias, mode, initial.version, initial.display, initial.port)
const a = await launch('cli-viewer', { LINKORA_TEST_SSH_CONFIG: config })
const p = a.page
const call = (c, v) => p.evaluate(([c, v]) => window.linkora.call(c, v), [c, v])
const untilFrame = () =>
  until(() =>
    p.evaluate(() => {
      const c = document.querySelector('.screen-canvas')
      if (!c || c.width < 300) return
      const t = document.createElement('canvas')
      t.width = 96
      t.height = 64
      const ctx = t.getContext('2d')
      ctx.drawImage(c, 0, 0, t.width, t.height)
      const n = new Set(ctx.getImageData(0, 0, t.width, t.height).data).size
      if (n > 35)
        return [c.width, c.height, n, document.querySelector('.desk-foot')?.innerText.slice(0, 52)]
    }),
  )
const savePixels = async (suffix) => {
  const data = await p.evaluate(
    () => document.querySelector('.screen-canvas').toDataURL('image/png').split(',')[1],
  )
  writeFileSync(
    join(process.env.LK_TEST_OUTPUT || a.profile, alias + '-' + mode + '-' + suffix + '.png'),
    Buffer.from(data, 'base64'),
  )
}
await call('settings', { ...(await a.state()).preferences, name: '旅行电脑' })
const id = (await a.state()).identity
const label = alias + '-' + mode
let proc
try {
  let invite
  if (interactive) {
    let text = ''
    proc = spawn(
      '/usr/bin/ssh',
      [
        ...params,
        '-tt',
        alias,
        'linkora-host pair --' + mode + ' --control --remember --files' + withAudio,
      ],
      { stdio: 'pipe' },
    )
    proc.stdout.on('data', (b) => {
      text += b.toString()
    })
    proc.stderr.on('data', () => {})
    invite = await until(() => text.match(/linkora:\/\/[A-F0-9]{20}\/\d{8}\?port=[0-9]+/)?.[0], 15000)
    proc.ready = () => text.includes('20 位 ID')
    proc.approved = () => text.includes('配对完成')
  } else {
    await remote('invite')
    await remote('cancel-invite')
    assert(!('invitationExpires' in (await status())))
    invite = (await remote('invite')).invite
  }
  assert.equal(Number(new URL(invite).searchParams.get('port')), initial.port)
  await p.getByTestId('ssh-address').fill(alias)
  await p.getByTestId('peer-id').fill(invite)
  assert.equal((await p.getByTestId('peer-id').inputValue()).replaceAll(' ', ''), initial.id)
  assert.match(await p.getByTestId('peer-pin').inputValue(), /^\d{8}$/)
  await p.getByTestId('connect').click()
  if (interactive) {
    await until(proc.ready)
    proc.stdin.write(id + '\n')
    await until(proc.approved)
    console.log('TTY interactive approval over SSH OK')
  } else {
    const pending = await until(() => remote('pending'))
    assert.equal(pending.id, id)
    const wrong = (id[0] === '0' ? '1' : '0') + id.slice(1)
    await assert.rejects(remote('approve ' + wrong + ' --control --remember --files'), /不符/)
    assert.equal((await remote('pending')).id, id)
    const approved = await remote('approve ' + id + ' --remember --control --files' + withAudio)
    assert(approved.session.paired && approved.session.grants.control)
    console.log('Wrong ID rejected. Explicit approval over SSH OK')
  }
  await until(async () => (await a.state()).session?.role === 'viewer')
  const frame = await untilFrame()
  console.log('Received frame', frame)
  assert.equal((await a.state()).session.mode, 'ssh')
  assert(!(await a.state()).session.allowRtc)
  const saved = (await a.state()).devices.find((d) => d.id === initial.id)
  assert.equal(saved.port, initial.port)
  assert(saved.paired)
  await delay(900)
  await a.capture(label + '-viewer')
  await savePixels('host')
  if (mode === 'virtual' && process.env.LK_CLI_INPUT === 'yes') {
    const xterms = async () => Number(await ssh('pgrep -u "$(id -u)" -xc xterm || true'))
    const before = await xterms()
    const box = await p.locator('.screen-canvas').boundingBox()
    const click = (x, y) =>
      p.mouse.click(box.x + (x / frame[0]) * box.width, box.y + (y / frame[1]) * box.height)
    await click(28, frame[1] - 23)
    await delay(2800)
    await savePixels('terminal')
    assert.equal(await xterms(), before + 1)
    console.log('Linux pointer opened a terminal from the virtual desktop taskbar')
    await p.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+t' : 'Control+Alt+t')
    await until(async () => (await xterms()) >= before + 2, 15000)
    console.log('Linux X11 keyboard shortcut OK')
  }
  if (soundTest) {
    await p.evaluate(() => {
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
    assert((await a.state()).session.grants.audio)
    const play = ssh('test -x ~/lab/pulse-fixture && ~/lab/pulse-fixture')
    play.catch(() => {})
    await p.getByRole('button', { name: '播放系统声音' }).click()
    await until(() => p.evaluate(() => window.qaSound.packets > 10 && window.qaSound.peak > 0.01), 14000)
    console.log('PulseAudio output decoded via Opus', await p.evaluate(() => window.qaSound))
    await p.getByRole('button', { name: '静音', exact: true }).click()
    await delay(1100)
    const before = await p.evaluate(() => window.qaSound.packets)
    await delay(500)
    assert.equal(before, await p.evaluate(() => window.qaSound.packets))
    await p.evaluate(() => window.closeSound())
    console.log('Mute stopped remote audio delivery')
    assert.equal(await play, 'virtual-only')
  }
  if (fileTest) {
    const name = '命令行验收-' + Date.now() + '.bin'
    const file = join(a.profile, name)
    const payload = randomBytes(260321)
    writeFileSync(file, payload)
    await p.getByLabel('文件传输', { exact: true }).first().click()
    await p.locator('.explorer').waitFor({ timeout: 10000 })
    await call('upload-paths', { paths: [file], target: '' })
    await until(() => p.locator('.task[data-status=complete]').count())
    await call('download', name)
    const received = join((await a.state()).downloads, name)
    await until(() => existsSync(received))
    assert.deepEqual(readFileSync(received), payload)
    console.log('SSH file round trip OK', payload.length)
  }
  assert.equal((await remote('devices')).find((d) => d.id === id).grants.clipboard, false)
  await remote('disconnect')
  await until(async () => !(await a.state()).session)
  if (process.env.LK_CLI_OTHER === 'yes') {
    const otherMode = mode === 'desktop' ? 'virtual' : 'desktop'
    const other = JSON.parse(await ssh('linkora-host status --' + otherMode + ' --json')).instances[
      otherMode
    ]
    assert(other.listening && other.id !== initial.id && other.port !== initial.port)
    assert(
      !JSON.parse(await ssh('linkora-host devices --' + otherMode + ' --json')).find((d) => d.id === id),
    )
    await assert.rejects(
      call('connect', { address: alias, mode: 'ssh', sshPort: 0, id: other.id, port: other.port }),
      /授权|配对码/,
    )
    console.log('Independent profile rejected the same controller without a new approval')
  }
  if (process.env.LK_CLI_RESTART === 'yes' && mode === 'virtual') {
    assert.equal(
      await ssh('systemctl --user restart linkora-virtual.service && echo restarting'),
      'restarting',
    )
    const again = await until(async () => {
      const s = await status()
      if (s?.listening) return s
    }, 80000)
    assert.equal(again.id, initial.id)
    console.log('Real virtual desktop service restart, same identity and listener OK')
  }
  await call('connect', saved)
  assert((await a.state()).session?.paired)
  assert((await status()).pending === null)
  console.log('Trusted reconnect and live frame OK', (await untilFrame()).slice(0, 3))
  await remote('revoke ' + id)
  await until(async () => !(await a.state()).session)
  const now = await status()
  assert(!now.connected)
  assert(!(await remote('devices')).find((d) => d.id === id))
  await assert.rejects(call('connect', saved), /授权|配对码/)
  assert(!(await status()).session)
  console.log('Revocation and subsequent denial OK')
  console.log('PASS', alias, mode)
} catch (e) {
  console.error('Failed', String(e).slice(0, 210))
  await a.capture(label + '-error').catch(() => {})
  throw e
} finally {
  if (proc && proc.exitCode === null) proc.kill()
  await call('disconnect').catch(() => {})
  try {
    const pending = await remote('pending')
    if (pending?.id === id) await remote('deny')
    if ((await remote('devices')).some((d) => d.id === id)) await remote('revoke ' + id)
    await remote('cancel-invite')
  } catch {}
  await a.close()
}
