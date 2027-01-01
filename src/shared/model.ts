export const PORT = 47826
export const ALPN = 'linkora/1'
export const MAX_MEDIA = 12 * 1024 * 1024
export const MAX_TEXT = 256 * 1024
export type OS = 'darwin' | 'win32' | 'linux'
export type Mode = 'ssh' | 'direct'
export type ScreenInfo = {
  id: string
  name: string
  width: number
  height: number
  primary: boolean
  viewOnly?: boolean
}
export type ExtensionChoices = { outputs: string[]; modes: string[]; width: number; height: number }
export type LocalCheck = {
  screens: { name: string; status: 'ok' | 'dark' | 'empty' }[]
  input: string
}
export type ExtensionSummary = { output: string; width: number; height: number }
export type Capabilities = { control: boolean; files: boolean; clipboard: boolean; audio: boolean }
export const readOnly = (): Capabilities => ({
  control: false,
  files: false,
  clipboard: false,
  audio: false,
})
export type Route = {
  mode: Mode
  address: string
  port: number
  sshPort: number
  sshTarget?: string
}
export type Target = Route & {
  id: string
  pin?: string
  fingerprint?: string
  onlyFiles?: boolean
  viewOnly?: boolean
}
export type Device = Route & {
  id: string
  name: string
  alias?: string
  os: OS
  fingerprint: string
  lastSeen: number
  paired: boolean
  filesOnlyGrant?: boolean
  favorite?: boolean
  mac?: string
  broadcast?: string
  wakeHost?: string
}
export type Trusted = {
  id: string
  name: string
  os: OS
  fingerprint: string
  since: number
  lastSeen: number
  filesOnlyGrant?: boolean
  grants: Capabilities
}
export type Preferences = {
  name: string
  enabled: boolean
  bind: string
  port: number
  share: string
  autoStart: boolean
  standby: boolean
  allowRtc: boolean
  cover: boolean
  muteHost: boolean
  reconnect: boolean
  keepAwake: boolean
  lockOnEnd: boolean
  keepInTray: boolean
  deviceLock: boolean
  accelerator: string
}
export type Address = { name: string; address: string }
export type AuditEntry = { at: number; event: string; detail: string }
export type Quality = {
  width: number
  fps: number
  mbps: number
  codec: 'auto' | 'vp8' | 'h264' | 'vp9' | 'full'
  adaptive: boolean
}
export const defaultQuality: Quality = { width: 1920, fps: 30, mbps: 8, codec: 'auto', adaptive: true }
export type WallEntry = {
  key: string
  peer: string
  id: string
  mode: Mode
  control: boolean
  os: OS
  paused: boolean
}
export type Settings = {
  virtual?: boolean
  virtualAudio?: boolean
  extension?: ExtensionSummary
  canExtend: boolean
  wall: WallEntry[]
  auxiliary: boolean
  controlWindows: number
  identity: string
  fingerprint: string
  platform: OS
  softwareCanvas: boolean
  version: string
  addresses: Address[]
  preferences: Preferences
  listening: boolean
  listenError?: string
  pin?: string
  expires?: number
  devices: Device[]
  trusted: Trusted[]
  audit: AuditEntry[]
  incoming?: Incoming
  vault: 'system' | 'private'
  access: { display: string; input: string; info: string }
  ssh: boolean
  locked: boolean
  downloads: string
  hotkey: boolean
  session?: SessionInfo
  sshHosts: string[]
  canAutoStart: boolean
  canCover: boolean
  covered: boolean
}
export type Incoming = {
  id: string
  name: string
  os: OS
  fingerprint: string
  expires: number
  origin: string
  onlyFiles: boolean
  viewOnly: boolean
}
export type InputAvailability = 'prompt' | 'waiting' | 'ready' | 'denied'
export type SessionInfo = {
  inputState?: InputAvailability
  sid: string
  role: 'host' | 'viewer'
  allowRtc?: boolean
  peer: string
  id: string
  fingerprint: string
  os: OS
  paired: boolean
  mode: Mode
  grants: Capabilities
  filesOnlyGrant?: boolean
  onlyFiles: boolean
  screens: ScreenInfo[]
  sharingPaused: boolean
}
export type InputEventData =
  | { kind: 'key'; code: string; down: boolean }
  | { kind: 'move'; x: number; y: number; screen: string }
  | {
      kind: 'button'
      button: number
      down: boolean
      atPointer?: boolean
      x: number
      y: number
      screen: string
    }
  | { kind: 'wheel'; dx: number; dy: number }
  | { kind: 'release' }
  | { kind: 'relative'; dx: number; dy: number }
export type Transfer = {
  id: string
  name: string
  size: number
  progress: number
  direction: 'send' | 'receive'
  resumed: number
  status: 'queued' | 'hashing' | 'active' | 'complete' | 'canceled' | 'failed'
  error?: string
  speed: number
}
export type FileEntry = { name: string; folder: boolean; size: number; modified: number }
export type Listing = { path: string; entries: FileEntry[]; page?: number; pages?: number; error?: string }
export type ShellDef = {
  id: string
  address: string
  sshPort: number
  kind: 'terminal' | 'forward' | 'tunnel' | 'wake'
  mac?: string
  broadcast?: string
  localPort?: number
  remotePort?: number
  remoteHost?: string
}
export type TerminalEvent = {
  id: string
  type: 'open' | 'data' | 'exit'
  data?: string
  def?: ShellDef
  exitCode?: number
}
export type Packet = { t: string; [key: string]: any }
export type Bridge = {
  call: <T = any>(command: string, value?: any) => Promise<T>
  on: (name: string, handler: (data: any) => void) => () => void
  media: (sid: string, header: Packet, bytes: Uint8Array) => Promise<boolean>
  input: (sid: string, data: InputEventData) => void
  terminal: (id: string, data: string) => void
  drop: (files: File[], target: string) => Promise<any>
}
export function osName(os: string) {
  return os === 'darwin' ? 'macOS' : os === 'win32' ? 'Windows' : 'Linux'
}
export function formatId(id: string) {
  return id.match(/.{1,4}/g)?.join(' ') || id
}
export const cleanId = (id: string) => id.replace(/[\s:-]/g, '').toUpperCase()
export function cleanName(s: unknown, fallback = '未命名设备') {
  return typeof s === 'string' && s.trim()
    ? s
        .replace(/[\x00-\x1F\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .trim()
        .slice(0, 60) || fallback
    : fallback
}
export function cleanOS(os: unknown): OS {
  return os === 'darwin' || os === 'win32' ? os : 'linux'
}
export function capabilities(c: any): Capabilities {
  return {
    control: c?.control === true,
    clipboard: c?.clipboard === true,
    files: c?.files === true,
    audio: c?.audio === true,
  }
}
export function clamp(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}
export function cleanQuality(q: any): Quality {
  return {
    width: Math.round(clamp(q?.width, 480, 7680, 1920)),
    fps: Math.round(clamp(q?.fps, 5, 144, 30)),
    mbps: clamp(q?.mbps, 0.4, 200, 8),
    codec: ['vp8', 'vp9', 'h264', 'full'].includes(q?.codec) ? q.codec : 'auto',
    adaptive: q?.adaptive !== false,
  }
}
export function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
export function bytes(n: number) {
  if (n < 1024) return n + ' B'
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB'
  return (n / 1073741824).toFixed(2) + ' GB'
}
export function inviteString(id: string, pin: string, bind: string, port: number) {
  return (
    'linkora://' +
    cleanId(id) +
    '/' +
    pin +
    '?port=' +
    port +
    (bind !== '127.0.0.1' ? '&ip=' + encodeURIComponent(bind) : '')
  )
}
export function parseInvite(text: string): Partial<Target> | null {
  try {
    const url = new URL(text.trim())
    if (
      url.protocol !== 'linkora:' ||
      url.username ||
      url.password ||
      !/^\/\d{8}$/.test(url.pathname) ||
      !/^[a-f0-9]{20}$/i.test(url.hostname)
    )
      return null
    const port = Number(url.searchParams.get('port') || PORT)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    const ip = url.searchParams.get('ip')
    return {
      id: cleanId(url.hostname),
      pin: url.pathname.slice(1),
      port,
      ...(ip && /^[0-9a-f.:]{2,64}$/i.test(ip)
        ? { mode: 'direct' as const, address: ip }
        : { mode: 'ssh' as const }),
    }
  } catch {
    return null
  }
}
declare global {
  interface Window {
    linkora: Bridge
  }
}
