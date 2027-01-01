import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, Socket } from 'node:net'
import { capabilities, cleanId, errText, inviteString, type Settings } from '../shared/model'

export type HostMode = 'desktop' | 'virtual'
type Runtime = {
  mode: HostMode
  desktopSession?: 'ubuntu' | 'openbox'
  managed: boolean
  display: string
  state: () => Settings
  // Bound to the primary window. No remote arguments are forwarded to the IPC dispatcher.
  call: (action: string, value?: unknown) => Promise<unknown>
  quit: () => void
}

function peerId(value: unknown) {
  const id = cleanId(typeof value === 'string' ? value : '')
  if (!/^[A-F0-9]{20}$/.test(id)) throw Error('请输入完整的 20 位设备 ID')
  return id
}

function summary(env: Runtime) {
  const s = env.state()
  const p = s.preferences
  const d = s.session?.role === 'host' ? s.session : undefined
  const request = s.incoming
  return {
    running: true,
    version: s.version,
    mode: env.mode,
    desktopSession: env.desktopSession,
    managed: env.managed,
    display: env.display,
    access: s.access,
    id: s.identity,
    locked: s.locked,
    hasPasscode: p.deviceLock,
    protected: s.vault === 'system',
    audioAvailable: !s.virtual || s.virtualAudio === true,
    bind: p.bind,
    port: p.port,
    enabled: p.enabled,
    listening: s.listening,
    error: s.listenError || '',
    autoStart: p.autoStart,
    standby: p.standby,
    webrtc: p.allowRtc,
    busy: !!s.session || !!s.controlWindows,
    connected: !!d,
    ...(s.locked
      ? {}
      : {
          name: p.name,
          share: p.share,
          trustedCount: s.trusted.length,
          invitationExpires: s.expires,
          pending: request
            ? {
                name: request.name,
                id: request.id,
                os: request.os,
                onlyFiles: request.onlyFiles,
                viewOnly: request.viewOnly,
                expires: request.expires,
              }
            : null,
          session: d
            ? {
                id: d.id,
                name: d.peer,
                mode: d.mode,
                grants: d.grants,
                paired: d.paired,
                onlyFiles: d.onlyFiles,
                paused: d.sharingPaused,
              }
            : null,
        }),
  }
}

// Allow only local host management. No arbitrary paths, remote terminal, clipboard,
// synthetic input, device keys or generic IPC transport are exposed on this channel.
export async function administer(env: Runtime, req: Record<string, unknown>) {
  const { action } = req
  if (req.api !== 1 || typeof action !== 'string') throw Error('命令行协议版本不符')
  const { call, state } = env
  const s = state()
  if (action === 'status') return summary(env)
  if (action === 'stop') {
    await call('host', false)
    return summary(env)
  }
  if (action === 'disconnect') {
    if (s.session?.role !== 'host') throw Error('当前没有被控会话')
    await call('disconnect')
    return summary(env)
  }
  if (action === 'unlock') {
    if (s.locked) await call('unlock', req.pass)
    return summary(env)
  }
  if (s.locked) throw Error('管理界面已锁定，请执行 linkora-host unlock 并输入本机安全码解锁')
  switch (action) {
    case 'start': {
      const p = s.preferences
      const bind = req.bind ?? p.bind
      const port = req.port ?? p.port
      if (
        typeof bind !== 'string' ||
        !s.addresses.some((a) => a.address === bind) ||
        ['0.0.0.0', '::'].includes(bind)
      )
        throw Error('只可绑定当前网卡的具体 IP。用 addresses 查看可用地址')
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535)
        throw Error('端口范围为 1024 到 65535')
      if (bind !== '127.0.0.1' && !s.listening && !req.bind)
        throw Error('上次为网卡直连。请显式给出 --bind IP，或使用 --bind 127.0.0.1 切回 SSH')
      if (p.bind !== bind || p.port !== port) await call('settings', { ...p, bind, port })
      if (!s.listening) await call('host', true)
      break
    }
    case 'addresses':
      return s.addresses
    case 'invite': {
      await call('pair-code', true)
      const { pin, expires, identity, preferences: p } = state()
      if (!pin || !expires) throw Error('生成邀请失败')
      return { invite: inviteString(identity, pin, p.bind, p.port), expires, id: identity }
    }
    case 'cancel-invite': {
      if (req.expires !== undefined && s.expires !== req.expires) break
      await call('pair-code', false)
      break
    }
    case 'approve': {
      const incoming = s.incoming
      if (
        !incoming ||
        incoming.expires <= Date.now() ||
        (req.expires !== undefined && incoming.expires !== req.expires)
      )
        throw Error('没有对应的待批准连接，或请求已过期')
      if (peerId(req.id) !== incoming.id) throw Error('设备 ID 与请求不符，未授予权限')
      const grants = capabilities(req.grants)
      if (grants.audio && s.virtual && !s.virtualAudio)
        throw Error('虚拟桌面的独立音频服务不可用。请去掉 --audio 后再批准')
      if (incoming.onlyFiles && !grants.files) throw Error('对方请求仅传文件。确认后请使用 --files 批准')
      if (incoming.onlyFiles && (grants.audio || grants.clipboard || grants.control))
        throw Error('仅传文件时只能指定 --files')
      if (incoming.viewOnly && grants.control) throw Error('对方请求仅观看，不能授予键鼠权限')
      await call('approval', {
        allow: true,
        fingerprint: incoming.fingerprint,
        grants,
        remember: req.remember === true,
      })
      const info = state().session
      if (info?.role !== 'host' || info.fingerprint !== incoming.fingerprint)
        throw Error('连接未建立，请检查被控端状态')
      break
    }
    case 'deny':
      if (!s.incoming || (req.expires !== undefined && s.incoming.expires !== req.expires))
        throw Error('没有对应的待批准连接')
      await call('approval', { allow: false })
      break
    case 'devices':
      return s.trusted.map(({ name, id, os, grants, filesOnlyGrant, lastSeen }) => ({
        name,
        id,
        os,
        grants,
        onlyFiles: !!filesOnlyGrant,
        lastSeen,
      }))
    case 'revoke': {
      const id = peerId(req.id)
      const matches = s.trusted.filter((t) => t.id === id)
      if (matches.length !== 1) throw Error('找不到唯一的授权记录，请核对设备 ID')
      await call('trust', { fingerprint: matches[0].fingerprint })
      break
    }
    case 'lock':
      await call('lock')
      break
    case 'passcode': {
      if (s.session || s.controlWindows || s.incoming) throw Error('请先断开会话并关闭待处理请求和独立窗口')
      if (req.remove === true) {
        if (req.pass !== undefined || !s.preferences.deviceLock) throw Error('请核对当前安全码设置')
        await call('passcode', '')
      } else {
        if (typeof req.pass !== 'string' || req.pass.length < 6 || req.pass.length > 128)
          throw Error('本机安全码长度应为 6 至 128 位')
        await call('passcode', req.pass)
      }
      break
    }
    case 'option': {
      if (typeof req.value !== 'boolean') throw Error('请给出 on 或 off')
      if (req.key !== 'standby' && req.key !== 'allowRtc' && req.key !== 'autoStart')
        throw Error('不支持的选项')
      if (req.key === 'autoStart' && env.mode === 'virtual') throw Error('虚拟桌面请使用用户服务管理启动')
      await call('settings', { ...s.preferences, [req.key]: req.value })
      break
    }
    case 'shutdown': {
      if (req.confirm !== true || !env.managed) throw Error('只可明确确认后关闭由命令行启动的实例')
      if (s.session || s.controlWindows || s.incoming) throw Error('请先结束会话并关闭待处理请求和独立窗口')
      await call('host', false)
      env.quit()
      break
    }
    default:
      throw Error('不支持此被控端命令')
  }
  return summary(env)
}

const LIMIT = 4096

// The Electron single-instance lock is held for this exact profile before binding.
// Ownership and mode on the *directory* protect the socket even during creation.
export async function serveAdmin(
  profile: string,
  run: (message: Record<string, unknown>) => Promise<unknown>,
) {
  const dir = join(profile, '.host')
  const file = join(dir, 'control.sock')
  if (Buffer.byteLength(file) > 106) throw Error('配置目录路径过长，无法创建本机管理套接字')
  const uid = process.getuid?.()
  if (uid === undefined || uid === 0) throw Error('请作为普通 Linux 用户启动')
  mkdirSync(dir, { mode: 0o700, recursive: true })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== uid || stat.mode & 0o077)
    throw Error('管理目录必须归当前用户且权限为 0700')
  const previous = lstatSync(file, { throwIfNoEntry: false })
  if (previous) {
    if (!previous.isSocket() || previous.uid !== uid) throw Error('管理套接字路径已被占用，未覆盖')
    unlinkSync(file)
  }
  let closing = false
  const sockets = new Set<Socket>()
  const server = createServer((s) => {
    if (closing) {
      s.destroy()
      return
    }
    sockets.add(s)
    s.once('close', () => sockets.delete(s))
    s.on('error', () => s.destroy())
    s.setTimeout(5000, () => s.destroy())
    const timer = setTimeout(() => s.destroy(), 10000)
    s.once('close', () => clearTimeout(timer))
    let line = Buffer.alloc(0)
    let received = false
    s.on('data', async (chunk: Buffer) => {
      if (received || line.length + chunk.byteLength > LIMIT) {
        s.destroy()
        return
      }
      line = Buffer.concat([line, chunk])
      const n = line.indexOf(10)
      if (n < 0) return
      received = true
      s.pause()
      try {
        if (n !== line.length - 1 || closing) throw Error('每次只接受一个命令')
        const message = JSON.parse(line.subarray(0, n).toString('utf8'))
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw Error('请求格式无效')
        const result = await run(message)
        s.end(JSON.stringify({ ok: true, result }) + '\n', () => s.destroy())
      } catch (e) {
        s.end(
          JSON.stringify({
            ok: false,
            error: e instanceof SyntaxError ? '请求格式无效' : errText(e).slice(0, 260),
          }) + '\n',
          () => s.destroy(),
        )
      } finally {
        line.fill(0)
      }
    })
  })
  server.maxConnections = 12
  const close = () => {
    if (closing) return
    closing = true
    for (const s of sockets) s.destroy()
    server.close()
  }
  await new Promise<void>((resolve, reject) => {
    const fail = (e: Error) => {
      close()
      reject(e)
    }
    server.once('error', fail)
    server.listen(file, () => {
      try {
        chmodSync(file, 0o600)
        server.off('error', fail)
        server.on('error', close)
        resolve()
      } catch (err) {
        fail(err as Error)
      }
    })
  })
  return close
}
