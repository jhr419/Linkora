"""Linux host lifecycle. Only the owner's local display or a fresh, authenticated Xvfb."""
import json
import os
import re
import shutil
import signal
import socket
import stat
import struct
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
EXE = ROOT / 'Linkora'
CLI = ROOT / 'linkora-host'
VIRTUAL_UNIT = 'linkora-virtual.service'
DESKTOP_UNIT = 'linkora-desktop.service'
MODES = ('desktop', 'virtual')
MANAGED_ENV = 'LINKORA_DESKTOP_KIND'
X11 = re.compile(r'^:\d{1,5}(?:\.0)?$')
DESKTOP_VARS = ('DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE',
                'XDG_CURRENT_DESKTOP', 'DESKTOP_SESSION', 'XDG_SESSION_DESKTOP')
VIRTUAL_DEPS = ('xvfb-run', 'Xvfb', 'xauth', 'xdpyinfo', 'dbus-run-session',
                'openbox', 'tint2', 'xterm', 'pcmanfm', 'xsetroot')
UBUNTU_FILES = ('/usr/bin/gnome-shell', '/usr/share/gnome-shell/modes/ubuntu.json',
                '/usr/libexec/gsd-xsettings', '/usr/libexec/gsd-keyboard',
                '/usr/libexec/gsd-media-keys')
SESSIONS = ('openbox', 'ubuntu')


class Problem(Exception):
    pass


class Offline(Problem):
    pass


def config_home():
    path = Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config')
    if not path.is_absolute():
        raise Problem('XDG_CONFIG_HOME 必须是绝对路径')
    return path


def profile(mode):
    return config_home() / ('Linkora-Virtual' if mode == 'virtual' else 'Linkora')


def private_dir(mode, create=False):
    base = profile(mode)
    path = base / '.host'
    if create:
        base.mkdir(mode=0o700, parents=True, exist_ok=True)
        if base.is_symlink() or base.stat().st_uid != os.getuid() or base.stat().st_mode & 0o002:
            raise Problem(f'配置目录必须归当前账号所有，不能是符号链接或允许所有人写入。请检查 {base}')
        path.mkdir(mode=0o700, exist_ok=True)
    try:
        s = path.lstat()
    except FileNotFoundError as exc:
        raise Offline('主程序未运行') from exc
    if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o077:
        raise Problem(f'管理目录必须归当前用户且权限为 0700。请检查 {path}')
    return path


def request(mode, action, **fields):
    """Local management only. Verify the socket, its private parent and the Linux peer UID."""
    file = private_dir(mode) / 'control.sock'
    if len(os.fsencode(file)) > 106:
        raise Problem('配置目录路径过长，无法使用本机管理套接字')
    raw = (json.dumps(dict(fields, api=1, action=action), ensure_ascii=False) + '\n').encode()
    if len(raw) > 4096:
        raise Problem('命令过长')
    try:
        st = file.lstat()
        if not stat.S_ISSOCK(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
            raise Problem('管理套接字归属或权限异常，拒绝连接')
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(9)
            sock.connect(str(file))
            credentials = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED,
                                          struct.calcsize('iII'))
            if struct.unpack('iII', credentials)[1] != os.getuid():
                raise Problem('管理进程属于其他用户')
            sock.sendall(raw)
            with sock.makefile('rb') as stream:
                reply = stream.readline(2097153)
    except (FileNotFoundError, ConnectionRefusedError) as exc:
        raise Offline('主程序未运行') from exc
    except (TimeoutError, socket.timeout) as exc:
        raise Problem('主程序响应超时，请检查桌面和系统密钥库') from exc
    if not reply.endswith(b'\n') or len(reply) > 2097152:
        raise Problem('管理接口未返回完整响应')
    try:
        result = json.loads(reply)
    except (ValueError, UnicodeError) as exc:
        raise Problem('管理接口返回了无效数据') from exc
    if not isinstance(result, dict) or result.get('ok') is not True:
        raise Problem(str(result.get('error', '操作失败')) if isinstance(result, dict) else '请求失败')
    data = result.get('result')
    if isinstance(data, dict) and 'mode' in data and data['mode'] != mode:
        raise Problem('当前连接的桌面类型与指定类型不符')
    return data


def states():
    result = {}
    for mode in MODES:
        try:
            result[mode] = request(mode, 'status')
        except Offline:
            continue
    return result


def choose(mode):
    if mode:
        return mode
    active = states()
    if len(active) == 1:
        return next(iter(active))
    if not active:
        raise Offline('当前没有运行实例。先执行 linkora-host start desktop 或 linkora-host start virtual')
    raise Problem('两种桌面都在运行。请在命令后加 --desktop 或 --virtual')


def manager_env():
    if os.environ.get(MANAGED_ENV) != 'virtual':
        return None
    # A terminal opened inside the independent desktop has its own D-Bus.
    # Address the owner's real user manager only for service administration.
    runtime = f'/run/user/{os.getuid()}'
    return dict(os.environ, XDG_RUNTIME_DIR=runtime, DBUS_SESSION_BUS_ADDRESS=f'unix:path={runtime}/bus')


def probe(argv, env=None, timeout=6):
    if argv[0] in ('systemctl','loginctl','systemd-run') and env is None:
        env = manager_env()
    try:
        result = sp.run(argv, stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=timeout,
                        text=True, errors='replace', env=env, check=False)
    except (OSError, sp.TimeoutExpired):
        return ''
    return result.stdout.strip() if result.returncode == 0 else ''


def user_manager():
    return bool(probe(['systemctl', '--user', 'show', '-p', 'Version', '--value']))


def linger():
    value = probe(['loginctl', 'show-user', str(os.getuid()), '-p', 'Linger', '--value'])
    return value if value in ('yes', 'no') else 'unknown'


def unit_state():
    return probe(['systemctl', '--user', 'show', VIRTUAL_UNIT, '-p', 'UnitFileState', '--value']) or 'unknown'


def user_commands(args):
    try:
        sp.run(['systemctl', '--user', *args], stdin=sp.DEVNULL, check=True, timeout=45, env=manager_env())
    except (OSError, sp.CalledProcessError, sp.TimeoutExpired) as exc:
        raise Problem('用户服务操作失败，请检查 systemctl --user status 和 dbus-user-session') from exc


def vstartup(on):
    if not user_manager():
        raise Problem('该系统没有可用的 systemd 用户管理器，暂不支持虚拟桌面自启动')
    if on and not installed():
        raise Problem('自动启动虚拟桌面需要先安装 deb 包')
    user_commands(['daemon-reload'])
    user_commands(['enable' if on else 'disable', VIRTUAL_UNIT])


def installed():
    return ROOT == Path('/opt/linkora') and Path('/usr/lib/systemd/user', VIRTUAL_UNIT).is_file()


def _graphical_sessions():
    # loginctl displays seat information, not authentication material. Never use another UID.
    result = []
    for row in probe(['loginctl', 'list-sessions', '--no-legend', '--no-pager']).splitlines():
        parts = row.split()
        if len(parts) < 2 or parts[1] != str(os.getuid()) or not re.fullmatch(r'[\da-zA-Z_.-]+', parts[0]):
            continue
        output = probe(['loginctl', 'show-session', parts[0], '-p', 'Type', '-p', 'Remote',
                        '-p', 'Class', '-p', 'Active', '-p', 'Display', '-p', 'LockedHint', '-p','State'])
        fields = dict(line.split('=', 1) for line in output.splitlines() if '=' in line)
        if fields.get('State') != 'closing' and fields.get('Type') in ('wayland', 'x11') and fields.get('Remote') == 'no' and (
                fields.get('Class') in ('user', 'user-early')):
            result.append(fields)
    return result


def _manager_env():
    # Do not dump the user's login environment. Ask for just the graphical session variables.
    script = 'import json,os,sys;print(json.dumps({k:os.getenv(k) for k in sys.argv[1:] if os.getenv(k)}))'
    out = probe(['systemd-run', '--user', '--wait', '--pipe', '--quiet', '--collect',
                 '/usr/bin/python3', '-I', '-c', script, *DESKTOP_VARS], timeout=12)
    try:
        values = json.loads(out)
    except ValueError:
        return {}
    return {key: values[key] for key in DESKTOP_VARS if isinstance(values.get(key), str)}


def desktop_env(display=None, authority=None):
    current = {k: os.environ[k] for k in DESKTOP_VARS if k in os.environ}
    if os.environ.get(MANAGED_ENV) == 'virtual' or not (
            X11.fullmatch(current.get('DISPLAY', '')) or current.get('WAYLAND_DISPLAY')):
        current = {}
    sessions = _graphical_sessions()
    if len(sessions) > 1 and not display:
        raise Problem('检测到多个桌面。请用 --display 指定本人已登录的 X11 桌面')
    env = _manager_env()
    env.update(current)
    if display and not X11.fullmatch(display):
        raise Problem('只接受本机 X11 显示号，例如 :0。不能使用 SSH 的 X11 转发显示号')
    if display and authority:
        env['XAUTHORITY'] = str(Path(authority).expanduser().absolute())
    elif authority:
        raise Problem('--xauthority 需与 --display 同时指定')
    if display:
        env['DISPLAY'] = display
    selected = next((s for s in sessions if s.get('Display') == env.get('DISPLAY')), None)
    if not selected and len(sessions) == 1:
        selected = sessions[0]
    if selected:
        if selected.get('LockedHint') == 'yes' or selected.get('Active') == 'no':
            raise Problem('该桌面已锁定或未处于活动状态，请先在本机登录并解锁')
        env['XDG_SESSION_TYPE'] = selected['Type']
        if not display and X11.fullmatch(selected.get('Display', '')):
            env['DISPLAY'] = selected['Display']
    if env.get('XDG_SESSION_TYPE') == 'wayland' or env.get('WAYLAND_DISPLAY'):
        if display:
            raise Problem('检测到 Wayland。XWayland 不能代替整块桌面采集。请省略 --display，或使用 start virtual')
        name = env.get('WAYLAND_DISPLAY')
        if not name or not re.fullmatch(r'wayland-[0-9]+', name):
            raise Problem('无法确认 Wayland 会话，请在本人图形会话中启动，或使用 start virtual')
        sock = Path(os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}') / name
        if not sock.is_socket() or sock.stat().st_uid != os.getuid():
            raise Problem('当前用户无法访问该 Wayland 会话')
        env['XDG_SESSION_TYPE'] = 'wayland'
        return env
    if not X11.fullmatch(env.get('DISPLAY', '')):
        raise Problem('未找到本人已登录的桌面。可传 --display :0 和自己的 --xauthority 路径，或执行 linkora-host start virtual')
    try:
        independent = request('virtual','status')
    except Offline:
        independent = {}
    if independent.get('display','').split('.')[0] == env['DISPLAY'].split('.')[0]:
        raise Problem('该显示号属于 Linkora 独立虚拟桌面，请用 --virtual 管理，或指定其他 X11 会话')
    # Respect X11 access control. Never scan /proc, read cookies or change X server ACLs.
    auth = env.get('XAUTHORITY')
    if auth:
        path = Path(auth)
        if not path.is_absolute() or not path.is_file() or path.stat().st_uid != os.getuid():
            raise Problem('XAUTHORITY 必须是当前用户自己的授权文件，请核对 --xauthority')
    env['XDG_SESSION_TYPE'] = 'x11'
    test = dict(os.environ, **env)
    test.pop('WAYLAND_DISPLAY', None)
    if not probe(['/usr/bin/xdpyinfo', '-display', env['DISPLAY']], env=test):
        raise Problem('无法访问所选 X11 桌面。请用登录该桌面的同一账号，并核对 DISPLAY、XAUTHORITY 和 x11-utils')
    return env


def resolution(value):
    if re.fullmatch(r'\d{3,4}x\d{3,4}', value):
        w, h = map(int, value.split('x'))
        if 1024 <= w <= 3840 and 720 <= h <= 2160 and not (w % 2 or h % 2):
            return f'{w}x{h}'
    raise Problem('虚拟桌面尺寸须为偶数宽高，范围 1024x720 到 3840x2160')


def screen_size(value=None):
    directory = private_dir('virtual', True)
    path = directory / 'size'
    if value:
        new = resolution(value)
        with tempfile.NamedTemporaryFile(dir=directory, mode='w', delete=False) as f:
            f.write(new + '\n')
        os.replace(f.name, path)
        return new
    if path.is_file() and not path.is_symlink():
        return resolution(path.read_text().strip())
    return '1600x900'


def ubuntu_missing():
    return [p for p in UBUNTU_FILES if not Path(p).is_file()]


def session_kind(value=None):
    directory = private_dir('virtual', True)
    path = directory / 'session'
    if value is None:
        value = path.read_text().strip() if path.is_file() and not path.is_symlink() else 'openbox'
        if value not in SESSIONS:
            raise Problem('未知桌面类型。请指定 --session openbox 或 --session ubuntu')
        return value
    if value not in SESSIONS:
        raise Problem('可选桌面为 openbox 或 ubuntu')
    if value == 'ubuntu' and ubuntu_missing():
        raise Problem('此系统没有完整的 Ubuntu GNOME 桌面组件。可选 --session openbox。缺少 ' +
                      '、'.join(ubuntu_missing()))
    with tempfile.NamedTemporaryFile(dir=directory,mode='w',delete=False) as f:
        f.write(value + '\n')
    os.replace(f.name,path)
    return value


def _start_local(command, mode, env=None):
    directory = private_dir(mode, True)
    log = directory / 'startup.log'
    try:
        fd = os.open(log, os.O_NOFOLLOW | os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'wb') as out:
            return sp.Popen(command, cwd=Path.home(), stdin=sp.DEVNULL, stdout=out,
                            stderr=out, env=env, start_new_session=True)
    except OSError as exc:
        raise Problem(f'启动失败。请检查 {log}') from exc


def _desktop_process(values):
    x11 = values.get('XDG_SESSION_TYPE') == 'x11'
    args = [str(EXE), '--ozone-platform=' + ('x11' if x11 else 'wayland')]
    values[MANAGED_ENV] = 'desktop'
    values['XDG_CONFIG_HOME'] = str(config_home())
    user_bus = Path(os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}') / 'bus'
    if user_manager() and user_bus.is_socket():
        # env switches are a fixed list. No user input is interpreted by a shell.
        argv = ['systemd-run', '--user', '--quiet', '--collect', '--service-type=exec',
                '--unit=' + DESKTOP_UNIT, '--property=UMask=0077']
        for key, value in values.items():
            if any(c in value for c in '\r\n\0'):
                raise Problem('桌面环境变量格式不正确')
            argv.append(f'--setenv={key}={value}')
        clear = [k for k in DESKTOP_VARS if k not in values]
        if clear:
            argv.append('--property=UnsetEnvironment=' + ' '.join(clear))
        try:
            sp.run([*argv, *args], check=True, stdin=sp.DEVNULL, timeout=25)
        except (sp.CalledProcessError, sp.TimeoutExpired) as exc:
            raise Problem(f'无法启动桌面应用，请查看 systemctl --user status {DESKTOP_UNIT}') from exc
        return None
    base = {k: v for k, v in os.environ.items() if k not in DESKTOP_VARS}
    return _start_local(args, 'desktop', dict(base, **values))


def missing(names):
    return [name for name in names if not shutil.which(name, path='/usr/bin:/bin')]


def start(mode, display=None, authority=None, size=None, port=None, bind=None, session=None):
    if mode == 'virtual' and (display or authority):
        raise Problem('已有显示号只适用于 start desktop')
    if mode == 'desktop' and size:
        raise Problem('--size 只适用于 start virtual')
    if mode == 'desktop' and session:
        raise Problem('--session 只适用于 start virtual')
    if not EXE.is_file() or not os.access(EXE, os.X_OK):
        raise Problem('缺少可执行程序，请重新安装 Linkora')
    if port is not None and not 1024 <= port <= 65535:
        raise Problem('端口范围为 1024 到 65535')
    opts = {}
    if port is not None:
        opts['port'] = port
    if bind:
        opts['bind'] = bind
    try:
        previous = request(mode, 'status')
    except Offline:
        previous = None
    if previous:
        if session and session != previous.get('desktopSession', 'openbox'):
            raise Problem('先保存虚拟桌面的工作并关闭原会话，再用 --session 切换桌面')
        if size and resolution(size) != screen_size():
            raise Problem('调整分辨率之前请保存工作并关闭原虚拟桌面')
        if display and display != previous['display']:
            raise Problem('当前已有 Linkora 在其他显示器上运行，请先退出原实例')
        return request(mode, 'start', **opts)
    child = None
    unit = VIRTUAL_UNIT if mode == 'virtual' else DESKTOP_UNIT
    if mode == 'virtual':
        need = missing(VIRTUAL_DEPS)
        if need:
            raise Problem('虚拟会话缺少组件 ' + ', '.join(need) + '。请安装 deb 包并运行 doctor')
        if size:
            resolution(size)
        kind = session_kind(session)
        if kind == 'ubuntu' and ubuntu_missing():
            raise Problem('缺少 Ubuntu 桌面组件。用 doctor 查看详情或指定 --session openbox')
        screen_size(size)
        if user_manager() and installed():
            user_commands(['daemon-reload'])
            user_commands(['start', VIRTUAL_UNIT])
        else:
            child = _start_local([str(CLI), '_virtual'], mode)
    else:
        values = desktop_env(display, authority)
        private_dir(mode, True)
        child = _desktop_process(values)
    start_time = time.monotonic()
    recent = ''
    while time.monotonic() - start_time < 60:
        try:
            request(mode, 'status')
            return request(mode, 'start', **opts)
        except Offline:
            pass
        if child is not None:
            if child.poll() is not None:
                break
        elif time.monotonic() - start_time > 3 and time.monotonic() - start_time < 4:
            recent = probe(['systemctl', '--user', 'show', unit, '-p', 'ActiveState', '--value'])
            if recent in ('inactive', 'failed'):
                break
        time.sleep(0.25)
    log = str(private_dir(mode) / 'startup.log') if child is not None else f'journalctl --user -u {unit} -n 30'
    raise Problem(f'主程序未就绪。请先完全退出旧版 Linkora，检查图形权限和系统密钥库。日志见 {log}')


def virtual_entry():
    """Launch an isolated, local-only display with a private X authority cookie."""
    size = screen_size()
    kind = session_kind()
    env = dict(os.environ)
    for key in (*DESKTOP_VARS, 'DBUS_SESSION_BUS_ADDRESS', 'DBUS_STARTER_ADDRESS', 'DBUS_STARTER_BUS_TYPE',
                'SESSION_MANAGER', 'GNOME_DESKTOP_SESSION_ID', 'GDK_BACKEND', 'QT_QPA_PLATFORM',
                'XDG_ACTIVATION_TOKEN', 'DESKTOP_STARTUP_ID', 'ELECTRON_RUN_AS_NODE',
                'ELECTRON_OZONE_PLATFORM_HINT', 'SSH_AUTH_SOCK', 'SSH_AGENT_PID',
                'GNOME_SHELL_SESSION_MODE', 'GDMSESSION', 'DCONF_PROFILE',
                'XDG_SESSION_ID', 'XDG_SEAT', 'XDG_VTNR', 'XDG_ACTIVATION_TOKEN',
                'GNOME_KEYRING_CONTROL', 'GNOME_KEYRING_PID', 'GPG_AGENT_INFO'):
        env.pop(key, None)
    env.update(XDG_SESSION_TYPE='x11', XDG_CURRENT_DESKTOP='Openbox',
               DESKTOP_SESSION='openbox', LINKORA_DESKTOP_KIND='virtual',
               LINKORA_VIRTUAL_SESSION=kind, GDK_BACKEND='x11', QT_QPA_PLATFORM='xcb')
    if kind == 'ubuntu':
        if ubuntu_missing():
            raise Problem('未安装完整的 Ubuntu Shell。请在 SSH 中指定 --session openbox')
        env.update(XDG_CURRENT_DESKTOP='ubuntu:GNOME', DESKTOP_SESSION='ubuntu',
                   XDG_SESSION_DESKTOP='ubuntu', GNOME_SHELL_SESSION_MODE='ubuntu', GDMSESSION='ubuntu')
        defaults = ['/usr/share/ubuntu', '/usr/local/share', '/usr/share', '/var/lib/snapd/desktop']
        extra = [p for p in env.get('XDG_DATA_DIRS','').split(':') if p.startswith('/')]
        env['XDG_DATA_DIRS'] = ':'.join(dict.fromkeys([defaults[0], *extra, *defaults[1:]]))
    os.chdir(Path.home())
    os.umask(0o077)
    os.execve('/usr/bin/xvfb-run', ['xvfb-run', '--auto-servernum',
              '--server-args=-screen 0 ' + size + 'x24 +extension GLX -noreset -nolisten tcp',
              str(CLI), '_bus'], env)


def virtual_bus():
    if os.environ.get(MANAGED_ENV) != 'virtual' or not X11.fullmatch(os.environ.get('DISPLAY','')):
        raise Problem('需要独立图形会话')
    os.umask(0o077)
    def leave(_sig, _frame):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, leave)
    signal.signal(signal.SIGINT, leave)
    # Do not export the new display into the user's desktop or systemd manager.
    area = Path('/run/user') / str(os.getuid())
    if not area.is_dir() or area.stat().st_uid != os.getuid():
        area = Path('/tmp')
    with tempfile.TemporaryDirectory(dir=area,prefix='linkora-') as run:
        os.environ['XDG_RUNTIME_DIR'] = run
        if os.getenv('LINKORA_VIRTUAL_SESSION') == 'ubuntu':
            profile_file = Path(run) / 'dconf-profile'
            profile_file.write_text('user-db:linkora-virtual\n')
            os.environ['DCONF_PROFILE'] = str(profile_file)
        # D-Bus activated applications must see the same virtual audio server.
        children = []
        def launch(argv):
            child = sp.Popen(argv, stdin=sp.DEVNULL)
            children.append(child)
            return child
        try:
            audio = Path(run) / 'sound'
            audio.mkdir(mode=0o700)
            virtual_sound(audio, launch)
            bus = launch(['/usr/bin/dbus-run-session','--',str(CLI),'_session'])
            return bus.wait()
        finally:
            stop_children(children)


def stop_children(children):
    for p in reversed(children):
        if p.poll() is None:
            p.terminate()
    for p in children:
        try:
            p.wait(timeout=3)
        except sp.TimeoutExpired:
            p.kill()
            p.wait()


def virtual_sound(directory, launch):
    # Do not allow virtual sessions to record or play the physical seat's default sink.
    # Use a per-session null sink when PulseAudio is available. No hardware modules.
    server = directory / 'native'
    os.environ.update(PULSE_RUNTIME_PATH=str(directory), PULSE_STATE_PATH=str(directory),
                      PULSE_COOKIE=str(directory / 'cookie'), PULSE_SERVER='unix:' + str(server),
                      PULSE_SINK='linkora_virtual', PULSE_SOURCE='linkora_virtual.monitor',
                      LINKORA_VIRTUAL_AUDIO='unavailable')
    if missing(('pulseaudio', 'pactl', 'parec')):
        return
    try:
        daemon = launch(['/usr/bin/pulseaudio', '--daemonize=no', '--exit-idle-time=-1',
                         '--log-target=stderr', '--disable-shm=yes', '-n',
                         '--load=module-null-sink sink_name=linkora_virtual rate=48000 channels=2',
                         '--load=module-native-protocol-unix socket=' + str(server)
                         + ' auth-cookie=' + str(directory/'cookie')])
        for _ in range(60):
            if daemon.poll() is not None:
                return
            if server.is_socket():
                sources = probe(['/usr/bin/pactl', 'list', 'short', 'sources'], timeout=3)
                if 'linkora_virtual.monitor' in sources:
                    os.environ['LINKORA_VIRTUAL_AUDIO'] = 'ready'
                    return
            time.sleep(0.06)
    except OSError:
        return


def desktop_entry():
    if os.environ.get(MANAGED_ENV) != 'virtual' or not X11.fullmatch(os.environ.get('DISPLAY', '')):
        raise Problem('虚拟桌面会话环境不完整')
    if not os.getenv('XAUTHORITY') or not Path(os.environ['XAUTHORITY']).is_file():
        raise Problem('虚拟 X11 会话缺少认证信息')
    os.umask(0o077)
    children = []
    def launch(argv):
        p = sp.Popen([str(x) for x in argv], stdin=sp.DEVNULL)
        children.append(p)
        return p
    def leave(_sig, _frame):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, leave)
    signal.signal(signal.SIGINT, leave)
    from display_access import PrivateDisplay
    guard = PrivateDisplay()
    folder = tempfile.TemporaryDirectory(prefix='display-', dir=private_dir('virtual',True))
    config = Path(folder.name)
    layout = ROOT / 'host'
    ubuntu = os.environ.get('LINKORA_VIRTUAL_SESSION') == 'ubuntu'
    try:
        if ubuntu:
            # Native Jammy GNOME Shell, Ubuntu mode. No GDM, system-wide
            # autostarts, power management or edits to the normal login session.
            env = dict(os.environ, LIBGL_ALWAYS_SOFTWARE='1', LP_NUM_THREADS='4')
            wm = sp.Popen(['/usr/bin/gnome-shell','--x11','--mode=ubuntu','--sm-disable'],
                          env=env, stdin=sp.DEVNULL)
            children.append(wm)
        else:
            if any(c in str(config) + str(layout) for c in '\n\r'):
                raise Problem('安装目录和配置目录不能带换行符')
            for name in ('openbox.xml','panel.conf','terminal.desktop','folder.desktop','apps.desktop'):
                value = (layout / name).read_text(encoding='utf-8')
                value = value.replace('@MENU@',escape(str(layout / 'menu.xml')))
                value = value.replace('@HOST@',str(config if name=='panel.conf' else layout))
                (config / name).write_text(value,encoding='utf-8')
            wm = launch(['/usr/bin/openbox', '--config-file', config / 'openbox.xml'])
        for _ in range(220 if ubuntu else 80):
            if wm.poll() is not None:
                raise Problem('桌面管理器未能启动。可选 --session openbox')
            if '_NET_SUPPORTING_WM_CHECK(WINDOW)' in probe(['/usr/bin/xprop','-root','_NET_SUPPORTING_WM_CHECK']):
                break
            time.sleep(0.1)
        else:
            raise Problem('未检测到就绪的桌面，已取消启动')
        if ubuntu:
            for name in ('xsettings','keyboard','media-keys'):
                launch(['/usr/libexec/gsd-' + name])
        else:
            sp.run(['/usr/bin/xsetroot','-solid','#203655'],check=False)
            launch(['/usr/bin/tint2','-c',config/'panel.conf'])
        desktop = launch([EXE, '--ozone-platform=x11', '--disable-gpu'])
        while desktop.poll() is None:
            guard.check()
            try:
                return desktop.wait(timeout=0.4)
            except sp.TimeoutExpired:
                pass
        return desktop.returncode
    finally:
        stop_children(children)
        guard.close()
        folder.cleanup()
