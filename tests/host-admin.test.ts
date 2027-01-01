import assert from 'node:assert/strict'
import test from 'node:test'
import { connect } from 'node:net'
import {
  mkdtempSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { administer, serveAdmin } from '../src/main/host-admin'
import { readOnly, type Settings } from '../src/shared/model'

const peer = '7AE1234567890ABDEFFE'
const fp = peer + '4'.repeat(44)
const pin = '95528471'
function fixture() {
  const messages: [string, any][] = []
  const settings = {
    preferences: { port: 47826, bind: '127.0.0.1', share: '/only-share', enabled: true, allowRtc: false },
    addresses: [
      { name: 'loopback', address: '127.0.0.1' },
      { name: 'test', address: '10.30.10.8' },
    ],
    version: '0.9.3',
    identity: 'A'.repeat(20),
    fingerprint: 'A'.repeat(64),
    listening: true,
    locked: false,
    pin,
    expires: Date.now() + 600000,
    access: { display: 'available' },
    incoming: {
      name: 'viewer',
      id: peer,
      os: 'linux',
      fingerprint: fp,
      expires: Date.now() + 90000,
      viewOnly: false,
      onlyFiles: false,
    },
    trusted: [{ name: 'viewer', id: peer, os: 'linux', fingerprint: fp, grants: readOnly(), lastSeen: 1 }],
    audit: [{ detail: 'not public' }],
    sshHosts: ['private.example'],
    devices: [{ address: 'secret.example' }],
  } as unknown as Settings
  const runtime: Parameters<typeof administer>[0] = {
    state: () => settings,
    mode: 'desktop',
    managed: true,
    display: ':1',
    quit: () => messages.push(['quit', null]),
    call: async (cmd: string, value?: any) => {
      messages.push([cmd, value])
      if (cmd === 'approval') {
        if (value.allow)
          settings.session = {
            role: 'host',
            fingerprint: value.fingerprint,
            grants: value.grants,
          } as Settings['session']
        delete settings.incoming
      }
    },
  }
  const run = (action: string, values: Record<string, unknown> = {}) =>
    administer(runtime, { api: 1, action, ...values })
  return { settings, messages, runtime, run }
}

test('CLI status, device list and errors reveal no pairing code, SSH data or certificate', async () => {
  const { run, settings, messages } = fixture()
  for (const action of ['devices', 'status']) {
    const out = JSON.stringify(await run(action))
    for (const secret of [pin, fp, settings.fingerprint, 'not public', 'private.example', 'secret.example'])
      assert(!out.includes(secret))
  }
  await assert.rejects(run('status', { api: 2 }), /版本/)
  for (const cmd of [
    'pair-code',
    'terminal',
    'input',
    'copy',
    'desktop',
    'settings',
    'grant',
    'capture',
    'exec',
  ]) {
    await assert.rejects(run(cmd), /不支持/)
  }
  assert.equal(messages.length, 0)
  const invitation = (await run('invite')) as any
  assert.equal(invitation.invite, 'linkora://' + 'A'.repeat(20) + '/' + pin + '?port=47826')
  assert.deepEqual(messages, [['pair-code', true]])
})

test('CLI approval pins full device identity, checks expiry, grants only named rights', async () => {
  const { settings, run, messages } = fixture()
  const expires = settings.incoming!.expires
  await assert.rejects(run('approve', { id: peer.slice(-5) }), /20 位/)
  await assert.rejects(run('approve', { id: '1'.repeat(20) }), /不符/)
  await assert.rejects(run('approve', { id: peer, expires: expires + 1 }), /过期/)
  await assert.rejects(run('deny', { expires: expires - 2 }), /待批准/)
  await run('cancel-invite', { expires: settings.expires! + 1 })
  assert.equal(messages.length, 0)
  await run('approve', {
    id: peer
      .toLowerCase()
      .match(/.{1,4}/g)!
      .join(' '),
    expires,
    remember: 'true',
    grants: { files: 1, control: true, audio: '1' },
  })
  assert.deepEqual(messages, [
    [
      'approval',
      { allow: true, fingerprint: fp, remember: false, grants: { ...readOnly(), control: true } },
    ],
  ])
  await assert.rejects(run('approve', { id: peer }), /过期/)
})

test('CLI prevents desktop escalation, respects file-only and read-only requests and missing virtual sound', async () => {
  const { settings, run, messages } = fixture()
  settings.incoming!.onlyFiles = true
  await assert.rejects(run('approve', { id: peer }), /文件/)
  await assert.rejects(run('approve', { id: peer, grants: { files: true, control: true } }), /文件/)
  settings.incoming!.onlyFiles = false
  settings.incoming!.viewOnly = true
  await assert.rejects(run('approve', { id: peer, grants: { control: true } }), /仅观看/)
  settings.virtual = true
  await assert.rejects(run('approve', { id: peer, grants: { audio: true } }), /音频/)
  assert.equal(messages.length, 0)
  settings.incoming!.onlyFiles = true
  await run('approve', { id: peer, remember: true, grants: { files: true } })
  assert.deepEqual(messages[0][1], {
    allow: true,
    fingerprint: fp,
    remember: true,
    grants: { ...readOnly(), files: true },
  })
})

test('CLI lock retains only inspection and emergency stop, active local viewers are never disconnected', async () => {
  const { settings, run, messages } = fixture()
  settings.locked = true
  const wrapped = JSON.stringify(await run('status'))
  assert(!wrapped.includes(peer) && !wrapped.includes('/only-share') && !wrapped.includes(pin))
  for (const cmd of ['start', 'devices', 'invite', 'approve', 'revoke', 'shutdown', 'option', 'passcode'])
    await assert.rejects(run(cmd), /解锁/)
  settings.session = { role: 'viewer' } as Settings['session']
  await assert.rejects(run('disconnect'), /没有/)
  assert.equal(messages.length, 0)
  settings.session = { role: 'host' } as Settings['session']
  await run('disconnect')
  await run('stop')
  assert.deepEqual(messages, [
    ['disconnect', undefined],
    ['host', false],
  ])
})

test('CLI local passcode actions require a valid replacement or explicit removal and never echo it', async () => {
  const { run, settings, messages } = fixture()
  await assert.rejects(run('passcode', { pass: 'bad' }), /请先断开/)
  delete settings.incoming
  for (const pass of ['', 1234567, '12345', 'a'.repeat(129)]) {
    await assert.rejects(run('passcode', { pass }), /长度/)
  }
  await assert.rejects(run('passcode', { remove: true }), /核对/)
  const secret = 'local-sample-009'
  assert(!JSON.stringify(await run('passcode', { pass: secret })).includes(secret))
  settings.preferences.deviceLock = true
  await assert.rejects(run('passcode', { pass: secret, remove: true }), /核对/)
  await run('passcode', { remove: true })
  assert.deepEqual(messages, [
    ['passcode', secret],
    ['passcode', ''],
  ])
})

test('CLI requires concrete interfaces and confirmation for changing endpoints and closing an instance', async () => {
  const { settings, run, messages, runtime } = fixture()
  settings.listening = false
  settings.preferences.enabled = false
  for (const bind of ['0.0.0.0', '::', 'not-local', '169.254.0.1'])
    await assert.rejects(run('start', { bind }), /网卡/)
  for (const port of [0, -1, 80, 65536, '47826', 1234.5])
    await assert.rejects(run('start', { port }), /端口/)
  settings.preferences.bind = '10.30.10.8'
  await assert.rejects(run('start'), /显式/)
  await assert.rejects(run('option', { key: 'share', value: true }), /不支持/)
  await assert.rejects(run('shutdown', { confirm: true }), /请先结束/)
  delete settings.incoming
  await assert.rejects(run('shutdown'), /明确确认/)
  runtime.managed = false
  await assert.rejects(run('shutdown', { confirm: true }), /明确确认/)
  assert.equal(messages.length, 0)
  await run('start', { bind: '127.0.0.1', port: 46741 })
  assert.equal(messages[0][1].port, 46741)
  assert.equal(messages[0][1].bind, '127.0.0.1')
  assert.deepEqual(messages[1], ['host', true])
  runtime.managed = true
  await run('shutdown', { confirm: true })
  assert.deepEqual(messages.slice(-2), [
    ['host', false],
    ['quit', null],
  ])
})

test('CLI revocation converts exactly one approved ID to its full pinned fingerprint', async () => {
  const { settings, run, messages } = fixture()
  await assert.rejects(run('revoke', { id: 'f'.repeat(20) }), /唯一/)
  await run('revoke', { id: peer })
  assert.deepEqual(messages, [['trust', { fingerprint: fp }]])
  settings.trusted.push({ ...settings.trusted[0], fingerprint: peer + '5'.repeat(44) })
  await assert.rejects(run('revoke', { id: peer }), /唯一/)
})

const skip = !process.getuid || process.getuid() === 0 || process.platform === 'win32'
test('User-only socket permissions and bounded single-request JSON lines', { skip }, async (t) => {
  const base = mkdtempSync('/tmp/lk-adm-')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const reqs: any[] = []
  const close = await serveAdmin(base, async (r) => {
    reqs.push(r)
    return 42
  })
  t.after(close)
  const dir = join(base, '.host'),
    file = join(dir, 'control.sock')
  assert.equal(lstatSync(dir).mode & 0o777, 0o700)
  assert.equal(lstatSync(file).mode & 0o777, 0o600)
  const send = (chunks: string[]) =>
    new Promise<string>((resolve, reject) => {
      const sock = connect(file, () => {
        for (const c of chunks) sock.write(c)
      })
      let data = ''
      sock.on('data', (b) => {
        data += b
      })
      sock.on('close', () => resolve(data))
      sock.on('error', (e: any) => (e.code === 'ECONNRESET' ? resolve('') : reject(e)))
    })
  assert.deepEqual(JSON.parse(await send(['{"api":', '1,"action":"status"}\n'])), { ok: true, result: 42 })
  for (const line of ['not valid JSON ' + pin, '[1]', '{}\n{}', 'null']) {
    const data = await send([line + '\n'])
    assert.equal(JSON.parse(data).ok, false)
    assert(!data.includes(pin))
  }
  assert.equal(await send(['a'.repeat(4100) + '\n']), '')
  assert.deepEqual(reqs, [{ api: 1, action: 'status' }])
  for (let i = 0; i < 28; i++)
    assert.equal(JSON.parse(await send(['{"api":1,"action":"status"}\n'])).result, 42)
  close()
  assert(!existsSync(file))
})
test('Unsafe or unrelated socket paths are left untouched', { skip }, async (t) => {
  const base = mkdtempSync('/tmp/lk-path-')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const dir = join(base, '.host'),
    file = join(dir, 'control.sock')
  mkdirSync(dir)
  chmodSync(dir, 0o755)
  await assert.rejects(
    serveAdmin(base, async () => true),
    /0700/,
  )
  chmodSync(dir, 0o700)
  writeFileSync(file, 'unrelated')
  await assert.rejects(
    serveAdmin(base, async () => true),
    /未覆盖/,
  )
  assert.equal(readFileSync(file, 'utf8'), 'unrelated')
  rmSync(file)
  symlinkSync(join(base, 'elsewhere'), file)
  await assert.rejects(
    serveAdmin(base, async () => true),
    /未覆盖/,
  )
  assert(lstatSync(file).isSymbolicLink())
})
