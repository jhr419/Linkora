#!/usr/bin/env python3
"""Compare an entire .deb to the Linux tarball. Read only, no dpkg or root needed."""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import tarfile

root = Path(__file__).resolve().parent.parent
version = json.loads((root/'package.json').read_text())['version']
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory', type=Path, default=root/'release', nargs='?')
parser.add_argument('--arch', choices=('x64','arm64'), default='x64')
args = parser.parse_args()
deb_cpu = 'amd64' if args.arch=='x64' else args.arch
package = args.directory / f'linkora-host_{version}_{deb_cpu}.deb'
portable = args.directory / f'Linkora-{version}-Linux-{args.arch}.tar.gz'


def ar_contents(file):
    with file.open('rb') as stream:
        assert stream.read(8)==b'!<arch>\n'
        for name in ['debian-binary','control.tar.gz','data.tar.gz']:
            header = stream.read(60)
            assert header[:16].rstrip().rstrip(b'/')==name.encode() and header[58:]==bytes((96,10))
            size = int(header[48:58])
            raw = stream.read(size)
            assert len(raw)==size
            if size%2:
                assert stream.read(1)==b'\n'
            yield name,raw
        assert not stream.read(1)


def files(archive):
    found = set()
    for entry in archive:
        name=PurePosixPath(entry.name)
        assert name not in found and not name.is_absolute() and '..' not in name.parts
        found.add(name)
        if entry.isdir():
            continue
        assert entry.isfile() or entry.issym()
        yield entry,name


def hashes(f):
    sha = hashlib.sha256()
    md = hashlib.md5(usedforsecurity=False)
    for chunk in iter(lambda:f.read(1024*512),b''):
        sha.update(chunk)
        md.update(chunk)
    return sha.hexdigest(),md.hexdigest()


expected = {}
with tarfile.open(portable,'r|gz') as tar:
    for entry,path in files(tar):
        name = path.relative_to('Linkora-linux-'+args.arch).as_posix()
        assert entry.isfile()
        expected['opt/linkora/'+name]=hashes(tar.extractfile(entry))[0]

for source,target in [
    ('host/linkora-virtual.service','usr/lib/systemd/user/linkora-virtual.service'),
    ('host/linkora.desktop','usr/share/applications/com.linkora.desktop'),
    ('docs/THIRD-PARTY-NOTICES.txt','usr/share/doc/linkora-host/copyright')]:
    expected[target]=expected['opt/linkora/'+source]

control={}
content={}
md5sums={}
links={}
for name,blob in ar_contents(package):
    if name=='debian-binary':
        assert blob==b'2.0\n'
        continue
    with tarfile.open(fileobj=io.BytesIO(blob),mode='r|gz') as tar:
        for entry,path in files(tar):
            key=path.as_posix()
            assert entry.uid==entry.gid==0
            if name=='control.tar.gz':
                assert entry.isfile()
                control[key]=tar.extractfile(entry).read().decode()
                assert entry.mode==(0o755 if key in ['postinst','prerm'] else 0o644)
                continue
            if entry.issym():
                links[key]=entry.linkname
                continue
            assert entry.mode in (0o644,0o755)
            if key in ['opt/linkora/Linkora','opt/linkora/linkora-host']:
                assert entry.mode==0o755
            content[key],md5sums[key]=hashes(tar.extractfile(entry))
assert expected==content
assert links=={'usr/bin/linkora':'/opt/linkora/Linkora','usr/bin/linkora-host':'/opt/linkora/linkora-host'}
assert set(control)=={'control','postinst','prerm','md5sums'}
for field in ('Package: linkora-host','Version: '+version,'Architecture: '+deb_cpu):
    assert field in control['control'].splitlines()
assert {s.split('  ',1)[1]:s.split('  ',1)[0] for s in control['md5sums'].splitlines()}==md5sums
for name in ['postinst','prerm']:
    assert control[name].startswith('#!/bin/sh\nset -eu\n')
    assert control[name] in (root/'scripts/debian.py').read_text()
print(package.name, 'OK', len(content), 'files,', len(links), 'symlinks, all payloads match the Linux release')
