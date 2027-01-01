# <img src="assets/logo.svg" width="40" alt=""> Linkora 远程

[下载 v0.9.3 预览版](https://github.com/jhr419/Linkora/releases/tag/v0.9.3) · [Linux 快速上手](docs/Linux-CLI.md) · [版本记录](CHANGELOG.md)


在 macOS、Windows 和 Linux 之间连接自己的电脑。一个程序同时包含主控和被控功能，默认关闭被控。首次配对需要在被控电脑上明确同意。开启长期信任后，后续连接无需再输入 Linkora 配对码。

**Ubuntu / Debian x86_64 可用 SSH 全程安装与管理。** 可以接入本人的现有桌面，或在无显示器、无图形登录的机器上启动独立虚拟桌面。无公共寻址、云账号、流量中继或额外的协调服务器。软件不配置 SSH 服务、防火墙或 VPN。

## 下载

| 系统 | x64 | ARM64 |
| --- | --- | --- |
| macOS | [Intel](https://github.com/jhr419/Linkora/releases/download/v0.9.3/Linkora-0.9.3-macOS-x64.zip) | [Apple 芯片](https://github.com/jhr419/Linkora/releases/download/v0.9.3/Linkora-0.9.3-macOS-arm64.zip) |
| Windows | [x64](https://github.com/jhr419/Linkora/releases/download/v0.9.3/Linkora-0.9.3-Windows-x64.zip) | [ARM64](https://github.com/jhr419/Linkora/releases/download/v0.9.3/Linkora-0.9.3-Windows-arm64.zip) |
| Linux | [x86_64](https://github.com/jhr419/Linkora/releases/download/v0.9.3/Linkora-0.9.3-Linux-x64.tar.gz) | [aarch64](https://github.com/jhr419/Linkora/releases/download/v0.9.3/Linkora-0.9.3-Linux-arm64.tar.gz) |

Ubuntu / Debian x86_64 被控机推荐使用 [deb 安装包](https://github.com/jhr419/Linkora/releases/download/v0.9.3/linkora-host_0.9.3_amd64.deb)。下载后请核对 [SHA-256 清单](https://github.com/jhr419/Linkora/releases/download/v0.9.3/SHA256SUMS.txt)。Mac 包未经 Apple 公证，Windows 包未签名且尚未在原生 Windows 实机验收。

## 文档

- [Linux 命令行安装、两种桌面和开机在线](docs/Linux-CLI.md)
- [安装、配对与排查](docs/部署与故障排查.md)
- [UU 远程 47 项功能对照](docs/功能对照.md)
- [协议取舍、权限和验证范围](docs/技术与测试.md)


## 通过 SSH 管理 Linux

主控端可继续用 0.9.0。Mac 推荐 0.9.3。需要 Ubuntu 的 GNOME 界面时使用 `linkora-host start virtual --session ubuntu`，需要电脑已安装 Ubuntu 桌面。将安装包传到远端，在软件包所在目录用普通账号执行以下命令。在需要操作原来已打开的 X11 窗口时，把第三行换成 `linkora-host start desktop`。

```sh
sudo apt update
sudo apt install --no-install-recommends ./linkora-host_0.9.3_amd64.deb
linkora-host start virtual
linkora-host pair --control --remember
```

将邀请粘到主控端，在终端核对主控 ID。自动启动和跨重启运行须另外开启。方法见 [Linux 手册](docs/Linux-CLI.md)。

## 图形界面连接流程

1. 两台电脑各自打开对应平台的 Linkora。第一次建议当面配对。
2. **家里这台**保留右侧“SSH 隧道 · 仅本机”，开启“允许此电脑被控”。若用 VPN 直连，先选 VPN 网卡地址再开启。点击“生成配对码”，复制邀请。
3. **随身这台**把邀请粘到“对方设备 ID”。SSH 模式再填已有的主机别名或 `user@host`，点击“开始连接”。核对 SSH 主机指纹并完成系统登录。
4. **家里这台**核对请求中的主控设备 ID。按需授予键鼠、声音、文本剪贴板或文件权限，勾选“信任此电脑，今后允许无人值守连接”，点击“配对并连接”。
5. 断开后，在随身电脑“我的设备”里点击“进入桌面”。出门前，在家里电脑的“设置 → 离开前检查”逐项核对，再换网络重试。

SSH 模式只走已有的 SSH 隧道。VPN 默认经选定地址上的 TCP 连接传输。双方都允许 WebRTC 后，媒体可能走其他网卡。要固定在 VPN 地址上，请保留被控机的默认设置。

被控端使用窗口、托盘或紧急组合键断开。macOS 为 `⌘ + ⌥ + ⇧ + Esc`，Windows 和 Linux 为 `Ctrl + Alt + Shift + Esc`。如果快捷键被占用，用窗口或托盘。要长期拒绝某台电脑，在**被控机**“设置 → 已授权设备 → 管理权限”撤销。

## 发行范围

0.9.3 的六个桌面归档均已检查运行代码与原生组件架构。各平台实测范围见[版本记录](CHANGELOG.md)。

- macOS 13 及以上，建议在未同步的本机目录解压。Apple 芯片选择 arm64，Intel 选择 x64。归档内的应用使用本地临时签名，未获 Apple Developer ID 签名和公证。
- Windows 提供 x64 和 ARM64 便携版，建议使用当前支持的 Windows 10/11 桌面环境。无发行商签名，未做 Windows 实机运行测试。兼容层中的模块和诊断构建通过部分测试，正式包在 Wine 中未正常显示窗口。
- Linux 提供 x64 和 arm64 的 glibc 桌面包。无人值守优先使用已登录的 X11 桌面。Wayland 依赖系统门户现场授权，已测试 GNOME 被控和 Weston 主控。
- 主要流程用 Apple 芯片 Mac 和隔离的 Debian 13 ARM64 测试桌面验证过。Linux x64 包在模拟的 x86 电脑上完成了配对、收取画面、键鼠、文件与撤销测试。虚拟扩展仅适用于部分 Linux X11 环境，未提供 Windows 和 macOS 虚拟显示驱动、原生手柄驱动、手机和电视客户端或厂商网络。在重要工作前，请在目标机器上试连并检查权限。

## 从源码运行

需要 Node.js 22.12 以上、npm 和可访问 npm 依赖及 Electron 官方发行包的网络。开发与测试使用 Node.js 24。请进入带有 `package.json` 的 Linkora 目录。

```sh
npm ci
npm run typecheck
npm test
npm run e2e
npm start
```

安装时保留可选依赖，PTY 和 Koffi 的平台二进制通过可选依赖安装。`npm run e2e` 启动两个隔离配置，只测试文件模式、配对、重连、撤销、界面和锁。需要图形环境。完整桌面测试必须使用专用测试主机，见技术说明。

## 打包

在 macOS 或 Linux 上构建并验收 Linux amd64 需要 Python 3.9 或更高版本和 tar。运行完上面的 `npm ci` 后执行以下步骤。端到端测试需要图形环境，打包过程不需要 root。

```sh
npm run check
python3 -B tests/host_runtime.py
npm run package -- linux-x64
python3 scripts/debian.py --arch x64
python3 tests/archives.py release linux-x64
python3 tests/deb_archive.py release
```

其余构建目标可按需选择。

```sh
npm run package
npm run package -- linux-x64 linux-arm64
npm run package -- win32-x64 win32-arm64
npm run package -- darwin-arm64 darwin-x64
```

不指定目标时构建当前平台与架构。构建全部六包后，可在开发目录运行 `python3 tests/archives.py release` 核验原生组件、随包文档和打包内容。保留本次构建的 dist 目录时，检查还会逐字节比对运行代码。macOS 构建需要在 Mac 上使用 `codesign`、`iconutil` 和 `ditto`。所有目标都需要 `tar`。Windows 图标及版本资源写入由 Electron Packager 提供。输出位于 `release/`，临时文件位于 `build/package/`。环境变量 `LK_BUILD` 与 `LK_OUT` 可更改位置。`npm run build` 重新生成 `dist/`。

- Linux 命令入口和桌面会话在 `assets/linux/`。本机管理协议在 `src/main/host-admin.ts`。
- 主进程、权限、文件、SSH、原生输入在 `src/main/`。
- 界面、画面处理和音频在 `src/ui/`。
- 跨进程数据、按键方案和触控逻辑在 `src/shared/`。
- 网页、音频处理器、Wayland 门户与图标在 `assets/`。
- `scripts/package.mjs` 按锁文件校验目标架构的原生依赖。第三方声明见 `THIRD-PARTY-NOTICES.txt`。

