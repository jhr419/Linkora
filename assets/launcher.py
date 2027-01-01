#!/usr/bin/env python3
"""Optional Linux desktop-menu entry for the current user. Never runs at app startup."""
import argparse
import os
from pathlib import Path

parser = argparse.ArgumentParser(description='Create or remove a Linkora menu shortcut for this user.')
parser.add_argument('--remove', action='store_true', help='Remove this managed shortcut only')
opt = parser.parse_args()
folder = Path(__file__).resolve().parent
root = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
if not root.is_absolute():
    raise SystemExit('XDG_DATA_HOME must be absolute')
dest = root / 'applications' / 'com.linkora.desktop'
marker = 'X-Linkora-Managed=true'
if dest.is_symlink() or (dest.exists() and marker not in dest.read_text().splitlines()):
    raise SystemExit('An unrelated desktop file exists. Left unchanged.')
if opt.remove:
    if dest.exists():
        dest.unlink()
    print('Removed Linkora menu shortcut.')
else:
    exe = folder / 'Linkora'
    icon = folder / 'linkora.png'
    if not exe.is_file() or not icon.is_file():
        raise SystemExit('Run this script inside the extracted Linkora folder.')
    if set(str(exe)) & set('\r\n\\\x00"'):
        raise SystemExit('Choose an installation path without line breaks, backslashes or quotes.')
    value = str(exe).replace('%', '%%').replace('$', r'\\$').replace(chr(96), r'\\' + chr(96))
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text('\n'.join([
        '[Desktop Entry]', 'Version=1.0', 'Type=Application', 'Name=Linkora',
        'Comment=Remote Desktop over SSH or VPN', 'Comment[zh_CN]=用已有 SSH 或 VPN 连接自己的电脑',
        'Categories=Network;RemoteAccess;', 'Terminal=false', 'StartupWMClass=Linkora',
        'Exec="' + value + '"', 'Icon=' + str(icon), marker, ''
    ]))
    print('Created Linkora menu shortcut at', dest)
