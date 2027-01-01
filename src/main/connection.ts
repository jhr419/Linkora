import { createServer, connect, Server, TLSSocket } from 'node:tls'
import { isIP, Socket } from 'node:net'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { Identity, PairingCode, verifyPeer } from './identity'
import { Wire } from './wire'
import {
  ALPN,
  Capabilities,
  capabilities,
  cleanId,
  cleanName,
  cleanOS,
  Incoming,
  Mode,
  OS,
  Packet,
  ScreenInfo,
  SessionInfo,
  Target,
  Trusted,
} from '../shared/model'
export type Peer = { wire: Wire; info: SessionInfo }
export type HostContext = {
  identity: Identity
  name: () => string
  os: OS
  trust: () => Trusted[]
  grant: (trusted: Trusted) => void
  screens: () => ScreenInfo[]
  busy: () => boolean
  allowRtc?: () => boolean
}
type Candidate = { wire: Wire; detail: Incoming; timer: NodeJS.Timeout; mode: Mode }
function options(id: Identity) {
  // The certificates are pinned out-of-band by verifyPeer and the local trust list.
  // There is deliberately no public CA fallback and no trust-on-first-use.
  return {
    key: id.key,
    cert: id.cert,
    minVersion: 'TLSv1.3' as const,
    maxVersion: 'TLSv1.3' as const,
    ALPNProtocols: [ALPN],
    rejectUnauthorized: false,
  }
}
export class Host extends EventEmitter {
  readonly code = new PairingCode()
  private server?: Server
  private sockets = new Set<Socket>()
  private candidate?: Candidate
  private active?: Peer
  constructor(private config: HostContext) {
    super()
  }
  get listening() {
    return !!this.server?.listening
  }
  get incoming() {
    return this.candidate?.detail
  }
  get address() {
    return this.server?.address()
  }
  listen(host: string, port: number): Promise<void> {
    if (!isIP(host) || host === '0.0.0.0' || host === '::') throw Error('请选择一个明确的本机地址')
    if (this.server) throw Error('已经在监听')
    const server = (this.server = createServer(
      { ...options(this.config.identity), requestCert: true, handshakeTimeout: 8000 },
      (s) => this.accept(s),
    ))
    server.maxConnections = 12
    server.on('connection', (s: Socket) => {
      this.sockets.add(s)
      s.once('close', () => this.sockets.delete(s))
    })
    return new Promise((resolve, reject) => {
      server.on('error', (err) => {
        if (this.server !== server) return
        this.stop()
        reject(err)
        this.emit('fault', err)
      })
      server.listen({ host, port, exclusive: true }, () => resolve())
    })
  }
  stop() {
    this.code.clear()
    this.deny('本机已停止接收连接')
    this.active?.wire.close('被控端已关闭远程访问')
    this.server?.close()
    this.server = undefined
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    this.emit('change')
  }
  private accept(s: TLSSocket) {
    s.on('error', () => {})
    let remote
    try {
      remote = verifyPeer(s)
    } catch {
      s.destroy()
      return
    }
    if (remote.id === this.config.identity.id) {
      s.destroy()
      return
    }
    const { fingerprint, id } = remote
    const wire = new Wire(s)
    const timer = setTimeout(() => wire.close('握手超时'), 7000)
    wire.once('end', () => {
      clearTimeout(timer)
      if (this.candidate?.wire === wire) {
        clearTimeout(this.candidate.timer)
        this.candidate = undefined
        this.emit('change')
      }
      if (this.active?.wire === wire) this.active = undefined
    })
    wire.once('packet', (p: Packet) => {
      clearTimeout(timer)
      if (p.t === 'probe' && p.version === 1) {
        const known = this.config.trust().some((t) => t.fingerprint === fingerprint)
        const status = !known
          ? 'unpaired'
          : this.active || this.candidate || this.config.busy()
            ? 'busy'
            : 'ready'
        wire.send({ t: 'presence', status })
        wire.close('检查结束')
        return
      }
      if (p.t !== 'hello' || p.version !== 1) return wire.close('版本不兼容')
      if (this.active || this.candidate || this.config.busy()) return wire.close('对方正在使用另一个会话')
      const known = this.config.trust().find((t) => t.fingerprint === fingerprint)
      const detail: Incoming = {
        fingerprint,
        id,
        name: cleanName(p.name),
        os: cleanOS(p.os),
        origin: s.remoteAddress || '本地',
        expires: Date.now() + 90000,
        onlyFiles: p.onlyFiles === true,
        viewOnly: p.viewOnly === true,
      }
      const mode: Mode = p.mode === 'ssh' ? 'ssh' : 'direct'
      if (known) return this.activate(wire, detail, known.grants, true, mode)
      if (!this.code.consume(p.pin)) {
        this.emit('denied', id)
        this.emit('change')
        return wire.close('此设备尚未授权，或配对码无效。请在被控端重新生成配对码')
      }
      this.candidate = {
        wire,
        detail,
        mode,
        timer: setTimeout(() => this.deny('对方未在 90 秒内接受'), 90000),
      }
      wire.send({ t: 'waiting' })
      this.emit('change')
      this.emit('incoming', detail)
    })
  }
  deny(reason = '对方已拒绝连接') {
    if (!this.candidate) return
    const { wire, timer } = this.candidate
    this.candidate = undefined
    clearTimeout(timer)
    wire.close(reason)
    this.emit('change')
  }
  approve(fingerprint: string, grants: Capabilities, remember: boolean) {
    const c = this.candidate
    if (!c || c.detail.fingerprint !== fingerprint || c.detail.expires < Date.now() || c.wire.closed)
      throw Error('这次邀请已失效')
    this.candidate = undefined
    clearTimeout(c.timer)
    if (this.config.busy()) {
      c.wire.close('本机已有连接')
      return
    }
    this.activate(c.wire, c.detail, grants, remember, c.mode)
  }
  private activate(wire: Wire, d: Incoming, g: Capabilities, remember: boolean, mode: Mode) {
    const grants = capabilities(g)
    const prev = this.config.trust().find((t) => t.fingerprint === d.fingerprint)
    const filesOnlyGrant = prev ? prev.filesOnlyGrant === true : d.onlyFiles
    if (filesOnlyGrant && !d.onlyFiles) {
      wire.close('此设备仅获准文件传输。桌面访问需要在被控机撤销旧授权并重新配对')
      this.emit('change')
      return
    }
    if (!prev && d.viewOnly) grants.control = false
    if (filesOnlyGrant) Object.assign(grants, { control: false, audio: false, clipboard: false })
    if (d.onlyFiles && !grants.files) {
      wire.close('被控端未授权文件传输')
      this.emit('change')
      return
    }
    if (remember) {
      const { id, name, os, fingerprint } = d
      try {
        this.config.grant({
          id,
          name,
          os,
          fingerprint,
          since: prev?.since ?? Date.now(),
          lastSeen: Date.now(),
          filesOnlyGrant,
          grants: { ...grants },
        })
      } catch {
        wire.close('被控端无法保存设备授权')
        this.emit('change')
        return
      }
    }
    if (d.viewOnly) grants.control = false
    if (d.onlyFiles) Object.assign(grants, { control: false, audio: false, clipboard: false })
    const info: SessionInfo = {
      sid: randomUUID(),
      role: 'host',
      allowRtc: mode === 'direct' && !d.onlyFiles && this.config.allowRtc?.() === true,
      peer: d.name,
      id: d.id,
      fingerprint: d.fingerprint,
      os: d.os,
      paired: remember,
      mode,
      grants,
      filesOnlyGrant,
      onlyFiles: d.onlyFiles,
      screens: d.onlyFiles ? [] : this.config.screens(),
      sharingPaused: false,
    }
    this.active = { wire, info }
    wire.send({
      t: 'accepted',
      allowRtc: info.allowRtc,
      name: this.config.name(),
      os: this.config.os,
      paired: remember,
      grants,
      filesOnlyGrant,
      screens: info.screens,
      onlyFiles: d.onlyFiles,
    })
    this.emit('session', this.active)
    wire.authorize()
    this.emit('change')
  }
}

export function validPort(n: unknown) {
  return Number.isInteger(n) && (n as number) > 0 && (n as number) < 65536
}
export function validAddress(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    s.length < 254 &&
    (!!isIP(s) || /^[a-z0-9_](?:[a-z0-9._-]*[a-z0-9.])?$/i.test(s))
  )
}
export function checkTarget(target: Target) {
  if (!target || typeof target.id !== 'string' || !/^[A-F0-9]{20}$/.test(cleanId(target.id)))
    throw Error('请粘贴邀请，或填写被控设备的 20 位 ID')
  if (target.pin && !/^\d{8}$/.test(target.pin)) throw Error('配对码应为 8 位数字')
  if (!validPort(target.port)) throw Error('Linkora 端口无效')
  if (target.mode !== 'ssh' && target.mode !== 'direct') throw Error('请选择连接方式')
  if (target.mode === 'direct' && !validAddress(target.address))
    throw Error('请填写 VPN 地址、内网 IP 或主机名')
}
export async function dial(
  ctx: { identity: Identity; name: string; os: OS },
  target: Target,
  signal: AbortSignal,
  waiting: () => void,
  socket?: Socket,
): Promise<Peer> {
  checkTarget(target)
  if (cleanId(target.id) === ctx.identity.id) throw Error('不能连接本机，请使用另一台电脑的设备 ID')
  signal.throwIfAborted()
  if (target.mode === 'ssh' && !socket) throw Error('SSH 隧道未就绪')
  return new Promise((resolve, reject) => {
    const s = connect({
      ...options(ctx.identity),
      ...(socket ? { socket } : { host: target.address, port: target.port }),
    })
    let done = false,
      negotiated = false
    const timeout = setTimeout(() => fail('连接超时，请检查地址、端口和防火墙'), 12000)
    let approval: NodeJS.Timeout | undefined
    function clean() {
      clearTimeout(timeout)
      clearTimeout(approval)
      signal.removeEventListener('abort', abort)
    }
    function fail(message: string) {
      if (done) return
      done = true
      clean()
      s.destroy()
      reject(Error(message))
    }
    function abort() {
      fail('已取消连接')
    }
    signal.addEventListener('abort', abort)
    s.on('error', (e: NodeJS.ErrnoException) => {
      fail(
        e.code === 'ECONNREFUSED'
          ? '目标拒绝连接，请确认被控端已开启并选择了正确的监听地址'
          : '连接失败，检查 SSH、VPN 或目标端口。' + (e.code || ''),
      )
    })
    s.once('secureConnect', () => {
      negotiated = true
      let remote
      try {
        remote = verifyPeer(s, target)
      } catch (e) {
        fail((e as Error).message)
        return
      }
      clearTimeout(timeout)
      const wire = new Wire(s)
      approval = setTimeout(() => fail('等待被控机确认超时'), 95000)
      wire.once('end', fail)
      const receive = (p: Packet) => {
        if (p.t === 'waiting') {
          waiting()
          return
        }
        if (p.t !== 'accepted' || p.onlyFiles !== !!target.onlyFiles) {
          fail('被控端响应格式异常')
          return
        }
        wire.removeListener('packet', receive)
        wire.removeListener('end', fail)
        done = true
        clean()
        const info: SessionInfo = {
          sid: randomUUID(),
          role: 'viewer',
          allowRtc: target.mode === 'direct' && !p.onlyFiles && p.allowRtc === true,
          peer: cleanName(p.name),
          ...remote,
          os: cleanOS(p.os),
          paired: p.paired === true,
          mode: target.mode,
          grants: capabilities(p.grants),
          onlyFiles: p.onlyFiles,
          filesOnlyGrant: p.filesOnlyGrant === true,
          screens: cleanScreens(p.screens),
          sharingPaused: false,
        }
        wire.authorize()
        resolve({ wire, info })
      }
      wire.on('packet', receive)
      wire.send({
        t: 'hello',
        version: 1,
        name: cleanName(ctx.name),
        os: ctx.os,
        pin: target.pin || '',
        mode: target.mode,
        onlyFiles: !!target.onlyFiles,
        viewOnly: !!target.viewOnly,
      })
    })
    s.on('close', () => {
      if (!done && !negotiated) fail('握手失败，请确认连接的是正在运行的 Linkora')
    })
  })
}
export function cleanScreens(value: unknown): ScreenInfo[] {
  return Array.isArray(value)
    ? value
        .slice(0, 12)
        .filter(
          (s) =>
            s &&
            typeof s.id === 'string' &&
            s.id.length < 50 &&
            Number.isInteger(s.width) &&
            Number.isInteger(s.height) &&
            s.width > 0 &&
            s.width <= 32768 &&
            s.height > 0 &&
            s.height <= 32768,
        )
        .map((s) => ({
          id: s.id,
          name: cleanName(s.name, '显示器'),
          width: s.width,
          height: s.height,
          primary: s.primary === true,
          ...(s.viewOnly === true ? { viewOnly: true } : {}),
        }))
    : []
}

// This check only speaks Linkora to a previously paired, pinned endpoint. It never
// consumes a pairing code or creates a desktop, file, audio or input session.
export function presence(
  id: Identity,
  target: Target,
  signal: AbortSignal,
  channel?: Socket,
): Promise<'ready' | 'busy' | 'unpaired'> {
  if (!target.fingerprint || (target.mode === 'ssh' && !channel)) throw Error('请先配对设备')
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const s = connect({
      ...options(id),
      ...(channel ? { socket: channel } : { host: target.address, port: target.port }),
    })
    const end = () => {
      signal.removeEventListener('abort', abort)
      s.destroy()
    }
    const abort = () => {
      end()
      reject(Error('无法确认设备状态'))
    }
    signal.addEventListener('abort', abort)
    s.once('error', abort)
    s.once('close', abort)
    s.once('secureConnect', () => {
      try {
        verifyPeer(s, target)
        const w = new Wire(s)
        w.once('packet', (p: Packet) => {
          if (p.t === 'presence' && ['ready', 'busy', 'unpaired'].includes(p.status)) resolve(p.status)
          else reject(Error('状态响应无效'))
          end()
        })
        w.send({ t: 'probe', version: 1 })
      } catch (e) {
        end()
        reject(e)
      }
    })
  })
}
