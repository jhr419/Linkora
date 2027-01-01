import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect } from 'node:net'
import { mkdtempSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateIdentity, openIdentity, PairingCode } from '../src/main/identity'
import { Frames, pack } from '../src/main/wire'
import { Host, dial, Peer, presence } from '../src/main/connection'
import { readAliases, sshArgs, classifySsh } from '../src/main/ssh'
import { inviteString, parseInvite, readOnly, Trusted } from '../src/shared/model'

test('TLS 1.3, one-time approval, reconnect without PIN, revoke and certificate mismatch', async (t) => {
  const [host, viewer, wrong] = await Promise.all([
    generateIdentity(),
    generateIdentity(),
    generateIdentity(),
  ])
  let allowRtc = false
  const trusted: Trusted[] = []
  const h = new Host({
    identity: host,
    os: 'linux',
    name: () => '家中主机',
    allowRtc: () => allowRtc,
    busy: () => false,
    screens: () => [],
    trust: () => trusted,
    grant: (d) => trusted.splice(0, 1, d),
  })
  await h.listen('127.0.0.1', 0)
  t.after(() => h.stop())
  const target = {
    id: host.id,
    mode: 'direct' as const,
    port: (h.address as any).port,
    address: '127.0.0.1',
    sshPort: 0,
  }
  const call = (config = {}) =>
    dial(
      { identity: viewer, name: 'Office', os: 'darwin' },
      { ...target, ...config },
      new AbortController().signal,
      () => {},
    )
  const pin = h.code.renew()
  await assert.rejects(call({ id: wrong.id, pin }), /证书/)
  await assert.rejects(call({ fingerprint: wrong.fingerprint, pin }), /证书/)
  assert.equal(h.code.active, true)
  await assert.rejects(call({ pin: 'junk' }), /8 位/)
  const incoming = once(h, 'incoming')
  const session = once(h, 'session')
  const a = call({ pin })
  const [d] = await incoming
  assert.equal(d.fingerprint, viewer.fingerprint)
  assert.equal(h.code.active, false)
  assert.throws(() => h.approve(wrong.fingerprint, readOnly(), true), /失效/)
  h.approve(d.fingerprint, { ...readOnly(), control: true }, true)
  const client = await a
  const [server] = (await session) as [Peer]
  assert.equal(client.info.peer, '家中主机')
  assert.equal(client.info.allowRtc, false)
  assert.equal(server.info.allowRtc, false)
  assert.equal(client.info.grants.control, true)
  assert.equal(client.wire.socket.getProtocol(), 'TLSv1.3')
  const got = once(client.wire, 'packet')
  const payload = Buffer.alloc(250000, 17)
  server.wire.send({ t: 'video' }, payload)
  assert.deepEqual((await got)[1], payload)
  await assert.rejects(call(), /另一个会话/)
  const end = once(server.wire, 'end')
  client.wire.close()
  await end
  const ss = once(h, 'session')
  allowRtc = true
  const second = await call({ fingerprint: host.fingerprint, viewOnly: true })
  assert.equal(second.info.allowRtc, true)
  assert.equal(second.info.grants.control, false)
  assert.equal(trusted[0].grants.control, true)
  const closed = once((await ss)[0].wire, 'end')
  second.wire.close()
  await closed
  const back = once(h, 'session')
  const path = connect(target.port, target.address)
  await once(path, 'connect')
  const viaSSH = await dial(
    { identity: viewer, name: 'Office', os: 'darwin' },
    { ...target, mode: 'ssh' },
    new AbortController().signal,
    () => {},
    path,
  )
  assert.equal(viaSSH.info.allowRtc, false)
  const through = once((await back)[0].wire, 'end')
  viaSSH.wire.close()
  await through
  trusted.splice(0)
  await assert.rejects(call({ pin }), /尚未授权/)
  await assert.rejects(call(), /尚未授权/)
})
test('Ephemeral permissions, refusal, file-only scopes', async (t) => {
  const [a, b] = await Promise.all([generateIdentity(), generateIdentity()])
  const h = new Host({
    identity: a,
    os: 'win32',
    name: () => 'Host',
    busy: () => false,
    screens: () => [],
    trust: () => [],
    grant: () => assert.fail(),
  })
  await h.listen('127.0.0.1', 0)
  t.after(() => h.stop())
  const call = (onlyFiles = false) =>
    dial(
      { identity: b, name: '测试', os: 'linux' },
      {
        id: a.id,
        mode: 'direct',
        port: (h.address as any).port,
        address: '127.0.0.1',
        sshPort: 0,
        pin: h.code.renew(),
        onlyFiles,
      },
      new AbortController().signal,
      () => {},
    )
  h.once('incoming', () => h.deny())
  await assert.rejects(call(), /拒绝/)
  h.once('incoming', (d) => h.approve(d.fingerprint, readOnly(), false))
  await assert.rejects(call(true), /文件传输/)
  h.once('incoming', (d) =>
    h.approve(d.fingerprint, { control: true, files: true, audio: true, clipboard: true }, false),
  )
  const c = await call(true)
  assert.deepEqual(c.info.grants, { ...readOnly(), files: true })
  assert.equal(c.info.paired, false)
  c.wire.close()
})
test('device key persistence and protected storage migration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'linkora-')),
    path = join(dir, 'identity.json')
  try {
    const { id } = await openIdentity(path)
    const vault = {
      async isAsyncEncryptionAvailable() {
        return true
      },
      async encryptStringAsync(text: string) {
        return Buffer.from(text)
      },
      async decryptStringAsync(v: Buffer) {
        return { result: v.toString(), shouldReEncrypt: false }
      },
    }
    assert.equal((await openIdentity(path, vault)).id.id, id.id)
    assert(!readFileSync(path, 'utf8').includes('PRIVATE KEY'))
    assert.equal((await openIdentity(path, vault)).id.fingerprint, id.fingerprint)
    await assert.rejects(openIdentity(path), /系统密钥库/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('unattended virtual profile never requests a new keyring prompt or replaces an existing protected identity', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'linkora-mode-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'device.json')
  const unavailable = {
    async isAsyncEncryptionAvailable(): Promise<boolean> {
      throw Error('unexpected interactive prompt')
    },
    async encryptStringAsync(): Promise<Buffer> {
      throw Error('unexpected interactive prompt')
    },
    async decryptStringAsync(): Promise<never> {
      throw Error('keyring is locked')
    },
  }
  const first = await openIdentity(path, unavailable, 'virtual')
  assert.equal(first.vault, 'private')
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal((await openIdentity(path, unavailable, 'virtual')).id.fingerprint, first.id.fingerprint)
  const original = JSON.stringify({ cert: first.id.cert, protected: 'AA==' })
  writeFileSync(path, original)
  await assert.rejects(openIdentity(path, unavailable, 'virtual'), /keyring is locked/)
  assert.equal(readFileSync(path, 'utf8'), original)
})
test('pairing expiry, lockout, formatting and one-use semantics', () => {
  let now = 1
  const code = new PairingCode(() => now)
  const pin = code.renew()
  for (let i = 0; i < 5; i++) assert.equal(code.consume('invalid'), false)
  assert(!code.active)
  assert(!code.consume(pin))
  const pin2 = code.renew()
  now += 600001
  assert(!code.consume(pin2))
  const pin3 = code.renew()
  assert(code.consume(pin3))
  assert(!code.consume(pin3))
  const id = 'A0123456789012345678'
  assert.deepEqual(parseInvite(inviteString(id, pin3, '100.64.1.2', 4812)), {
    id,
    pin: pin3,
    mode: 'direct',
    address: '100.64.1.2',
    port: 4812,
  })
  assert(!parseInvite('http://example.test'))
})
test('framing handles split headers, concatenation, and pre-auth bounds', () => {
  const buf = Buffer.concat([pack({ t: 'a' }, Buffer.from('中')), pack({ t: 'b' })])
  const out: string[] = []
  const r = new Frames((h, b) => out.push(h.t + b.toString()), true)
  for (const x of buf) r.feed(Buffer.from([x]))
  assert.deepEqual(out, ['a中', 'b'])
  assert.throws(() => new Frames(() => {}).feed(buf))
  assert.throws(() => r.feed(Buffer.alloc(8, 255)))
})
test('SSH uses argument arrays, loopback forwarding and literal aliases only', () => {
  const def = {
    id: 'a',
    kind: 'forward' as const,
    localPort: 4200,
    remotePort: 3000,
    address: 'test@home',
    sshPort: 0,
  }
  assert(sshArgs(def).includes('127.0.0.1:4200:127.0.0.1:3000'))
  for (const bad of ['-oProxyCommand=bad', 'a x', 'a\nb', 'a@-h', 'abcdef;xyz', 'foo@bar@baz', '$(echo)'])
    assert.throws(() => sshArgs({ ...def, address: bad }))
  assert.throws(() => sshArgs({ ...def, remoteHost: '127.0.0.1:80' }))
  const wake = { ...def, kind: 'wake' as const, mac: '02-12-34-56-78-9A', broadcast: '192.168.1.255' }
  assert.deepEqual(sshArgs(wake).slice(-6), [
    '/usr/bin/wakeonlan',
    '-i',
    '192.168.1.255',
    '-p',
    '9',
    '02:12:34:56:78:9a',
  ])
  assert.throws(() => sshArgs({ ...wake, mac: '02:12:34:56:78:90;bad' }))
  assert.throws(() => sshArgs({ ...wake, broadcast: '192.168.1.255;bad' }))
  const root = mkdtempSync(join(tmpdir(), 'linkora-'))
  try {
    const file = join(root, 'config')
    writeFileSync(file, 'Host home STUDIO # note\nHost * !bad wild? \nInclude foo\n  Host test-1\n')
    assert.deepEqual(readAliases(file), ['home', 'STUDIO', 'test-1'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Files-only pairing stays files-only across sessions. Pinned check is non-invasive.', async (t) => {
  const [id, viewer] = await Promise.all([generateIdentity(), generateIdentity()])
  const trust: Trusted[] = []
  const h = new Host({
    identity: id,
    os: 'linux',
    name: () => 'Studio',
    busy: () => false,
    screens: () => assert.fail(),
    trust: () => trust,
    grant: (d) => trust.splice(0, 1, d),
  })
  await h.listen('127.0.0.1', 0)
  t.after(() => h.stop())
  const target = {
    id: id.id,
    fingerprint: id.fingerprint,
    mode: 'direct' as const,
    address: '127.0.0.1',
    port: (h.address as any).port,
    sshPort: 0,
  }
  const probe = () => presence(viewer, target, AbortSignal.timeout(2500))
  const call = (cfg: any) =>
    dial(
      { identity: viewer, name: 'Office', os: 'darwin' },
      { ...target, ...cfg },
      AbortSignal.timeout(5000),
      () => {},
    )
  assert.equal(await probe(), 'unpaired')
  h.once('incoming', (d) =>
    h.approve(d.fingerprint, { audio: true, control: true, files: true, clipboard: true }, true),
  )
  const out = once(h, 'session')
  const client = await call({ pin: h.code.renew(), onlyFiles: true })
  assert(client.info.filesOnlyGrant && trust[0].filesOnlyGrant)
  assert.deepEqual(trust[0].grants, { ...readOnly(), files: true })
  assert.equal(await probe(), 'busy')
  const closed = once((await out)[0].wire, 'end')
  client.wire.close()
  await closed
  assert.equal(await probe(), 'ready')
  await assert.rejects(call({}), /仅获准文件传输/)
  await assert.rejects(call({ viewOnly: true }), /仅获准文件传输/)
  const again = await call({ onlyFiles: true })
  assert(again.info.filesOnlyGrant)
  assert.deepEqual(again.info.screens, [])
  again.wire.close()
})

test('SSH connection errors distinguish temporary network loss from non-retryable failures', () => {
  for (const s of [
    'ssh: connect to host local port 22: Connection refused',
    'Network is unreachable',
    'Connection reset by peer',
    'Could not resolve hostname',
  ])
    assert.equal(classifySsh(s), 'network')
  assert.equal(classifySsh('REMOTE HOST IDENTIFICATION HAS CHANGED!'), 'trust')
  assert.equal(classifySsh('Host key verification failed.'), 'trust')
  assert.equal(classifySsh('Permission denied (publickey).'), 'access')
  assert.equal(classifySsh('channel 2: open failed: administratively prohibited'), 'forward')
  assert.equal(classifySsh('Bad configuration option: xyz'), 'config')
  assert.equal(classifySsh('Continue connecting? (yes/no)'), 'other')
})
