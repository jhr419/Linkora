import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Check, Copy, Monitor, X, Info, LoaderCircle } from 'lucide-react'
import { Settings, Target, ShellDef, Transfer, Listing, errText, Capabilities } from '../shared/model'

export const api = window.linkora
export type Page =
  'home' | 'devices' | 'files' | 'terminal' | 'forward' | 'log' | 'settings' | 'help' | 'watch'
export type ContextType = {
  s: Settings
  page: Page
  setPage: (next: Page) => void
  notify: (text: string) => void
  connect: (target: Target) => void
  openShell: (def: Omit<ShellDef, 'id'>) => void
  pickDevice: (target: Target) => void
  rows: Transfer[]
  listing?: Listing
  clearFinished: () => void
}
export const Context = createContext<ContextType>(null!)
export const useApp = () => useContext(Context)
export function errorMessage(e: unknown) {
  return errText(e)
    .replace(/^.*?Error invoking remote method '[^']+': (?:Error: )?/, '')
    .replace(/^Error:\s*/, '')
}
export function notify(msg: string) {
  window.dispatchEvent(new CustomEvent('notify', { detail: msg }))
}
export function run(cmd: string, data?: any, success?: string) {
  return api
    .call(cmd, data)
    .then((r) => {
      if (success) notify(success)
      return r
    })
    .catch((e) => {
      notify(errorMessage(e))
    })
}
export function useEvent(name: string, callback: (value: any) => void) {
  const ref = useRef(callback)
  ref.current = callback
  useEffect(() => api.on(name, (v: any) => ref.current(v)), [name])
}
export function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const n = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(n)
  }, [])
  return now
}
export function moment(time: number) {
  const d = new Date(time)
  return (
    (d.toDateString() === new Date().toDateString()
      ? '今天'
      : d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日') +
    ' ' +
    d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  )
}
export function CopyButton({
  value,
  title = '复制',
  invite = false,
}: {
  value?: string
  title?: string
  invite?: boolean
}) {
  const [copied, set] = useState(false)
  return (
    <button
      type="button"
      className="icon-btn"
      title={title}
      aria-label={title}
      onClick={() => {
        api
          .call(invite ? 'copy-invite' : 'copy', value)
          .then(() => {
            set(true)
            setTimeout(() => set(false), 1500)
            notify(invite ? '邀请已复制，请通过可信渠道发送给自己的另一台电脑' : '已复制')
          })
          .catch((e) => notify(errorMessage(e)))
      }}
    >
      {copied ? <Check size={16} /> : <Copy size={16} />}
    </button>
  )
}
export function Switch({
  on,
  change,
  disabled = false,
  label,
}: {
  on: boolean
  change: (val: boolean) => void
  disabled?: boolean
  label: string
}) {
  return (
    <button
      type="button"
      aria-label={label}
      role="switch"
      aria-checked={on}
      className={'switch ' + (on ? 'on' : '')}
      disabled={disabled}
      onClick={() => change(!on)}
    >
      <span />
    </button>
  )
}
export function Os({ os, size = 23 }: { os: string; size?: number }) {
  if (os === 'darwin')
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-label="macOS">
        <path d="M16.7 1c.4 2.5-1.6 5.2-4.3 5.1C12.1 3.8 14.4 1.3 16.7 1m4 16.3c-.6 1.7-2.7 5.3-4.7 5.4-1.3.1-1.8-.8-3.8-.8-1.8 0-2.5.9-3.7.8-2.3-.1-6-5.3-6-10.2 0-4.3 3.3-6.7 6.2-6.3 1.3.2 2.3 1 3.4 1 1 0 2.7-1.2 4.5-1 1.9.1 3.4.9 4.3 2.3-4.5 2.6-3.5 7.2-.2 8.8Z" />
      </svg>
    )
  if (os === 'win32')
    return (
      <svg viewBox="0 0 21 21" width={size} height={size} fill="currentColor" aria-label="Windows">
        <path d="M1 1h9v9H1zm10 0h9v9h-9zM1 11h9v9H1zm10 0h9v9h-9z" />
      </svg>
    )
  return <Monitor size={size} aria-label="Linux" />
}
export function Modal({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: React.ReactNode
  close?: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    d?.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close?.()
      }}
      className={'modal ' + (wide ? 'large' : '')}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        {close && (
          <button type="button" className="icon-btn" aria-label="关闭" onClick={close}>
            <X size={19} />
          </button>
        )}
      </div>
      {children}
    </dialog>
  )
}
export const abilityNames: Record<keyof Capabilities, string> = {
  control: '键盘与鼠标',
  clipboard: '文本剪贴板',
  files: '双向文件传输',
  audio: '系统声音',
}
export function Grants({
  value,
  set,
  filesOnly,
  viewOnly,
}: {
  value: Capabilities
  set: (v: Capabilities) => void
  filesOnly?: boolean
  viewOnly?: boolean
}) {
  const { s } = useApp()
  const silent = s.virtual && !s.virtualAudio
  return (
    <div className="grant-grid">
      {(Object.keys(abilityNames) as (keyof Capabilities)[]).map((k) => (
        <label className="check" key={k}>
          <input
            type="checkbox"
            checked={!!value[k] && !(silent && k === 'audio')}
            disabled={!!filesOnly || (viewOnly && k === 'control') || (silent && k === 'audio')}
            onChange={(e) => set({ ...value, [k]: e.target.checked })}
          />
          {silent && k === 'audio' ? '独立音频不可用' : abilityNames[k]}
        </label>
      ))}
    </div>
  )
}
export function Waiting({ text }: { text: string }) {
  return (
    <div className="waiting">
      <LoaderCircle className="spin" size={20} />
      {text}
    </div>
  )
}
export function Tip({ children, warning = false }: { children: React.ReactNode; warning?: boolean }) {
  return (
    <div className={'tip ' + (warning ? 'warning' : '')}>
      <Info size={15} />
      <div>{children}</div>
    </div>
  )
}
export function Empty({
  icon,
  title,
  text,
  action,
}: {
  icon: React.ReactNode
  title: string
  text: string
  action?: React.ReactNode
}) {
  return (
    <div className="empty">
      <span className="empty-icon">{icon}</span>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  )
}
export function Aliases() {
  const { s } = useApp()
  return (
    <datalist id="aliases">
      {s.sshHosts.map((a) => (
        <option value={a} key={a} />
      ))}
    </datalist>
  )
}
