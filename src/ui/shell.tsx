import React, { useState, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { ArrowRight, ArrowRightLeft, KeyRound, SquareTerminal, X } from 'lucide-react'
import { ShellDef, TerminalEvent } from '../shared/model'
import { api, run, useApp, Modal, Tip, Empty, Waiting } from './util'

type Tab = { def: ShellDef; term: Terminal; fit: FitAddon; element: HTMLDivElement; done: boolean }
let tabs: Tab[] = []
const listeners = new Set<() => void>()
const refresh = () => {
  tabs = [...tabs]
  listeners.forEach((f) => f())
}
const subscribe = (callback: () => void) => {
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
  }
}
const get = () => tabs
const useTabs = () => useSyncExternalStore(subscribe, get)
function dispose(tab: Tab) {
  if (!tab.done) void run('shell-close', tab.def.id)
  tab.term.dispose()
  tab.element.remove()
  tabs = tabs.filter((t) => t !== tab)
  refresh()
}
api.on('terminal', (event: TerminalEvent) => {
  if (event.type === 'open' && event.def) {
    const term = new Terminal({
      cursorBlink: true,
      scrollback: 4000,
      fontSize: 13,
      lineHeight: 1.24,
      fontFamily: '"SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
      allowProposedApi: false,
      allowTransparency: false,
      convertEol: false,
      theme: {
        background: '#101828',
        foreground: '#e2eaf8',
        cursor: '#8ce9d3',
        selectionBackground: '#2d4866',
        blue: '#82aaff',
        green: '#8fe2c0',
        red: '#ff8693',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const element = document.createElement('div')
    element.className = 'term-inner'
    term.onData((data) => api.terminal(event.id, data))
    term.onResize(({ cols, rows }) => void run('shell-resize', { id: event.id, cols, rows }))
    tabs.push({ def: event.def, term, fit, element, done: false })
    refresh()
    return
  }
  const tab = tabs.find((t) => t.def.id === event.id)
  if (!tab) return
  if (event.type === 'data' && event.data) tab.term.write(event.data)
  if (event.type === 'exit') {
    tab.done = true
    tab.term.writeln('\r\n\x1b[90m[SSH 已结束 · ' + event.exitCode + ']\x1b[0m')
    if (tab.def.kind === 'tunnel' && event.exitCode === 0) {
      dispose(tab)
      return
    }
    refresh()
  }
})
export function clearTunnels() {
  for (const t of tabs.filter((t) => t.def.kind === 'tunnel' && t.done)) dispose(t)
}
function Console({ tab }: { tab: Tab }) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!root.current) return
    const el = root.current
    el.appendChild(tab.element)
    if (!tab.term.element) tab.term.open(tab.element)
    const fit = () => {
      if (el.clientWidth > 90 && el.clientHeight > 30) {
        try {
          tab.fit.fit()
        } catch {}
      }
    }
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    fit()
    tab.term.focus()
    return () => {
      observer.disconnect()
      tab.element.remove()
    }
  }, [tab])
  return <div className="terminal" data-testid="terminal-canvas" ref={root} />
}
export function Pending({ stage }: { stage: string }) {
  const all = useTabs()
  const tunnel = all.filter((t) => t.def.kind === 'tunnel').at(-1)
  const isSSH = stage === 'ssh'
  return (
    <Modal
      title={
        isSSH
          ? '建立 SSH 隧道'
          : stage === 'retry'
            ? '网络连接中断'
            : stage === 'waiting'
              ? '等待被控机同意'
              : '验证设备身份'
      }
      wide={isSSH}
    >
      {isSSH ? (
        <>
          <p>使用系统 OpenSSH 登录。首次连接请核对主机指纹，密码输入时没有回显。</p>
          <div className="tunnel-box">
            {tunnel ? <Console tab={tunnel} /> : <Waiting text="正在打开 SSH…" />}
          </div>
        </>
      ) : (
        <Waiting
          text={
            stage === 'retry'
              ? '即将重新连接已配对的电脑，最多尝试四次。'
              : stage === 'waiting'
                ? '请在目标电脑核对设备 ID 和访问权限。'
                : '正在核对证书与连接权限…'
          }
        />
      )}
      <div className="modal-actions">
        <button className="btn outline" onClick={() => run('cancel')}>
          取消连接
        </button>
      </div>
    </Modal>
  )
}
export function ShellPanel({
  forward,
  selectedId,
  setSelectedId,
}: {
  forward: boolean
  selectedId: string
  setSelectedId: (v: string) => void
}) {
  const { s, openShell } = useApp()
  const all = useTabs().filter((t) =>
    forward ? t.def.kind === 'forward' : t.def.kind === 'terminal' || t.def.kind === 'wake',
  )
  const active = all.find((t) => t.def.id === selectedId) || all.at(-1)
  const [address, setAddr] = useState(s.devices.find((d) => d.mode === 'ssh')?.address || '')
  const [port, setPort] = useState('')
  const [local, setLocal] = useState('8080')
  const [remote, setRemote] = useState('3000')
  const [dest, setDest] = useState('127.0.0.1')
  const [tips, setTips] = useState(false)
  useEffect(() => {
    const prefill = (event: Event) => setAddr((event as CustomEvent).detail)
    window.addEventListener('terminal-prefill', prefill)
    return () => window.removeEventListener('terminal-prefill', prefill)
  }, [])
  function open(e: React.FormEvent) {
    e.preventDefault()
    openShell({
      kind: forward ? 'forward' : 'terminal',
      address: address.trim(),
      sshPort: Number(port),
      ...(forward ? { remotePort: Number(remote), remoteHost: dest.trim(), localPort: Number(local) } : {}),
    })
  }
  const closed = active?.done
  return (
    <div className="terminal-panel">
      <form className="card ssh-card" onSubmit={open}>
        <div className="between">
          <h3>{forward ? '新建 TCP 端口映射' : '新建终端会话'}</h3>
          <button type="button" className="link subtle" onClick={() => setTips(!tips)}>
            <KeyRound size={14} />
            连接说明
          </button>
        </div>
        <div className="ssh-form">
          <label className="field grow">
            <span>SSH 主机</span>
            <input
              required
              value={address}
              aria-label="终端 SSH 主机"
              data-testid="terminal-address"
              list="aliases"
              autoComplete="off"
              onChange={(e) => setAddr(e.target.value)}
              placeholder="用户名@主机 或 SSH 别名"
            />
          </label>
          <label className="field port">
            <span>SSH 端口</span>
            <input
              type="number"
              min="1"
              max="65535"
              placeholder="按配置"
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </label>
          {!forward && (
            <button className="btn primary" data-testid="start-shell" disabled={!s.ssh}>
              <SquareTerminal size={16} />
              打开终端
            </button>
          )}
        </div>
        {forward && (
          <div className="ssh-form">
            <label className="field port">
              <span>本地端口</span>
              <input
                required
                type="number"
                min="1"
                max="65535"
                aria-label="本地端口"
                value={local}
                onChange={(e) => setLocal(e.target.value)}
              />
            </label>
            <ArrowRight className="inline-icon" size={17} />
            <label className="field grow">
              <span>远端主机</span>
              <input
                required
                aria-label="远端主机"
                value={dest}
                onChange={(e) => setDest(e.target.value)}
              />
            </label>
            <label className="field port">
              <span>目标端口</span>
              <input
                required
                type="number"
                min="1"
                max="65535"
                aria-label="目标端口"
                value={remote}
                onChange={(e) => setRemote(e.target.value)}
              />
            </label>
            <button className="btn primary" data-testid="start-forward" disabled={!s.ssh}>
              开始映射
            </button>
          </div>
        )}
        {!s.ssh && <Tip warning>需要安装系统 OpenSSH 客户端。</Tip>}
        {tips && (
          <Tip>
            直接使用系统 SSH 配置、密钥和代理。主机指纹确认和密码输入在下方终端完成。
            {forward
              ? '映射仅监听本机 127.0.0.1。关闭标签页即停止转发。'
              : '切换页面不会中断任务。如需断网后继续执行，可在远端使用 tmux。'}
          </Tip>
        )}
      </form>
      {!!active ? (
        <div className="term-shell">
          <div className="term-tabs">
            {all.map((t, i) => (
              <div key={t.def.id} className={'term-tab ' + (t === active ? 'active' : '')}>
                <button onClick={() => setSelectedId(t.def.id)}>
                  <span className={'dot ' + (t.done ? '' : 'connected')} />
                  {forward ? ':' + t.def.localPort : t.def.address + ' · ' + (i + 1)}
                </button>
                <button title="关闭会话" onClick={() => dispose(t)}>
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
          {forward && (
            <div className="tunnel-title">
              <span className="mono">
                127.0.0.1:{active.def.localPort} → {active.def.remoteHost}:{active.def.remotePort}
              </span>
              <span>{active.def.address}</span>
            </div>
          )}
          {active.def.kind === 'wake' && (
            <div className="tunnel-title">
              由 {active.def.address} 向 {active.def.mac} 发送唤醒包 · 发送成功后请检查设备是否上线
            </div>
          )}
          <Console tab={active} />
          <div className="term-footer">
            <span>
              {closed
                ? '会话已退出'
                : forward
                  ? 'SSH 进程运行中，请按上方提示完成登录'
                  : '系统 OpenSSH · ' + active.def.address}
            </span>
            <button onClick={() => active.term.clear()}>清屏</button>
            <button onClick={() => dispose(active)}>
              {closed ? '移除标签' : forward ? '停止映射' : '断开终端'}
            </button>
          </div>
        </div>
      ) : (
        <Empty
          icon={forward ? <ArrowRightLeft size={30} /> : <SquareTerminal size={30} />}
          title={forward ? '还没有映射' : '还没有终端会话'}
          text={
            forward
              ? '通过现有 SSH 主机将远端服务转发到本机，映射只在本机可用。'
              : '无需启动远程桌面。每个标签页使用独立的交互式 SSH 连接。'
          }
        />
      )}
    </div>
  )
}
