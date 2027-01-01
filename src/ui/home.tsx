import React, { useState, useEffect } from 'react'
import {
  AppWindow,
  LayoutGrid,
  ArrowUpRight,
  Pause,
  Activity,
  ChevronDown,
  ChevronRight,
  Plus,
  Network,
  Settings2,
  Monitor,
  LockKeyhole,
  Copy,
  KeyRound,
  ArrowRight,
  Clock3,
  RefreshCw,
  Power,
  Star,
  SquareTerminal,
  Ellipsis,
  FolderOpen,
  Search,
  LoaderCircle,
  Shield,
} from 'lucide-react'
import {
  Target,
  WallEntry,
  parseInvite,
  PORT,
  formatId,
  osName,
  Device,
  Capabilities,
  cleanId,
} from '../shared/model'
import {
  useApp,
  useEvent,
  run,
  api,
  errorMessage,
  Modal,
  Os,
  CopyButton,
  Switch,
  useNow,
  notify,
  Grants,
  Tip,
  Empty,
  moment,
} from './util'

export function HostCard() {
  const { s, setPage } = useApp()
  const p = s.preferences
  const [busy, setBusy] = useState(false)
  const now = useNow()
  const seconds = Math.max(0, Math.ceil(((s.expires || 0) - now) / 1000))
  const active = !!s.pin && seconds > 0
  const ssh = p.bind === '127.0.0.1'
  async function toggle(enabled: boolean) {
    setBusy(true)
    try {
      await api.call('host', enabled)
    } catch (e) {
      notify(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  if (s.auxiliary)
    return (
      <section className="card host-card">
        <div className="landscape">
          <span className="host-kicker">
            <Os os={s.platform} size={15} />
            独立控制窗口
          </span>
          <h2>{p.name}</h2>
        </div>
        <Empty
          icon={<AppWindow size={25} />}
          title="同时连接多台电脑"
          text="这个窗口拥有独立的桌面和文件会话。关闭窗口即可结束本次连接，其他窗口继续运行。"
          action={
            <button className="btn secondary" onClick={() => run('main-window')}>
              返回主窗口
            </button>
          }
        />
        <div className="row auxiliary-id">
          <span className="mono">{formatId(s.identity)}</span>
          <CopyButton value={s.identity} />
        </div>
      </section>
    )
  return (
    <section className="card host-card">
      <div className="landscape">
        <span className="host-kicker">
          <Os os={s.platform} size={15} />
          此电脑 · {osName(s.platform)}
        </span>
        <h2 title={p.name}>{p.name}</h2>
        <button
          className="round-settings"
          onClick={() => setPage('settings')}
          title="被控设置"
          aria-label="被控设置"
        >
          <Settings2 size={17} />
        </button>
      </div>
      <div className="host-body">
        <div className="between">
          <div>
            <h3>允许此电脑被控</h3>
            <span className={'tiny ' + (s.listening ? 'good' : '')}>
              {s.listening
                ? '正在监听 ' + p.bind + ' · ' + p.port
                : p.enabled
                  ? '等待指定的网络地址恢复'
                  : '开启后才会接受连接'}
            </span>
          </div>
          <Switch on={s.listening || p.enabled} disabled={busy} change={toggle} label="允许此电脑被控" />
        </div>
        <div className="host-field">
          <div className="between">
            <span className="label">连接方式</span>
            <button
              className="link"
              disabled={s.listening || p.enabled}
              onClick={() => setPage('settings')}
            >
              {s.listening || p.enabled ? '关闭被控后可更改' : '端口设置'}
            </button>
          </div>
          <select
            aria-label="被控监听地址"
            disabled={s.listening || p.enabled || busy}
            value={p.bind}
            onChange={(e) => run('settings', { ...p, bind: e.target.value })}
          >
            {s.addresses.map((a) => (
              <option key={a.address} value={a.address}>
                {a.address === '127.0.0.1' ? 'SSH 隧道 · 仅本机' : a.name + ' · ' + a.address}
              </option>
            ))}
            {!s.addresses.find((a) => a.address === p.bind) && (
              <option value={p.bind}>离线 · {p.bind}</option>
            )}
          </select>
        </div>
        <div className="host-field">
          <div className="between">
            <span className="label">本机设备 ID</span>
            <CopyButton value={s.identity} title="复制本机设备 ID" />
          </div>
          <div className="mono id-code" data-testid="my-id">
            {formatId(s.identity)}
          </div>
        </div>
        <div className="host-field pin-box">
          {active ? (
            <>
              <div className="between">
                <span className="label">一次性配对码</span>
                <span className="tiny">
                  <Clock3 size={12} />
                  {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} 后失效
                </span>
              </div>
              <div className="between">
                <span className="mono pin" data-testid="pin">
                  {s.pin!.slice(0, 4)} {s.pin!.slice(4)}
                </span>
                <div className="row">
                  <button className="icon-btn" title="刷新配对码" onClick={() => run('pair-code', true)}>
                    <RefreshCw size={15} />
                  </button>
                  <button
                    className="btn secondary small"
                    onClick={() => run('copy-invite', null, '邀请已复制，请通过可信渠道分享')}
                  >
                    <Copy size={14} />
                    复制邀请
                  </button>
                </div>
              </div>
              <button className="link subtle" onClick={() => run('pair-code', false)}>
                使配对码失效
              </button>
            </>
          ) : (
            <>
              <button
                className="btn outline full"
                disabled={!s.listening || !!s.session || s.controlWindows > 0}
                onClick={() => run('pair-code', true)}
              >
                <KeyRound size={16} />
                生成配对码
              </button>
              <p className="tiny">
                {s.controlWindows
                  ? '请先关闭其他控制窗口。'
                  : s.listenError ||
                    (!ssh ? '仅向信任的设备提供配对码。' : '需要已配置且可访问的 SSH 主机。')}
              </p>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

export function ConnectCard({ preset }: { preset?: Target }) {
  const { s, connect, setPage } = useApp()
  const [rtc, setRtc] = useState(() => localStorage.getItem('realtime') !== 'false')
  const [mode, setMode] = useState<'ssh' | 'direct'>('ssh')
  const [addr, setAddr] = useState(''),
    [direct, setDirect] = useState('')
  const [id, setId] = useState(''),
    [pin, setPin] = useState('')
  const [port, setPort] = useState(String(PORT)),
    [sshPort, setSshPort] = useState(''),
    [destination, setDestination] = useState('')
  const [more, setMore] = useState(false),
    [view, setView] = useState(false),
    [files, setFiles] = useState(false)
  const known = s.devices.find((d) => d.id === cleanId(id))
  useEffect(() => {
    if (preset) {
      setMode(preset.mode)
      setId(preset.id)
      setPin('')
      if (preset.mode === 'direct') setDirect(preset.address)
      else setAddr(preset.address)
      setPort(String(preset.port))
      setSshPort(preset.sshPort ? String(preset.sshPort) : '')
      setDestination(preset.sshTarget || '')
      setFiles(!!preset.onlyFiles)
      setView(!!preset.viewOnly)
    }
  }, [preset])
  function enterId(value: string) {
    const invite = parseInvite(value)
    if (invite) {
      setId(invite.id!)
      setPin(invite.pin!)
      setPort(String(invite.port))
      setMode(invite.mode!)
      if (invite.mode === 'direct') setDirect(invite.address!)
      else setDestination('')
      notify('已读取邀请，请核对连接地址后继续')
    } else
      setId(
        cleanId(value)
          .replace(/[^0-9A-F]/g, '')
          .slice(0, 20),
      )
  }
  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!pin && !known?.paired) {
      notify('首次连接请填写一次性配对码，或粘贴完整邀请')
      return
    }
    connect({
      mode,
      address: (mode === 'ssh' ? addr : direct).trim(),
      id,
      pin: pin.trim(),
      port: Number(port),
      sshPort: Number(sshPort),
      sshTarget: mode === 'ssh' ? destination.trim() || undefined : undefined,
      viewOnly: view,
      onlyFiles: files,
    })
  }
  return (
    <form className="card connect-card" onSubmit={submit}>
      <div className="between">
        <h2>连接另一台电脑</h2>
        <button type="button" className="link subtle" onClick={() => setPage('help')}>
          如何连接 <ChevronRight size={14} />
        </button>
      </div>
      <div className="seg">
        {(
          [
            ['ssh', 'SSH 隧道', LockKeyhole],
            ['direct', 'VPN / 局域网', Network],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            key={k}
            data-testid={'mode-' + k}
            className={mode === k ? 'selected' : ''}
            type="button"
            onClick={() => setMode(k)}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </div>
      <label className="field">
        <span>{mode === 'ssh' ? 'SSH 主机' : '被控机地址'}</span>
        {mode === 'ssh' ? (
          <input
            required
            aria-label="SSH 主机"
            data-testid="ssh-address"
            placeholder="用户名@主机 或 SSH 配置别名"
            autoComplete="off"
            spellCheck={false}
            list="aliases"
            value={addr}
            onChange={(e) => setAddr(e.target.value)}
          />
        ) : (
          <input
            required
            aria-label="被控机地址"
            data-testid="direct-address"
            placeholder="VPN 地址、局域网 IP 或主机名"
            spellCheck={false}
            value={direct}
            onChange={(e) => setDirect(e.target.value)}
          />
        )}
      </label>
      <label className="field">
        <span>对方设备 ID</span>
        <input
          required
          className={id ? 'mono' : ''}
          data-testid="peer-id"
          aria-label="对方设备 ID"
          placeholder="粘贴邀请，或输入 20 位设备 ID"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          value={formatId(id)}
          onChange={(e) => enterId(e.target.value)}
          onPaste={(e) => {
            const value = e.clipboardData.getData('text')
            if (parseInvite(value)) {
              e.preventDefault()
              enterId(value)
            }
          }}
        />
      </label>
      <label className="field">
        <span>一次性配对码</span>
        <input
          aria-label="一次性配对码"
          data-testid="peer-pin"
          value={pin}
          autoComplete="off"
          type="text"
          inputMode="numeric"
          maxLength={9}
          placeholder={known?.paired ? '已授权设备，留空即可连接' : '输入被控机上的 8 位配对码'}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
        />
      </label>
      <div className="between options">
        <label className="check">
          <input
            type="checkbox"
            checked={view}
            disabled={files}
            onChange={(e) => setView(e.target.checked)}
          />
          仅观看
        </label>
        <label className="check">
          <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} />
          仅传文件
        </label>
        <button type="button" className="link subtle" onClick={() => setMore(!more)}>
          高级设置 <ChevronDown size={14} className={more ? 'rotate' : ''} />
        </button>
      </div>
      {more && (
        <div className="advanced">
          <div className="two-fields">
            <label className="field">
              <span>Linkora 端口</span>
              <input
                aria-label="Linkora 端口"
                value={port}
                type="number"
                min="1"
                max="65535"
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
            {mode === 'ssh' && (
              <label className="field">
                <span>SSH 端口</span>
                <input
                  aria-label="SSH 端口"
                  value={sshPort}
                  type="number"
                  min="1"
                  max="65535"
                  placeholder="使用现有配置"
                  onChange={(e) => setSshPort(e.target.value)}
                />
              </label>
            )}
          </div>
          {mode === 'direct' && !files && (
            <>
              <div className="between">
                <span>尝试 WebRTC 直连</span>
                <Switch
                  label="直连时尝试 WebRTC"
                  on={rtc}
                  change={(v) => {
                    setRtc(v)
                    localStorage.setItem('realtime', JSON.stringify(v))
                  }}
                />
              </div>
              <p className="tiny">
                双方都允许才尝试 WebRTC。媒体可能使用其他网卡，需固定 VPN 路径时请关闭。
              </p>
            </>
          )}
          {mode === 'ssh' && (
            <label className="field">
              <span>SSH 主机能访问的被控地址</span>
              <input
                aria-label="转发目标"
                value={destination}
                placeholder="127.0.0.1（SSH 主机本身）"
                onChange={(e) => setDestination(e.target.value)}
              />
            </label>
          )}
        </div>
      )}
      {mode === 'ssh' && !s.ssh && <Tip warning>本机未检测到系统 OpenSSH 客户端。</Tip>}
      <button
        type="submit"
        data-testid="connect"
        className="btn primary full connect-now"
        disabled={!!s.session || (mode === 'ssh' && !s.ssh)}
      >
        {files ? '连接文件' : '开始连接'}
        <ArrowRight size={17} />
      </button>
    </form>
  )
}
export function Home({ preset }: { preset?: Target }) {
  const { s, setPage } = useApp()
  return (
    <>
      {s.platform === 'darwin' &&
        s.listening &&
        (s.access.display !== 'granted' || s.access.input !== 'granted') && (
          <div className="permission-banner">
            <Shield size={16} />
            被控 Mac 需要屏幕录制和辅助功能权限。
            <button className="link" onClick={() => setPage('settings')}>
              检查权限 <ChevronRight size={14} />
            </button>
          </div>
        )}
      <div className="connect-grid">
        <ConnectCard preset={preset} />
        <HostCard />
      </div>
      <div className="between section-head">
        <h2>最近连接</h2>
        {!!s.devices.length && (
          <button className="link subtle" onClick={() => setPage('devices')}>
            全部设备 <ChevronRight size={14} />
          </button>
        )}
      </div>
      {s.devices.length ? (
        <div className="device-list">
          {s.devices.slice(0, 3).map((d) => (
            <DeviceRow d={d} key={d.id} />
          ))}
        </div>
      ) : (
        <div className="card recent-empty">
          <span className="empty-icon">
            <Monitor size={22} />
          </span>
          <div>
            <h3>还没有连接记录</h3>
            <p>首次配对后，就能在这里快速连接自己的电脑。</p>
          </div>
          <button className="btn outline small" onClick={() => setPage('help')}>
            查看配对步骤
          </button>
        </div>
      )}
    </>
  )
}
export function DeviceRow({ d }: { d: Device }) {
  const { connect, pickDevice, openShell, s } = useApp()
  const [edit, setEdit] = useState(false)
  const [alias, setAlias] = useState(d.alias || ''),
    [mac, setMac] = useState(d.mac || ''),
    [broadcast, setBroadcast] = useState(d.broadcast || '255.255.255.255')
  const [confirm, setConfirm] = useState(false)
  const [presence, setPresence] = useState('')
  const [wakeHost, setWakeHost] = useState(d.wakeHost || '')
  async function probe() {
    setPresence('checking')
    try {
      setPresence(await api.call('probe', d.id))
    } catch (e) {
      setPresence('')
      notify(errorMessage(e))
    }
  }
  const labels: Record<string, string> = {
    ready: '在线',
    busy: '连接中',
    unknown: '未确认',
    unpaired: '需配对',
  }
  function go(onlyFiles = false) {
    const target = { ...d, onlyFiles: d.filesOnlyGrant && d.paired ? true : onlyFiles }
    if (d.paired) connect(target)
    else pickDevice(target)
  }
  return (
    <div className="card device-row">
      <div className="computer-icon">
        <Os os={d.os} />
      </div>
      <div className="grow clipped">
        <div className="row">
          <h3 className="truncate" title={d.alias || d.name}>
            {d.alias || d.name}
          </h3>
          {d.paired && (
            <button
              className={'badge probe ' + (presence === 'unknown' ? '' : 'positive')}
              title="检查已配对设备是否在线。SSH 需要已配置的非交互登录。"
              disabled={presence === 'checking'}
              onClick={probe}
            >
              {presence === 'checking' ? (
                <LoaderCircle className="spin" size={12} />
              ) : (
                <Activity size={12} />
              )}
              {labels[presence] || '已配对'}
            </button>
          )}
          <button
            className="icon-btn"
            aria-label="收藏设备"
            title="收藏设备"
            onClick={() => run('device', { id: d.id, favorite: !d.favorite })}
          >
            <Star
              size={14}
              fill={d.favorite ? '#ffb438' : 'none'}
              color={d.favorite ? '#eea126' : 'currentColor'}
            />
          </button>
        </div>
        <p className="truncate" title={d.address}>
          {d.mode === 'ssh' ? 'SSH' : '直连'} · {d.address}　{moment(d.lastSeen)}
        </p>
      </div>
      <div className="row compact">
        {d.mode === 'ssh' && (
          <button
            className="icon-btn"
            title="打开 SSH 终端"
            onClick={() => openShell({ kind: 'terminal', address: d.address, sshPort: d.sshPort })}
          >
            <SquareTerminal size={18} />
          </button>
        )}
        {d.paired && (
          <button
            className="icon-btn"
            title="在独立窗口连接"
            aria-label="在独立窗口连接"
            onClick={() => run('new-window', d.id)}
          >
            <AppWindow size={17} />
          </button>
        )}
        <button
          className="icon-btn"
          title="仅传文件"
          aria-label="仅传文件"
          disabled={!!s.session}
          onClick={() => go(true)}
        >
          <FolderOpen size={18} />
        </button>
        <button
          className="icon-btn"
          aria-label="设备选项"
          title="设备选项"
          onClick={() => {
            setEdit(true)
            setConfirm(false)
          }}
        >
          <Ellipsis size={19} />
        </button>
        <button
          data-testid="reconnect"
          className="btn secondary small"
          disabled={!!s.session}
          onClick={() => go(false)}
        >
          {d.paired ? (d.filesOnlyGrant ? '传输文件' : '进入桌面') : '重新配对'}
          <ChevronRight size={14} />
        </button>
      </div>
      {edit && (
        <Modal title="设备选项" close={() => setEdit(false)}>
          <div className="identity-line">
            <Os os={d.os} />
            <div>
              <b>{d.name}</b>
              <p className="mono">{formatId(d.id)}</p>
            </div>
          </div>
          <div className="mono fingerprint">{d.fingerprint}</div>
          <label className="field">
            <span>设备备注</span>
            <input
              maxLength={55}
              value={alias}
              placeholder={d.name}
              onChange={(e) => setAlias(e.target.value)}
            />
          </label>
          <div className="two-fields">
            <label className="field">
              <span>唤醒用 MAC 地址</span>
              <input value={mac} onChange={(e) => setMac(e.target.value)} placeholder="00:11:22:33:44:55" />
            </label>
            <label className="field">
              <span>IPv4 广播地址</span>
              <input value={broadcast} onChange={(e) => setBroadcast(e.target.value)} />
            </label>
          </div>
          <label className="field">
            <span>同网段在线 SSH 主机（可选）</span>
            <input
              value={wakeHost}
              maxLength={300}
              onChange={(e) => setWakeHost(e.target.value)}
              list="aliases"
              placeholder="留空从本机发送，或填入自己的 Linux 主机"
            />
          </label>
          <button
            className="link"
            disabled={!mac || (!!wakeHost.trim() && !s.ssh)}
            onClick={() => {
              if (wakeHost.trim())
                openShell({ kind: 'wake', address: wakeHost.trim(), sshPort: 0, mac, broadcast })
              else void run('wake', { mac, broadcast }, '已发送唤醒包，需等待目标设备自行上线')
            }}
          >
            <Power size={15} />
            {wakeHost.trim() ? '登录 SSH 主机并发送唤醒包' : '从本机发送唤醒包'}
          </button>
          <p className="tiny">
            {wakeHost.trim()
              ? '将在这台 SSH 主机上运行 /usr/bin/wakeonlan。仅使用你有权管理的主机。'
              : '需要目标硬件支持唤醒，且广播可达。普通 SSH 转发不传递广播包。'}
          </p>
          <div className="modal-actions">
            <button
              className="link red-text left"
              onClick={() => {
                if (!confirm) setConfirm(true)
                else {
                  void run('forget', d.id)
                  setEdit(false)
                }
              }}
            >
              {confirm ? '确认移除记录' : '移除记录'}
            </button>
            <button
              className="btn outline"
              onClick={() => {
                setEdit(false)
                pickDevice(d)
              }}
            >
              修改连接
            </button>
            <button
              className="btn primary"
              onClick={() => {
                void run('device', { id: d.id, alias, mac, broadcast, wakeHost })
                setEdit(false)
              }}
            >
              保存
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
export function Devices() {
  const { s, setPage } = useApp()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(0)
  const list = s.devices
    .filter(
      (d) =>
        [d.alias, d.name, d.id, d.address].join(' ').toLowerCase().includes(query.toLowerCase().trim()) &&
        (!filter || (filter === 1 ? d.paired : d.favorite)),
    )
    .sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite))
  return (
    <>
      <div className="between block-head">
        <div className="tabs">
          {['全部', '已配对', '收藏'].map((name, i) => (
            <button className={filter === i ? 'active' : ''} key={i} onClick={() => setFilter(i)}>
              {name}
            </button>
          ))}
          {!s.auxiliary && (
            <button className={'wall-tab ' + (filter === 3 ? 'active' : '')} onClick={() => setFilter(3)}>
              <LayoutGrid size={15} /> 屏幕墙{s.wall.length ? ' · ' + s.wall.length : ''}
            </button>
          )}
        </div>
        <div className="row">
          <button className="btn outline small" onClick={() => run('new-window')}>
            <AppWindow size={16} />
            新控制窗口
          </button>
          <button className="btn primary small" onClick={() => setPage('home')}>
            <Plus size={16} />
            连接设备
          </button>
        </div>
      </div>
      {filter === 3 ? (
        <WallGrid showDevices={() => setFilter(1)} />
      ) : (
        <>
          <div className="search">
            <Search size={17} />
            <input
              placeholder="搜索设备名称、地址或 ID"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {list.some((d) => d.paired) && (
            <p className="tiny probe-hint">
              点击「已配对」检查在线状态。SSH 检查需要密钥或代理登录，未确认时仍可手动连接。
            </p>
          )}
          <div className="device-list">
            {list.map((d) => (
              <DeviceRow key={d.id} d={d} />
            ))}
          </div>
          {!list.length && (
            <Empty
              icon={<Monitor size={30} />}
              title={query || filter ? '没有匹配的设备' : '添加第一台设备'}
              text="首次连接需要对方的设备 ID 和一次性配对码。"
              action={
                <button className="btn secondary" onClick={() => setPage('home')}>
                  去连接
                </button>
              }
            />
          )}
        </>
      )}
    </>
  )
}

function WallTile({ entry }: { entry: WallEntry }) {
  const { s } = useApp()
  const [frame, setFrame] = useState('')
  const name = s.devices.find((d) => d.id === entry.id)?.alias || entry.peer
  useEvent('wall-image', (v) => {
    if (!entry.paused && entry.key === v.key) setFrame(v.frame)
  })
  useEffect(() => {
    if (entry.paused) setFrame('')
  }, [entry.paused])
  return (
    <button
      className="card wall-tile"
      onClick={() => run('wall-focus', entry.key)}
      title={'打开 ' + name + ' 的控制窗口'}
    >
      <div className="wall-display">
        {entry.paused ? (
          <>
            <Pause size={19} />
            对方已暂停共享
          </>
        ) : frame ? (
          <img alt={name + ' 的远程画面'} src={frame} />
        ) : (
          <>
            <LoaderCircle className="spin" size={17} />
            等待远程画面…
          </>
        )}
      </div>
      <div className="row">
        <Os os={entry.os} size={16} />
        <b className="grow truncate">{name}</b>
        <span>
          {entry.mode === 'ssh' ? 'SSH' : '直连'} · {entry.control ? '可控制' : '仅观看'}
        </span>
        <ArrowUpRight size={17} />
      </div>
    </button>
  )
}
function WallGrid({ showDevices }: { showDevices: () => void }) {
  const { s } = useApp()
  const active = s.wall
    .filter((v) => !v.paused)
    .map((v) => v.key)
    .join('|')
  useEffect(() => {
    if (!active) return
    const refresh = () => {
      void api.call('wall-refresh').catch(() => {})
    }
    refresh()
    const id = window.setInterval(refresh, 1250)
    return () => clearInterval(id)
  }, [active])
  if (!s.wall.length)
    return (
      <Empty
        icon={<LayoutGrid size={30} />}
        title="还没有连接的桌面"
        text="在已配对的设备旁点「在独立窗口连接」，回到这里可以一起查看。仅文件连接不会显示。"
        action={
          <button className="btn secondary" onClick={showDevices}>
            查看已配对设备
          </button>
        }
      />
    )
  return (
    <>
      <p className="tiny wall-note">只预览已连接的桌面，约每秒更新一次。点击画面切换到控制窗口。</p>
      <div className="wall-grid">
        {s.wall.map((entry) => (
          <WallTile key={entry.key} entry={entry} />
        ))}
      </div>
    </>
  )
}

export function IncomingModal() {
  const { s } = useApp()
  const d = s.incoming!
  const [remember, setRemember] = useState(false)
  const [grants, setGrants] = useState<Capabilities>({
    control: !d.viewOnly && !d.onlyFiles,
    files: d.onlyFiles,
    clipboard: false,
    audio: false,
  })
  const now = useNow()
  const approve = (allow: boolean) =>
    run('approval', { fingerprint: d.fingerprint, allow, grants, remember })
  return (
    <Modal title={d.onlyFiles ? '收到文件传输请求' : '收到远程连接请求'} close={() => approve(false)}>
      <div className="identity-line">
        <span className="computer-icon">
          <Os os={d.os} />
        </span>
        <div>
          <h3>{d.name}</h3>
          <p className="mono">{formatId(d.id)}</p>
        </div>
      </div>
      <p className="tiny">核对主控机上的设备 ID，确认是你信任的电脑。来源地址 {d.origin}</p>
      <h4>授予权限</h4>
      {!d.onlyFiles && <p>接受后对方可以查看电脑屏幕，其他权限可单独选择。</p>}
      <Grants value={grants} set={setGrants} filesOnly={d.onlyFiles} viewOnly={d.viewOnly} />
      {grants.files && <p className="tiny wrap">共享目录可读写　{s.preferences.share}</p>}
      {grants.control && (
        <Tip warning>对方可以用键鼠操作整个桌面，包括打开应用、访问文件和改变系统设置。</Tip>
      )}
      <label className="check permanent">
        <input
          data-testid="remember"
          type="checkbox"
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
        />
        {s.access.display === 'prompt' && !d.onlyFiles
          ? '信任此电脑，今后免配对。Wayland 仍需现场授权'
          : '信任此电脑，今后允许无人值守连接'}
      </label>
      <p className="tiny">
        {remember ? '以后可在「设置 → 已授权设备」中撤销。' : '仅同意本次请求，下次仍需重新配对。'}
      </p>
      <div className="modal-actions">
        <span className="left tiny">{Math.max(0, Math.ceil((d.expires - now) / 1000))} 秒后自动拒绝</span>
        <button className="btn outline" onClick={() => approve(false)}>
          拒绝
        </button>
        <button className="btn primary" data-testid="approve" onClick={() => approve(true)}>
          {remember ? '配对并连接' : '同意本次'}
        </button>
      </div>
    </Modal>
  )
}
