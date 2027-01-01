import { BrowserWindow, clipboard, powerSaveBlocker } from 'electron'
import { Peer, cleanScreens } from './connection'
import { CaptureGate, makeInput, lockDesktop, monitorList, wayland } from './platform'
import type { InputEngine } from './input'
import { Exchange } from './files'
import { Profile } from './profile'
import { startOutputMonitor } from './sound'
import {
  Packet,
  InputEventData,
  type InputAvailability,
  cleanQuality,
  clamp,
  errText,
} from '../shared/model'

type Emit = (event: string, value: any) => void
export class Desk {
  private input?: InputEngine
  private inputFailed = false
  private monitor?: () => void
  private soundId?: string
  private stopAudio() {
    this.monitor?.()
    this.monitor = undefined
    this.soundId = undefined
  }
  private files?: Exchange
  private stats?: NodeJS.Timeout
  private awakeId?: number
  private keysDown = 0
  private windowMs = 0
  private lastSent = 0
  private lastRead = 0
  private requested = new Set<string>()
  private rtcActive = false
  private ended = false
  private clipAt = 0
  private acked = 0
  private sequence = 0
  private congested = false
  private lastAckAt = Date.now()

  constructor(
    readonly peer: Peer,
    private win: BrowserWindow,
    private gate: CaptureGate,
    private profile: Profile,
    private downloads: string,
    private emit: Emit,
    private changed: () => void,
    private onClose: (reason: string) => void,
  ) {
    const { wire, info } = peer
    const host = info.role === 'host'
    this.resetFiles(false)
    wire.on('packet', (p: Packet, b: Buffer) => {
      if (this.ended) return
      try {
        this.handle(p, b)
      } catch {
        wire.close('收到异常数据，会话已停止')
      }
    })
    wire.once('end', (reason) => this.cleanup(reason))
    if (host && !info.onlyFiles && profile.prefs.keepAwake)
      this.awakeId = powerSaveBlocker.start('prevent-display-sleep')
    this.stats = setInterval(() => {
      const sent = wire.socket.bytesWritten,
        read = wire.socket.bytesRead
      this.emit('stats', {
        rtt: wire.rtt,
        up: sent - this.lastSent,
        down: read - this.lastRead,
        pending: wire.pending,
        buffered: this.sequence - this.acked,
      })
      this.lastSent = sent
      this.lastRead = read
      if (this.sequence > this.acked && Date.now() - this.lastAckAt > 15000) {
        this.acked = this.sequence
        this.emit('desk', { t: 'keyframe' })
      }
    }, 1000)
  }
  private resetFiles(paused: boolean) {
    this.files?.close()
    this.files = undefined
    if (this.info.grants.files && !paused) {
      this.files = new Exchange(
        this.peer.wire,
        this.host,
        this.host ? this.profile.prefs.share : this.downloads,
        this.info.fingerprint,
        {
          update: (row) => this.emit('transfer', row),
          listing: (list) => this.emit('listing', list),
          notify: (msg) => this.notice(msg),
        },
      )
    }
  }
  get info() {
    return this.peer.info
  }
  get host() {
    return this.info.role === 'host'
  }
  notice(text: string) {
    this.emit('notice', text)
  }
  screensChanged() {
    if (!this.host || this.info.onlyFiles) return
    this.info.screens = monitorList()
    this.peer.wire.send({ t: 'screens', screens: this.info.screens })
    this.changed()
  }
  private active() {
    return !this.ended && !this.info.onlyFiles && !this.info.sharingPaused && !this.peer.wire.closed
  }
  private canControl() {
    return (
      this.active() &&
      this.info.grants.control &&
      this.info.inputState !== 'waiting' &&
      this.info.inputState !== 'denied' &&
      this.info.screens.some((d) => this.requested.has(d.id) && !d.viewOnly)
    )
  }
  private handle(p: Packet, bytes: Buffer) {
    const { wire, info } = this.peer
    if (p.t.startsWith('f') && p.t !== 'frame-ack') {
      if (info.grants.files && !info.sharingPaused) this.files?.handle(p, bytes)
      return
    }
    if (!this.host && p.t === 'paused') {
      this.rtcActive = false
      info.sharingPaused = p.value === true
      info.inputState = undefined
      this.resetFiles(info.sharingPaused)
      this.changed()
      this.emit('desk', { t: 'paused', value: info.sharingPaused })
      return
    }
    if (!this.active()) return
    if (p.t === 'clipboard' && info.grants.clipboard && bytes.length <= 128 * 1024) {
      if (Date.now() - this.clipAt < 200) return
      this.clipAt = Date.now()
      if (this.host) {
        void clipboard
          .writeText(bytes.toString('utf8'))
          .then(() => {
            if (!this.active()) return
            if (p.paste === true && this.canControl()) {
              const mod = process.platform === 'darwin' ? 'MetaLeft' : 'ControlLeft'
              for (const code of [mod, 'KeyV']) this.feedInput({ kind: 'key', code, down: true })
              for (const code of ['KeyV', mod]) this.feedInput({ kind: 'key', code, down: false })
            }
            wire.send({ t: 'notice', text: '文本已放入剪贴板' })
          })
          .catch(() => wire.send({ t: 'notice', text: '写入剪贴板失败' }))
      } else this.emit('clipboard', bytes.toString('utf8'))
      return
    }
    if (p.t === 'clip-request' && this.host && info.grants.clipboard) {
      if (Date.now() - this.clipAt < 500) return
      this.clipAt = Date.now()
      void this.pushClipboard().catch(() => this.notice('无法读取剪贴板'))
      return
    }
    if (this.host) {
      if (p.t === 'input' && this.canControl()) this.feedInput(p.event)
      if (
        p.t === 'frame-ack' &&
        Number.isSafeInteger(p.seq) &&
        p.seq <= this.sequence &&
        p.seq > this.acked
      ) {
        this.acked = p.seq
        this.lastAckAt = Date.now()
      }
      if (p.t === 'stream') {
        const ids = Array.isArray(p.ids)
          ? [
              ...new Set(p.ids.filter((id: any) => info.screens.some((s) => s.id === id)) as string[]),
            ].slice(0, 5)
          : []
        if (!ids.length) return
        this.input?.release()
        this.stopAudio()
        this.soundId = info.grants.audio && p.audio === true ? ids[0] : undefined
        this.requested = new Set(ids)
        if (wayland && info.grants.control && !info.inputState) this.inputStatus('prompt')
        this.rtcActive = info.mode === 'direct' && info.allowRtc === true && p.rtc === true
        this.sequence = this.acked = 0
        this.congested = false
        this.lastAckAt = Date.now()
        this.emit('desk', {
          t: 'stream',
          sid: info.sid,
          ids,
          q: cleanQuality(p.q),
          audio: info.grants.audio && !!p.audio,
          rtc: this.rtcActive,
        })
      }
      if (p.t === 'keyframe') this.emit('desk', { t: 'keyframe' })
    } else {
      if (p.t === 'video' || p.t === 'audio') {
        if (p.t === 'audio' && !info.grants.audio) return
        if (
          !this.requested.has(p.id) ||
          !bytes.length ||
          !Number.isSafeInteger(p.at) ||
          Math.abs(p.at) > 1e16
        )
          return
        if (
          p.t === 'video' &&
          (![
            'vp8',
            'avc1.42001f',
            'avc1.42E028',
            'avc1.420034',
            'vp09.00.10.08',
            'vp09.01.51.08.03',
            'av01.1.13M.08',
          ].includes(p.codec) ||
            !Number.isSafeInteger(p.seq))
        )
          return
        this.emit('media', { header: p, bytes })
        return
      }
      if (
        p.t === 'input-status' &&
        info.grants.control &&
        ['prompt', 'waiting', 'denied', 'ready'].includes(p.value)
      ) {
        info.inputState = p.value
        this.changed()
      }
      if (p.t === 'screens') {
        info.screens = cleanScreens(p.screens)
        this.changed()
      }
      if (p.t === 'notice' && typeof p.text === 'string') this.notice('被控端 · ' + p.text.slice(0, 200))
      if (p.t === 'stream-error')
        this.emit('desk', { t: 'stream-error', text: String(p.text || '无法读取桌面').slice(0, 300) })
      if (p.t === 'cursor' && this.requested.has(p.id))
        this.emit('cursor', { id: p.id, x: clamp(p.x, 0, 1, 0), y: clamp(p.y, 0, 1, 0) })
    }
    if (
      p.t === 'rtc' &&
      this.rtcActive &&
      info.mode === 'direct' &&
      this.requested.size &&
      (!p.sdp || (typeof p.sdp === 'string' && p.sdp.length < 120000))
    )
      this.emit('desk', p)
  }
  private inputStatus(value: InputAvailability) {
    if (!this.active() || !this.host || !this.info.grants.control || this.info.inputState === value) return
    this.info.inputState = value
    this.peer.wire.send({ t: 'input-status', value })
    this.changed()
  }
  private feedInput(event: InputEventData) {
    if (!event || this.inputFailed) return
    if (event.kind !== 'release' && ![...this.requested].some((id) => this.gate.isActive(id))) {
      this.input?.release()
      return
    }
    const now = Date.now()
    if (now - this.windowMs > 1000) {
      this.windowMs = now
      this.keysDown = 0
    }
    if (++this.keysDown > 1500) {
      this.input?.release()
      return
    }
    try {
      if (!this.input) {
        if (![...this.requested].some((id) => this.gate.isActive(id)) || event.kind === 'release') return
        this.input = makeInput(
          (id) => this.requested.has(id) && this.gate.isActive(id),
          (msg, state) => {
            if (!this.active()) return
            this.inputStatus(state)
            this.notice(msg)
            this.peer.wire.send({ t: 'notice', text: msg })
          },
        )
      }
      this.input.feed(event)
    } catch (e) {
      this.input?.close()
      this.input = undefined
      this.inputFailed = true
      this.inputStatus('denied')
      const text = '无法控制键鼠 · ' + errText(e).split('\n')[0].slice(0, 160)
      this.peer.wire.send({ t: 'notice', text })
      this.notice(text)
    }
  }
  async pushClipboard() {
    if (!this.active() || !this.info.grants.clipboard) throw Error('未授权剪贴板')
    const text = Buffer.from(await clipboard.readText())
    if (!this.active()) return
    if (!text.length) {
      this.peer.wire.send({ t: 'notice', text: '剪贴板内没有文本' })
      return
    }
    if (text.length > 128 * 1024) {
      this.notice('剪贴板文本超过 128 KB')
      return
    }
    this.peer.wire.send({ t: 'clipboard' }, text)
  }
  pushText(text: string, paste: boolean) {
    if (
      !this.active() ||
      this.host ||
      !this.info.grants.clipboard ||
      typeof text !== 'string' ||
      Buffer.byteLength(text) > 128 * 1024
    )
      throw Error('无法发送文本')
    this.peer.wire.send({ t: 'clipboard', paste: !!paste && this.canControl() }, Buffer.from(text))
  }
  sendInput(ev: InputEventData) {
    if (!this.host && this.canControl()) this.peer.wire.send({ t: 'input', event: ev })
  }
  sendMedia(header: Packet, bytes: Uint8Array) {
    const { wire } = this.peer
    if (
      !this.host ||
      !this.active() ||
      !this.requested.has(header.id) ||
      !this.gate.isActive(header.id) ||
      !(bytes instanceof Uint8Array)
    )
      return false
    if (header.t === 'audio')
      return (
        this.info.grants.audio &&
        this.soundId === header.id &&
        bytes.length < 32768 &&
        wire.pending < 768 * 1024 &&
        wire.send(header, bytes)
      )
    if (header.t !== 'video') return false
    const budget = clamp(header.budget, 3, 45, 8)
    if (wire.pending > 1024 * 1024 || this.sequence - this.acked > budget) {
      this.congested = true
      return false
    }
    if (this.congested) {
      this.congested = false
      this.emit('desk', { t: 'keyframe' })
    }
    if (this.acked === this.sequence) this.lastAckAt = Date.now()
    return wire.send({ ...header, seq: ++this.sequence }, bytes)
  }
  deskCommand(p: Packet) {
    const { wire, info } = this.peer
    if (!this.active()) return
    if (!this.host) {
      if (p.t === 'stream' && Array.isArray(p.ids)) {
        const ids = info.screens
          .map((s) => s.id)
          .filter((id) => p.ids.includes(id))
          .slice(0, 5)
        if (ids.length) {
          this.requested = new Set(ids)
          this.rtcActive = info.mode === 'direct' && info.allowRtc === true && p.rtc === true
          wire.send({
            t: 'stream',
            ids,
            q: cleanQuality(p.q),
            audio: info.grants.audio && !!p.audio,
            rtc: this.rtcActive,
          })
        }
      }
      if (p.t === 'frame-ack' || p.t === 'keyframe') wire.send(p)
      if (p.t === 'clip-request' && info.grants.clipboard) wire.send({ t: 'clip-request' })
    } else {
      if (p.t === 'stream-error' || p.t === 'notice') wire.send(p)
      if (
        p.t === 'linux-audio' &&
        process.platform === 'linux' &&
        info.grants.audio &&
        this.soundId === p.id &&
        this.gate.isActive(p.id) &&
        !this.monitor
      ) {
        this.monitor = startOutputMonitor(
          (bytes) => {
            if (this.active() && this.soundId === p.id)
              this.emit('sound-source', { sid: info.sid, id: p.id, bytes })
          },
          (text) => {
            this.notice(text)
            wire.send({ t: 'notice', text })
          },
        )
      }
      if (p.t === 'stream-error') {
        this.stopAudio()
        this.input?.release()
        this.gate.clear()
      }
      if (p.t === 'released' && typeof p.id === 'string') this.gate.release(p.id)
    }
    if (p.t === 'rtc' && this.rtcActive && info.mode === 'direct') wire.send(p)
  }
  fileAction() {
    if (!this.files || this.ended || this.info.sharingPaused) throw Error('当前会话不允许文件传输')
    return this.files
  }
  pause(value: boolean) {
    if (!this.host || this.info.onlyFiles || this.info.sharingPaused === value) return
    this.rtcActive = false
    this.info.sharingPaused = value
    this.info.inputState = undefined
    this.stopAudio()
    this.input?.close()
    this.input = undefined
    this.inputFailed = false
    this.gate.clear()
    this.resetFiles(value)
    this.emit('desk', { t: 'paused', value })
    this.peer.wire.send({ t: 'paused', value })
    this.changed()
  }
  end(reason = '已结束连接') {
    this.peer.wire.close(reason)
    this.cleanup(reason)
  }
  private cleanup(reason: string) {
    if (this.ended) return
    this.ended = true
    clearInterval(this.stats)
    this.stopAudio()
    this.gate.clear()
    this.input?.close()
    this.files?.close()
    if (this.awakeId !== undefined && powerSaveBlocker.isStarted(this.awakeId))
      powerSaveBlocker.stop(this.awakeId)
    if (!this.win.isDestroyed()) this.win.webContents.setIgnoreMenuShortcuts(false)
    this.emit('desk', { t: 'end' })
    this.onClose(reason)
    if (this.host && !this.info.onlyFiles && this.profile.prefs.lockOnEnd)
      lockDesktop((m) => this.notice(m))
  }
}
