import { EventEmitter } from 'node:events'
import { TLSSocket } from 'node:tls'
import { MAX_TEXT, MAX_MEDIA, Packet } from '../shared/model'

// Length-prefixed records, one UTF-8 JSON header and an optional binary payload.
// Allocate only after checking both lengths. No base64 or repeated concat on hot paths.
export class Frames {
  private prefix = Buffer.alloc(8)
  private offset = 0
  private body?: Buffer
  private jsonSize = 0
  constructor(
    private dispatch: (header: Packet, data: Buffer) => void,
    public authorized = false,
  ) {}
  feed(chunk: Buffer) {
    let pos = 0
    while (pos < chunk.length) {
      const buf = this.body || this.prefix
      const n = Math.min(chunk.length - pos, buf.length - this.offset)
      chunk.copy(buf, this.offset, pos, pos + n)
      this.offset += n
      pos += n
      if (this.offset < buf.length) continue
      this.offset = 0
      if (!this.body) {
        const j = buf.readUInt32BE(0),
          b = buf.readUInt32BE(4)
        if (j < 2 || j > (this.authorized ? MAX_TEXT : 2048) || b > (this.authorized ? MAX_MEDIA : 0))
          throw Error('数据长度不正确')
        this.jsonSize = j
        this.body = Buffer.allocUnsafe(j + b)
      } else {
        this.body = undefined
        const header = JSON.parse(buf.toString('utf8', 0, this.jsonSize))
        if (!header || typeof header.t !== 'string' || header.t.length > 40) throw Error('消息格式错误')
        this.dispatch(header, buf.subarray(this.jsonSize))
      }
    }
  }
}
export function pack(header: Packet, bytes: Uint8Array = Buffer.alloc(0)) {
  const json = Buffer.from(JSON.stringify(header))
  if (json.length > MAX_TEXT || bytes.byteLength > MAX_MEDIA) throw Error('数据包太大')
  const out = Buffer.allocUnsafe(json.length + bytes.byteLength + 8)
  out.writeUInt32BE(json.length, 0)
  out.writeUInt32BE(bytes.byteLength, 4)
  json.copy(out, 8)
  out.set(bytes, 8 + json.length)
  return out
}
export class Wire extends EventEmitter {
  private frames: Frames
  reason = '对端已断开连接'
  closed = false
  interrupted = true
  private tick?: NodeJS.Timeout
  private last = Date.now()
  rtt = -1
  constructor(readonly socket: TLSSocket) {
    super()
    this.frames = new Frames((h, b) => {
      if (this.closed) return
      this.last = Date.now()
      if (h.t === 'ping' && this.frames.authorized) {
        this.send({ t: 'pong', at: h.at })
        return
      }
      if (h.t === 'pong' && this.frames.authorized) {
        if (Number.isSafeInteger(h.at)) this.rtt = Math.max(0, Math.min(60000, Date.now() - h.at))
        return
      }
      if (h.t === 'bye') {
        this.interrupted = false
        this.reason = typeof h.reason === 'string' ? h.reason.slice(0, 140) : '对方已结束连接'
        this.destroy(this.reason)
        return
      }
      this.emit('packet', h, b)
    })
    socket.setNoDelay(true)
    socket.setKeepAlive(true, 10000)
    socket.on('data', (b: Buffer) => {
      try {
        this.frames.feed(b)
      } catch {
        this.close('收到无效消息')
      }
    })
    socket.on('error', () => {
      if (!this.closed) this.reason = '连接中断，请检查 SSH 或 VPN 网络'
    })
    socket.once('close', () => {
      this.closed = true
      clearInterval(this.tick)
      this.emit('end', this.reason)
      this.removeAllListeners()
    })
  }
  authorize() {
    this.frames.authorized = true
    this.last = Date.now()
    this.tick = setInterval(() => {
      if (Date.now() - this.last > 20000) this.destroy('网络超时，请检查目标设备是否在线')
      else this.send({ t: 'ping', at: Date.now() })
    }, 2000)
    this.send({ t: 'ping', at: this.last })
  }
  get pending() {
    return this.socket.writableLength
  }
  send(h: Packet, b?: Uint8Array) {
    if (this.closed || this.socket.destroyed) return false
    if (this.pending > 20 * 1024 * 1024) {
      this.destroy('网络拥塞，已断开以免排队过久')
      return false
    }
    try {
      this.socket.write(pack(h, b))
      return true
    } catch {
      return false
    }
  }
  close(reason = '连接已结束') {
    if (this.closed) return
    this.interrupted = false
    this.send({ t: 'bye', reason })
    this.closed = true
    this.reason = reason
    this.socket.end()
    setTimeout(() => this.socket.destroy(), 800).unref()
  }
  destroy(reason: string) {
    this.closed = true
    this.reason = reason
    this.socket.destroy()
  }
}
