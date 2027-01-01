import { ScreenPainter } from './frame'
import { cleanQuality, errText, Packet, Quality, SessionInfo } from '../shared/model'
const api = window.linkora
const safe = (p: Promise<any>) => p.catch(() => {})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const screenNotice = '请确认被控机已登录桌面，并允许 Linkora 录制屏幕。'
type Channel = { key: () => void; close: () => void }
export type RenderStats = {
  w: number
  h: number
  frames: number
  fps: number
  codec: string
  bytes: number
  rate: number
  source?: string
  format?: string
  loss?: number
  jitter?: number
}
export type Surface = { canvas: HTMLCanvasElement; painter: ScreenPainter; stats: RenderStats }
type StreamRequest = { ids: string[]; q: Quality; audio: boolean; rtc: boolean }
type Talk = (p: Packet) => void
const constraints = (q: Quality) => ({
  frameRate: { ideal: q.fps, max: q.fps },
  width: { ideal: q.width, max: q.width },
})
async function acquire(sid: string, id: string, q: Quality, audio: boolean) {
  const pick = await api.call<{ source: string; audio: boolean }>('capture', { sid, id, audio })
  let stream: MediaStream | undefined
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: constraints(q),
      audio: pick.audio,
      systemAudio: pick.audio ? 'include' : 'exclude',
    } as any)
  } catch (err) {
    // Older Chromium capture backends expose the chosen source via a desktop media ID.
    const video = {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: pick.source,
        maxWidth: q.width,
        maxFrameRate: q.fps,
      },
    }
    if (pick.audio) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { mandatory: { chromeMediaSource: 'desktop' } },
          video,
        } as any)
      } catch {}
    }
    if (!stream) stream = await navigator.mediaDevices.getUserMedia({ video, audio: false } as any)
  }
  const track = stream.getVideoTracks()[0]
  if (!track) {
    stream.getTracks().forEach((t) => t.stop())
    throw Error(screenNotice)
  }
  track.contentHint = q.fps > 50 ? 'motion' : 'detail'
  return stream
}
function processFrames(
  track: MediaStreamTrack,
  frame: (source: VideoFrame) => void,
  failure: (e: unknown) => void,
) {
  let closed = false
  const Processor = (window as any).MediaStreamTrackProcessor
  if (Processor) {
    const reader = new Processor({ track, maxBufferSize: 1 }).readable.getReader()
    void (async () => {
      try {
        while (!closed) {
          const { done, value } = await reader.read()
          if (done) break
          try {
            if (!closed) frame(value)
          } finally {
            value.close()
          }
        }
      } catch (e) {
        if (!closed) failure(e)
      }
    })()
    return () => {
      closed = true
      safe(reader.cancel())
    }
  }
  const video = document.createElement('video')
  video.muted = true
  video.srcObject = new MediaStream([track])
  const run = (t: number) => {
    if (closed) return
    const src = new VideoFrame(video, { timestamp: Math.round(t * 1000) })
    try {
      frame(src)
    } finally {
      src.close()
    }
    video.requestVideoFrameCallback(run)
  }
  video
    .play()
    .then(() => video.requestVideoFrameCallback(run))
    .catch(failure)
  return () => {
    closed = true
    video.pause()
    video.srcObject = null
  }
}

function readColorFrames(
  sid: string,
  id: string,
  track: MediaStreamTrack,
  q: Quality,
  draw: (frame: VideoFrame) => void,
  fail: (e: unknown) => void,
) {
  let ended = false
  let normal: (() => void) | undefined
  async function step() {
    while (!ended && track.readyState === 'live') {
      const start = performance.now()
      const item = await api.call('color-frame', { sid, id, width: q.width }).catch(() => null)
      if (ended || track.readyState !== 'live') return
      if (item?.wait) {
        await sleep(18)
        continue
      }
      if (!item?.data) {
        safe(
          api.call('desk', {
            sid,
            p: { t: 'notice', text: '系统不提供独立 RGB 画面，将使用常规屏幕采集' },
          }),
        )
        normal = processFrames(track, draw, fail)
        return
      }
      const frame = new VideoFrame(item.data, {
        timestamp: Math.round(start * 1000),
        codedWidth: item.width,
        codedHeight: item.height,
        format: 'BGRA',
      })
      try {
        draw(frame)
      } finally {
        frame.close()
      }
      await sleep(Math.max(1, 1000 / Math.min(15, q.fps) - (performance.now() - start)))
    }
  }
  void step().catch((e) => {
    if (!ended) fail(e)
  })
  return () => {
    ended = true
    normal?.()
  }
}
async function chooseCodec(q: Quality, width: number, height: number) {
  const h264 =
    width * height <= 1280 * 720
      ? 'avc1.42001f'
      : width * height <= 1920 * 1080
        ? 'avc1.42E028'
        : 'avc1.420034'
  // Profile 1 with explicit 4:4:4 sampling. Never label a silently downsampled stream as 4:4:4.
  const list =
    q.codec === 'full'
      ? ['vp09.01.51.08.03', 'av01.1.13M.08']
      : q.codec === 'vp8'
        ? ['vp8']
        : q.codec === 'vp9'
          ? ['vp09.00.10.08', 'vp8']
          : [h264, 'vp8']
  for (const codec of list) {
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      latencyMode: 'realtime',
      bitrate: Math.round(q.mbps * 1000000),
      framerate: q.fps,
      ...(codec.startsWith('avc1') ? { avc: { format: 'annexb' as const } } : {}),
    }
    try {
      if (
        (await VideoEncoder.isConfigSupported(config)).supported &&
        (await VideoDecoder.isConfigSupported({ codec })).supported
      )
        return config
    } catch {}
  }
  throw Error(
    q.codec === 'full' ? '当前设备不支持 4:4:4 编码，请切换为自动' : '系统无法使用 H.264 或 VP8 编码',
  )
}
async function encoder(
  sid: string,
  id: string,
  track: MediaStreamTrack,
  q: Quality,
  fail: (e: unknown) => void,
  getRtt: () => number,
): Promise<Channel> {
  const settings = track.getSettings()
  const w = settings.width || q.width,
    h = settings.height || Math.floor((w * 9) / 16),
    scale = Math.min(1, q.width / w)
  const width = Math.max(2, Math.floor((w * scale) / 2) * 2),
    height = Math.max(2, Math.floor((h * scale) / 2) * 2)
  const config = await chooseCodec(q, width, height)
  let source = ''
  let wanted = true,
    ended = false,
    inflight = 0,
    lastKey = 0,
    last = 0,
    slowUntil = 0,
    lastAdapt = 0,
    mbps = q.mbps,
    framerate = q.fps
  const encode = new VideoEncoder({
    output(chunk) {
      if (ended) return
      if (inflight >= 4) {
        wanted = true
        return
      }
      const bytes = new Uint8Array(chunk.byteLength)
      chunk.copyTo(bytes)
      inflight++
      const budget = Math.ceil(3 + framerate * Math.min(0.65, Math.max(0.075, getRtt() / 1000 + 0.065)))
      api
        .media(
          sid,
          {
            t: 'video',
            id,
            codec: config.codec,
            source,
            at: chunk.timestamp,
            key: chunk.type === 'key',
            budget,
          },
          bytes,
        )
        .then((accepted) => {
          if (!accepted) {
            wanted = true
            slowUntil = performance.now() + Math.max(28, Math.min(120, getRtt() * 0.7))
            if (q.adaptive && performance.now() - lastAdapt > 700) {
              mbps = Math.max(Math.min(q.mbps, 0.5), mbps * 0.72)
              framerate = Math.max(Math.min(12, q.fps), Math.round(framerate * 0.8))
              lastAdapt = performance.now()
              if (encode.state === 'configured')
                encode.configure({ ...config, bitrate: Math.round(mbps * 1000000), framerate })
            }
          }
        })
        .catch(() => {
          wanted = true
        })
        .finally(() => inflight--)
    },
    error: (e) => {
      if (!ended) fail(e)
    },
  })
  encode.configure(config)
  const onFrame = (frame: VideoFrame) => {
    const now = performance.now()
    if (
      ended ||
      now < slowUntil ||
      now - last < (1000 / framerate) * 0.85 ||
      encode.encodeQueueSize >= 2 ||
      inflight >= 4 ||
      encode.state !== 'configured'
    )
      return
    if (q.adaptive && mbps < q.mbps && now - lastAdapt > 5000) {
      mbps = Math.min(q.mbps, mbps * 1.15)
      framerate = Math.min(q.fps, Math.ceil(framerate * 1.15))
      encode.configure({ ...config, bitrate: Math.round(mbps * 1000000), framerate })
      wanted = true
      lastAdapt = now
    }
    const key = wanted || now - lastKey > 2500
    last = now
    if (key) {
      wanted = false
      lastKey = now
    }
    source = frame.format || ''
    try {
      encode.encode(frame, { keyFrame: key })
    } catch (e) {
      fail(e)
    }
  }
  const stop =
    q.codec === 'full'
      ? readColorFrames(sid, id, track, q, onFrame, fail)
      : processFrames(track, onFrame, fail)
  return {
    key: () => {
      wanted = true
    },
    close: () => {
      ended = true
      stop()
      if (encode.state !== 'closed') encode.close()
    },
  }
}
async function soundEncoder(sid: string, id: string, track: MediaStreamTrack, fail: (e: unknown) => void) {
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  try {
    await ctx.audioWorklet.addModule('./sound.js')
    const source = ctx.createMediaStreamSource(new MediaStream([track]))
    const processor = new AudioWorkletNode(ctx, 'lk-stereo', { numberOfInputs: 1, numberOfOutputs: 0 })
    const AudioEncoderCtor = (window as any).AudioEncoder
    const encode = new AudioEncoderCtor({
      output: (chunk: any) => {
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        safe(api.media(sid, { t: 'audio', at: chunk.timestamp, id }, data))
      },
      error: fail,
    })
    encode.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 })
    let at = 0
    processor.port.onmessage = (e) => {
      if (encode.state !== 'configured' || encode.encodeQueueSize > 5) return
      const frame = new (window as any).AudioData({
        format: 'f32-planar',
        data: e.data,
        sampleRate: 48000,
        numberOfFrames: 960,
        numberOfChannels: 2,
        timestamp: at,
      })
      at += 20000
      try {
        encode.encode(frame)
      } finally {
        frame.close()
      }
    }
    source.connect(processor)
    await ctx.resume()
    return () => {
      source.disconnect()
      processor.port.close()
      if (encode.state !== 'closed') encode.close()
      safe(ctx.close())
    }
  } catch (e) {
    safe(ctx.close())
    throw e
  }
}
function linuxSound(sid: string, id: string, fail: () => void) {
  const encoder = new (window as any).AudioEncoder({
    output: (chunk: any) => {
      const bytes = new Uint8Array(chunk.byteLength)
      chunk.copyTo(bytes)
      safe(api.media(sid, { t: 'audio', at: chunk.timestamp, id }, bytes))
    },
    error: fail,
  })
  encoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 })
  let t = 0
  const remove = api.on('sound-source', (msg) => {
    if (
      msg.sid !== sid ||
      msg.id !== id ||
      msg.bytes.length !== 3840 ||
      encoder.state !== 'configured' ||
      encoder.encodeQueueSize > 5
    )
      return
    const data = new (window as any).AudioData({
      format: 's16',
      numberOfChannels: 2,
      sampleRate: 48000,
      numberOfFrames: 960,
      timestamp: t,
      data: msg.bytes,
    })
    t += 20000
    try {
      encoder.encode(data)
    } finally {
      data.close()
    }
  })
  safe(api.call('desk', { sid, p: { t: 'linux-audio', id } }))
  return () => {
    remove()
    if (encoder.state !== 'closed') encoder.close()
  }
}
class Player {
  context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  decoder: any
  time = 0
  constructor() {
    this.decoder = new (window as any).AudioDecoder({
      output: (a: any) => {
        try {
          const ctx = this.context
          if (ctx.state === 'closed') return
          const buf = ctx.createBuffer(a.numberOfChannels, a.numberOfFrames, a.sampleRate)
          for (let i = 0; i < a.numberOfChannels; i++)
            a.copyTo(buf.getChannelData(i), { planeIndex: i, format: 'f32-planar' })
          const source = ctx.createBufferSource()
          source.buffer = buf
          source.connect(ctx.destination)
          if (this.time < ctx.currentTime || this.time > ctx.currentTime + 0.25)
            this.time = ctx.currentTime + 0.035
          source.start(this.time)
          this.time += buf.duration
        } finally {
          a.close()
        }
      },
      error: () => {},
    })
    this.decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
    safe(this.context.resume())
  }
  play(at: number, data: Uint8Array) {
    if (this.decoder.state === 'configured' && this.decoder.decodeQueueSize < 8)
      this.decoder.decode(new (window as any).EncodedAudioChunk({ type: 'key', timestamp: at, data }))
  }
  close() {
    if (this.decoder.state !== 'closed') this.decoder.close()
    safe(this.context.close())
  }
}

export class MediaHub extends EventTarget {
  private info?: SessionInfo
  platform = ''
  softwareCanvas = false
  private cleanups: (() => void)[] = []
  private channels: Channel[] = []
  private generation = 0
  private readers = new Map<string, { decoder: VideoDecoder; codec: string; needKey: boolean }>()
  private player?: Player
  private pc?: RTCPeerConnection
  private measured = new Map<string, { at: number; bytes: number; received: number; lost: number }>()
  private rtcLabels = new Map<string, string>()
  private mediaTracks = new Map<string, string>()
  private async sampleRtp(pc: RTCPeerConnection) {
    const report = await pc.getStats()
    if (pc !== this.pc || !this.request?.rtc) return
    report.forEach((r: any) => {
      if (r.type !== 'inbound-rtp' || r.kind !== 'video') return
      const display =
        this.mediaTracks.get(r.trackIdentifier) ||
        (this.request?.ids.length === 1 ? this.request.ids[0] : undefined)
      if (!display) return
      const { stats } = this.get(display)
      const name = report.get(r.codecId)?.mimeType?.split('/')[1]
      if (name) this.rtcLabels.set(display, name === 'H264' ? 'H.264' : String(name).toUpperCase())
      const prev = this.measured.get(r.id)
      const next = {
        at: r.timestamp,
        bytes: r.bytesReceived || 0,
        received: r.packetsReceived || 0,
        lost: r.packetsLost || 0,
      }
      this.measured.set(r.id, next)
      if (prev && next.at > prev.at) {
        stats.rate = Math.max(0, ((next.bytes - prev.bytes) * 8) / ((next.at - prev.at) * 1000))
        const missed = Math.max(0, next.lost - prev.lost)
        stats.loss = (100 * missed) / Math.max(1, next.received - prev.received + missed)
      }
      if (typeof r.jitter === 'number') stats.jitter = r.jitter * 1000
    })
    this.status()
  }
  private fallback?: number
  private rtt = 0
  private queue = Promise.resolve()
  request?: StreamRequest
  error = ''
  transport = 'TLS'
  surfaces = new Map<string, Surface>()
  private status() {
    this.dispatchEvent(new Event('update'))
  }
  constructor() {
    super()
    api.on('desk', (p) => {
      this.handle(p)
    })
    api.on('stats', (p) => {
      this.rtt = Math.max(p.rtt, 0)
    })
    api.on('media', ({ header, bytes }) => this.receive(header, bytes))
    window.setInterval(() => {
      for (const { stats } of this.surfaces.values()) {
        stats.fps = stats.frames
        stats.frames = 0
        if (!this.request?.rtc) stats.rate = (stats.bytes * 8) / 1000000
        stats.bytes = 0
      }
      if (this.pc && this.info?.role === 'viewer') safe(this.sampleRtp(this.pc))
      if (this.info) this.status()
    }, 1000)
  }
  setSession(info?: SessionInfo) {
    if (this.info?.sid !== info?.sid) {
      this.reset()
      this.surfaces.clear()
      this.request = undefined
      this.error = ''
    }
    this.info = info
  }
  private send: Talk = (p) => {
    if (this.info) safe(api.call('desk', { sid: this.info.sid, p }))
  }
  private reset() {
    this.generation++
    window.clearTimeout(this.fallback)
    const pc = this.pc
    this.pc = undefined
    this.mediaTracks.clear()
    this.rtcLabels.clear()
    this.measured.clear()
    for (const surface of this.surfaces.values()) {
      // Release large native drawing buffers and never reuse a stale frame
      // when a session pauses, changes display, or is disconnected.
      surface.painter.clear()
      Object.assign(surface.stats, {
        w: 0,
        h: 0,
        codec: '',
        bytes: 0,
        rate: 0,
        frames: 0,
        fps: 0,
        loss: undefined,
        jitter: undefined,
        source: undefined,
        format: undefined,
      })
    }
    if (pc) {
      pc.onconnectionstatechange = null
      pc.ontrack = null
      for (const receiver of pc.getReceivers()) receiver.track.stop()
      pc.close()
    }
    for (const c of this.channels) c.close()
    this.channels = []
    for (const close of this.cleanups.splice(0)) close()
    for (const { decoder } of this.readers.values()) if (decoder.state !== 'closed') decoder.close()
    this.readers.clear()
    this.player?.close()
    this.player = undefined
  }
  private handle(p: Packet) {
    if (p.t === 'end') {
      this.setSession(undefined)
      return
    }
    if (p.t === 'paused') {
      this.reset()
      return
    }
    if (!this.info) return
    if (p.t === 'stream' && this.info.role === 'host' && p.sid === this.info.sid) {
      this.reset()
      this.error = ''
      const g = this.generation
      this.queue = this.queue
        .then(() => this.share(p as any, g))
        .catch((e) => {
          if (g === this.generation) this.fail(e)
        })
    }
    if (p.t === 'stream-error' && this.info.role === 'viewer') {
      if (this.request?.rtc) this.useTcp()
      else {
        this.error = p.text
        this.status()
      }
    }
    if (p.t === 'keyframe') this.channels.forEach((c) => c.key())
    if (p.t === 'rtc') void this.rtcSignal(p).catch((e) => this.rtcError(e))
  }
  private fail(e: unknown) {
    if (this.info?.role === 'host') this.reset()
    this.error = (errText(e) + '。' + screenNotice).slice(0, 300)
    this.send({ t: 'stream-error', text: this.error })
    this.status()
  }
  private async share(params: StreamRequest, g: number) {
    if (!this.info || this.info.role !== 'host' || g !== this.generation) return
    const sid = this.info.sid
    const q = cleanQuality(params.q)
    const live = () => this.generation === g
    const streams: MediaStream[] = []
    const fault = (err: unknown) => {
      if (live()) this.fail(err)
    }
    for (const [i, id] of params.ids.entries()) {
      if (!live()) return
      const audio = params.audio && i === 0
      const native = this.info.screens.find((s) => s.id === id)
      const sourceQ = { ...q, width: Math.min(q.width, native?.width || q.width) }
      if (q.codec === 'full' && !params.rtc) {
        sourceQ.width = Math.min(sourceQ.width, 3840)
        sourceQ.fps = Math.min(q.fps, 15)
      }
      const src = await acquire(sid, id, sourceQ, audio)
      const end = () => {
        src.getTracks().forEach((t) => t.stop())
        this.send({ t: 'released', id })
      }
      if (!live()) {
        end()
        return
      }
      streams.push(src)
      this.cleanups.push(end)
      const track = src.getVideoTracks()[0]
      track.onended = () => fault('屏幕共享已由系统结束')
      if (audio && this.platform === 'linux') {
        const faultAudio = () => {
          if (live()) this.send({ t: 'notice', text: 'Linux Opus 音频编码不可用' })
        }
        try {
          this.cleanups.push(linuxSound(sid, id, faultAudio))
        } catch {
          faultAudio()
        }
      } else if (audio && !src.getAudioTracks().length)
        this.send({ t: 'notice', text: '当前系统未提供回环声音，已继续传送画面' })
      if (!params.rtc) {
        const c = await encoder(sid, id, track, sourceQ, fault, () => this.rtt)
        if (!live()) {
          c.close()
          return
        }
        this.channels.push(c)
        if (audio && src.getAudioTracks()[0]) {
          const bad = () => {
            if (live()) this.send({ t: 'notice', text: '系统声音无法编码，已保留画面' })
          }
          try {
            const close = await soundEncoder(sid, id, src.getAudioTracks()[0], bad)
            if (live()) this.cleanups.push(close)
            else close()
          } catch {
            bad()
          }
        }
      }
    }
    if (live() && params.rtc) await this.offer(streams, params.ids, q)
  }
  watch(req: StreamRequest) {
    if (!this.info || this.info.role !== 'viewer' || this.info.onlyFiles) return
    this.reset()
    this.error = ''
    const rtc = this.info.mode === 'direct' && this.info.allowRtc === true && req.rtc
    this.request = { ...req, rtc }
    this.transport = rtc ? 'WebRTC' : this.info.mode === 'ssh' ? 'SSH · TLS' : 'TCP · TLS'
    this.send({ t: 'stream', ...this.request })
    if (rtc) this.fallback = window.setTimeout(() => this.useTcp(), 9000)
    this.status()
  }
  get(id: string) {
    if (!this.surfaces.has(id)) {
      const canvas = document.createElement('canvas')
      canvas.width = 1
      canvas.height = 1
      canvas.className = 'screen-canvas'
      this.surfaces.set(id, {
        canvas,
        painter: new ScreenPainter(canvas),
        stats: { w: 0, h: 0, fps: 0, frames: 0, codec: '', bytes: 0, rate: 0 },
      })
    }
    return this.surfaces.get(id)!
  }
  private draw(id: string, frame: VideoFrame, codec: string) {
    const { painter, stats } = this.get(id)
    const w = frame.displayWidth,
      h = frame.displayHeight
    const format = frame.format || undefined
    painter.draw(frame, this.softwareCanvas, () => {
      stats.w = w
      stats.h = h
      stats.format = format
      stats.codec = codec + (format?.startsWith('I444') ? ' 4:4:4' : '')
      stats.frames++
      if (this.error) {
        this.error = ''
        this.status()
      }
      this.dispatchEvent(new CustomEvent('draw', { detail: id }))
    })
  }
  private receive(p: Packet, bytes: Uint8Array) {
    if (!this.info || this.info.role !== 'viewer' || !this.request || !this.request.ids.includes(p.id))
      return
    if (p.t === 'audio') {
      if (!this.request.audio) return
      try {
        this.player ??= new Player()
        this.player.play(p.at, bytes)
      } catch {}
      return
    }
    if (this.request.rtc) return
    this.send({ t: 'frame-ack', seq: p.seq })
    const surface = this.get(p.id)
    surface.stats.bytes += bytes.byteLength
    surface.stats.source =
      typeof p.source === 'string' && /^[A-Z0-9]{3,8}$/.test(p.source) ? p.source : undefined
    let entry = this.readers.get(p.id)
    if (!entry || entry.codec !== p.codec || entry.decoder.state === 'closed') {
      if (entry && entry.decoder.state !== 'closed') entry.decoder.close()
      const g = this.generation
      const decoder = new VideoDecoder({
        output: (frame) => {
          try {
            if (this.generation === g)
              this.draw(
                p.id,
                frame,
                p.codec.startsWith('avc1')
                  ? 'H.264'
                  : p.codec === 'vp8'
                    ? 'VP8'
                    : p.codec.startsWith('av01')
                      ? 'AV1'
                      : 'VP9',
              )
          } finally {
            frame.close()
          }
        },
        error: () => {
          if (g === this.generation) this.send({ t: 'keyframe' })
        },
      })
      decoder.configure({ codec: p.codec, optimizeForLatency: true })
      entry = { decoder, codec: p.codec, needKey: true }
      this.readers.set(p.id, entry)
    }
    if (entry.decoder.decodeQueueSize > 6) {
      entry.needKey = true
      this.send({ t: 'keyframe' })
      return
    }
    if (entry.needKey && !p.key) return
    entry.needKey = false
    try {
      entry.decoder.decode(
        new EncodedVideoChunk({ type: p.key ? 'key' : 'delta', timestamp: p.at, data: bytes as any }),
      )
    } catch {
      entry.needKey = true
      this.send({ t: 'keyframe' })
    }
  }
  private createPeer() {
    // No STUN, TURN, discovery or cloud connections. ICE runs solely between paired peers.
    const pc = (this.pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' }))
    pc.onconnectionstatechange = () => {
      if (this.pc === pc && pc.connectionState === 'failed') this.rtcError('UDP 不可达')
    }
    return pc
  }
  private async gather(pc: RTCPeerConnection) {
    for (let i = 0; i < 50 && this.pc === pc && pc.iceGatheringState !== 'complete'; i++) await sleep(50)
    if (this.pc !== pc) return
    return pc.localDescription?.sdp
  }
  private async offer(streams: MediaStream[], ids: string[], q: Quality) {
    const pc = this.createPeer()
    for (const stream of streams) {
      for (const track of stream.getTracks()) pc.addTrack(track, stream)
    }
    await pc.setLocalDescription(await pc.createOffer())
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue
      const params = sender.getParameters()
      if (params.encodings.length) {
        params.encodings[0].maxBitrate = q.mbps * 1000000
        params.encodings[0].maxFramerate = q.fps
        await sender.setParameters(params).catch(() => {})
      }
    }
    const sdp = await this.gather(pc)
    if (sdp)
      this.send({
        t: 'rtc',
        kind: 'offer',
        sdp,
        tracks: streams.map((s, i) => ({ stream: s.id, id: ids[i] })),
      })
  }
  private async rtcSignal(p: Packet) {
    if (!this.info || this.info.mode !== 'direct') return
    if (
      p.kind === 'answer' &&
      this.info.role === 'host' &&
      this.pc?.signalingState === 'have-local-offer'
    ) {
      await this.pc.setRemoteDescription({ type: 'answer', sdp: p.sdp })
      return
    }
    if (this.info.role !== 'viewer' || !this.request?.rtc || p.kind !== 'offer' || !Array.isArray(p.tracks))
      return
    const pc = this.createPeer()
    pc.ontrack = (ev) => {
      if (this.pc !== pc) return
      const id = p.tracks.find((t: any) => t.stream === ev.streams[0]?.id)?.id || this.request?.ids[0]
      if (!id || !this.request?.ids.includes(id)) return
      if (ev.track.kind === 'audio' && this.request.audio) {
        const player = new Audio()
        player.srcObject = new MediaStream([ev.track])
        safe(player.play())
        this.cleanups.push(() => {
          player.pause()
          player.srcObject = null
        })
      } else if (ev.track.kind === 'video') {
        this.mediaTracks.set(ev.track.id, id)
        this.cleanups.push(
          processFrames(
            ev.track,
            (frame) => {
              if (this.pc === pc) {
                window.clearTimeout(this.fallback)
                this.draw(id, frame, this.rtcLabels.get(id) || 'WebRTC')
              }
            },
            () => this.useTcp(),
          ),
        )
      }
    }
    await pc.setRemoteDescription({ type: 'offer', sdp: p.sdp })
    await pc.setLocalDescription(await pc.createAnswer())
    const sdp = await this.gather(pc)
    if (sdp) this.send({ t: 'rtc', kind: 'answer', sdp })
  }
  private useTcp() {
    if (this.request?.rtc && this.info?.role === 'viewer') {
      const next = { ...this.request, rtc: false }
      this.watch(next)
      this.dispatchEvent(new Event('fallback'))
    }
  }
  private rtcError(e: unknown) {
    if (this.info?.role === 'viewer') this.useTcp()
    else this.fail(e)
  }
}
export const hub = new MediaHub()
