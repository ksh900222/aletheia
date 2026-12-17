"""Build offline desktop applications from a clean npm install and pinned binaries."""
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
BUILD, DIST = ROOT / '.desktop-build', ROOT / 'dist'
CACHE, STAGE = BUILD / 'cache', BUILD / 'stage'
VERSION = json.loads((ROOT / 'package.json').read_text())['version']
NODE = '22.24.0'
SQLITE = '11.10.0'
# Node distribution checksums and the reviewed native addon downloads.
TARGETS = {
    'darwin-arm64': (
        'f9ae3f7a1f6b2824904a30a5c9bb0b9cd9ef0d8fbc1f1c9545adaa5bc8f071b8',
        '63241aadcd63e71febe5aff617f2dbac7ad461896241f479b11ec746d805bb7a'),
    'linux-x64': (
        'd97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2',
        'ea6a09d12d43cca31782ab0e09ecf442b8e2a49f5a02b219f5f117a6601ed306'),
    'win32-x64': (
        '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366',
        '94bdd2d44203759a4e1b76f4f7e91750cfeca4190e9fe356b05c1f73599124e9'),
}


def run(*args, **kw):
    subprocess.run(args, check=True, **kw)


def get(url, expected):
    file = CACHE / url.split('/')[-1]
    if not file.exists():
        temp = file.with_suffix('.download')
        run('curl', '-fsSL', '--retry', '2', '--proto', '=https', url, '-o', temp)
        temp.replace(file)
    if hashlib.sha256(file.read_bytes()).hexdigest() != expected:
        raise ValueError(f'Checksum mismatch: {file}')
    return file


def binaries(target):
    node_sha, addon_sha = TARGETS[target]
    stem = f'node-v{NODE}-{target.replace("win32", "win")}'
    ext = '.zip' if target.startswith('win32') else '.tar.xz'
    node = get(f'https://nodejs.org/dist/v{NODE}/{stem}{ext}', node_sha)
    addon = get(f'https://github.com/WiseLibs/better-sqlite3/releases/download/v{SQLITE}/'
                f'better-sqlite3-v{SQLITE}-node-v127-{target}.tar.gz', addon_sha)
    if ext == '.zip':
        with zipfile.ZipFile(node) as z:
            yield 'node.exe', z.read(stem+'/node.exe')
            yield 'NODE-LICENSE', z.read(stem+'/LICENSE')
    else:
        with tarfile.open(node) as z:
            yield 'node', z.extractfile(stem+'/bin/node').read()
            yield 'NODE-LICENSE', z.extractfile(stem+'/LICENSE').read()
    addon_path = 'build/Release/better_sqlite3.node'
    with tarfile.open(addon) as z:
        yield 'node_modules/better-sqlite3/'+addon_path, z.extractfile(addon_path).read()


def sources():
    # Do not include a checkout's uploads, credentials, local DB or development modules.
    yield 'package.json', (STAGE / 'package.json').read_bytes()
    for base, folder in [(ROOT, 'src'), (ROOT, 'public'), (STAGE, 'node_modules')]:
        for f in sorted((base / folder).rglob('*')):
            if f.is_symlink() or not f.is_file() or f.name == '.DS_Store':
                continue
            name = f.relative_to(base).as_posix()
            if name.startswith('node_modules/sql.js/dist/') and f.name not in ('sql-wasm.js','sql-wasm.wasm'):
                continue
            if name.startswith(('node_modules/better-sqlite3/deps/', 'node_modules/exceljs/dist/')):
                continue
            if folder != 'node_modules' and (f.name.startswith('.') or f.suffix not in {'.js', '.html', '.css', '.jpeg'}):
                raise ValueError(f'Check private file: {f}')
            yield name, f.read_bytes()


def put(z, name, data):
    entry = zipfile.ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    z.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=4)


def app_icon():
    png = BUILD / 'aletheia.png'
    logo = ROOT / 'public' / 'favicon.jpeg'
    if shutil.which('sips'):
        run('sips', '-s', 'format', 'png', logo, '--out', png)
    else:
        run('convert', logo, png)
    return png


def executable(target, common):
    print('Building', target, flush=True)
    platform, arch = target.split('-')
    work = BUILD / target
    work.mkdir(exist_ok=True)
    for f in (ROOT / 'tools' / 'desktop').glob('*.go'):
        shutil.copyfile(f, work / f.name)
    if platform == 'win32':
        # Generate native multi-resolution resources before cross-compiling.
        run('go', 'run', 'github.com/tc-hib/go-winres@v0.3.3', 'simply',
            '--arch', 'amd64', '--manifest', 'none', '--icon', app_icon(),
            '--product-name', 'Aletheia', '--file-description', 'Aletheia',
            '--product-version', VERSION, '--file-version', VERSION, cwd=work)
    shutil.copyfile(common, work / 'app.zip')
    with zipfile.ZipFile(work / 'app.zip', 'a') as z:
        for name, data in binaries(target):
            put(z, name, data)
    env = {**os.environ, 'CGO_ENABLED':'0', 'GO111MODULE':'off',
           'GOOS':'windows' if platform == 'win32' else platform,
           'GOARCH':'amd64' if arch == 'x64' else arch}
    key = (ROOT / 'tools/desktop/update-key.hex').read_text().strip()
    if not re.fullmatch('[a-f0-9]{64}', key):
        raise ValueError('Invalid release public key')
    flags = f'-s -w -X main.updateKey={key} -X main.target={target}' + (' -H=windowsgui' if platform == 'win32' else '')
    run('go', 'build', '-trimpath', '-ldflags', flags, '-o', 'launcher', '.', env=env, cwd=work)
    return work / 'launcher'


def tgz(entries):
    result = io.BytesIO()
    with tarfile.open(mode='w:gz', fileobj=result, format=tarfile.USTAR_FORMAT, compresslevel=1) as tf:
        for filename, data, mode in entries:
            item = tarfile.TarInfo('./'+filename)
            item.size, item.mode, item.uname, item.gname = len(data), mode, 'root', 'root'
            tf.addfile(item, io.BytesIO(data))
    return result.getvalue()


def deb(binary):
    # https://manpages.debian.org/bookworm/dpkg-dev/deb.5.en.html
    control = f"""Package: aletheia
Version: {VERSION}-1
Section: utils
Priority: optional
Architecture: amd64
Maintainer: Aletheia <ksh900222@users.noreply.github.com>
Depends: libc6 (>= 2.29), libstdc++6, xdg-utils
Installed-Size: {binary.stat().st_size//1024 + 128}
Description: Aletheia desktop project planner
 Local project scheduling, reports and Gantt charts in your browser.
"""
    desktop = """[Desktop Entry]
Type=Application
Name=Aletheia
Comment=Local project planner
Comment[ko]=일정과 업무 기록 관리
Exec=/usr/bin/aletheia
Icon=aletheia
Terminal=false
Categories=Office;ProjectManagement;
"""
    png = app_icon()
    data = tgz([('usr/bin/aletheia',binary.read_bytes(),0o755),
                ('usr/share/applications/aletheia.desktop',desktop.encode(),0o644),
                ('usr/share/pixmaps/aletheia.png',png.read_bytes(),0o644)])
    with (DIST / 'Aletheia-Ubuntu-amd64.deb').open('wb') as out:
        out.write(b'!<arch>\n')
        for name, content in [('debian-binary', b'2.0\n'),
                              ('control.tar.gz', tgz([('control',control.encode(),0o644)])),
                              ('data.tar.gz', data)]:
            out.write(f'{name:<16}{0:<12}{0:<6}{0:<6}{"100644":<8}{len(content):<10}`\n'.encode())
            out.write(content)
            if len(content) % 2:
                out.write(b'\n')


def mac(binary):
    app = DIST / 'Aletheia.app'
    contents = app / 'Contents'
    (contents / 'MacOS').mkdir(exist_ok=True, parents=True)
    shutil.copy2(binary, contents / 'MacOS' / 'Aletheia')
    resources = contents / 'Resources'
    resources.mkdir(exist_ok=True)
    icons = BUILD / 'Aletheia.iconset'
    icons.mkdir(exist_ok=True)
    for size in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            name = f'icon_{size}x{size}' + ('@2x' if scale == 2 else '') + '.png'
            run('sips', '-s', 'format', 'png', '-Z', str(size*scale), ROOT / 'public/favicon.jpeg',
                '--out', icons / name, stdout=subprocess.DEVNULL)
    run('iconutil', '-c', 'icns', icons, '-o', resources / 'Aletheia.icns')
    info = dict(CFBundleName='Aletheia', CFBundleDisplayName='Aletheia', CFBundleIconFile='Aletheia.icns',
                CFBundleIdentifier='io.github.ksh900222.aletheia', CFBundleExecutable='Aletheia',
                CFBundlePackageType='APPL', CFBundleShortVersionString=VERSION, CFBundleVersion='1',
                LSMinimumSystemVersion='13.0', LSUIElement=True)
    (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
    run('codesign', '--force', '--sign', '-', app)
    run('codesign', '--verify', '--strict', app)

    # Publish the verified app and its archive together. Never reuse a ZIP
    # left by the previous release if the packaging step fails.
    archive = DIST / 'Aletheia-macOS-arm64.zip'
    pending = BUILD / 'Aletheia-macOS-arm64.tmp.zip'
    pending.unlink(missing_ok=True)
    run('ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, pending)
    with zipfile.ZipFile(pending) as z:
        prefix = app.name + '/Contents/'
        meta = plistlib.loads(z.read(prefix + 'Info.plist'))
        if meta['CFBundleShortVersionString'] != VERSION or (
                z.read(prefix + 'MacOS/Aletheia') != (contents / 'MacOS/Aletheia').read_bytes()):
            raise ValueError('macOS archive does not match the signed application')
    pending.replace(archive)


def main(targets):
    for d in (DIST, CACHE, STAGE):
        d.mkdir(parents=True, exist_ok=True)
    for name in ('package.json', 'package-lock.json'):
        shutil.copyfile(ROOT / name, STAGE / name)
    run('npm', 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', cwd=STAGE)
    pkg = STAGE / 'node_modules' / 'better-sqlite3' / 'package.json'
    if json.loads(pkg.read_text())['version'] != SQLITE:
        raise ValueError('Update the native addon pins to match the lockfile')
    common = BUILD / 'common.zip'
    with zipfile.ZipFile(common, 'w') as z:
        for name, data in sources():
            put(z, name, data)
    for target in targets:
        binary = executable(target, common)
        if target == 'linux-x64':
            deb(binary)
        elif target == 'darwin-arm64':
            mac(binary)
        else:
            shutil.copyfile(binary, DIST / 'Aletheia-Windows-x64.exe')


if __name__ == '__main__':
    platforms = sys.argv[1:] or list(TARGETS)
    if not set(platforms).issubset(TARGETS):
        raise SystemExit('Available targets: '+', '.join(TARGETS))
    main(platforms)
