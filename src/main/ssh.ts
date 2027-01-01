import type { IPty } from '@lydell/node-pty'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Socket, connect, createServer, isIPv4, isIPv6 } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { Route, ShellDef, TerminalEvent } from '../shared/model'
import { magic } from './wake'
import { validPort, validAddress } from './connection'

// Windows ConPTY starts a worker and can fork a helper script. Both need real
// filesystem paths. On macOS/Linux node-pty resolves its own spawn-helper.
function terminalModule(): typeof import('@lydell/node-pty') {
  const base =
    process.platform === 'win32' && __dirname.endsWith(join('app.asar', 'dist'))
      ? join(process.resourcesPath, 'app.asar.unpacked')
      : __dirname
  return createRequire(join(base, 'entry.cjs'))('@lydell/node-pty')
}

export function sshPath() {
  return process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh'
}
export function checkSSH(address: unknown, port: unknown) {
  if (typeof address !== 'string' || address.length > 300) throw Error('请填写 SSH 目标')
  const seg = address.split('@')
  if (
    seg.length > 2 ||
    (seg.length === 2 && !/^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(seg[0])) ||
    !validAddress(seg.at(-1))
  )
    throw Error('SSH 目标应为 用户名@主机、IP 或 SSH 配置别名')
  if (port !== 0 && !validPort(port)) throw Error('SSH 端口无效，留空可使用现有配置')
}
// Show only literal Host aliases. Do not parse key files, Include, Match exec or credentials.
export function readAliases(path = join(homedir(), '.ssh', 'config')) {
  try {
    const config = readFileSync(path, 'utf8')
    const hosts = new Set<string>()
    for (const m of config.matchAll(/^\s*host[ \t=]+([^\r\n#]+)/gim)) {
      for (const h of m[1].trim().split(/\s+/)) if (validAddress(h)) hosts.add(h)
    }
    return Array.from(hosts).slice(0, 150)
  } catch {
    return []
  }
}
export function sshArgs(def: ShellDef) {
  checkSSH(def.address, def.sshPort)
  const args = [
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ConnectTimeout=15',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    '-o',
    'PermitLocalCommand=no',
  ]
  if (def.sshPort) args.push('-p', String(def.sshPort))
  if (def.kind === 'terminal') args.push('-tt')
  else if (def.kind === 'wake') {
    // Only this fixed utility is allowed. Validate and re-encode all command arguments,
    // as OpenSSH delegates the remote command to the remote account's shell.
    const broadcast = def.broadcast || '255.255.255.255'
    if (!isIPv4(broadcast)) throw Error('请填写 IPv4 广播地址')
    const mac = Array.from(magic(def.mac || '').subarray(6, 12), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join(':')
    return [
      ...args,
      '-T',
      '-o',
      'EscapeChar=none',
      '--',
      def.address,
      '/usr/bin/wakeonlan',
      '-i',
      broadcast,
      '-p',
      '9',
      mac,
    ]
  } else {
    const h = def.remoteHost || '127.0.0.1'
    if (!validPort(def.localPort) || !validPort(def.remotePort) || !validAddress(h))
      throw Error('请检查转发地址和端口')
    args.push(
      '-N',
      '-T',
      '-o',
      'EscapeChar=none',
      '-o',
      'ExitOnForwardFailure=yes',
      '-L',
      '127.0.0.1:' + def.localPort + ':' + (isIPv6(h) ? '[' + h + ']' : h) + ':' + def.remotePort,
    )
  }
  args.push('--', def.address)
  return args
}
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const address = s.address()
      const port = typeof address === 'object' && address?.port
      s.close(() => (port ? resolve(port) : reject(Error('无法分配本地端口'))))
    })
  })
}
function tryOpen(port: number, signal: AbortSignal): Promise<Socket | undefined> {
  return new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port, signal })
    s.on('error', () => {
      s.destroy()
      resolve(undefined)
    })
    s.once('connect', () => resolve(s))
  })
}
export type SshFault = 'trust' | 'access' | 'forward' | 'network' | 'config' | 'other'
// Keep only a category in memory. SSH password prompts, banners and server output
// go to the current terminal only. Never retry authentication or trust failures.
export function classifySsh(line: string): SshFault {
  if (
    /host key verification failed|remote host identification has changed|offending .{0,30}key|host key for .{1,250} has changed/i.test(
      line,
    )
  )
    return 'trust'
  if (
    /permission denied|authentication failed|too many authentication failures|bad passphrase|no supported authentication|incorrect passphrase|unprotected private key/i.test(
      line,
    )
  )
    return 'access'
  if (
    /administratively prohibited|forwarding failed|could not request local forwarding|cannot listen to port|address already in use/i.test(
      line,
    )
  )
    return 'forward'
  if (
    /bad configuration option|bad owner or permissions|bad port|invalid format|unknown option/i.test(line)
  )
    return 'config'
  if (
    /network is unreachable|no route to host|operation timed out|connection (?:timed out|refused|reset)|could not resolve hostname|temporary failure in name resolution|connection to .{1,254} port \d+ timed out/i.test(
      line,
    )
  )
    return 'network'
  return 'other'
}
const failText: Record<SshFault, string> = {
  trust: 'SSH 主机密钥未通过验证。请通过可信渠道核实主机指纹，确认后在系统 OpenSSH 中处理',
  access: 'SSH 身份验证失败。请检查账号、登录凭据和密钥代理',
  forward: 'SSH 端口转发未能建立。请检查本机端口占用和服务器的转发权限',
  network: 'SSH 目标暂时无法到达。请检查网络、地址、SSH 端口或跳板主机',
  config: 'OpenSSH 配置不可用。请检查系统 SSH 配置和文件权限',
  other: 'SSH 隧道未建立，请检查主机指纹、登录凭据和端口转发权限',
}
export class SshFailure extends Error {
  constructor(readonly fault: SshFault) {
    super(failText[fault])
  }
}
export class Shells {
  private procs = new Map<string, { pty: IPty; def: ShellDef }>()
  constructor(
    private event: (e: TerminalEvent) => void,
    private configFile?: string,
    private batchOnly = false,
  ) {}
  get size() {
    return this.procs.size
  }
  start(options: Omit<ShellDef, 'id'>, onFault?: (fault: SshFault) => void) {
    if (this.size >= 12) throw Error('同时最多打开 12 个 SSH 会话')
    const def = { ...options, id: randomUUID() }
    const args = sshArgs(def)
    if (this.batchOnly) args.unshift('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes')
    if (this.configFile) args.unshift('-F', this.configFile)
    const binary = sshPath()
    if (!existsSync(binary)) throw Error('未找到系统 OpenSSH 客户端，请先安装 OpenSSH Client')
    const proc = terminalModule().spawn(binary, args, {
      name: 'xterm-256color',
      cwd: homedir(),
      cols: 90,
      rows: 28,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        TERM_PROGRAM: 'Linkora',
        COLORTERM: 'truecolor',
        LANG: process.env.LANG || 'en_US.UTF-8',
      },
    })
    this.procs.set(def.id, { def, pty: proc })
    this.event({ type: 'open', id: def.id, def })
    proc.onData((data) => {
      if (onFault) {
        const problem = classifySsh(data.slice(-4096))
        if (problem !== 'other') onFault(problem)
      }
      this.event({ type: 'data', id: def.id, data })
    })
    proc.onExit((e) => {
      this.procs.delete(def.id)
      this.event({ type: 'exit', id: def.id, exitCode: e.exitCode })
    })
    return def.id
  }
  async tunnel(target: Route, signal: AbortSignal) {
    const port = await freePort()
    signal.throwIfAborted()
    let fault: SshFault = 'other'
    const id = this.start(
      {
        address: target.address,
        sshPort: target.sshPort,
        kind: 'tunnel',
        localPort: port,
        remoteHost: target.sshTarget || '127.0.0.1',
        remotePort: target.port,
      },
      (reason) => {
        if (fault === 'other' || fault === 'network') fault = reason
      },
    )
    try {
      const end = Date.now() + 120000
      while (Date.now() < end) {
        signal.throwIfAborted()
        if (!this.procs.has(id)) throw new SshFailure(fault)
        const socket = await tryOpen(port, signal)
        if (socket) return { socket, id }
        await delay(180, undefined, { signal })
      }
      throw Error('无法在两分钟内建立 SSH 隧道')
    } catch (e) {
      this.close(id)
      throw e
    }
  }
  write(id: string, data: unknown) {
    if (typeof data === 'string' && data.length <= 65536) this.procs.get(id)?.pty.write(data)
  }
  resize(id: string, cols: number, rows: number) {
    if (
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols < 2 ||
      rows < 2 ||
      cols > 1000 ||
      rows > 500
    )
      return
    try {
      this.procs.get(id)?.pty.resize(cols, rows)
    } catch {}
  }
  close(id: string) {
    const proc = this.procs.get(id)
    if (proc) {
      this.procs.delete(id)
      try {
        proc.pty.kill()
      } catch {}
    }
  }
  destroy() {
    for (const id of this.procs.keys()) this.close(id)
  }
}
