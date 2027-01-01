# Linkora 远程 · Linux 被控端

**0.9.3 预览版　|　Ubuntu / Debian x86_64　|　可搭配 0.9.0 主控端**

在 Mac、Windows 或 Linux 上打开 Linkora 主控端。被控机只需一个已有的 SSH 登录，就能用命令完成安装、启动、配对、授权和停止。SSH 需要允许 TCP 转发。两台电脑之间无需另搭中继。仅需运行命令或操作服务器文件时，也可以直接使用原有 SSH 终端。

## 1　把安装包传到 Linux

在主控电脑上进入安装包目录。把 `my-linux` 换成已有的 SSH 别名或 `用户名@主机`，按你平时的方式核对主机指纹。使用普通账号登录，接管已有桌面时要与登录桌面的是同一个账号。

```sh
scp linkora-host_0.9.3_amd64.deb SHA256SUMS.txt my-linux:~/
ssh -t my-linux
```

接下来都在 Linux 终端执行。`dpkg --print-architecture` 应为 `amd64`，`uname -m` 应为 `x86_64`。如果只传了 deb，请从交付目录单独核对 SHA-256。清单能检查损坏，来源可信仍需单独确认。此包为本地构建，未由发行仓库签名。

```sh
dpkg --print-architecture
sha256sum --check --ignore-missing SHA256SUMS.txt
sudo apt update
sudo apt install --no-install-recommends ./linkora-host_0.9.3_amd64.deb
linkora-host doctor
```

先确认校验和匹配，再安装。apt 会从系统软件源获取图形库及轻量虚拟桌面组件。首次安装不会启动远控，不会配置 SSH、VPN、防火墙或自动登录。`linkora-host` 命令都用普通账号运行，前面不要加 `sudo`。如有旧 Linux 版正在运行，先保存工作并完全退出，避免两个程序争用同一份配置。

## 2　选要操作的桌面

| 你要做什么 | 启动命令 | 默认监听 |
| --- | --- | --- |
| 继续使用实体电脑上已打开的窗口 | `linkora-host start desktop` | `127.0.0.1:47826` |
| 从纯 SSH、没有显示器的机器开始，或希望开机后自动在线 | `linkora-host start virtual` | `127.0.0.1:47827` |

**已有桌面**　优先用本人已登录、未锁定的 X11 / Xorg。SSH 会话没有 `DISPLAY` 也可以先让软件自动识别。若有多个会话，在自己的图形终端运行 `printenv DISPLAY XAUTHORITY` 获取两项值。比如在显示号是 `:0` 且授权文件确为 `~/.Xauthority` 时，可在 SSH 中执行下面的命令。

```sh
linkora-host start desktop --display :0 --xauthority "$HOME/.Xauthority"
```

只使用本人的实际授权路径。不要用 `ssh -X` 或 `ssh -Y` 转发出来的屏幕。Wayland 可能要求在实体机上通过系统门户分别授权屏幕、键鼠。`status` 显示等待连接只代表服务已监听。XWayland 无法代替整个 Wayland 会话。旁边无人能点确认时优先用独立虚拟桌面。

**Ubuntu 原生界面**　已经安装 Ubuntu 桌面的电脑，可在首次启动时运行下面的命令。程序使用实际的 GNOME Shell、Ubuntu 模式、Yaru 主题、系统应用和已安装的 Ubuntu Dock 扩展，设置与原图形登录分开保存。若有桌面扩展被系统策略禁用，实际外观可能不同。连接后主窗口自动最小化，可以从 Dock 或托盘恢复。

```sh
linkora-host start virtual --session ubuntu --size 1600x900
linkora-host pair --virtual --control --remember
```

这是单独的 GNOME Shell 会话。它不启动 GDM、不运行整套图形登录自启动项，也不改变原来的默认桌面。右上角的一些电源和系统操作依赖正常的图形登录，请用 SSH 管理服务。此模式在 Xvfb 上使用软件渲染。桌面类型和尺寸都会保存，重启服务仍生效。登录界面、现有窗口、系统钥匙环和硬件加速仍取决于具体环境。

**轻量虚拟桌面**　首次省略 `--session` 或选择 `--session openbox`，程序会自动创建带 X 认证的本机 Xvfb、会话总线、Openbox、底部任务栏、文件管理器和终端。无需显示器、显示器欺骗器或预装 GNOME。首次默认 1600×900，想改尺寸可在首次启动时指定，例如 `linkora-host start virtual --size 1920x1080`。点左下角终端图标或在远端按 Ctrl + Alt + T 打开终端，右键桌面可打开菜单。断开后只要服务还在运行，窗口就会保留。重启系统、关闭虚拟桌面或重启用户服务会结束其中的程序。请先保存。

需要从 Openbox 切换到 GNOME 或切回时，先保存所有虚拟窗口并结束连接，再按第 5 节的步骤关闭虚拟桌面，重新启动时选择 `--session ubuntu` 或 `--session openbox`。原来的设备 ID 和授权仍有效，已配对的主控不必再次配对。

已有桌面与虚拟桌面可以同时开。它们有各自的设备 ID、端口、配对记录和共享目录，互相不会继承配对。它们仍使用同一 Linux 账号，可访问该账号的文件。部分单实例软件可能复用已有进程。需要系统级隔离时应使用不同 Linux 账号。

## 3　首次配对

如果只启动了一种桌面，执行下面这一行。两个都开着时，在 `pair` 后加 `--desktop` 或 `--virtual` 选定目标。

```sh
linkora-host pair --control --remember
```

1. 在 Linux 终端看到 `linkora://` 开头的邀请后，复制整行。邀请含一次性配对码，10 分钟内有效。不要发在群聊、工单或日志中。
2. 在主控电脑的 Linkora 选择 SSH，填平时使用的 SSH 别名或 `user@host`，将整行粘入「对方设备 ID」，点「开始连接」。按主控端的提示完成 SSH 身份验证。
3. 对照主控应用显示的**本机设备 ID**，在 Linux 终端输入这台主控的完整 **20 位 ID** 确认。请勿直接照抄陌生请求中的 ID。待批准请求保留 90 秒。回车留空或输入不匹配会拒绝。
4. 看到画面后，主动断开，再从主控的「我的设备」进入一次。`--remember` 只保存本次核准的设备和权限。SSH 的密钥、口令和二次验证仍按照原有配置执行。

`pair` 默认仅允许观看一次。`--control` 允许操作键鼠，`--files` 允许访问共享目录，`--clipboard` 允许同步文本，`--audio` 允许播放系统声音。按需添加，不授予的权限默认关闭。授予键鼠相当于允许通过屏幕操作整个账号，例如打开终端。只把这个权限交给自己的可信主控。仅传文件时，主控端选择仅文件，终端用 `linkora-host pair --files`。

没有交互终端时，用下面的分步命令。先发邀请，等主控发起连接，再查请求。最后一行的 `主控设备ID` 换成主控自己显示的完整 ID。也可用 `linkora-host deny` 拒绝待处理请求，或 `linkora-host cancel-invite` 作废未用的邀请。

```sh
linkora-host invite
linkora-host pending
linkora-host approve 主控设备ID --control --remember
```

## 4　SSH 退出和开机后继续在线

**独立虚拟桌面**　先执行 `start virtual`，确认能连接，并用 `doctor` 记下原有的 Linger 状态。想让 Linux 重启后在图形登录之前启动，显式执行以下命令。

```sh
sudo loginctl enable-linger "$USER"
linkora-host startup on --virtual
linkora-host status --virtual
```

检查输出中有 `enabled`、`Linger=yes` 和「等待连接」或「正在共享」。[systemd 的 Linger](https://manpages.debian.org/trixie/systemd/loginctl.1.en.html) 会让该用户的服务管理器在开机时启动并在退出后继续运行，影响这个用户的全部服务。Linkora 使用 `linkora-virtual.service`，只有保留被控开启状态才会恢复监听。新机器第一次安装时默认关闭。开机在线要求系统已启动、用户家目录可读、网络可达、SSH 可用。磁盘启动口令、休眠、断电或 VPN 尚未建立仍可能阻止连接。此服务不会自动重启崩溃的应用。

**已有桌面**　`linkora-host startup on --desktop` 添加当前账号的桌面登录启动项，需桌面环境支持 XDG Autostart。系统登录前无法接管原桌面，重启后的登录锁屏不会被跳过。`linkora-host standby on --desktop` 可以在等待连接时请求保持唤醒，最终由系统电源策略决定。

## 5　日常管理

以下示例针对虚拟桌面，如需操作已有桌面，将 `--virtual` 换成 `--desktop`。只开一种模式时，多数命令可省略选择参数。`status` 不带模式会列出所有运行实例。

| 操作 | 命令 |
| --- | --- |
| 检查安装、系统会话与 Linger | `linkora-host doctor` |
| 查看全部状态，或输出 JSON | `linkora-host status` · `linkora-host status --json` |
| 查看已信任的主控和权限 | `linkora-host devices --virtual` |
| 撤销指定主控并结束它的连接 | `linkora-host revoke 主控设备ID --virtual` |
| 只断开当前连接，保留信任和监听 | `linkora-host disconnect --virtual` |
| 停止被控并保留桌面窗口 | `linkora-host stop --virtual` |
| 恢复虚拟桌面监听 | `linkora-host start virtual` |
| 设置或更改管理安全码 | `linkora-host passcode --virtual` |
| 锁定或解锁本机的 Linkora 管理界面 | `linkora-host lock --virtual` · `linkora-host unlock --virtual` |
| 查看选项 | `linkora-host --help` · `linkora-host pair --help` |

安全码只在交互终端中输入，不会显示输入内容。设置后，重开应用默认锁定管理界面。已配对主控仍可连接，紧急断开和停止被控仍可使用。`lock` 不锁 Linux 账号。解锁后可用 `passcode --remove` 并输入 `REMOVE` 移除管理码。

**结束整个虚拟桌面**会关闭里面所有程序。先保存工作，断开连接、处理待批准请求。需要更换分辨率时，再执行启动命令。宽高需为偶数，范围 1024×720 至 3840×2160。

```sh
linkora-host shutdown --virtual --confirm
linkora-host start virtual --size 1440x900
```

`shutdown --desktop --confirm` 只退出命令行启动的 Linkora，不会注销原桌面。手动打开的 GUI 请从应用内退出。

## 6　连接、音频和诊断

**SSH 默认路线**　服务只在回环地址监听，无需将 47826 或 47827 暴露到公网。程序在已有的 [OpenSSH 本地端口转发](https://man.openbsd.org/ssh.1#L) 内建立 Linkora TLS 1.3 会话。第一次用邀请和双方设备 ID 确认，记住后按完整证书指纹匹配。SSH 路线不启用 WebRTC。仅靠设备 ID 无法穿越无入站路径的网络。

**已有 VPN**　先在运行的实例上执行 `linkora-host addresses --virtual` 查看实际网卡地址。以下用 `10.8.0.5` 作示例。请替换为自己的 VPN 地址，预先确认访问控制仅允许可信设备。随后使用新邀请在主控端选择「VPN / 局域网」。更改地址前需要先停止接收。

```sh
linkora-host stop --virtual
linkora-host start virtual --bind 10.8.0.5 --port 47827
```

恢复 SSH 时同样先停止，再执行 `linkora-host start virtual --bind 127.0.0.1 --port 47827`。VPN 模式默认使用指定地址上的加密 TCP 连接。双方启用 WebRTC 后，媒体可能改走其他网卡。要固定路线，保留 `linkora-host webrtc off --virtual`。

**虚拟桌面声音**　`status --virtual` 显示「独立音频 已就绪」时可在配对时加 `--audio`。虚拟桌面使用单独的 PulseAudio 进程和专用输出，默认不把实体桌面声音或麦克风传给主控。未安装独立服务时画面和键鼠仍可用。纯服务器需要声音时可先用 `apt -s install pulseaudio` 查看变化。已用 PipeWire 的机器如果提示要移除现有音频组件，请保留原环境。安装可用的 PulseAudio 后，在方便关闭全部窗口时重新启动虚拟桌面。

| 现象 | 处理 |
| --- | --- |
| `doctor` 显示找不到已登录的桌面 | 纯 SSH 服务器直接用 `start virtual`。已有桌面用同账号登录，确认 X11 显示号和授权文件。 |
| Wayland 可监听但看不到画面 | 需要 PipeWire、桌面门户和对应后端。在被控机确认[屏幕与输入权限](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html)，或用虚拟桌面。 |
| 虚拟桌面在 SSH 断开后消失 | 看 `doctor` 的用户服务与会话总线。第一次装 `dbus-user-session` 后可能要重新登录。需要无人值守时检查 Linger。 |
| 出现「两种桌面都在运行」 | 在动作后加选择参数，如 `linkora-host pair --virtual --control --remember`。 |
| 显示「管理界面已锁定」 | 用 `ssh -t` 和 `linkora-host unlock --virtual` 在终端输入本机管理安全码。 |
| SSH 登录正常但桌面未连接 | 核对 `status` 的端口、绑定 IP、设备 ID 和授权。请确认 SSH 管理员允许转发到对应回环端口。 |
| 应用没有启动 | 在虚拟模式查 `journalctl --user -u linkora-virtual.service -n 40 --no-pager`。命令行启动的已有桌面可查 `linkora-desktop.service`。检查系统密钥库和沙箱，勿关闭沙箱。 |
| 软件源找不到依赖 | 检查发行版和软件源索引。Ubuntu 需要能从官方软件源取得 Openbox、tint2 和 PCManFM 等组件。 |

## 7　安装范围与卸载

安装位置为 `/opt/linkora`。程序入口是 `/usr/bin/linkora-host` 和 `/usr/bin/linkora`。独立虚拟桌面会定期检查自己创建的 Xvfb，移除本机所有用户均可接入的宽泛授权。检查只覆盖这个虚拟屏幕，不保证阻止两次检查之间的访问。在多人机器上，请避免在 shell 启动文件中使用 `xhost +local:` 等宽泛授权。

在启用用户命名空间限制且支持 AppArmor 4 的系统，安装包会为 root 管理的 `/opt/linkora/Linkora` 注册[应用专属策略](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/security/apparmor-userns-restrictions.md)，供 Chromium 沙箱使用。保留已有管理员策略，不更改全局限制。用户管理套接字位于所属配置目录下，管理目录权限 0700，套接字权限 0600。它不使用 TCP 管理端口。

配置默认位于 `~/.config/Linkora` 与 `~/.config/Linkora-Virtual`。虚拟桌面的文件传输默认共享 `~/.config/Linkora-Virtual/downloads/Linkora/共享`，实际路径可查看解锁后的 `status --json`。全新的虚拟桌面在无人登录时以 0600 权限把设备密钥保存在本账号的配置目录，避免等待图形解锁。已有受密钥库保护的身份仍要求原密钥库解锁。已有桌面模式下，如果[系统密钥库](https://www.electronjs.org/docs/latest/api/safe-storage)不可用，设备私钥可能仅依赖账号文件权限保护。请保护本机账号、家目录和磁盘，勿把配置或一次性邀请发给别人。能以同一 Linux 账号执行命令的进程属于同一信任范围。

没有安装权限且已有所需运行库时，可将 `Linkora-0.9.3-Linux-x64.tar.gz` 解压，进入 `Linkora-linux-x64`，执行 `./linkora-host doctor`。便携目录下把其他命令开头换成 `./linkora-host`。便携版不安装专属策略或虚拟桌面用户服务，环境限制可能阻止启动，退出 SSH 时虚拟桌面可能结束。长期使用优先选 deb。

**卸载前**先保存所有会话，撤销不再信任的设备。如果曾开启桌面登录自启，在对应桌面仍运行时用 `linkora-host startup off --desktop` 取消并退出程序。只执行适用于自己机器的步骤。以下用于已开启虚拟桌面自启的安装。

```sh
linkora-host startup off --virtual
linkora-host stop --virtual
linkora-host shutdown --virtual --confirm
sudo apt remove linkora-host
```

只有原先 Linger 未开启、为此单独开启且没有其他用户服务依赖时，才执行 `sudo loginctl disable-linger "$USER"`。移除软件包会保留个人配置、授权和接收文件。重装或升级会继续使用它们。不要把卸载当作撤销授权。

## 8　版本与验收范围

0.9.3 提供 Ubuntu / Debian x86_64 被控端和 Apple 芯片 Mac 客户端。0.9.0 主控协议兼容。推荐升级到新版 Mac，改善部分 Command 组合键缺少松开事件的问题。Ubuntu 22.04.5 x86_64 实机测试包括安装、免配对重连和原生 GNOME Shell 42.9 启动。其余结果来自隔离的 x86_64 全系统模拟环境，使用专用测试账号和测试图形会话。Ubuntu 24.04 与 Debian 13 的测试覆盖开发过程中的不同构建。测试无法推断实体显卡、游戏帧率、硬件休眠或公网时延。

- Ubuntu 24.04 与 Debian 13 均验证了 apt 安装、命令行配对、独立桌面画面和键鼠、中文文件名双向传输、长期重连与撤销。Ubuntu 还使用启用 AppArmor 的环境和虚拟音源做了测试。
- 已有桌面测试使用 Ubuntu Xorg 的 DUMMY 驱动及 Debian 的独立 X11 测试会话。两种桌面同时运行时，已验证一侧的授权不能直接进入另一侧。
- Debian 13 开启用户服务与 Linger 后实际重启了测试系统。首次测试 SSH 登录前服务已启动，配对过的 0.9.0 主控能够重新取得画面。Ubuntu 24.04 的独立测试系统重启后也已验证配对重连。
- Ubuntu Weston 13 验证了 Wayland 会话识别、应用启动、需现场授权提示和拒绝将 XWayland 用作整屏的逻辑。未在该会话验证门户授权后的控制，也未验证自动通过门户。
- 虚拟桌面使用 [Xvfb](https://manpages.debian.org/trixie/xvfb/Xvfb.1.en.html) 和 [xvfb-run](https://manpages.debian.org/trixie/xvfb/xvfb-run.1.en.html)。此模式适用于日常桌面和管理任务。需要高性能图形加速、原物理显示效果或独占全屏的程序应在目标机器上单独试用。
