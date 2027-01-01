# 版本记录

## v0.9.3 · 预览版

首个 GitHub 发行版。安装包适用于 macOS、Windows 和 Linux 的 x64 与 ARM64 平台。Ubuntu / Debian x86_64 另有 deb 包。

### Linux 无人值守

- 使用 `linkora-host` 从 SSH 完成安装后的启动、配对、设备授权和撤销。
- 连接本人已登录的桌面，或新建独立的 Ubuntu GNOME / Openbox 桌面。两种模式使用不同的设备身份和授权记录。
- 独立桌面支持 systemd 用户服务和开机启动，可单独使用虚拟音频输出。
- 虚拟桌面检查自身 X11 访问控制，移除面向所有本地用户的宽泛授权。请勿在 shell 启动文件里放宽 X11 权限。

### Mac 输入

修复部分 Command 组合键在松开后仍持续输入的问题。在默认键位映射下，按 ⌘⌥T 可向 Ubuntu 发送 Ctrl+Alt+T。

### 验证与限制

- Apple 芯片 Mac 连接 Ubuntu 22.04.5 实机，已验证画面、键鼠、快捷键和断开后重连。
- Ubuntu 24.04.5 和 Debian 13 的 x86_64 模拟机已验证整机重启后自动恢复服务、免配对重连和撤销授权。
- 慢速机器首次启动 GNOME 可能超过 60 秒。若服务已启动且 `linkora-host status --virtual` 显示「已停止被控」，执行 `linkora-host start virtual` 恢复接收。
- 独立桌面使用软件渲染。已有 Wayland 会话可能需要现场确认。Windows 包尚未通过原生实机验收。
