import { useEffect, useState, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowRight,
  ArrowRightLeft,
  CircleHelp,
  Clock3,
  FolderOpen,
  House,
  Laptop,
  MonitorUp,
  PanelsTopLeft,
  Pause,
  Play,
  ScreenShare,
  Settings,
  ShieldCheck,
  SquareTerminal,
  Unplug,
  X,
  Info,
} from 'lucide-react'
import { Settings as Snapshot, Target, ShellDef, Transfer, Listing, osName, cleanId } from '../shared/model'
import {
  Context,
  Page,
  Aliases,
  api,
  notify,
  useEvent,
  run,
  errorMessage,
  Modal,
  Waiting,
  Tip,
  Os,
} from './util'
import { Home, Devices, IncomingModal } from './home'
import { ShellPanel, Pending, clearTunnels } from './shell'
import { FilesPage } from './files'
import { WatchPage } from './watch'
import { Help, PreferencesPage, Log } from './settings'
import { hub } from './media'
import './style.css'

const nav = [
  { key: 'home', name: '远程连接', Icon: MonitorUp },
  { key: 'devices', name: '我的设备', Icon: Laptop },
  { key: 'files', name: '文件传输', Icon: FolderOpen },
  { key: 'terminal', name: 'SSH 终端', Icon: SquareTerminal },
  { key: 'forward', name: '端口映射', Icon: ArrowRightLeft },
  { key: 'log', name: '连接记录', Icon: Clock3 },
  { key: 'settings', name: '设置', Icon: Settings },
  { key: 'help', name: '使用帮助', Icon: CircleHelp },
] as const
function LockScreen({ session }: { session: Snapshot['session'] }) {
  const [value, setValue] = useState('')
  return (
    <div className="lock-screen">
      <div className="card">
        <img src="./logo.svg" width="52" />
        <h2>Linkora 已锁定</h2>
        {session ? (
          <>
            <Tip warning>
              {session.onlyFiles ? '文件传输中' : '正在共享桌面'} · {session.peer}
            </Tip>
            <button className="btn danger" onClick={() => run('disconnect')}>
              <Unplug size={16} />
              立即断开连接
            </button>
          </>
        ) : (
          <p>已授权的设备仍可按权限连接此电脑。</p>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run('unlock', value)
            setValue('')
          }}
        >
          <input
            type="password"
            autoFocus
            placeholder="输入本机安全码"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button className="btn primary full">解锁</button>
        </form>
        <button className="link red-text" onClick={() => run('host', false, '已停止被控')}>
          停止接收所有连接
        </button>
      </div>
    </div>
  )
}
function App() {
  const [s, state] = useState<Snapshot>(),
    [page, setPage] = useState<Page>('home')
  const [stage, setStage] = useState('idle'),
    [message, setMessage] = useState('')
  const [preset, setPreset] = useState<Target>()
  const [rows, setRows] = useState<Transfer[]>([]),
    [listing, setListing] = useState<Listing>()
  const [shell, setShell] = useState(''),
    [clip, setClip] = useState('')
  const [failure, setFailure] = useState(''),
    [failedTarget, setFailedTarget] = useState<Target>()
  const [collapsed, collapse] = useState(false)
  const [fatal, setFatal] = useState('')
  const current = useRef<Snapshot | undefined>(undefined)
  const hide = useRef<number | undefined>(undefined)
  const show = (msg: string) => {
    setMessage(msg)
    window.clearTimeout(hide.current)
    hide.current = window.setTimeout(() => setMessage(''), 4500)
  }
  function sync(next: Snapshot) {
    const previous = current.current
    current.current = next
    hub.platform = next.platform
    hub.softwareCanvas = next.softwareCanvas
    hub.setSession(next.session)
    if (previous?.session?.sid !== next.session?.sid) {
      setClip('')
      setListing(undefined)
      if (next.session) {
        setFailedTarget(undefined)
        setStage('idle')
        setFailure('')
        setPreset(undefined)
        setRows([])
        setPage(next.session.role === 'host' ? 'home' : next.session.onlyFiles ? 'files' : 'watch')
      } else if (previous?.session) {
        setPage((p) => (p === 'watch' ? 'devices' : p))
      }
    }
    state(next)
  }
  useEvent('state', sync)
  useEvent('notice', show)
  useEvent('connect-stage', (x) => setStage(x))
  useEvent('clipboard', setClip)
  useEvent('listing', setListing)
  useEvent('transfer', (row: Transfer) => {
    setRows((old) => [row, ...old.filter((r) => r.id !== row.id)].slice(0, 500))
    if (row.status === 'failed') show('传输失败 · ' + row.error)
  })
  useEvent('route', ({ action, value }) => {
    if (action === 'return-watch') {
      const currentSession = current.current?.session
      if (
        currentSession &&
        currentSession.sid === value &&
        currentSession.role === 'viewer' &&
        !currentSession.onlyFiles
      )
        setPage('watch')
      return
    }
    if (action === 'terminal') {
      setPage('terminal')
      window.setTimeout(
        () => window.dispatchEvent(new CustomEvent('terminal-prefill', { detail: value })),
        100,
      )
      return
    }
    const found = current.current?.devices.find((d) => d.id === cleanId(value))
    if (found) pickDevice({ ...found, onlyFiles: action === 'files' })
    else show('没有此设备的本地记录')
  })
  useEffect(() => {
    const cb = (event: Event) => show((event as CustomEvent).detail)
    window.addEventListener('notify', cb)
    api
      .call('state')
      .then(sync)
      .catch((e) => setFatal(errorMessage(e)))
    return () => {
      window.removeEventListener('notify', cb)
      clearTimeout(hide.current)
    }
  }, [])
  function pickDevice(target: Target) {
    setPreset({ ...target })
    setPage('home')
  }
  async function connect(target: Target) {
    setFailure('')
    setFailedTarget(target)
    clearTunnels()
    setStage(target.mode === 'ssh' ? 'ssh' : 'tls')
    try {
      await api.call('connect', target)
      setFailedTarget(undefined)
    } catch (e) {
      setFailure(errorMessage(e))
    } finally {
      setStage('idle')
    }
  }
  async function openShell(def: Omit<ShellDef, 'id'>) {
    try {
      const id = await api.call<string>('shell', def)
      setShell(id)
      setPage(def.kind === 'forward' ? 'forward' : 'terminal')
    } catch (e) {
      notify(errorMessage(e))
    }
  }
  if (fatal)
    return (
      <div className="lock-screen">
        <div className="card">{fatal}</div>
      </div>
    )
  if (!s)
    return (
      <div className="lock-screen">
        <img width="56" src="./logo.svg" />
        <Waiting text="正在读取本机设置…" />
      </div>
    )
  const sess = s.session
  const host = sess?.role === 'host'
  const watch = !!sess && sess.role === 'viewer' && !sess.onlyFiles
  const ongoing = rows.filter((r) => ['active', 'hashing', 'queued'].includes(r.status)).length
  const link = (n: (typeof nav)[number]) =>
    s.auxiliary && n.key === 'settings' ? null : (
      <button
        key={n.key}
        data-page={n.key}
        title={n.name}
        className={'nav-item ' + (page === n.key ? 'active' : '')}
        onClick={() => setPage(n.key)}
      >
        <n.Icon size={18} strokeWidth={1.8} />
        <span>{n.name}</span>
        {n.key === 'files' && !!ongoing && <b>{ongoing}</b>}
      </button>
    )
  return (
    <Context.Provider
      value={{
        s,
        page,
        setPage,
        connect,
        pickDevice,
        openShell,
        rows,
        listing,
        clearFinished: () =>
          setRows((r) => r.filter((x) => ['active', 'hashing', 'queued'].includes(x.status))),
        notify: show,
      }}
    >
      <Aliases />
      {watch && <WatchPage active={page === 'watch'} />}
      <div
        hidden={watch && page === 'watch'}
        className={'app ' + s.platform + (collapsed ? ' collapsed' : '')}
      >
        <aside>
          <div className="brand">
            <img src="./logo.svg" width="34" height="34" />
            <span>Linkora</span>
          </div>
          <nav>
            {nav.slice(0, 2).map(link)}
            <div className="nav-section">工具</div>
            {nav.slice(2, 6).map(link)}
          </nav>
          <div className="grow" />
          <nav>{nav.slice(6).map(link)}</nav>
          <div className="self-name">
            <span className="small-os">
              <Os os={s.platform} size={16} />
            </span>
            <div className="clipped">
              <b className="truncate">{s.preferences.name}</b>
              <small>
                {osName(s.platform)} · v{s.version}
              </small>
            </div>
          </div>
        </aside>
        <main>
          <header>
            <button
              className="icon-btn collapse"
              title="收起或展开侧边栏"
              onClick={() => collapse(!collapsed)}
            >
              <PanelsTopLeft size={17} />
            </button>
            <h1>{nav.find((n) => n.key === page)?.name || '远程连接'}</h1>
            {s.virtual && (
              <span
                className="badge"
                title="关闭主窗口会最小化到任务栏。结束虚拟桌面会关闭其中的所有程序。"
              >
                独立虚拟桌面
              </span>
            )}
            <span className="grow" />
            <div className="status">
              <span className={'dot ' + (s.listening ? 'connected' : '')} />
              {s.auxiliary
                ? '独立控制窗口'
                : s.listening
                  ? s.controlWindows || sess?.role === 'viewer'
                    ? '被控端忙碌'
                    : '本机可被控'
                  : s.preferences.enabled
                    ? '等待网络'
                    : '被控已关闭'}
            </div>
            <div className="header-sep" />
            {s.auxiliary ? (
              <button className="header-btn" onClick={() => run('main-window')}>
                <House size={16} />
                主窗口
              </button>
            ) : (
              <button
                className="header-btn"
                onClick={() => setPage('settings')}
                title="管理设备身份与访问权限"
              >
                <ShieldCheck size={16} />
                设备安全
              </button>
            )}
          </header>
          {sess && (
            <div className={'session-bar ' + (host ? 'hosted' : '')}>
              <ScreenShare size={17} />
              <span className="truncate">
                {host
                  ? sess.sharingPaused
                    ? '已暂停共享'
                    : sess.onlyFiles
                      ? '文件共享中'
                      : '正在共享桌面'
                  : '已连接'}{' '}
                · <b>{sess.peer}</b>
              </span>
              <span className="tiny">
                {host
                  ? sess.grants.control
                    ? sess.sharingPaused
                      ? '已暂停'
                      : sess.inputState === 'denied'
                        ? '键鼠不可用'
                        : sess.inputState === 'waiting'
                          ? '等待系统授权'
                          : sess.inputState === 'prompt'
                            ? '键鼠需确认'
                            : '可控制'
                    : sess.onlyFiles
                      ? '仅文件'
                      : '仅观看'
                  : sess.mode === 'ssh'
                    ? 'SSH 隧道'
                    : '直连'}
              </span>
              <span className="grow" />
              {host && !sess.onlyFiles && (
                <button className="link" onClick={() => run('pause', !sess.sharingPaused)}>
                  {sess.sharingPaused ? <Play size={15} /> : <Pause size={15} />}
                  {sess.sharingPaused ? '继续' : '暂停'}
                </button>
              )}
              {watch && (
                <button className="link" onClick={() => setPage('watch')}>
                  返回桌面 <ArrowRight size={14} />
                </button>
              )}
              <button className="btn danger small" data-testid="stop" onClick={() => run('disconnect')}>
                <Unplug size={14} />
                断开
              </button>
            </div>
          )}
          <div className="scroller" key={page}>
            <div className="content">
              {page === 'home' && <Home preset={preset} />}
              {page === 'devices' && <Devices />}
              {page === 'files' && <FilesPage />}
              {(page === 'terminal' || page === 'forward') && (
                <ShellPanel forward={page === 'forward'} selectedId={shell} setSelectedId={setShell} />
              )}
              {page === 'log' && <Log />}
              {page === 'settings' && <PreferencesPage />}
              {page === 'help' && <Help />}
            </div>
          </div>
        </main>
      </div>
      {s.locked && <LockScreen session={s.session} />}
      {s.incoming && !s.locked && <IncomingModal key={s.incoming.fingerprint} />}
      {stage !== 'idle' && !sess && <Pending stage={stage} />}
      {failure && (
        <Modal title="未能连接" close={() => setFailure('')}>
          <Tip warning>{failure}</Tip>
          <p>请核对目标电脑当前的设备 ID、监听地址和端口。若授权已被撤销，请重新生成邀请。</p>
          <div className="modal-actions">
            {failedTarget && (
              <button
                className="btn outline"
                onClick={() => {
                  pickDevice(failedTarget)
                  setFailure('')
                }}
              >
                修改连接
              </button>
            )}
            <button className="btn primary" onClick={() => setFailure('')}>
              知道了
            </button>
          </div>
        </Modal>
      )}
      {clip && !s.locked && (
        <Modal title="收到对方的剪贴板文本" close={() => setClip('')}>
          <textarea value={clip} readOnly rows={6} />
          <p className="tiny">核对后再复制，不会自动替换本机剪贴板。</p>
          <div className="modal-actions">
            <button className="btn outline" onClick={() => setClip('')}>
              忽略
            </button>
            <button
              className="btn primary"
              onClick={() => {
                void run('copy', clip, '已复制到本机')
                setClip('')
              }}
            >
              复制到本机
            </button>
          </div>
        </Modal>
      )}
      {message && (
        <div className="toast" role="status" onClick={() => setMessage('')}>
          <Info size={16} />
          {message}
          <X size={14} />
        </div>
      )}
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
