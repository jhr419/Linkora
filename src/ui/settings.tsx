import React, { useState, useEffect } from 'react'
import { ChevronRight, Clock3, History, Monitor, Network, ShieldCheck, Trash2, Shield } from 'lucide-react'
import { formatId, osName, Preferences, Trusted, ExtensionChoices, LocalCheck } from '../shared/model'
import {
  useApp,
  api,
  run,
  notify,
  errorMessage,
  Modal,
  Os,
  Switch,
  CopyButton,
  Grants,
  Tip,
  abilityNames,
  moment,
  Empty,
} from './util'

export function Setting({
  title,
  desc,
  children,
}: {
  title: string
  desc?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="setting">
      <div className="grow clipped">
        <h4>{title}</h4>
        {desc && <p>{desc}</p>}
      </div>
      {children}
    </div>
  )
}
function TrustEditor({ device, close }: { device: Trusted; close: () => void }) {
  const [grants, set] = useState(device.grants)
  const [confirm, setConfirm] = useState(false)
  async function commit(remove = false) {
    try {
      await api.call('trust', { fingerprint: device.fingerprint, grants: remove ? undefined : grants })
      notify(remove ? '已撤销授权' : '设备授权已更新')
      close()
    } catch (e) {
      notify(errorMessage(e))
    }
  }
  return (
    <Modal title="更改设备授权" close={close}>
      <div className="identity-line">
        <Os os={device.os} />
        <div>
          <h3>{device.name}</h3>
          <p className="mono">{formatId(device.id)}</p>
        </div>
      </div>
      <div className="mono fingerprint">{device.fingerprint}</div>
      <Grants value={grants} set={set} filesOnly={device.filesOnlyGrant} />
      <Tip warning>
        {device.filesOnlyGrant
          ? '这台电脑仅被允许传输文件。如需共享屏幕，请撤销当前授权后重新配对。'
          : '已配对的电脑可随时查看屏幕。修改授权会立即结束该设备的当前连接。'}
      </Tip>
      <div className="modal-actions">
        <button
          className="link red-text left"
          onClick={() => (confirm ? void commit(true) : setConfirm(true))}
        >
          {confirm ? '再次点击确认撤销' : '撤销授权'}
        </button>
        <button className="btn outline" onClick={close}>
          取消
        </button>
        {!device.filesOnlyGrant && (
          <button className="btn primary" onClick={() => commit()}>
            保存授权
          </button>
        )}
      </div>
    </Modal>
  )
}

export function PreferencesPage() {
  const { s } = useApp()
  const [tab, setTab] = useState(0)
  const [draft, setDraft] = useState(s.preferences)
  const [edit, setEdit] = useState<Trusted>()
  const [codeOpen, setCodeOpen] = useState(false)
  const [pass, setPass] = useState(''),
    [again, setAgain] = useState('')
  useEffect(() => {
    setDraft(s.preferences)
  }, [JSON.stringify(s.preferences)])
  const set = (key: keyof Preferences, value: string | number | boolean) =>
    setDraft({ ...draft, [key]: value })
  const save = async () => {
    try {
      await api.call('settings', draft)
      notify('设置已保存')
    } catch (e) {
      notify(errorMessage(e))
    }
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(s.preferences)
  const toggle = (title: string, desc: string, k: keyof Preferences, disabled = false) => (
    <Setting title={title} desc={desc}>
      <Switch label={title} disabled={disabled} on={!!draft[k]} change={(v) => set(k, v)} />
    </Setting>
  )
  function closeCode() {
    setPass('')
    setAgain('')
    setCodeOpen(false)
  }
  const setPasscode = async (remove: boolean) => {
    if (!remove && pass !== again) {
      notify('两次输入不一致')
      return
    }
    try {
      await api.call('passcode', remove ? '' : pass)
      closeCode()
      notify('安全码已更新')
    } catch (e) {
      notify(errorMessage(e))
    }
  }
  const accessName = (state: string) =>
    state === 'granted'
      ? '已授权'
      : state === 'available'
        ? '可用'
        : state === 'prompt'
          ? '需现场确认'
          : '未授权'
  const running = s.listening || s.preferences.enabled
  return (
    <>
      <div className="tabs block-head">
        {['本机与连接', '系统权限', '已授权设备', '安全与隐私', '离开前检查'].map((t, i) => (
          <button key={t} onClick={() => setTab(i)} className={tab === i ? 'active' : ''}>
            {t}
            {i === 2 && s.trusted.length ? ' · ' + s.trusted.length : ''}
          </button>
        ))}
      </div>
      {tab === 0 && (
        <>
          <section className="card settings-card">
            <h3 className="row">
              <Monitor size={17} />
              本机信息
            </h3>
            <Setting title="设备名称" desc="连接时显示给另一台电脑">
              <input
                aria-label="设备名称"
                maxLength={60}
                value={draft.name}
                onChange={(e) => set('name', e.target.value)}
              />
            </Setting>
            <Setting title="设备 ID" desc={<span className="mono">{formatId(s.identity)}</span>}>
              <CopyButton value={s.identity} />
            </Setting>
            <Setting title="证书指纹" desc={<span className="mono wrap">{s.fingerprint}</span>}>
              <CopyButton value={s.fingerprint} />
            </Setting>
            {s.virtual ? (
              <Tip>
                这是独立虚拟桌面。关闭主窗口会最小化。登录启动由用户服务管理，可在终端运行 linkora-host
                doctor 查看。
              </Tip>
            ) : (
              toggle(
                '登录系统后启动',
                '在当前用户登录桌面后打开 Linkora。' + (!s.canAutoStart ? '安装到固定位置后可用。' : ''),
                'autoStart',
                !s.canAutoStart,
              )
            )}
            {toggle(
              '意外断网后自动重连',
              '仅限已配对的电脑。丢失连接时最多重试四次，手动断开或对方撤销授权后停止。',
              'reconnect',
            )}
            {!s.virtual &&
              toggle(
                '关闭窗口后保留托盘',
                '等待连接时关闭窗口，可在托盘继续接收连接。主控端关闭窗口会断开远程桌面。',
                'keepInTray',
              )}
          </section>
          <section className="card settings-card">
            <h3 className="row">
              <Network size={17} />
              被控端连接
            </h3>
            <Setting
              title="监听地址"
              desc={running ? '更改地址前请先关闭被控。' : 'SSH 选择仅本机，直连请选择 VPN 或局域网地址。'}
            >
              <select
                aria-label="监听地址"
                disabled={running}
                value={draft.bind}
                onChange={(e) => set('bind', e.target.value)}
              >
                {!s.addresses.some((a) => a.address === draft.bind) && (
                  <option value={draft.bind}>离线 · {draft.bind}</option>
                )}
                {s.addresses.map((a) => (
                  <option key={a.address} value={a.address}>
                    {a.name} · {a.address}
                  </option>
                ))}
              </select>
            </Setting>
            <Setting title="Linkora 端口" desc="使用 SSH 隧道时无需向外部开放此端口。">
              <input
                aria-label="被控端口"
                type="number"
                min="1024"
                max="65535"
                disabled={running}
                value={draft.port}
                onChange={(e) => set('port', Number(e.target.value))}
              />
            </Setting>
            {toggle(
              '允许直连时尝试 WebRTC',
              '默认关闭，媒体沿用已连接的 TCP 线路。开启后可另选网卡传输，需双方同意。SSH 模式始终使用隧道。',
              'allowRtc',
              s.session?.role === 'host',
            )}
            {toggle(
              '等待连接时保持唤醒',
              '开启被控后请求系统保持运行，允许屏幕熄灭。合盖或手动睡眠仍可能中断连接，建议接通电源。',
              'standby',
            )}
            {toggle(
              '共享时保持唤醒',
              '仅在桌面会话期间请求系统保持屏幕唤醒，不会阻止合盖休眠。',
              'keepAwake',
            )}
            <Setting title="共享文件夹" desc={<span className="wrap">{s.preferences.share}</span>}>
              <div className="row">
                <button className="link" onClick={() => run('folder', 'share')}>
                  打开
                </button>
                <button
                  className="btn outline small"
                  disabled={!!s.session || dirty}
                  onClick={() => run('select-folder')}
                >
                  更改文件夹
                </button>
              </div>
            </Setting>
          </section>
        </>
      )}
      {tab === 1 && (
        <section className="card settings-card">
          <h3 className="row">
            <ShieldCheck size={17} />
            系统权限 · {osName(s.platform)}
          </h3>
          <p className="desc">{s.access.info}</p>
          {(['display', 'input'] as const).map((key) => (
            <Setting
              key={key}
              title={key === 'display' ? '屏幕录制' : '键盘与鼠标'}
              desc={accessName(s.access[key])}
            >
              {s.platform === 'darwin' ? (
                <button className="btn outline small" onClick={() => run('privacy', key)}>
                  打开系统设置 <ChevronRight size={14} />
                </button>
              ) : (
                <span className="badge">{accessName(s.access[key])}</span>
              )}
            </Setting>
          ))}
          <Setting
            title="OpenSSH 客户端"
            desc={
              s.ssh
                ? '已找到系统客户端，可使用 SSH 隧道和交互式终端。'
                : '未找到系统客户端。Windows 请在设置中安装 OpenSSH 客户端。'
            }
          >
            <span className={'badge ' + (s.ssh ? 'positive' : '')}>{s.ssh ? '可用' : '未安装'}</span>
          </Setting>
          {s.canExtend && <ExtendDesktop />}
          <Setting
            title="设备密钥保护"
            desc={
              s.vault === 'system'
                ? '私钥由系统密钥库保护。'
                : '系统密钥库不可用，设备密钥保存在当前用户专用文件中。请保护本机账户。'
            }
          >
            <span className="badge">{s.vault === 'system' ? '系统密钥库' : '用户文件'}</span>
          </Setting>
          <Tip>
            系统登录界面、UAC 和受保护内容可能无法控制或采集。申请权限后请彻底退出并重新打开
            Linkora，再用另一台电脑实测。
          </Tip>
        </section>
      )}
      {tab === 2 && (
        <section className="card settings-card">
          <h3>
            {s.access.display === 'prompt'
              ? '已信任的设备 · Wayland 桌面仍需现场授权'
              : '允许无人值守访问此电脑的设备'}
          </h3>
          <p className="desc">以下设备拥有长期授权。移除主控端的连接记录不会撤销这里的授权。</p>
          {s.trusted.map((d) => (
            <div className="setting" key={d.fingerprint}>
              <div className="computer-icon">
                <Os os={d.os} />
              </div>
              <div className="grow">
                <h3>{d.name}</h3>
                <p className="mono">{formatId(d.id)}</p>
                <p>
                  {[
                    ...(d.filesOnlyGrant ? [] : ['屏幕']),
                    ...(Object.keys(abilityNames) as (keyof typeof abilityNames)[])
                      .filter((k) => d.grants[k])
                      .map((k) => abilityNames[k]),
                  ].join(' · ')}
                </p>
                <p>上次连接 · {moment(d.lastSeen)}</p>
              </div>
              <button className="btn outline small" onClick={() => setEdit(d)}>
                管理权限
              </button>
            </div>
          ))}
          {!s.trusted.length && (
            <Empty
              icon={<ShieldCheck size={30} />}
              title="还没有授权设备"
              text="初次连接时勾选信任，之后可以在这里调整权限。"
            />
          )}
        </section>
      )}
      {tab === 3 && (
        <section className="card settings-card">
          <h3 className="row">
            <Shield size={17} />
            本机安全
          </h3>
          {s.platform === 'win32' && (
            <>
              {toggle(
                '共享时显示隐私遮罩（实验）',
                'Windows 10 2004 及以上。所有屏幕显示连接提示，键鼠继续生效。Ctrl + Alt + Shift + P 关闭。屏幕变化或暂停后自动关闭，不能替代锁屏。',
                'cover',
                !s.canCover || s.session?.role === 'host',
              )}
              {toggle(
                '传送系统声音时本机静音（实验）',
                '仅在 Windows 支持静音回环采集时生效。请先在现场测试，避免依赖静音保护隐私。',
                'muteHost',
                s.session?.role === 'host',
              )}
              {draft.cover && (
                <Tip warning>
                  遮罩依赖系统合成与采集方式，可能显示在远端或被更高层窗口遮挡。请在本机测试两种断开方式后使用。
                </Tip>
              )}
            </>
          )}
          {!s.virtual &&
            toggle(
              '桌面会话结束后锁屏',
              '依赖系统锁屏服务。Mac 需要辅助功能权限。纯文件连接不会触发锁屏。',
              'lockOnEnd',
            )}
          <Setting
            title="本机设置安全码"
            desc="启动时锁定管理界面，已授权的被控连接仍可使用。这不能代替操作系统锁屏。"
          >
            <div className="row">
              {s.preferences.deviceLock && (
                <button className="link" onClick={() => run('lock')}>
                  立即锁定
                </button>
              )}
              <button className="btn outline small" onClick={() => setCodeOpen(true)}>
                {s.preferences.deviceLock ? '更改' : '设置安全码'}
              </button>
            </div>
          </Setting>
          <Setting title="紧急断开" desc="作为被控端共享桌面时可用。也可通过托盘菜单立即结束连接。">
            <kbd>{s.platform === 'darwin' ? '⌘ ⌥ ⇧ Esc' : 'Ctrl Alt Shift Esc'}</kbd>
          </Setting>
          <Tip warning>
            只向自己的设备开放无人值守。获得键鼠权限的人能够操作整个桌面。请不要把包含一次性配对码的邀请发给陌生人。
          </Tip>
        </section>
      )}
      {tab === 4 && <Departure />}
      {dirty && (
        <div className="save-bar">
          <span>有未保存的更改</span>
          <div className="row">
            <button className="btn outline small" onClick={() => setDraft(s.preferences)}>
              还原
            </button>
            <button className="btn primary small" onClick={save}>
              保存更改
            </button>
          </div>
        </div>
      )}
      {edit && <TrustEditor device={edit} close={() => setEdit(undefined)} />}
      {codeOpen && (
        <Modal title="设置本机安全码" close={closeCode}>
          <label className="field">
            <span>新安全码（至少 6 位）</span>
            <input type="password" maxLength={128} value={pass} onChange={(e) => setPass(e.target.value)} />
          </label>
          <label className="field">
            <span>再次输入</span>
            <input
              type="password"
              maxLength={128}
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          </label>
          <div className="modal-actions">
            {s.preferences.deviceLock && (
              <button className="link red-text left" onClick={() => setPasscode(true)}>
                移除安全码
              </button>
            )}
            <button className="btn primary" disabled={pass.length < 6} onClick={() => setPasscode(false)}>
              保存
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

export function Log() {
  const { s } = useApp()
  const [confirm, setConfirm] = useState(false)
  return (
    <section className="card settings-card">
      <div className="between">
        <h3>本机活动记录</h3>
        <button className="link subtle" disabled={!s.audit.length} onClick={() => setConfirm(true)}>
          <Trash2 size={14} />
          清空记录
        </button>
      </div>
      <p className="desc">仅在此电脑保存最近 240 条事件，不记录按键、口令、终端输出或屏幕画面。</p>
      {s.audit.length ? (
        s.audit.map((a, i) => (
          <div key={i} className="log-row">
            <span className="icon-tile">
              <History size={15} />
            </span>
            <div className="grow clipped">
              <b>{a.event}</b>
              <p className="truncate" title={a.detail}>
                {a.detail}
              </p>
            </div>
            <span className="tiny">{moment(a.at)}</span>
          </div>
        ))
      ) : (
        <Empty
          icon={<Clock3 size={28} />}
          title="暂时没有记录"
          text="开启被控或连接设备后，会在这里留下记录。"
        />
      )}
      {confirm && (
        <Modal title="清空本机活动记录？" close={() => setConfirm(false)}>
          <p>清空后无法恢复。不影响已授权的设备和最近使用的连接。</p>
          <div className="modal-actions">
            <button className="btn outline" onClick={() => setConfirm(false)}>
              取消
            </button>
            <button
              className="btn danger"
              onClick={() => {
                void run('clear-log')
                setConfirm(false)
              }}
            >
              清空
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
export function Help() {
  const { s, setPage } = useApp()
  const groups = [
    [
      '通过现有 SSH 连接',
      '两台电脑都打开 Linkora。被控机保留“SSH 隧道 · 仅本机”，开启被控并生成配对码。确保这台机器原本就能通过 SSH 登录，且允许 TCP 转发。',
      '主控机填入 SSH 主机别名或 用户名@主机，粘贴邀请。SSH 配置中的端口、密钥和 ProxyJump 均由系统 OpenSSH 读取。首次登录请核对主机指纹。',
    ],
    [
      '通过 VPN 或局域网直连',
      '被控机先关闭被控，再从下拉框选择可以从主控机访问的 VPN 或内网地址，开启被控。只允许可信网段访问该 TCP 端口。',
      '主控机选择“VPN / 局域网”，粘贴邀请即可填入地址和设备信息。无需 SSH。默认使用 TCP。被控机在“本机与连接”允许 WebRTC 后，主控机也可选用实时直连。若要固定在 VPN 线路上，请保持被控端此项关闭。',
    ],
    [
      '首次配对和无人值守',
      '配对码在 10 分钟内可用一次。核对两台机器的设备 ID，再在目标机勾选长期信任。如果只选本次，结束后必须重新获取配对码。',
      '被控机在“设置”中开启登录启动、关闭窗口后保留托盘，并配置好电源和系统权限。出门前请看“设置 → 离开前检查”。需保证电脑已登录桌面，SSH 或 VPN 也已启动。',
    ],
    [
      '会话与文件',
      '点击远程桌面画面即可控制。可在工具栏选择只看、调整画质、切换屏幕、全屏或小窗。使用剪贴板收发文本。',
      '可拖入文件和文件夹，或从共享目录批量下载。传输中断后重新发送相同文件即可续传。只在设置中共享为本应用准备的目录。',
    ],
    [
      '终端与端口映射',
      '终端和端口映射使用系统 SSH，可独立于远程桌面运行。多个标签之间可以切换，不会主动记录密码。',
      '端口映射使用本地转发，只监听 127.0.0.1。要连接远端开发服务，填入服务地址与端口、登录 SSH，再在本机打开对应的本地端口。',
    ],
    [
      '自定义按键和手柄',
      '在远控工具栏点键盘图标，打开“自定义按键与方案”，录入远端按键。多步组合只在手动点击时执行一次。按键方案可复制和导入，确认前请核对步骤。',
      '手柄映射有 6 种布局。可自定义 16 个按钮、摇杆、灵敏度和死区。Ctrl + Shift + 空格可释放键盘焦点。',
    ],
    [
      '遇到黑屏或无法控制',
      'macOS 需要屏幕录制和辅助功能权限。Windows 无法操作安全桌面与更高权限的窗口。Linux X11 需要 libXtst，Wayland 可能弹出系统授权。',
      '若仅画面异常，请尝试在工具栏改为 VP8、关闭实时直连并降低分辨率。若目标地址改变，可在设备选项中修改连接。设备指纹改变时必须先在目标机确认。',
    ],
  ]
  return (
    <section className="card settings-card help">
      <div className="identity-line">
        <img width="45" src="./logo.svg" />
        <div>
          <h2>Linkora 远程</h2>
          <p>
            {osName(s.platform)} · v{s.version} · 个人设备连接
          </p>
        </div>
      </div>
      <Tip>两端都需要安装并打开 Linkora。使用已有 SSH 或 VPN，设备 ID 本身不提供公网寻址。</Tip>
      {groups.map(([title, ...content], i) => (
        <details key={title} open={i === 0}>
          <summary>{title}</summary>
          {content.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </details>
      ))}
      <div className="modal-actions">
        <button
          className="btn outline"
          onClick={() => (s.auxiliary ? run('main-window') : setPage('settings'))}
        >
          {s.auxiliary ? '主窗口' : '检查设置'}
        </button>
        <button className="btn primary" onClick={() => setPage('home')}>
          开始连接
        </button>
      </div>
    </section>
  )
}

function Departure() {
  const { s, setPage } = useApp()
  const [result, setResult] = useState<LocalCheck>()
  const [busy, setBusy] = useState(false)
  async function test() {
    setBusy(true)
    setResult(undefined)
    try {
      setResult(await api.call('check-desktop'))
    } catch (e) {
      notify(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const p = s.preferences
  const see = s.trusted.some((t) => !t.filesOnlyGrant)
  const input = s.trusted.some((t) => !t.filesOnlyGrant && t.grants.control)
  const viaSSH = p.bind === '127.0.0.1'
  const good = (status: string) => status === 'granted' || status === 'available'
  const ready: [string, string, boolean, string][] = [
    [
      '被控入口',
      viaSSH
        ? '仅监听本机。外出后需能用已有 SSH 登录，且允许本地端口转发。'
        : '当前使用 ' + p.bind + '，请确认这台设备下次登录仍会取得该地址。',
      s.listening,
      s.listening ? '已开启' : p.enabled ? '等待网络' : '未开启',
    ],
    [
      '长期授权',
      see
        ? '要控制键鼠，还需为这台主控机单独授予键盘与鼠标权限。'
        : '请在首次桌面连接时勾选信任，仅文件授权不能用于桌面连接。',
      see,
      see ? (input ? '已授权控制' : '仅可看屏') : '未配对桌面',
    ],
    [
      '桌面权限',
      s.access.info,
      good(s.access.display) && (!input || good(s.access.input)),
      good(s.access.display) && (!input || good(s.access.input)) ? '需试连确认' : '需现场检查',
    ],
    [
      '等待连接时保持唤醒',
      '让电脑接通电源，保持开盖。也可自行配置系统电源选项。',
      p.standby,
      p.standby ? '已选择' : '检查休眠设置',
    ],
    s.virtual
      ? [
          '虚拟桌面自启动',
          '在终端运行 linkora-host doctor，检查用户服务和 Linger 设置。',
          false,
          '请在终端检查',
        ]
      : [
          '登录后启动',
          '仅在用户登录桌面后生效。系统重启、加密磁盘解锁等可能仍需到场。',
          p.autoStart,
          p.autoStart ? '已选择' : '需手动打开',
        ],
    s.virtual
      ? ['关闭主窗口', '关闭主窗口只会最小化到任务栏。结束虚拟桌面会关闭该桌面里的程序。', true, '保留桌面']
      : [
          '关闭窗口后保留托盘',
          '等待连接时，完整退出程序会停止接收。',
          p.keepInTray,
          p.keepInTray ? '已选择' : '保持窗口打开',
        ],
  ]
  return (
    <section className="card settings-card">
      <h3 className="row">
        <ShieldCheck size={17} />
        在准备留在家里的电脑上检查
      </h3>
      <p className="desc">
        这里显示已保存的本机设置。建议在出门前用另一台电脑切换到不同的网络，实际连接并断开两次。
      </p>
      {s.access.display !== 'prompt' && (
        <Setting
          title="本机采集测试"
          desc="点击后仅读取一次本机屏幕缩略图，检查画面与输入接口。不会保存或发送图片。"
        >
          <button
            className="btn outline small"
            onClick={test}
            disabled={busy || !!s.session || !!s.incoming || s.controlWindows > 0}
          >
            {busy ? '检查中…' : '测试本机画面'}
          </button>
        </Setting>
      )}
      {result && (
        <Tip warning={result.screens.some((m) => m.status !== 'ok') || result.input.startsWith('无法')}>
          {result.screens
            .map(
              (m) =>
                m.name +
                ' · ' +
                { ok: '已读到画面', dark: '画面过暗，请确认未黑屏', empty: '未读到画面' }[m.status],
            )
            .join('，')}
          。{result.input}。
        </Tip>
      )}
      {ready.map(([title, desc, ok, label]) => (
        <Setting key={title} title={title} desc={desc}>
          <span className={'badge ' + (ok ? 'positive' : '')}>{label}</span>
        </Setting>
      ))}
      <Tip>
        测试时确认能看到桌面、能移动鼠标和输入文字。再次连接时应无需 Linkora 配对码，SSH
        主机仍可能要求登录。
      </Tip>
      <div className="modal-actions">
        <button className="btn outline small" onClick={() => setPage('help')}>
          查看说明
        </button>
        <button className="btn primary small" onClick={() => setPage('home')}>
          返回连接页
        </button>
      </div>
    </section>
  )
}

function ExtendDesktop() {
  const { s } = useApp(),
    active = s.extension
  const [opts, setOpts] = useState<ExtensionChoices>()
  const [output, setOutput] = useState(''),
    [mode, setMode] = useState('')
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState('')
  const blocked = !!s.session || !!s.incoming || s.controlWindows > 0
  async function choose() {
    setBusy(true)
    try {
      const options = await api.call<ExtensionChoices>('extension-options')
      setOpts(options)
      setOutput(options.outputs[0])
      setMode(options.modes[0])
      setWarning('')
    } catch (e) {
      notify(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  async function toggle() {
    setBusy(true)
    try {
      await api.call('extension', active ? false : { output, mode })
      notify(active ? '已关闭扩展屏' : '已创建扩展屏。连接后从“选择显示器”打开。')
      setOpts(undefined)
    } catch (e) {
      if (active) notify(errorMessage(e))
      else setWarning(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Setting
        title="虚拟扩展屏 · X11 实验功能"
        desc={
          active
            ? (active.output === 'area' ? '仅观看区域' : active.output) +
              ' · ' +
              active.width +
              ' × ' +
              active.height +
              '。关闭前请把窗口移回主屏。'
            : blocked
              ? '请先结束连接并关闭其他控制窗口。'
              : '在本机右侧扩展桌面，让另一台电脑显示这块区域。正常退出时尝试恢复。'
        }
      >
        <button
          className="btn outline small"
          onClick={() => void (active ? toggle() : choose())}
          disabled={busy || blocked}
        >
          {active ? '关闭扩展屏' : '设置扩展屏'}
        </button>
      </Setting>
      {opts && !active && (
        <Modal title="添加虚拟扩展屏" close={() => setOpts(undefined)}>
          <p>
            当前桌面 {opts.width} × {opts.height}。新屏在右侧，不改变主屏分辨率。
          </p>
          <label className="field">
            <span>输出方式</span>
            <select aria-label="扩展屏输出" value={output} onChange={(e) => setOutput(e.target.value)}>
              {opts.outputs.map((o) => (
                <option key={o} value={o}>
                  {o === 'area' ? '软件扩展区域 · 仅观看' : '虚拟输出 · ' + o}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>分辨率</span>
            <select aria-label="扩展屏分辨率" value={mode} onChange={(e) => setMode(e.target.value)}>
              {opts.modes.map((m) => (
                <option key={m} value={m}>
                  {m.replace('x', ' × ')}
                </option>
              ))}
            </select>
          </label>
          <Tip warning>
            {output === 'area'
              ? '无可交互输出时，可从窗口管理器把窗口移到右侧。部分桌面环境会忽略这个区域，鼠标不能进入时请用系统移动窗口操作。'
              : '需要显示驱动提供空闲的虚拟输出。不会安装驱动或改动现有物理输出。'}
          </Tip>
          <p>扩展后已获桌面权限的设备可查看新屏。关闭显示器或退出 Linkora 前，请先将窗口移回主屏。</p>
          {warning && <Tip warning>{warning}</Tip>}
          <div className="modal-actions">
            <button className="btn outline" onClick={() => setOpts(undefined)}>
              取消
            </button>
            <button className="btn primary" disabled={blocked || busy} onClick={() => void toggle()}>
              创建扩展屏
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
