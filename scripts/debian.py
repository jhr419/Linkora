#!/usr/bin/env python3
"""Build a reproducible amd64 or arm64 .deb from this project's own Linux release."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parent.parent
VERSION = json.loads((ROOT / 'package.json').read_text())['version']
EPOCH = int(os.environ.get('SOURCE_DATE_EPOCH', '1798761600'))
DEPS = [
    'python3 (>= 3.9)', 'python3-gi', 'libc6 (>= 2.31)', 'libgtk-3-0t64 | libgtk-3-0',
    'libasound2t64 | libasound2', 'libcups2t64 | libcups2', 'libatk-bridge2.0-0t64 | libatk-bridge2.0-0',
    'libnss3', 'libnspr4', 'libx11-6', 'libxtst6', 'libxrandr2', 'libxdamage1', 'libxkbcommon0',
    'libgbm1', 'libdrm2', 'libxfixes3', 'libxcomposite1', 'libdbus-1-3', 'libxss1', 'libxcb1',
    'libxext6', 'libexpat1', 'libxcursor1', 'dbus-user-session', 'dbus-daemon',
    'xauth', 'x11-utils', 'x11-xserver-utils', 'xvfb', 'openbox', 'tint2',
    'pcmanfm', 'xterm', 'fonts-wqy-microhei | fonts-noto-cjk', 'fonts-dejavu-core', 'pulseaudio-utils',
]
# Do not change sysctls or install a setuid sandbox. Only register the package-specific
# policy on systems that require user namespace mediation and have AppArmor 4.
POSTINST = """#!/bin/sh
set -eu
profile=/etc/apparmor.d/linkora
source=/opt/linkora/host/linkora.apparmor
if [ "$1" = configure ] && [ -x /usr/sbin/apparmor_parser ] &&
   [ -f /etc/apparmor.d/abi/4.0 ] &&
   [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true)" = 1 ]; then
    if [ ! -e "$profile" ] && [ ! -L "$profile" ]; then
        ln -s "$source" "$profile"
    fi
    if [ "$(readlink "$profile" || true)" = "$source" ] && [ ! -e /etc/apparmor.d/disable/linkora ]; then
        /usr/sbin/apparmor_parser --replace --skip-read-cache "$profile" ||
            echo "Linkora: cannot load the per-application AppArmor policy. Ask the administrator." >&2
    else
        echo "Linkora: retaining the system administrator's existing AppArmor policy." >&2
    fi
fi
exit 0
"""
PRERM = """#!/bin/sh
set -eu
profile=/etc/apparmor.d/linkora
source=/opt/linkora/host/linkora.apparmor
if [ "$1" = remove ] && [ "$(readlink "$profile" || true)" = "$source" ]; then
    if [ -x /usr/sbin/apparmor_parser ]; then
        /usr/sbin/apparmor_parser --remove "$profile" 2>/dev/null || true
    fi
    rm -f -- "$profile"
fi
exit 0
"""


def member(name, mode=0o644):
    item = tarfile.TarInfo('./' + name)
    item.mode, item.mtime = mode, EPOCH
    item.uid = item.gid = 0
    item.uname = item.gname = 'root'
    return item


def add(tar, name, content, mode=0o644):
    item = member(name, mode)
    raw = content.encode() if isinstance(content, str) else content
    item.size = len(raw)
    tar.addfile(item, io.BytesIO(raw))


def ar_member(f, name, source):
    length = source.stat().st_size
    head = f'{name + "/":<16}{EPOCH:<12}{0:<6}{0:<6}{"100644":<8}{length:<10}' + chr(96) + '\n'
    assert len(head) == 60
    f.write(head.encode('ascii'))
    with source.open('rb') as stream:
        shutil.copyfileobj(stream, f)
    if length % 2:
        f.write(b'\n')


def convert(app, output, arch):
    prefix = 'Linkora-linux-' + arch
    deb_arch = {'x64': 'amd64', 'arm64': 'arm64'}[arch]
    dest = output / f'linkora-host_{VERSION}_{deb_arch}.deb'
    entries, sums = set(), []
    directories = set()
    def mkdirs(tar, path):
        for folder in reversed(PurePosixPath(path).parents):
            if str(folder) == '.' or folder in directories:
                continue
            d = member(str(folder), 0o755)
            d.type = tarfile.DIRTYPE
            tar.addfile(d)
            directories.add(folder)
    total = 0
    with tempfile.TemporaryDirectory(dir=output) as folder:
        tmp = Path(folder)
        (tmp / 'debian-binary').write_bytes(b'2.0\n')
        with gzip.GzipFile(str(tmp / 'data.tar.gz'), 'wb', compresslevel=5, mtime=EPOCH) as out, \
                tarfile.open(fileobj=out, mode='w|', format=tarfile.GNU_FORMAT) as tar, \
                tarfile.open(app, 'r|gz') as src:
            for part in src:
                name = PurePosixPath(part.name)
                if name.is_absolute() or '..' in name.parts or name.parts[0] != prefix:
                    raise ValueError('Unexpected archive path ' + part.name)
                if part.isdir():
                    continue
                if not part.isfile() or '__pycache__' in name.parts or name.suffix == '.pyc':
                    raise ValueError('Unexpected archive member ' + part.name)
                rel = name.relative_to(prefix).as_posix()
                if rel in entries:
                    raise ValueError('Duplicate archive entry ' + rel)
                entries.add(rel)
                target = 'opt/linkora/' + rel
                raw = src.extractfile(part).read()
                if rel == 'Linkora':
                    if raw[:4] != b'\x7fELF' or int.from_bytes(raw[18:20], 'little') != {'x64':62,'arm64':183}[arch]:
                        raise ValueError('ELF architecture does not match')
                mode = 0o755 if part.mode & stat.S_IXUSR else 0o644
                if rel in ('Linkora', 'linkora-host') and mode != 0o755:
                    raise ValueError('Missing executable permission')
                mkdirs(tar, target)
                add(tar, target, raw, mode)
                sums.append(hashlib.md5(raw,usedforsecurity=False).hexdigest()+'  '+target+'\n')
                total += len(raw)
                for key, path in [('host/linkora-virtual.service', 'usr/lib/systemd/user/linkora-virtual.service'),
                                  ('host/linkora.desktop','usr/share/applications/com.linkora.desktop'),
                                  ('docs/THIRD-PARTY-NOTICES.txt','usr/share/doc/linkora-host/copyright')]:
                    if rel == key:
                        mkdirs(tar,path)
                        add(tar, path, raw)
                        sums.append(hashlib.md5(raw,usedforsecurity=False).hexdigest()+'  '+path+'\n')
                        total += len(raw)
            if not {'Linkora','linkora-host','host/runtime.py','host/linkora-virtual.service',
                    'host/linkora.apparmor','host/linkora.desktop','resources/app.asar'} <= entries:
                raise ValueError('Incomplete Linux package')
            for path, to in [('usr/bin/linkora-host','/opt/linkora/linkora-host'),
                             ('usr/bin/linkora','/opt/linkora/Linkora')]:
                mkdirs(tar,path)
                item = member(path, 0o777)
                item.type, item.linkname = tarfile.SYMTYPE, to
                tar.addfile(item)
        control = f"""Package: linkora-host
Version: {VERSION}
Section: net
Priority: optional
Architecture: {deb_arch}
Maintainer: Linkora local builds <linkora@localhost.invalid>
Installed-Size: {(total + 1023) // 1024}
Depends: {', '.join(DEPS)}
Suggests: openssh-client, openssh-server, xdg-desktop-portal, pulseaudio
Description: Linkora desktop and per-user command line host
 Manage an existing Linux desktop or a separate virtual desktop.
 Remote access and login startup are both disabled on a fresh install.
"""
        with gzip.GzipFile(str(tmp / 'control.tar.gz'), 'wb', compresslevel=6, mtime=EPOCH) as out, \
                tarfile.open(fileobj=out, mode='w|', format=tarfile.GNU_FORMAT) as tar:
            add(tar, 'control', control)
            add(tar, 'md5sums', ''.join(sorted(sums)))
            add(tar, 'postinst', POSTINST, 0o755)
            add(tar, 'prerm', PRERM, 0o755)
        with (tmp / 'payload.deb').open('wb') as pkg:
            pkg.write(b'!<arch>\n')
            for item in ('debian-binary', 'control.tar.gz', 'data.tar.gz'):
                ar_member(pkg, item, tmp / item)
        os.replace(tmp / 'payload.deb', dest)
    print(dest.name, dest.stat().st_size, 'bytes', len(entries), 'files')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dir', type=Path, default=ROOT/'release')
    parser.add_argument('--arch', choices=('x64','arm64'), default='x64')
    args = parser.parse_args()
    convert(args.dir / f'Linkora-{VERSION}-Linux-{args.arch}.tar.gz', args.dir, args.arch)
