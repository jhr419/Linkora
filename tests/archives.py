#!/usr/bin/env python3
"""Inspect release archives offline. Pass the directory and optional targets such as linux-x64."""
from __future__ import annotations

import hashlib
import json
import struct
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

source = Path(__file__).resolve().parent.parent
out = Path(sys.argv[1]) if len(sys.argv) > 1 else source / 'release'
version = json.loads((source / 'package.json').read_text())['version']


def machine(data: bytes) -> tuple[str, str]:
    if data.startswith(b'MZ'):
        start = struct.unpack_from('<I', data, 60)[0]
        assert data[start:start+4] == b'PE\x00\x00'
        return 'Windows', {0x8664: 'x64', 0xaa64: 'arm64'}[struct.unpack_from('<H', data, start+4)[0]]
    if data[:4] == b'\x7fELF':
        assert data[4:6] == b'\x02\x01'
        return 'Linux', {62: 'x64', 183: 'arm64'}[struct.unpack_from('<H', data, 18)[0]]
    if data[:4] == bytes.fromhex('cffaedfe'):
        return 'macOS', {0x1000007: 'x64', 0x100000c: 'arm64'}[struct.unpack_from('<I', data, 4)[0]]
    raise ValueError('Unknown native format: ' + data[:10].hex())


def members(path):
    if path.name.endswith('.zip'):
        with zipfile.ZipFile(path) as z:
            for info in z.infolist():
                if info.is_dir():
                    continue
                name = info.filename
                if 'Windows' in path.name:
                    assert name.isascii() or info.flag_bits & 0x800, name
                if not info.flag_bits & 0x800:
                    try:
                        name = name.encode('cp437').decode('utf8')
                    except (UnicodeEncodeError, UnicodeDecodeError):
                        pass
                with z.open(info) as stream:
                    yield name, stream
    else:
        with tarfile.open(path, 'r|gz') as z:
            for f in z:
                if f.isfile():
                    with z.extractfile(f) as stream:
                        yield f.name, stream


def check_asar(data, system, cpu):
    # ASAR preamble and JSON index. The byte comparison catches stale or
    # accidentally omitted files when packaging tools or build flags change.
    tag, block, size, length = struct.unpack_from('<4I', data)
    assert tag == 4 and block == size + 4 and length < size
    entries = json.loads(data[16:16 + length])['files']
    modules = entries['node_modules']['files']
    target = {'Linux': 'linux', 'Windows': 'win32', 'macOS': 'darwin'}[system] + '-' + cpu
    for scope, prefix in (('@koromix', 'koffi-'), ('@lydell', 'node-pty-')):
        assert prefix + target in modules[scope]['files'], (system, cpu, scope)
    bundle = entries['dist']['files']
    required = {'main.cjs', 'preload.cjs', 'app.css', 'app.js', 'index.html',
                'logo.svg', 'landscape.svg', 'sound.js', 'curtain.html', 'portal.py',
                'tray.png', 'icon.png'}
    assert set(bundle) == required, (system, set(bundle) ^ required)
    assert bundle['portal.py']['unpacked']
    base = 8 + block
    for name, metadata in bundle.items():
        if metadata.get('unpacked'):
            continue
        offset, length = base + int(metadata['offset']), int(metadata['size'])
        content = data[offset:offset + length]
        assert len(content) == length > 0
        if (source / 'dist').is_dir():
            assert content == (source / 'dist' / name).read_bytes(), (target, name)
    assert b'linkora-desktop' in data and b'linkora/1' in data


def check(os_name, arch):
    ext = 'tar.gz' if os_name == 'Linux' else 'zip'
    path = out / f'Linkora-{version}-{os_name}-{arch}.{ext}'
    expected = (os_name, arch)
    binary = {'Windows': '/Linkora.exe', 'macOS': '/Contents/MacOS/Linkora', 'Linux': '/Linkora'}[os_name]
    names = set()
    native = []
    linux_files = {}
    if os_name == 'Linux':
        linux_root = source / 'assets/linux'
        linux_files = {f'Linkora-linux-{arch}/' + str(f.relative_to(linux_root).as_posix()): f
                       for f in linux_root.rglob('*')
                       if f.is_file() and not set(f.parts).intersection({'.DS_Store','__pycache__'})
                       and f.suffix != '.pyc'}
    for name, stream in members(path):
        rel = PurePosixPath(name)
        assert not rel.is_absolute() and '..' not in rel.parts and name not in names, name
        assert not any(p in ('.git', '.env', 'device.json', 'settings.json', '.DS_Store', '__pycache__') for p in rel.parts)
        names.add(name)
        first = stream.read(8192)
        if name.endswith((binary, '.node', '/spawn-helper', '/OpenConsole.exe', '/conpty.dll')):
            assert machine(first) == expected, (path, name, machine(first))
            native.append(name)
        if name in linux_files:
            assert first + stream.read() == linux_files[name].read_bytes(), name
        elif name.endswith('/app.asar'):
            asar = first + stream.read()
            check_asar(asar, os_name, arch)
        elif name.endswith('/dist/portal.py'):
            assert first + stream.read() == (source / 'assets' / 'portal.py').read_bytes()
        elif name.endswith('/docs/README.md'):
            readme = (source / 'README.md').read_text().replace('](docs/', '](')
            assert (first + stream.read()).decode() == readme
        elif name.endswith('/docs/THIRD-PARTY-NOTICES.txt'):
            assert first + stream.read() == (source / 'THIRD-PARTY-NOTICES.txt').read_bytes()
        elif '/docs/' in name and name.endswith('.md') and rel.name != 'README.md':
            assert first + stream.read() == (source / 'docs' / rel.name).read_bytes()
        else:
            while stream.read(1024 * 1024):
                pass  # read every byte for the archive integrity checks
    assert any(n.endswith(binary) for n in native)
    assert any(n.endswith('/koffi.node') for n in native)
    assert any(n.endswith('/conpty.node' if os_name == 'Windows' else '/pty.node') for n in native)
    if os_name == 'Windows':
        for suffix in ('/OpenConsole.exe', '/conpty.dll', '/worker/conoutSocketWorker.js', '/conpty_console_list_agent.js'):
            assert any(n.endswith(suffix) for n in names), (path,suffix)
    if os_name == 'macOS':
        assert any(n.endswith('/spawn-helper') for n in native)
    if os_name == 'Linux':
        assert linux_files and set(linux_files) <= names, set(linux_files) - names
        assert any(n.endswith('/linkora-host') for n in names)
        assert any(n.endswith('/docs/Linux-CLI.md') for n in names)
        assert any(n.endswith('/launcher.py') for n in names)
        assert any(n.endswith('/portal.py') for n in names)
    for end in ['app.asar', 'docs/README.md', 'docs/THIRD-PARTY-NOTICES.txt', 'docs/部署与故障排查.md',
                'docs/功能对照.md', 'docs/技术与测试.md', 'koffi/src/koffi/src/static.cjs']:
        assert any(n.endswith('/'+end) for n in names), (path, end)
    digest = hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(b)
    print(f'{path.name}  OK  {len(names)} files  {len(native)} native targets  {digest.hexdigest()}', flush=True)


if __name__ == '__main__':
    targets = {f'{p}-{cpu}': (system,cpu)
               for p,system in [('darwin','macOS'),('win32','Windows'),('linux','Linux')]
               for cpu in ('arm64','x64')}
    for target in sys.argv[2:] or targets:
        if target not in targets:
            raise SystemExit('Unknown target ' + target)
        check(*targets[target])
