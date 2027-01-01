import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  screen,
  globalShortcut,
  safeStorage,
  dialog,
  clipboard,
  shell,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
} from 'electron'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { Host, Peer, checkTarget, dial, validPort, presence } from './connection'
import { openIdentity } from './identity'
import {
  addresses,
  extension,
  checkDesktop,
  accessStatus,
  monitorList,
  requestAccess,
  autostart,
  canAutoStart,
  CaptureGate,
} from './platform'
import { Curtain, canCover } from './curtain'
import { Profile, downloadBase } from './profile'
import { administer, serveAdmin } from './host-admin'
import { Desk } from './desk'
import { Wall } from './wall'
import { Shells, readAliases, sshPath, SshFailure } from './ssh'
import { wake } from './wake'
import {
  capabilities,
  cleanId,
  cleanName,
  Device,
  errText,
  OS,
  Preferences,
  Settings,
  Target,
  inviteString,
} from '../shared/model'

const platform = process.platform as OS
let softwareCanvas = platform === 'linux'
app.on('gpu-info-update', () => {
  const features = app.getGPUFeatureStatus()
  if (features['2d_canvas']) softwareCanvas = !features['2d_canvas'].startsWith('enabled')
  if (features.gpu_compositing?.includes('software')) softwareCanvas = true
})
const devTest = !app.isPackaged && process.env.LINKORA_LAB === '1'
const virtual = platform === 'linux' && process.env.LINKORA_DESKTOP_KIND === 'virtual'
const ubuntuDesktop = virtual && process.env.LINKORA_VIRTUAL_SESSION === 'ubuntu'
const virtualAudio = virtual && process.env.LINKORA_VIRTUAL_AUDIO === 'ready'
const managed = virtual || (platform === 'linux' && process.env.LINKORA_DESKTOP_KIND === 'desktop')
const entry = join(__dirname, 'index.html')
const icon = join(__dirname, 'icon.png')
const appName = 'Linkora'
app.setName(appName)
if (virtual && !devTest) {
  const folder = join(app.getPath('appData'), 'Linkora-Virtual')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  app.setPath('userData', folder)
  app.setPath('sessionData', folder)
}
if (devTest && process.env.LINKORA_LAB_DIR) app.setPath('userData', resolve(process.env.LINKORA_LAB_DIR))
if (platform === 'win32') app.setAppUserModelId('com.linkora.desktop')
if (devTest && platform === 'darwin') app.dock?.hide()
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-background-timer-throttling')
let window: BrowserWindow | undefined,
  tray: Tray | undefined,
  quitting = false
let cleanup: () => void = () => {}
let route: (args: string[]) => void = () => {}
function bringFront() {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  if (!devTest) {
    window.show()
    window.focus()
  }
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_, args) => {
    bringFront()
    route(args)
  })
  app.on('activate', bringFront)
  app.on('before-quit', () => {
    quitting = true
    cleanup()
  })
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(start)
    .catch((e) => {
      if (quitting) return
      console.error('Linkora startup failed', e)
      if (!devTest && !virtual)
        dialog.showErrorBox(
          'Linkora 暂时无法打开',
          errText(e) + '\n请检查应用数据目录和系统密钥库。为保护已配对的设备，未清空原有配置。',
        )
      app.quit()
    })
}

async function start() {
  const dir = app.getPath('userData')
  const downloads =
    devTest || virtual ? join(dir, 'downloads') : downloadBase(dir, () => app.getPath('downloads'))
  const receive = join(downloads, 'Linkora', '接收')
  const profile = new Profile(join(dir, 'settings.json'), downloads)
  const data = profile.data,
    prefs = profile.prefs
  if (virtual && !existsSync(join(dir, 'settings.json'))) {
    prefs.name = prefs.name.slice(0, 43) + ' · 独立虚拟桌面'
    prefs.port = 47827
  }
  const { id: identity, vault: storageType } = await openIdentity(
    join(dir, 'device.json'),
    devTest ? undefined : safeStorage,
    virtual ? 'virtual' : 'desktop',
  )
  // On minimal Linux installations an encrypted payload can still use the
  // fallback storage backend, which does not constitute keyring protection.
  const vault =
    storageType === 'system' &&
    platform === 'linux' &&
    ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
      ? ('private' as const)
      : storageType
  if (virtual) {
    prefs.lockOnEnd = false
    prefs.autoStart = false
  }
  function allowedGrants(grants: unknown) {
    const value = capabilities(grants)
    if (virtual && !virtualAudio) value.audio = false
    return value
  }
  const windows = new Map<BrowserWindow, () => void>()
  const wall = new Wall()
  const probes = new Map<string, AbortController>()
  let updateMain = () => {}
  let primaryBusy = () => false
  cleanup = () => {
    for (const c of probes.values()) c.abort()
    for (const dispose of [...windows.values()]) dispose()
    try {
      extension.remove()
    } catch (e) {
      console.warn('显示布局已变动，未覆盖系统设置', errText(e))
    }
    globalShortcut.unregisterAll()
    tray?.destroy()
  }
  async function createWindow(auxiliary = false, target?: Device) {
    if (windows.size >= 8) throw Error('同时最多打开 8 个控制窗口')
    if (auxiliary && (primaryBusy() || profile.locked)) throw Error('请先结束本机被控状态并解锁')
    const win = new BrowserWindow({
      width: virtual ? Math.min(1190, screen.getPrimaryDisplay().workAreaSize.width - 32) : 1190,
      height: virtual ? Math.min(804, screen.getPrimaryDisplay().workAreaSize.height - 38) : 804,
      minWidth: 960,
      minHeight: 650,
      show: false,
      title: 'Linkora 远程',
      icon,
      backgroundColor: '#f4f6f9',
      autoHideMenuBar: true,
      ...(platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 19, y: 19 } }
        : {}),
      webPreferences: {
        ...(virtual ? { partition: 'linkora-virtual-session' } : {}),
        preload: join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        backgroundThrottling: false,
        devTools: !app.isPackaged,
        spellcheck: false,
      },
    })
    if (!auxiliary) {
      window = win
      if (platform !== 'darwin') Menu.setApplicationMenu(null)
      else
        Menu.setApplicationMenu(
          Menu.buildFromTemplate([
            {
              label: 'Linkora',
              submenu: [
                { role: 'about', label: '关于 Linkora' },
                { type: 'separator' },
                { role: 'hide', label: '隐藏 Linkora' },
                { role: 'quit', label: '退出 Linkora' },
              ],
            },
            {
              label: '编辑',
              submenu: [
                { role: 'undo', label: '撤销' },
                { role: 'redo', label: '重做' },
                { type: 'separator' },
                { role: 'cut', label: '剪切' },
                { role: 'copy', label: '复制' },
                { role: 'paste', label: '粘贴' },
                { role: 'selectAll', label: '全选' },
              ],
            },
            {
              label: '窗口',
              submenu: [
                { role: 'minimize', label: '最小化' },
                { role: 'togglefullscreen', label: '切换全屏' },
                { role: 'close', label: '关闭窗口' },
              ],
            },
          ]),
        )
      win.webContents.session.on('will-download', (event) => event.preventDefault())
    }
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('will-attach-webview', (event) => event.preventDefault())
    const emit = (event: string, value: any) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send('linkora:' + event, value)
    }
    const note = (msg: string) => emit('notice', msg)
    const shells = new Shells(
      (e) => emit('terminal', e),
      devTest ? process.env.LINKORA_TEST_SSH_CONFIG : undefined,
    )
    const sshHosts = readAliases(
      devTest ? process.env.LINKORA_TEST_SSH_CONFIG || join(dir, 'test-ssh-config') : undefined,
    )
    let desk: Desk | undefined, connecting: AbortController | undefined, tunnelId: string | undefined
    let listenError = '',
      hotkey = false,
      starting = false,
      ending = false
    let wallKey: string | undefined
    const dropWallEntry = () => {
      wall.remove(wallKey)
      wallKey = undefined
    }
    let standbyId: number | undefined
    function syncStandby() {
      if (auxiliary || devTest) return
      if (standbyId !== undefined && (!prefs.standby || !prefs.enabled || quitting || ending)) {
        if (powerSaveBlocker.isStarted(standbyId)) powerSaveBlocker.stop(standbyId)
        standbyId = undefined
      }
      if (!ending && !quitting && prefs.enabled && prefs.standby && standbyId === undefined)
        standbyId = powerSaveBlocker.start('prevent-app-suspension')
    }
    const gate = new CaptureGate(
      win,
      () => desk?.info,
      auxiliary,
      () => prefs.muteHost,
    )
    const curtain = new Curtain((text) => {
      note(text)
      if (desk?.host) desk.peer.wire.send({ t: 'notice', text })
      update()
    })
    const host = new Host({
      identity,
      os: platform,
      name: () => prefs.name,
      screens: monitorList,
      allowRtc: () => prefs.allowRtc,
      busy: () => !!desk || !!connecting || windows.size > 1,
      trust: () =>
        virtual && !virtualAudio
          ? data.trusted.map((device) => ({ ...device, grants: allowedGrants(device.grants) }))
          : data.trusted,
      grant: (device) => {
        const previous = data.trusted
        data.trusted = [device, ...previous.filter((t) => t.fingerprint !== device.fingerprint)]
        try {
          profile.write()
        } catch (e) {
          data.trusted = previous
          throw e
        }
      },
    })
    function status(): Settings {
      const locked = profile.locked
      const active = host.code.active && !locked && !desk
      return {
        virtual,
        virtualAudio,
        auxiliary,
        canExtend: !auxiliary && extension.supported,
        extension: auxiliary || locked ? undefined : extension.summary,
        wall: auxiliary || locked ? [] : wall.listing(),
        controlWindows: Math.max(0, windows.size - 1),
        identity: identity.id,
        fingerprint: identity.fingerprint,
        platform,
        version: app.getVersion(),
        softwareCanvas,
        addresses: addresses(),
        vault,
        preferences: locked ? { ...prefs, share: '' } : prefs,
        listening: host.listening,
        listenError,
        pin: active ? host.code.code : undefined,
        expires: active ? host.code.expires : undefined,
        devices: locked ? [] : data.devices,
        trusted: locked ? [] : data.trusted,
        audit: locked ? [] : data.audit,
        incoming: locked ? undefined : host.incoming,
        access: accessStatus(),
        ssh: existsSync(sshPath()),
        locked,
        downloads: receive,
        hotkey,
        session: desk?.info,
        sshHosts: locked ? [] : sshHosts,
        canAutoStart: canAutoStart(),
        canCover: canCover(),
        covered: curtain.visible,
      }
    }
    function update() {
      if (quitting || win.isDestroyed() || ending) return
      syncStandby()
      emit('state', status())
      if (auxiliary) {
        win.setTitle('Linkora · ' + (desk?.info.peer || '独立控制窗口'))
        updateMain()
        return
      }
      const hosted = desk?.host
      const title = hosted ? '正在共享 · ' + desk!.info.peer : host.listening ? '已开启被控' : '未开启被控'
      win.setTitle('Linkora 远程 · ' + title)
      tray?.setToolTip('Linkora · ' + title)
      tray?.setContextMenu(
        Menu.buildFromTemplate([
          { label: title, enabled: false },
          { label: '打开 Linkora', click: bringFront },
          ...(curtain.visible ? [{ label: '关闭隐私遮罩', click: () => curtain.close() }] : []),
          { label: '立即断开', enabled: !!desk, click: () => desk?.end('本机已结束连接') },
          {
            label: '停止接收连接',
            enabled: host.listening,
            click: () => {
              void setHost(false).catch((e) => note(errText(e)))
            },
          },
          { type: 'separator' },
          {
            label: virtual ? '结束独立虚拟桌面' : '退出 Linkora',
            click: async () => {
              if (virtual) {
                const result = await dialog.showMessageBox(win, {
                  type: 'warning',
                  title: '结束独立虚拟桌面',
                  message: '退出会关闭该虚拟桌面的所有程序。',
                  detail: '请保存工作。如果仅需停止远控，可以使用“停止接收连接”。',
                  buttons: ['取消', '退出并关闭虚拟桌面'],
                  defaultId: 0,
                  cancelId: 0,
                })
                if (result.response !== 1) return
              }
              app.quit()
            },
          },
        ]),
      )
    }
    if (!auxiliary) {
      updateMain = update
      primaryBusy = () => !!desk?.host || !!host.incoming
    }
    let lastBounds: Electron.Rectangle | undefined
    function mini(enabled: boolean) {
      if (enabled && !lastBounds) {
        if (win.isFullScreen()) win.setFullScreen(false)
        lastBounds = win.getBounds()
        win.setMinimumSize(360, 240)
        win.setAlwaysOnTop(true, 'floating')
        win.setSize(520, 338)
      } else if (!enabled && lastBounds) {
        win.setAlwaysOnTop(false)
        win.setMinimumSize(960, 650)
        win.setBounds(lastBounds)
        lastBounds = undefined
      }
    }
    function attach(peer: Peer) {
      if (desk || peer.wire.closed) {
        peer.wire.close('当前设备正忙')
        return
      }
      host.code.clear()
      const { info } = peer
      if (info.role === 'host') {
        hotkey = globalShortcut.register(prefs.accelerator, () => desk?.end('已使用本机快捷键断开连接'))
        if (!hotkey) note('紧急断开快捷键不可用，请使用托盘或窗口停止共享')
        // A separate personal Ubuntu desktop should open on the actual desktop.
        // The sharing indicator stays in the dock and notification area.
        if (ubuntuDesktop && !info.onlyFiles) win.minimize()
        else bringFront()
      }
      const instance = new Desk(peer, win, gate, profile, receive, emit, update, (reason) => {
        if (desk !== instance) return
        desk = undefined
        dropWallEntry()
        curtain.close()
        if (!win.isDestroyed()) mini(false)
        if (hotkey) {
          globalShortcut.unregister(prefs.accelerator)
          hotkey = false
        }
        if (tunnelId) {
          shells.close(tunnelId)
          tunnelId = undefined
        }
        const saved = data.devices.find((d) => info.role === 'viewer' && d.fingerprint === info.fingerprint)
        if (saved && reason === '被控端已撤销此设备授权') saved.paired = false
        profile.log('连接结束', info.peer + ' · ' + reason.slice(0, 140))
        update()
        note(reason)
        if (
          saved &&
          info.paired &&
          prefs.reconnect &&
          peer.wire.interrupted &&
          !quitting &&
          !ending &&
          !profile.locked
        ) {
          const target: Target = { ...saved, onlyFiles: info.onlyFiles, viewOnly: !info.grants.control }
          void connectTo(target, true).catch((e) => note('自动重连已停止 · ' + errText(e)))
        }
      })
      desk = instance
      wallKey = wall.register(
        info,
        (token) => emit('wall-request', { sid: info.sid, token }),
        () => {
          if (win.isDestroyed()) return
          emit('route', { action: 'return-watch', value: info.sid })
          if (!devTest) {
            if (win.isMinimized()) win.restore()
            win.show()
            win.focus()
          }
        },
      )
      if (instance.host && !info.onlyFiles && prefs.cover && canCover()) void curtain.show(hotkey)
      profile.log(
        info.role === 'host' ? '接受连接' : '连接设备',
        info.peer +
          ' · ' +
          info.id +
          ' · ' +
          (info.mode === 'ssh' ? 'SSH' : '直连') +
          (info.paired ? ' · 已配对' : ' · 临时'),
      )
      update()
    }
    host.on('session', attach)
    host.on('change', update)
    host.on('denied', (id) => {
      if (host.code.active || data.audit[0]?.event !== '未通过配对') profile.log('未通过配对', id)
    })
    host.on('incoming', () => {
      if (profile.locked) {
        host.deny('被控机已锁定，不接受新配对')
        return
      }
      bringFront()
      if (!devTest) win.flashFrame(true)
    })
    host.on('fault', (e) => {
      listenError = String(e.code || e.message)
      update()
    })
    async function setHost(enabled: boolean, auto = false) {
      if (starting) throw Error('正在切换监听状态')
      starting = true
      try {
        listenError = ''
        if (!enabled) {
          if (desk?.host) desk.end('已停止共享')
          host.stop()
          prefs.enabled = false
          profile.log('已关闭被控')
          return
        }
        if (host.listening) return
        if (!addresses().some((a) => a.address === prefs.bind))
          throw Error('指定的网卡当前不可用。请连接 VPN 或重新选择监听地址')
        await host.listen(prefs.bind, prefs.port)
        prefs.enabled = true
        profile.log('已开启被控', prefs.bind + ' · TCP ' + prefs.port)
      } catch (e: any) {
        listenError = e.code === 'EADDRINUSE' ? '端口已占用，请更换端口' : errText(e)
        if (!auto) prefs.enabled = false
        throw Error(listenError)
      } finally {
        starting = false
        update()
      }
    }
    async function connectTo(value: Target, retry = false) {
      if (connecting || desk || host.incoming) throw Error('请先结束当前连接')
      const t: Target = { ...value, id: cleanId(value.id || '') }
      checkTarget(t)
      const device = data.devices.find((d) => d.id === t.id)
      if (device) t.fingerprint = device.fingerprint
      if (retry && (!device?.paired || t.pin || device.fingerprint !== value.fingerprint))
        throw Error('需要手动重新配对')
      if (t.id === identity.id) throw Error('这是本机的设备 ID，请使用另一台电脑的邀请')
      const controller = (connecting = new AbortController())
      try {
        let peer: Peer | undefined
        const schedule = retry ? [1600, 3500, 6500, 10000] : [0]
        for (const timeout of schedule) {
          if (timeout) {
            emit('connect-stage', 'retry')
            await delay(timeout, undefined, { signal: controller.signal })
          }
          let channel: Awaited<ReturnType<Shells['tunnel']>> | undefined
          try {
            if (t.mode === 'ssh') {
              emit('connect-stage', 'ssh')
              channel = await shells.tunnel(t, controller.signal)
              tunnelId = channel.id
            }
            emit('connect-stage', 'tls')
            peer = await dial(
              { identity, name: prefs.name, os: platform },
              t,
              controller.signal,
              () => emit('connect-stage', 'waiting'),
              channel?.socket,
            )
            break
          } catch (e) {
            channel?.socket.destroy()
            if (tunnelId) {
              shells.close(tunnelId)
              tunnelId = undefined
            }
            const why = errText(e)
            if (device && why.includes('此设备尚未授权')) {
              device.paired = false
              profile.write()
            }
            const network =
              e instanceof SshFailure
                ? e.fault === 'network'
                : /连接失败|连接超时|拒绝连接|握手失败|另一个会话|连接中断/.test(why)
            if (!retry || timeout === schedule.at(-1) || !network || controller.signal.aborted) throw e
          }
        }
        if (!peer) throw Error('未建立连接')
        if (controller.signal.aborted) {
          peer.wire.close()
          return
        }
        const { id, fingerprint, os, peer: name, paired } = peer.info
        // Never persist pairing codes, SSH passwords, or terminal output.
        const saved: Device = {
          id,
          name,
          os,
          fingerprint,
          paired,
          filesOnlyGrant: peer.info.filesOnlyGrant,
          lastSeen: Date.now(),
          mode: t.mode,
          address: t.address,
          port: t.port,
          sshPort: t.sshPort,
          sshTarget: t.sshTarget,
          alias: device?.alias,
          favorite: device?.favorite,
          mac: device?.mac,
          broadcast: device?.broadcast,
          wakeHost: device?.wakeHost,
        }
        data.devices = [saved, ...data.devices.filter((d) => d.id !== id)].slice(0, 100)
        attach(peer)
      } catch (e) {
        if (tunnelId) shells.close(tunnelId)
        tunnelId = undefined
        if (!controller.signal.aborted) throw e
      } finally {
        connecting = undefined
        emit('connect-stage', 'idle')
        update()
      }
    }
    function trustAction(fp: string, grants?: any) {
      const trusted = data.trusted.find((t) => t.fingerprint === fp)
      if (!trusted) throw Error('授权记录不存在')
      if (grants && trusted.filesOnlyGrant) throw Error('请撤销文件授权后重新配对')
      if (desk?.host && desk.info.fingerprint === fp)
        desk.end(grants ? '被控端已更新此设备权限' : '被控端已撤销此设备授权')
      if (grants) trusted.grants = allowedGrants(grants)
      else data.trusted = data.trusted.filter((t) => t !== trusted)
      profile.log(grants ? '更新设备权限' : '已撤销授权', trusted.name + ' · ' + trusted.id)
    }
    function applySettings(p: Preferences) {
      const bind = p.bind,
        port = Number(p.port)
      if (!validPort(port) || port < 1024) throw Error('请选择 1024 到 65535 之间的连接端口')
      if ((prefs.enabled || host.listening) && (bind !== prefs.bind || port !== prefs.port))
        throw Error('更改监听地址前请先停止接收连接')
      if (bind !== prefs.bind && !addresses().some((a) => a.address === bind))
        throw Error('此网卡当前不可用')
      if (desk?.host && !!p.allowRtc !== prefs.allowRtc) throw Error('请先结束共享再更改 WebRTC 选项')
      if (desk?.host && (prefs.cover !== !!p.cover || prefs.muteHost !== !!p.muteHost))
        throw Error('请结束共享后修改隐私选项')
      if (prefs.autoStart !== !!p.autoStart) autostart(!!p.autoStart)
      Object.assign(prefs, {
        name: cleanName(p.name, prefs.name),
        port,
        bind,
        keepAwake: !!p.keepAwake,
        standby: !!p.standby,
        allowRtc: p.allowRtc === true,
        cover: canCover() && !!p.cover,
        muteHost: platform === 'win32' && !!p.muteHost,
        lockOnEnd: !virtual && !!p.lockOnEnd,
        keepInTray: !!p.keepInTray,
        autoStart: !!p.autoStart,
        reconnect: !!p.reconnect,
      })
      profile.write()
    }
    async function call(command: string, v: any) {
      if (command === 'state') return status()
      if (command === 'disconnect') {
        desk?.end()
        connecting?.abort()
        host.deny()
        return
      }
      if (command === 'uncover') {
        curtain.close()
        return
      }
      if (command === 'unlock') {
        profile.unlock(v)
        update()
        return
      }
      if (command === 'host' && v === false && !auxiliary) return setHost(false)
      if (profile.locked && !(desk?.host && ['capture', 'color-frame', 'desk'].includes(command)))
        throw Error('请先解锁本机设置')
      if (
        auxiliary &&
        [
          'settings',
          'host',
          'pair-code',
          'copy-invite',
          'approval',
          'trust',
          'privacy',
          'passcode',
          'lock',
          'select-folder',
          'capture',
          'color-frame',
          'check-desktop',
          'extension-options',
          'extension',
          'wall-refresh',
          'wall-focus',
        ].includes(command)
      )
        throw Error('请在主窗口管理本机被控设置')
      switch (command) {
        case 'new-window': {
          const saved = v ? data.devices.find((d) => d.id === v && d.paired) : undefined
          if (v && !saved) throw Error('设备未配对')
          return createWindow(true, saved)
        }
        case 'check-desktop': {
          if (devTest || desk || connecting || host.incoming || windows.size > 1 || !win.isFocused())
            throw Error('请在本机主窗口、没有活动连接时测试')
          const result = await checkDesktop()
          if (profile.locked || desk || ending) throw Error('测试中止，本机状态已改变')
          return result
        }
        case 'extension-options':
          return extension.options()
        case 'extension':
          if (desk || connecting || host.incoming || windows.size > 1)
            throw Error('请结束会话并在本机设置扩展屏')
          try {
            if (v === false) extension.remove()
            else extension.create(v.output, v.mode)
            profile.log(
              v === false ? '已关闭扩展屏' : '已开启扩展屏',
              v === false ? '' : v.output + ' ' + v.mode,
            )
          } finally {
            update()
          }
          return
        case 'wall-refresh':
          if (!desk?.host) wall.refresh()
          return
        case 'wall-focus':
          return wall.focus(v)
        case 'wall-post': {
          const result = wall.accept(wallKey, v?.token, v?.frame)
          if (result && window && !window.isDestroyed() && !window.webContents.isDestroyed())
            window.webContents.send('linkora:wall-image', result)
          return
        }
        case 'main-window':
          bringFront()
          return
        case 'probe': {
          const saved = data.devices.find((d) => d.id === v && d.paired)
          if (!saved || probes.has(saved.id)) throw Error('只能检查已配对设备，请勿重复操作')
          if (desk?.info.fingerprint === saved.fingerprint) return 'busy'
          const abort = new AbortController()
          const timeout = setTimeout(() => abort.abort(), 8000)
          const tester = new Shells(
            () => {},
            devTest ? process.env.LINKORA_TEST_SSH_CONFIG : undefined,
            true,
          )
          probes.set(saved.id, abort)
          try {
            const channel = saved.mode === 'ssh' ? await tester.tunnel(saved, abort.signal) : undefined
            const result = await presence(identity, saved, abort.signal, channel?.socket)
            if (result === 'unpaired') {
              saved.paired = false
              profile.write()
              update()
            }
            return result
          } catch {
            return 'unknown'
          } finally {
            clearTimeout(timeout)
            tester.destroy()
            probes.delete(saved.id)
          }
        }
        case 'connect':
          return connectTo(v)
        case 'cancel':
          connecting?.abort()
          return
        case 'host':
          return setHost(v === true)
        case 'settings':
          applySettings(v)
          break
        case 'pair-code':
          if (!host.listening || desk || host.incoming || windows.size > 1)
            throw Error('请先开启被控并关闭其他控制窗口和会话')
          if (v) host.code.renew()
          else host.code.clear()
          break
        case 'copy-invite':
          if (!host.code.active || !host.listening || desk) throw Error('请重新生成配对码')
          return clipboard.writeText(inviteString(identity.id, host.code.code, prefs.bind, prefs.port))
        case 'copy':
          if (typeof v === 'string' && v.length <= 131072) await clipboard.writeText(v)
          return
        case 'approval':
          if (v.allow) host.approve(v.fingerprint, allowedGrants(v.grants), v.remember === true)
          else host.deny()
          win.flashFrame(false)
          break
        case 'trust':
          trustAction(v.fingerprint, v.grants)
          break
        case 'forget':
          data.devices = data.devices.filter((d) => d.id !== v)
          profile.write()
          break
        case 'device': {
          const d = data.devices.find((d) => d.id === v.id)
          if (!d) throw Error('设备已移除')
          if (typeof v.favorite === 'boolean') d.favorite = v.favorite
          if (typeof v.alias === 'string') d.alias = cleanName(v.alias, '')
          if (typeof v.wakeHost === 'string') d.wakeHost = v.wakeHost.trim().slice(0, 300)
          if (typeof v.mac === 'string') d.mac = v.mac.slice(0, 20)
          if (typeof v.broadcast === 'string') d.broadcast = v.broadcast.slice(0, 20)
          profile.write()
          break
        }
        case 'wake':
          await wake(v.mac, v.broadcast || '255.255.255.255')
          profile.log('已发送网络唤醒包', v.mac)
          break
        case 'privacy':
          await requestAccess(v)
          break
        case 'passcode':
          profile.setPass(v)
          break
        case 'lock':
          if (!data.pass || desk || connecting || host.incoming || shells.size || windows.size > 1)
            throw Error('设置安全码并关闭活动会话后再锁定')
          host.code.clear()
          profile.locked = true
          break
        case 'clear-log':
          data.audit = []
          profile.write()
          break
        case 'pause':
          if (v) curtain.close()
          desk?.pause(!!v)
          return
        case 'color-frame':
          return gate.colorFrame(v.sid, v.id, v.width)
        case 'capture':
          return gate.prepare(v.sid, v.id, v.audio)
        case 'desk':
          if (desk && v.sid === desk.info.sid) desk.deskCommand(v.p)
          return
        case 'text':
          if (desk?.info.sid === v.sid) desk?.pushText(v.text, v.paste)
          return
        case 'push-clipboard':
          return desk?.pushClipboard()
        case 'fullscreen': {
          if (lastBounds) mini(false)
          win.setFullScreen(!win.isFullScreen())
          return
        }
        case 'mini':
          if (desk && !desk.host) mini(v)
          return
        case 'keys':
          win.webContents.setIgnoreMenuShortcuts(!!desk && !desk.host && v === true)
          return
        case 'select-folder': {
          if (desk || host.incoming) throw Error('请先结束会话')
          const pick = await dialog.showOpenDialog(win, {
            title: '只共享这个文件夹及其内容',
            properties: ['openDirectory', 'createDirectory'],
          })
          if (!pick.canceled && pick.filePaths[0] && !desk) {
            const path = resolve(pick.filePaths[0])
            if ([app.getPath('home'), dir, resolve(path, '..')].includes(path))
              throw Error('请为共享内容选择独立的子文件夹')
            prefs.share = path
            profile.write()
          }
          break
        }
        case 'folder': {
          const path = v === 'share' ? prefs.share : receive
          mkdirSync(path, { recursive: true, mode: 0o700 })
          const result = await shell.openPath(path)
          if (result) throw Error(result)
          return
        }
        case 'list':
          desk?.fileAction().browse(typeof v === 'string' ? v : v.path, v?.page)
          return
        case 'download':
          desk?.fileAction().download(v)
          return
        case 'cancel-file':
          desk?.fileAction().cancel(v)
          return
        case 'upload-paths':
          return desk?.fileAction().upload(v.paths, v.target)
        case 'pick-files': {
          const selected = desk
          if (!selected || selected.host) return
          const result = await dialog.showOpenDialog(win, {
            properties: [v.folder ? 'openDirectory' : 'openFile', 'multiSelections'],
          })
          if (!result.canceled && desk === selected)
            return selected.fileAction().upload(result.filePaths, v.path)
          return
        }
        case 'snapshot': {
          if (!desk || desk.host || !(v instanceof Uint8Array) || v.length > 80 * 1024 * 1024)
            throw Error('没有可保存的画面')
          mkdirSync(receive, { recursive: true })
          const fn = join(receive, 'Linkora-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png')
          writeFileSync(fn, v, { flag: 'wx', mode: 0o600 })
          return fn
        }
        case 'shell':
          if (!['terminal', 'forward', 'wake'].includes(v.kind)) throw Error('不支持此操作')
          return shells.start(v)
        case 'shell-resize':
          shells.resize(v.id, v.cols, v.rows)
          return
        case 'shell-close':
          shells.close(v)
          return
        default:
          throw Error('未知操作')
      }
      update()
    }
    const ours = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
      e.sender === win.webContents &&
      e.senderFrame === win.webContents.mainFrame &&
      e.senderFrame?.url === pathToFileURL(entry).href
    win.webContents.ipc.handle('call', async (e, c, v) => {
      if (!ours(e)) throw Error('仅支持本机客户端')
      return await call(c, v)
    })
    win.webContents.ipc.handle(
      'media',
      (e, sid, h, b) => ours(e) && desk?.info.sid === sid && desk?.sendMedia(h, b),
    )
    win.webContents.ipc.on('input', (e, sid, v) => {
      if (ours(e) && desk?.info.sid === sid) desk?.sendInput(v)
    })
    win.webContents.ipc.on('terminal', (e, id, s) => {
      if (ours(e) && !profile.locked) shells.write(id, s)
    })
    let closeAdmin: (() => void) | undefined
    const dispose = () => {
      if (ending) return
      ending = true
      closeAdmin?.()
      syncStandby()
      windows.delete(win)
      dropWallEntry()
      curtain.close()
      connecting?.abort()
      desk?.end()
      host.stop()
      shells.destroy()
      if (auxiliary) updateMain()
    }
    windows.set(win, dispose)
    win.on('closed', dispose)
    win.on('close', (event) => {
      if (quitting) return
      if (auxiliary) {
        dispose()
        return
      }
      if (virtual) {
        // The main process owns this X server. An accidental close must not
        // destroy the user's independent desktop or its unsaved windows.
        event.preventDefault()
        win.minimize()
        return
      }
      if (prefs.keepInTray && tray && !app.isPackaged && devTest) {
        app.quit()
        return
      }
      if (prefs.keepInTray && tray && !desk?.host) {
        event.preventDefault()
        desk?.end('主控窗口已关闭')
        connecting?.abort()
        host.deny()
        win.hide()
        return
      }
      if (desk?.host) desk.end('本机窗口已关闭')
      app.quit()
    })
    win.webContents.on('render-process-gone', () => {
      desk?.end('渲染进程退出')
      if (auxiliary) win.close()
      else app.quit()
    })
    win.on('focus', () => {
      win.flashFrame(false)
      update()
    })
    if (!auxiliary) {
      powerMonitor.on('suspend', () => {
        desk?.end('电脑进入休眠')
        host.code.clear()
        update()
      })
      powerMonitor.on('lock-screen', () => {
        curtain.close()
        host.code.clear()
        host.deny('目标电脑已锁定')
        update()
      })
      powerMonitor.on('resume', () => {
        if (prefs.enabled && !host.listening) void setHost(true, true).catch(() => {})
        update()
      })
      for (const event of ['display-added', 'display-removed', 'display-metrics-changed'] as const)
        screen.on(event as any, () => {
          curtain.close()
          desk?.screensChanged()
        })
      if (!devTest) {
        try {
          const image = nativeImage
            .createFromPath(join(__dirname, platform === 'darwin' ? 'tray.png' : 'icon.png'))
            .resize({ width: 18, height: 18 })
          if (platform === 'darwin') image.setTemplateImage(true)
          tray = new Tray(image)
          tray.on('click', bringFront)
        } catch {
          prefs.keepInTray = false
        }
      }
      route = (args) => {
        if (profile.locked) return
        const action = args.find((a) => /^--(?:device|terminal|files)=/.test(a))
        if (!action) return
        const [key, value] = action.slice(2).split('=')
        if (!value) return
        emit('route', { action: key, value: value.slice(0, 280) })
      }
    }
    await win.loadFile(entry)
    if (win.isDestroyed()) return
    if (!devTest) win.show()
    if (auxiliary) {
      update()
      if (target)
        setTimeout(() => {
          if (!ending)
            void connectTo({ ...target, onlyFiles: target.filesOnlyGrant }).catch((e) => note(errText(e)))
        }, 280)
      return
    }
    if (prefs.enabled) await setHost(true, true).catch(() => {})
    if (platform === 'linux' && !devTest) {
      try {
        closeAdmin = await serveAdmin(dir, (req) => {
          if (quitting || ending) throw Error('主程序正在退出')
          return administer(
            {
              mode: virtual ? 'virtual' : 'desktop',
              desktopSession: virtual ? (ubuntuDesktop ? 'ubuntu' : 'openbox') : undefined,
              managed,
              display: process.env.WAYLAND_DISPLAY || process.env.DISPLAY || '',
              state: status,
              call,
              quit: () => {
                setTimeout(() => app.quit(), 250)
              },
            },
            req,
          )
        })
        if (ending || quitting) closeAdmin()
      } catch (e) {
        console.error('本机管理接口不可用', errText(e))
        if (managed) {
          app.quit()
          return
        }
        note('命令行管理接口不可用。请检查本机配置目录权限')
      }
    }
    update()
    setTimeout(() => route(process.argv), 450)
    setInterval(() => {
      if (!prefs.enabled || starting || ending || quitting) return
      const reachable = addresses().some((a) => a.address === prefs.bind)
      if (!reachable && host.listening) {
        listenError = '指定网卡离线，等待原地址恢复。可关闭被控来取消。'
        host.stop()
        update()
      } else if (reachable && !host.listening) void setHost(true, true).catch(() => {})
    }, 15000).unref()
  }
  await createWindow()
}
