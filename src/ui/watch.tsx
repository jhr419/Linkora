import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  Camera,
  ClipboardCopy,
  Expand,
  Eye,
  FileUp,
  FolderOpen,
  Gamepad2,
  Gauge,
  Grid2X2,
  Keyboard,
  Monitor,
  MousePointer2,
  PictureInPicture2,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  Unplug,
  ShieldCheck,
  LoaderCircle,
  ArrowUpFromLine,
  ArrowDownToLine,
  Info,
  ArrowLeft,
} from 'lucide-react'
import { defaultQuality, cleanQuality, Quality, InputEventData, ScreenInfo, clamp } from '../shared/model'
import { api, useApp, useEvent, notify, run, errorMessage, Switch } from './util'
import { TouchPad } from '../shared/trackpad'
import { ViewerKeys } from '../shared/viewer-keys'
import { hub } from './media'
import { KeyScheme, Shortcut, describe, runKeys } from '../shared/keymap'
import { interpretPad, standardSticks } from '../shared/gamepad'
import { GameSettings } from './gamepad'
import { Editor, loadKeys } from './keymap'
type Send = (v: InputEventData) => void
type Menu = 'video' | 'monitors' | 'clipboard' | 'keys' | 'game' | 'stats' | ''
const modes = [
  { name: '省流', width: 1280, fps: 20, mbps: 2 },
  { name: '办公', width: 1920, fps: 30, mbps: 8 },
  { name: '流畅', width: 1920, fps: 60, mbps: 18 },
  { name: '原画', width: 3840, fps: 60, mbps: 45 },
]
function local<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function framePoint(
  rect: { width: number; height: number; left: number; top: number },
  clientX: number,
  clientY: number,
) {
  return {
    x: clamp((clientX - rect.left) / rect.width, 0, 1, 0),
    y: clamp((clientY - rect.top) / rect.height, 0, 1, 0),
  }
}
function Viewport({
  display,
  send,
  enabled,
  swap,
  oneToOne,
  relative,
  pad,
  activate,
  onFirst,
}: {
  display: ScreenInfo
  send: Send
  enabled: boolean
  swap: boolean
  oneToOne: boolean
  relative: boolean
  pad: boolean
  activate: () => void
  onFirst: () => void
}) {
  const el = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState(false)
  const mac = useApp().s.platform === 'darwin'
  const keys = React.useMemo(
    () => new ViewerKeys(mac, swap, (code, down) => send({ kind: 'key', code, down })),
    [mac, swap, send],
  )
  const { canvas, stats } = hub.get(display.id)
  const cursor = useRef<HTMLDivElement>(null)
  const touch = React.useMemo(
    () =>
      new TouchPad(display.id, send, (point) => {
        if (cursor.current) {
          cursor.current.style.left = point.x * 100 + '%'
          cursor.current.style.top = point.y * 100 + '%'
        }
      }),
    [send, display.id],
  )
  useEffect(() => () => touch.cancel(), [pad, enabled, touch])
  const layout = useCallback(() => {
    const box = el.current,
      frame = ref.current
    if (!box || !frame || canvas.width < 2 || canvas.height < 2) return
    const scale = oneToOne
      ? 1 / devicePixelRatio
      : Math.min(box.clientWidth / canvas.width, box.clientHeight / canvas.height)
    frame.style.width = Math.round(canvas.width * scale) + 'px'
    frame.style.height = Math.round(canvas.height * scale) + 'px'
  }, [canvas, oneToOne])
  useEffect(() => {
    const root = ref.current!,
      box = el.current!
    root.appendChild(canvas)
    layout()
    let w = 0,
      h = 0
    const draw = (e: Event) => {
      if ((e as CustomEvent).detail !== display.id) return
      if (canvas.width !== w || canvas.height !== h) {
        w = canvas.width
        h = canvas.height
        layout()
        setLoaded(w > 1)
        onFirst()
      }
    }
    if (canvas.width > 1 && stats.w) {
      setLoaded(true)
      onFirst()
    }
    const resize = new ResizeObserver(layout)
    resize.observe(box)
    hub.addEventListener('draw', draw)
    return () => {
      resize.disconnect()
      canvas.remove()
      hub.removeEventListener('draw', draw)
    }
  }, [canvas, display.id, layout])
  useEffect(() => {
    const release = () => {
      keys.reset()
      touch.cancel()
      send({ kind: 'release' })
    }
    const root = ref.current!
    const wheel = (e: WheelEvent) => {
      if (!enabled) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? 600 : 1
      send({ kind: 'wheel', dx: e.deltaX * unit, dy: e.deltaY * unit })
    }
    root.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('blur', release)
    return () => {
      release()
      root.removeEventListener('wheel', wheel)
      window.removeEventListener('blur', release)
    }
  }, [send, enabled, keys])
  function key(e: React.KeyboardEvent, down: boolean) {
    if (!enabled || !e.code) return
    if (e.code === 'Space' && e.shiftKey && e.ctrlKey) {
      e.preventDefault()
      ref.current?.blur()
      return
    }
    e.preventDefault()
    e.stopPropagation()
    keys.feed(e, down)
  }
  function mouse(e: React.PointerEvent, type: 'move' | 'down' | 'up') {
    if (!enabled || !loaded) return
    e.preventDefault()
    const target = e.currentTarget as HTMLDivElement
    if (type === 'down') {
      activate()
      target.focus({ preventScroll: true })
      target.setPointerCapture(e.pointerId)
      if (relative && !pad && !document.pointerLockElement)
        target.requestPointerLock()?.catch(() => notify('当前窗口不允许捕获鼠标'))
    }
    if (pad) {
      const rect = target.getBoundingClientRect()
      if (type === 'down') touch.down(e.pointerId, e.clientX, e.clientY)
      else if (type === 'move') touch.move(e.pointerId, e.clientX, e.clientY, rect.width, rect.height)
      else touch.up(e.pointerId)
      return
    }
    const point = framePoint(target.getBoundingClientRect(), e.clientX, e.clientY)
    if (type === 'move') {
      if (document.pointerLockElement) send({ kind: 'relative', dx: e.movementX, dy: e.movementY })
      else send({ kind: 'move', screen: display.id, ...point })
    } else
      send({
        kind: 'button',
        button: e.button,
        down: type === 'down',
        atPointer: !!document.pointerLockElement,
        screen: display.id,
        ...point,
      })
  }
  return (
    <div ref={el} className={'viewport ' + (oneToOne ? 'original' : '')}>
      {!loaded && (
        <div className="loading-video">
          <LoaderCircle size={24} className="spin" />
          正在接收 {display.name}…
        </div>
      )}
      <div
        ref={ref}
        data-screen={display.id}
        className={'canvas-box ' + (enabled ? 'interactive' : '')}
        tabIndex={0}
        onKeyDown={(e) => key(e, true)}
        onKeyUp={(e) => key(e, false)}
        onFocus={() => {
          if (enabled) void run('keys', true)
        }}
        onBlur={() => {
          keys.reset()
          touch.cancel()
          send({ kind: 'release' })
          void run('keys', false)
        }}
        onPointerMove={(e) => mouse(e, 'move')}
        onPointerDown={(e) => mouse(e, 'down')}
        onPointerUp={(e) => mouse(e, 'up')}
        onPointerCancel={() => {
          keys.reset()
          touch.cancel()
          send({ kind: 'release' })
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {pad && enabled && (
          <div
            className="pad-cursor"
            ref={cursor}
            style={{ left: touch.position.x * 100 + '%', top: touch.position.y * 100 + '%' }}
          >
            <MousePointer2 fill="white" color="#14213b" size={23} />
          </div>
        )}
      </div>
      {pad && enabled && loaded && (
        <div className="pad-buttons">
          <button
            onClick={() => {
              activate()
              touch.tap(0)
            }}
          >
            左键
          </button>
          <button
            onClick={() => {
              activate()
              touch.tap(2)
            }}
          >
            右键
          </button>
        </div>
      )}
    </div>
  )
}
export function WatchPage({ active }: { active: boolean }) {
  const { s, setPage } = useApp(),
    session = s.session!
  const [mode, setMode] = useState<Menu>(''),
    [timing, setTiming] = useState<any>({})
  const [ids, setIds] = useState(() => [session.screens[0]?.id || ''])
  const [focused, setFocused] = useState(ids[0])
  const [view, setView] = useState(!session.grants.control)
  const [q, setQ] = useState(() => cleanQuality(local('quality', defaultQuality)))
  const [draft, setDraft] = useState(q)
  const [rtc, setRtc] = useState(
    session.mode === 'direct' && session.allowRtc === true && local('realtime', true),
  )
  const [audio, setAudio] = useState(false),
    [exact, setExact] = useState(false),
    [mini, setMini] = useState(false)
  const [swap, setSwap] = useState(() =>
    local('swap-' + session.os, (session.os === 'darwin') !== (s.platform === 'darwin')),
  )
  const [relative, setRelative] = useState(false)
  const [pad, setPad] = useState(false)
  const [scheme, setScheme] = useState(loadKeys)
  const mapping = scheme.buttons
  const sticks = scheme.sticks || standardSticks
  const [editing, edit] = useState(false)
  const [playing, setPlaying] = useState<Shortcut>()
  function storeKeys(next: KeyScheme) {
    setScheme(next)
    localStorage.setItem('linkora-scheme', JSON.stringify(next))
  }
  function manageKeys() {
    setPlaying(undefined)
    setGame(false)
    setMode('')
    edit(true)
  }
  const [game, setGame] = useState(false),
    [padName, setPadName] = useState('')
  const [loaded, setLoaded] = useState(false),
    [drag, setDrag] = useState(false)
  const [overlay, setOverlay] = useState(false)
  const [, setRev] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [slow, setSlow] = useState(false)
  const [text, setText] = useState('')
  const menuRoot = useRef<HTMLDivElement>(null)
  const passive = session.screens.find((d) => d.id === focused)?.viewOnly === true
  const pending = session.inputState === 'waiting'
  const blocked = session.inputState === 'denied'
  const granted = session.grants.control && !session.sharingPaused && !passive && !blocked && !pending
  const enabled = granted && !view && active && !editing
  const stats = hub.get(focused).stats
  const send = useCallback<Send>((event) => api.input(session.sid, event), [session.sid])
  useEvent('stats', setTiming)
  useEvent('wall-request', ({ sid, token }) => {
    if (sid !== session.sid || !loaded || session.sharingPaused || session.onlyFiles) return
    const source = hub.get(focused).canvas
    if (source.width < 2 || source.height < 2) return
    const preview = document.createElement('canvas')
    const scale = Math.min(480 / source.width, 300 / source.height, 1)
    preview.width = Math.max(1, Math.floor(source.width * scale))
    preview.height = Math.max(1, Math.floor(source.height * scale))
    const context = preview.getContext('2d', { alpha: false })
    if (!context) return
    context.drawImage(source, 0, 0, preview.width, preview.height)
    const frame = preview.toDataURL('image/jpeg', 0.73)
    void api.call('wall-post', { token, frame }).catch(() => {})
  })
  useEffect(() => {
    if (!playing) return
    const stop = () => setPlaying(undefined)
    if (!enabled || !loaded) {
      stop()
      return
    }
    const clean = runKeys(playing, (code, down) => send({ kind: 'key', code, down }), stop)
    window.addEventListener('blur', stop)
    return () => {
      clean()
      window.removeEventListener('blur', stop)
    }
  }, [playing, enabled, loaded, send])
  useEffect(() => {
    if (!active || session.sharingPaused) {
      setPlaying(undefined)
      edit(false)
    }
  }, [active, session.sharingPaused])
  useEffect(() => {
    const fn = () => setRev((x) => x + 1)
    const fallback = () => {
      setRtc(false)
      notify('实时直连不可用，已切换到 TCP')
    }
    hub.addEventListener('update', fn)
    hub.addEventListener('fallback', fallback)
    return () => {
      hub.removeEventListener('update', fn)
      hub.removeEventListener('fallback', fallback)
    }
  }, [])
  useEffect(() => {
    if (!session.screens.some((s) => s.id === focused)) {
      const id = session.screens[0]?.id
      if (id) {
        setIds([id])
        setFocused(id)
      }
    }
  }, [session.screens, focused])
  useEffect(() => {
    if (!ids[0] || session.sharingPaused) return
    setSlow(false)
    setLoaded(false)
    hub.watch({ ids, q, audio, rtc })
    const arrived = () => setLoaded(true)
    hub.addEventListener('draw', arrived, { once: true })
    const timeout = setTimeout(() => setSlow(true), 14500)
    return () => {
      clearTimeout(timeout)
      hub.removeEventListener('draw', arrived)
    }
  }, [q, rtc, audio, ids, refresh, session.sharingPaused])
  useEffect(() => {
    if (!active || !enabled) {
      send({ kind: 'release' })
      void run('keys', false)
      document.exitPointerLock?.()
    }
    if (!active) setMode('')
  }, [enabled, active])
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (!menuRoot.current?.contains(e.target as Node)) setMode('')
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [])
  useEffect(() => {
    if (!game || !enabled || playing || mode === 'game') return
    let id = 0
    const held = new Set<string>()
    const press = (k: string, down: boolean) => {
      if (k.startsWith('Mouse'))
        send({
          kind: 'button',
          screen: focused,
          x: 0.5,
          y: 0.5,
          button: Number(k.slice(-1)),
          atPointer: true,
          down,
        })
      else send({ kind: 'key', code: k, down })
    }
    let last = performance.now(),
      pendingX = 0,
      pendingY = 0
    function poll() {
      const now = performance.now()
      const dt = now - last
      last = now
      const pad = Array.from(navigator.getGamepads()).find((p) => p?.connected)
      let wanted = new Set<string>()
      if (pad && document.hasFocus()) {
        setPadName(pad.id)
        const state = interpretPad(pad, mapping, sticks, dt)
        wanted = state.held
        pendingX += state.dx
        pendingY += state.dy
        const dx = Math.trunc(pendingX),
          dy = Math.trunc(pendingY)
        pendingX -= dx
        pendingY -= dy
        if (dx || dy) send({ kind: 'relative', dx, dy })
      } else {
        pendingX = pendingY = 0
        setPadName('')
      }
      for (const k of held)
        if (!wanted.has(k)) {
          press(k, false)
          held.delete(k)
        }
      for (const k of wanted)
        if (!held.has(k)) {
          held.add(k)
          press(k, true)
        }
      id = requestAnimationFrame(poll)
    }
    poll()
    return () => {
      cancelAnimationFrame(id)
      send({ kind: 'release' })
    }
  }, [game, enabled, focused, mapping, sticks, playing, mode === 'game'])
  function combo(...keys: string[]) {
    if (!enabled) return
    for (const code of keys) send({ kind: 'key', code, down: true })
    for (const code of [...keys].reverse()) send({ kind: 'key', code, down: false })
    setMode('')
  }
  function select(value: Menu) {
    setMode(mode === value ? '' : value)
  }
  function apply(next: Quality) {
    const valid = cleanQuality(next)
    if (valid.codec === 'full') {
      setRtc(false)
      localStorage.setItem('realtime', 'false')
    }
    setQ(valid)
    setDraft(valid)
    localStorage.setItem('quality', JSON.stringify(valid))
    setMode('')
  }
  function pick(next: string[]) {
    setIds(next)
    setFocused(next[0])
    setMode('')
    setExact(false)
  }
  function tool(title: string, icon: React.ReactNode, action: () => void, on = false, disabled = false) {
    return (
      <button
        title={title}
        aria-label={title}
        onClick={action}
        className={'desk-tool ' + (on ? 'sel' : '')}
        disabled={disabled}
      >
        {icon}
      </button>
    )
  }
  function small() {
    void run('mini', !mini)
    setMini(!mini)
    setMode('')
  }
  async function capture() {
    const surface = hub.get(focused)
    surface.canvas.toBlob(async (blob) => {
      if (blob) await run('snapshot', new Uint8Array(await blob.arrayBuffer()), '截图已保存到接收目录')
    }, 'image/png')
  }
  const statPairs = [
    ['传输', hub.transport],
    ['编码', stats.codec || '—'],
    ['接收画面', stats.w ? stats.w + ' × ' + stats.h : '—'],
    ['实时帧率', stats.fps + ' fps'],
    ['往返延迟', timing.rtt >= 0 ? timing.rtt + ' ms' : '—'],
    ['本屏视频', stats.rate.toFixed(2) + ' Mbps'],
  ]
  if (stats.format) statPairs.push(['采集 / 解码', (stats.source || '—') + ' / ' + stats.format])
  if (hub.request?.rtc) {
    if (stats.jitter !== undefined) statPairs.push(['视频抖动', stats.jitter.toFixed(1) + ' ms'])
    if (stats.loss !== undefined) statPairs.push(['视频丢包', stats.loss.toFixed(1) + ' %'])
  } else statPairs.push(['连接总下行', (((timing.down || 0) * 8) / 1000000).toFixed(2) + ' Mbps'])
  const waiting = !loaded && slow
  const mod = session.os === 'darwin' ? 'MetaLeft' : 'ControlLeft'
  return (
    <div
      className={'watch ' + (mini ? 'mini ' : '') + (s.platform === 'darwin' ? 'mac' : '')}
      hidden={!active}
      onDragOver={(e) => {
        if (session.grants.files) {
          e.preventDefault()
          setDrag(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        if (session.grants.files)
          api
            .drop(Array.from(e.dataTransfer.files), '')
            .then(() => notify('已加入传输队列'))
            .catch((e) => notify(errorMessage(e)))
      }}
    >
      <div ref={menuRoot} className="desk-toolbar">
        {!mini && tool('返回连接中心', <ArrowLeft size={17} />, () => setPage('home'))}
        <span title={session.peer} className="peer-label truncate">
          {session.peer}
        </span>
        {!mini && (
          <>
            {tool('选择显示器', <Monitor size={17} />, () => select('monitors'), mode === 'monitors')}
            {tool('画质与网络', <SlidersHorizontal size={17} />, () => select('video'), mode === 'video')}
            {tool(
              '仅观看',
              view ? <Eye size={18} /> : <MousePointer2 size={17} />,
              () => setView(!view),
              view,
              !granted,
            )}
            {tool('键盘与快捷键', <Keyboard size={18} />, () => select('keys'), mode === 'keys', !enabled)}
            {tool('手柄映射', <Gamepad2 size={19} />, () => select('game'), game, !enabled)}
            {tool(
              audio ? '静音' : '播放系统声音',
              audio ? <Volume2 size={17} /> : <VolumeX size={17} />,
              () => setAudio(!audio),
              audio,
              !session.grants.audio,
            )}
            {tool(
              '剪贴板',
              <ClipboardCopy size={17} />,
              () => select('clipboard'),
              mode === 'clipboard',
              !session.grants.clipboard,
            )}
            {tool(
              '文件传输',
              <FolderOpen size={17} />,
              () => setPage('files'),
              false,
              !session.grants.files,
            )}
            {tool('保存截图', <Camera size={17} />, capture, false, !stats.w)}
            {tool(
              '实时数据',
              <>
                <Gauge size={16} />
                <span>{timing.rtt >= 0 ? timing.rtt + ' ms' : '—'}</span>
              </>,
              () => select('stats'),
              mode === 'stats',
            )}
            {tool('全屏', <Expand size={17} />, () => run('fullscreen'))}
          </>
        )}
        {tool(mini ? '还原窗口' : '置顶小窗', <PictureInPicture2 size={17} />, small, mini)}
        <button
          className="desk-end"
          title="断开连接"
          aria-label="断开连接"
          onClick={() => run('disconnect')}
        >
          <Unplug size={16} />
          {!mini && '断开'}
        </button>
        {!!mode && !mini && (
          <div className={'desk-menu ' + (mode === 'stats' || mode === 'clipboard' ? 'align-right' : '')}>
            {mode === 'monitors' && (
              <>
                <h3>显示器</h3>
                {session.screens.map((d) => (
                  <button className="menu-line" key={d.id} onClick={() => pick([d.id])}>
                    <Monitor size={16} />
                    {d.name}
                    <small>
                      {d.width}×{d.height}
                    </small>
                    {ids.includes(d.id) && <CheckMark />}
                  </button>
                ))}
                {session.screens.length > 1 && (
                  <button
                    className="menu-line"
                    onClick={() => pick(session.screens.slice(0, 5).map((d) => d.id))}
                  >
                    <Grid2X2 size={16} />
                    平铺前五个屏幕
                  </button>
                )}
                <div className="between">
                  <span>原始像素显示</span>
                  <Switch on={exact} label="原始像素" change={setExact} />
                </div>
              </>
            )}
            {mode === 'video' && (
              <>
                <h3>画面质量</h3>
                <div className="presets">
                  {modes.map((m) => (
                    <button
                      key={m.name}
                      className={q.width === m.width && q.fps === m.fps ? 'active' : ''}
                      onClick={() => apply({ ...q, ...m })}
                    >
                      {m.name}
                      <small>
                        {m.width} · {m.fps} 帧
                      </small>
                    </button>
                  ))}
                </div>
                <div className="two-fields">
                  <label className="field">
                    <span>最大宽度</span>
                    <select
                      aria-label="最大宽度"
                      value={draft.width}
                      onChange={(e) => setDraft({ ...draft, width: Number(e.target.value) })}
                    >
                      {[960, 1280, 1600, 1920, 2560, 3840, 5120, 7680].map((w) => (
                        <option key={w}>{w}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>目标帧率</span>
                    <select
                      aria-label="目标帧率"
                      value={draft.fps}
                      onChange={(e) => setDraft({ ...draft, fps: Number(e.target.value) })}
                    >
                      {[10, 15, 20, 24, 30, 45, 60, 90, 120, 144].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="two-fields">
                  <label className="field">
                    <span>码率 Mbps</span>
                    <input
                      aria-label="码率"
                      type="number"
                      value={draft.mbps}
                      min="0.4"
                      max="200"
                      step=".5"
                      onChange={(e) => setDraft({ ...draft, mbps: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field">
                    <span>TCP 编码</span>
                    <select
                      aria-label="编码"
                      value={draft.codec}
                      onChange={(e) => setDraft({ ...draft, codec: e.target.value as any })}
                    >
                      <option value="auto">自动</option>
                      <option value="vp8">VP8</option>
                      <option value="h264">H.264 优先</option>
                      <option value="vp9">VP9 优先</option>
                      <option value="full">4:4:4 文字</option>
                    </select>
                  </label>
                </div>
                <div className="between">
                  <span>自适应 TCP 码率</span>
                  <Switch
                    label="自适应码率"
                    on={draft.adaptive}
                    change={(x) => setDraft({ ...draft, adaptive: x })}
                  />
                </div>
                {session.mode === 'direct' && (
                  <div className="between">
                    <span>{session.allowRtc ? '尝试 WebRTC 直连' : '被控端仅允许 TCP'}</span>
                    <Switch
                      label="实时直连"
                      disabled={!session.allowRtc}
                      on={rtc}
                      change={(v) => {
                        setRtc(v)
                        localStorage.setItem('realtime', JSON.stringify(v))
                      }}
                    />
                  </div>
                )}
                {draft.codec === 'full' && (
                  <p className="tiny">
                    {rtc ? '应用后改用 TCP。' : ''}适合文字，RGB 采集最多 15
                    帧。若系统已降低源图色度，无法还原丢失的细节。
                  </p>
                )}
                <p className="tiny">以上为编码目标。实际效果取决于屏幕、编解码器和网络。</p>
                <button className="btn primary full small" onClick={() => apply(draft)}>
                  应用画质
                </button>
              </>
            )}
            {mode === 'keys' && (
              <>
                <h3>键盘与鼠标</h3>
                <div className="between">
                  <span>互换 Ctrl 与 ⌘ / Win</span>
                  <Switch
                    label="交换修饰键"
                    on={swap}
                    change={(v) => {
                      setSwap(v)
                      localStorage.setItem('swap-' + session.os, JSON.stringify(v))
                    }}
                  />
                </div>
                <div className="between">
                  <span>捕获相对鼠标移动</span>
                  <Switch
                    label="捕获鼠标"
                    on={relative}
                    change={(v) => {
                      setRelative(v)
                      if (v) setPad(false)
                      else document.exitPointerLock()
                    }}
                  />
                </div>
                <div className="between">
                  <span>虚拟触控板</span>
                  <Switch
                    label="虚拟触控板"
                    on={pad}
                    change={(v) => {
                      setPad(v)
                      if (v) {
                        setRelative(false)
                        document.exitPointerLock()
                      }
                    }}
                  />
                </div>
                {pad && <p className="tiny">按住移动指针，轻点单击，长按拖动。双指滚动或轻点右击。</p>}
                <div className="shortcut-row">
                  <button className="menu-line link" onClick={manageKeys}>
                    <Settings2 size={15} />
                    自定义按键与方案
                  </button>
                  {scheme.shortcuts.map((k) => (
                    <button
                      key={k.name}
                      className="menu-line"
                      disabled={!!playing || !loaded}
                      onClick={() => {
                        setMode('')
                        setPlaying(k)
                      }}
                    >
                      <b>{k.name}</b>
                      <small>{describe(k.steps)}</small>
                    </button>
                  ))}
                </div>
                <button className="menu-line" onClick={() => combo('ControlLeft', 'Tab')}>
                  切换标签页<kbd>Ctrl Tab</kbd>
                </button>
                <button
                  className="menu-line"
                  onClick={() => combo(session.os === 'darwin' ? 'MetaLeft' : 'AltLeft', 'Tab')}
                >
                  切换窗口<kbd>{session.os === 'darwin' ? '⌘' : 'Alt'} Tab</kbd>
                </button>
                <button className="menu-line" onClick={() => combo(mod, 'KeyC')}>
                  复制
                </button>
                <button className="menu-line" onClick={() => combo(mod, 'KeyV')}>
                  粘贴
                </button>
                <button className="menu-line" onClick={() => combo('Escape')}>
                  发送 Esc
                </button>
                <button className="menu-line" onClick={() => send({ kind: 'release' })}>
                  释放所有按键
                </button>
                <p className="tiny">点击画面后键盘生效。Ctrl + Shift + 空格释放焦点，Esc 退出鼠标捕获。</p>
              </>
            )}
            {mode === 'clipboard' && (
              <>
                <h3>文本剪贴板</h3>
                <button
                  className="menu-line"
                  onClick={() => {
                    void run('push-clipboard')
                    setMode('')
                  }}
                >
                  <ArrowUpFromLine size={16} />
                  将本机剪贴板发到对方
                </button>
                <button
                  className="menu-line"
                  onClick={() => {
                    void run('desk', { sid: session.sid, p: { t: 'clip-request' } })
                    setMode('')
                  }}
                >
                  <ArrowDownToLine size={16} />
                  读取对方剪贴板
                </button>
                <textarea
                  value={text}
                  maxLength={32000}
                  placeholder="输入中文或多行文本…"
                  onChange={(e) => setText(e.target.value)}
                />
                <button
                  className="btn secondary full small"
                  disabled={!text}
                  onClick={() => {
                    void run('text', { sid: session.sid, text, paste: enabled })
                    setText('')
                    setMode('')
                  }}
                >
                  {enabled ? '发送并粘贴' : '发送到对方剪贴板'}
                </button>
              </>
            )}
            {mode === 'game' && (
              <>
                <div className="between">
                  <h3>手柄转键鼠</h3>
                  <Switch label="启用手柄" on={game} change={setGame} />
                </div>
                {game && <p className="tiny">{padName || '关掉此面板后，连接手柄并按任一键。'}</p>}
                <GameSettings scheme={scheme} onChange={storeKeys} manageKeys={manageKeys} />
              </>
            )}
            {mode === 'stats' && (
              <>
                <h3>实时连接数据</h3>
                {statPairs.map(([k, v]) => (
                  <div key={k} className="between">
                    <span className="tiny">{k}</span>
                    <span>{v}</span>
                  </div>
                ))}
                <div className="between">
                  <span>在画面上显示数据</span>
                  <Switch label="显示数据" on={overlay} change={setOverlay} />
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <div className={'screens count-' + ids.length}>
        {session.sharingPaused ? (
          <div className="screen-message">
            <ShieldCheck size={30} />
            被控端已暂停共享
          </div>
        ) : hub.error || waiting ? (
          <div className="screen-message">
            <Info size={26} />
            <b>尚未收到画面</b>
            <p>{hub.error || '请确认被控端已授予屏幕录制权限，或尝试 VP8 编码。'}</p>
            <div className="row">
              <button
                className="btn outline small"
                onClick={() => {
                  setRtc(false)
                  apply({ ...defaultQuality, codec: 'vp8' })
                }}
              >
                使用 VP8
              </button>
              <button className="btn primary small" onClick={() => setRefresh((x) => x + 1)}>
                <RefreshCw size={15} />
                重试
              </button>
            </div>
          </div>
        ) : (
          session.screens
            .filter((d) => ids.includes(d.id))
            .map((d) => (
              <Viewport
                key={d.id + '-' + refresh}
                display={d}
                send={send}
                enabled={enabled && !d.viewOnly}
                swap={swap}
                oneToOne={exact}
                relative={relative}
                pad={pad}
                activate={() => setFocused(d.id)}
                onFirst={() => setLoaded(true)}
              />
            ))
        )}
        {editing && <Editor scheme={scheme} onChange={storeKeys} close={() => edit(false)} />}
        {playing && (
          <div className="running-keys">
            {playing.name}
            <button className="btn danger small" onClick={() => setPlaying(undefined)}>
              停止
            </button>
          </div>
        )}
        {drag && (
          <div className="drag-overlay">
            <FileUp size={32} />
            释放以发送到共享目录
          </div>
        )}
        {overlay && (
          <div className="live-data">
            {statPairs.map(([k, v]) => (
              <div key={k}>
                {k}　{v}
              </div>
            ))}
          </div>
        )}
      </div>
      {!mini && (
        <div className="desk-foot">
          <span>
            <span className="dot connected" />
            {session.sharingPaused
              ? '已暂停'
              : view || passive || blocked
                ? '仅观看'
                : pending
                  ? '等待系统授权'
                  : session.inputState === 'prompt'
                    ? '键鼠需确认'
                    : '可控制'}
            {'　' + hub.transport}
          </span>
          <span>
            {stats.w ? stats.w + ' × ' + stats.h + ' · ' + stats.fps + ' FPS · ' + stats.codec : '正在连接'}
          </span>
          <span>
            {blocked
              ? '键鼠不可用，请在被控机检查权限'
              : pending
                ? '请在被控机确认远程交互'
                : session.inputState === 'prompt' && !view
                  ? '移动鼠标后请在被控机允许交互'
                  : (session.grants.files ? '可拖放文件　' : '') + 'Ctrl + Shift + 空格释放键盘'}
          </span>
        </div>
      )}
    </div>
  )
}
function CheckMark() {
  return <span className="good">✓</span>
}
