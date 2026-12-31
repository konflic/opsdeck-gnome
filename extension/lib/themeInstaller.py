# SPDX-License-Identifier: MIT
"""Inventory, stage and install desktop themes outside the GTK process."""
import base64
import configparser
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import sys
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile

HOME = Path.home()
DATA = Path(os.environ.get('XDG_DATA_HOME') or HOME / '.local/share')
SYSTEM = [Path(p) for p in (os.environ.get('XDG_DATA_DIRS') or '/usr/local/share:/usr/share').split(':') if p.startswith('/')]
STORE = DATA / 'opsdeck/appearance'
GROUPS = {'icons': ['icon-theme', 'cursor-theme'], 'themes': ['gtk-theme', 'shell'], 'sounds': ['theme-name']}
LIMIT = 128 * 1024**2
UNPACKED = 512 * 1024**2
COUNT = 150000
FORMATS = ('.zip', '.tar', '.tar.xz', '.tar.gz', '.tar.bz2', '.tgz', '.txz')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def valid_name(name):
    return name and not name.startswith('.') and '/' not in name and name.isprintable() and len(name) <= 200


def metadata(path):
    index = path / 'index.theme'
    data = configparser.ConfigParser(interpolation=None, strict=False)
    if index.is_file() and index.stat().st_size <= 1024**2:
        try:
            data.read(index, encoding='utf-8')
        except (configparser.Error, UnicodeError):
            return {}
    return data


def components(path):
    info = metadata(path)
    kinds = []
    inherits = []
    if 'Icon Theme' in info:
        icon = info['Icon Theme']
        inherits = list(filter(None, re.split(r'\s*[,;]\s*', icon.get('Inherits', ''))))
        if icon.get('Directories') and icon.get('Hidden', '').lower() != 'true':
            kinds.append('icon-theme')
    if (path / 'cursors').is_dir() and any((path / 'cursors' / n).is_file() for n in ('left_ptr', 'default', 'arrow')):
        kinds.append('cursor-theme')
    if (path / 'gtk-3.0/gtk.css').is_file() or (path / 'gtk-2.0/gtkrc').is_file():
        kinds.append('gtk-theme')
    if (path / 'gnome-shell/gnome-shell.css').is_file():
        kinds.append('shell')
    if 'Sound Theme' in info:
        kinds.append('theme-name')
        inherits += info['Sound Theme'].get('Inherits', '').split(',')
    return kinds, [base.strip(' "') for base in inherits if base]


def cursor_sample(folder):
    # Xcursor image chunks store little-endian premultiplied ARGB pixels.
    for name in ('left_ptr', 'default', 'arrow'):
        try:
            file = folder / 'cursors' / name
            if not file.is_file():
                continue
            with file.open('rb') as f:
                magic, offset, _, count = struct.unpack('<4sIII', f.read(16))
                if magic != b'Xcur' or count > 4096:
                    continue
                f.seek(offset)
                images = [(abs(size - 32), pos) for kind, size, pos in struct.iter_unpack('<III', f.read(12 * count))
                          if kind == 0xfffd0002]
                if not images:
                    continue
                f.seek(min(images)[1])
                header, _, _, _, w, h = struct.unpack('<6I', f.read(24))
                if header != 36 or not (0 < w <= 96 and 0 < h <= 96):
                    continue
                f.seek(12, 1)
                pixels = f.read(w * h * 4)
                if len(pixels) == w * h * 4:
                    return [w, h, base64.b64encode(pixels).decode()]
        except (OSError, struct.error):
            continue


def fingerprint(path):
    st = path.lstat()
    return f'{st.st_dev}-{st.st_ino}-{st.st_ctime_ns}'


def removable(path):
    return (path.name not in ('default', 'hicolor') and not path.is_symlink() and
            not path.parent.is_symlink() and path.is_dir() and path.stat().st_uid == os.getuid())


def inventory():
    entries = []
    for group, keys in GROUPS.items():
        roots = [DATA / group]
        if group != 'sounds':
            roots.insert(0, HOME / ('.' + group))
        for root in dict.fromkeys(roots + [d / group for d in SYSTEM]):
            if not root.is_dir():
                continue
            try:
                folders = sorted(root.iterdir())
            except OSError:
                continue
            for path in folders:
                try:
                    if not valid_name(path.name) or not path.is_dir():
                        continue
                    kinds, inherits = components(path)
                    kinds = [key for key in kinds if key in keys]
                    if not kinds:
                        continue
                    user = root in roots
                    row = dict(name=path.name, path=str(path), kinds=kinds, inherits=inherits,
                               user=user, stamp=fingerprint(path), removable=user and removable(path))
                    if 'cursor-theme' in kinds:
                        row['cursor'] = cursor_sample(path)
                    if user and (path / '.opsdeck-release.json').is_file():
                        marker = path / '.opsdeck-release.json'
                        if marker.stat().st_size < 2048:
                            try:
                                release = json.loads(marker.read_text())
                                if isinstance(release, dict) and all(isinstance(release.get(k), str) for k in ('repo', 'tag')):
                                    row['release'] = release
                            except ValueError:
                                pass
                    entries.append(row)
                except (OSError, RuntimeError):
                    continue
    for root in SYSTEM:
        for css in (root / 'gnome-shell/theme').glob('*.css'):
            if css.is_file() and valid_name(css.stem):
                entries.append(dict(name=css.stem, path=str(css), kinds=['shell'], user=False, inherits=[]))
    return entries


def https(url):
    parsed = urllib.parse.urlsplit(url)
    require(parsed.scheme == 'https' and parsed.hostname and not parsed.username, 'Use an HTTPS download link.')
    return url


class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, https(newurl))


def fetch(url, limit):
    request = urllib.request.Request(https(url), headers={'User-Agent': 'OpsDeck-Appearance'})
    with urllib.request.build_opener(Redirect()).open(request, timeout=20) as response:
        data = response.read(limit + 1)
    require(len(data) <= limit, 'Download exceeds the size limit.')
    return data


def preview(url):
    return base64.b64encode(fetch(url, 6 * 1024**2)).decode()


def search(topic, query):
    require(topic in ('icon-theme', 'cursor-theme', 'gnome-shell-theme', 'gtk-theme', 'sound-theme'),
            'Select a theme category.')
    params = urllib.parse.urlencode(dict(q=f'{query[:100]} topic:{topic} fork:false', sort='stars', per_page=20))
    data = json.loads(fetch('https://api.github.com/search/repositories?' + params, 2 * 1024**2))
    return [repo['full_name'] for repo in data['items'] if re.fullmatch(r'[\w-]+/[\w.-]+', repo['full_name'], re.ASCII)]


def latest(repo):
    require(re.fullmatch(r'[\w-]+/[\w.-]+', repo, re.ASCII), 'Enter a GitHub owner/repository.')
    data = json.loads(fetch(f'https://api.github.com/repos/{repo}/releases/latest', 4 * 1024**2))
    assets = [dict(name=a['name'], url=https(a['browser_download_url']), digest=a.get('digest'))
              for a in data['assets'] if a['name'].lower().endswith(FORMATS) and a['size'] <= LIMIT
              and 'windows' not in a['name'].lower()]
    assets.append(dict(name='Source archive', url=https(data['tarball_url'])))
    return dict(repo=repo, tag=data['tag_name'], assets=assets)


def members(src):
    # Yield a stream only until the next iteration. Links are created last.
    if src.is_dir():
        for root, dirs, files in os.walk(src):
            dirs[:] = [d for d in dirs if d != '.git']
            for name in dirs + files:
                path = Path(root) / name
                rel = str(path.relative_to(src.parent))
                st = path.lstat()
                if stat.S_ISLNK(st.st_mode):
                    yield rel, 0, None, os.readlink(path)
                elif stat.S_ISREG(st.st_mode):
                    with path.open('rb') as stream:
                        yield rel, st.st_size, stream, None
                else:
                    require(stat.S_ISDIR(st.st_mode), 'Unexpected special file.')
    elif zipfile.is_zipfile(src):
        with zipfile.ZipFile(src) as z:
            for entry in z.infolist():
                if entry.is_dir():
                    continue
                mode = entry.external_attr >> 16
                if stat.S_ISLNK(mode):
                    require(entry.file_size <= 4096, 'Invalid link.')
                    yield entry.filename, 0, None, z.read(entry).decode()
                else:
                    require(stat.S_IFMT(mode) in (0, stat.S_IFREG), 'Unexpected ZIP entry.')
                    with z.open(entry) as stream:
                        yield entry.filename, entry.file_size, stream, None
    else:
        with tarfile.open(src, 'r:*') as archive:
            for entry in archive:
                if entry.isdir():
                    continue
                if entry.issym():
                    yield entry.name, 0, None, entry.linkname
                else:
                    require(entry.isfile() and not entry.sparse, 'Unexpected archive entry.')
                    with archive.extractfile(entry) as stream:
                        yield entry.name, entry.size, stream, None


def unpack(src, folder):
    links = []
    total = 0
    candidates = set()
    for i, (name, size, stream, link) in enumerate(members(src)):
        rel = Path(name)
        total += size
        require(i < COUNT and 0 <= size and total <= UNPACKED, 'Too many files or too much unpacked data.')
        require(rel.parts and not rel.is_absolute() and '..' not in rel.parts and len(rel.parts) <= 32,
                'Unsafe path in theme.')
        target = folder / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        if '.opsdeck-release.json' in rel.parts or '.git' in rel.parts:
            continue
        if link is not None:
            require(not os.path.isabs(link), 'Absolute links are not allowed.')
            links.append((target, link))
        else:
            with target.open('xb') as out:
                shutil.copyfileobj(stream, out)
                require(out.tell() == size, 'Incomplete file.')
        if target.name == 'index.theme':
            candidates.add(target.parent)
        if target.parent.name in ('gtk-3.0', 'gtk-2.0', 'gnome-shell', 'cursors') and target.parent != folder:
            candidates.add(target.parent.parent)
    for target, link in links:
        target.symlink_to(link)
    # Canonicalize aliases before moving any theme out of the archive.
    # A relative path that leaves and re-enters a wrapper can otherwise
    # acquire a completely different meaning after installation.
    resolved = []
    for target, link in links:
        dest = target.resolve()
        require(dest.is_relative_to(folder), 'Link escapes the archive.')
        relative = os.path.relpath(dest, target.parent)
        if relative != link:
            target.unlink()
            target.symlink_to(relative)
        resolved.append((target, dest))
    return candidates, resolved


def prepare(source, release=None, digest=None):
    STORE.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not STORE.is_symlink() and STORE.stat().st_uid == os.getuid(), 'Untrusted staging folder.')
    for old in STORE.glob('stage-*'):
        if not old.is_symlink() and not (old / 'committing').exists() and time.time() - old.stat().st_mtime > 86400:
            shutil.rmtree(old, ignore_errors=True)
    stage = Path(tempfile.mkdtemp(prefix='stage-', dir=STORE))
    try:
        folder = stage / 'files'
        folder.mkdir()
        if source.startswith('/'):
            src = Path(source)
            require(not src.is_symlink() and (src.is_dir() or src.is_file() and src.stat().st_size <= LIMIT),
                    'Choose a regular archive up to 128 MiB or a folder.')
            require(not stage.is_relative_to(src.resolve()), 'Choose a theme folder.')
        else:
            src = stage / 'download'
            data = fetch(source, LIMIT)
            if digest:
                require(digest == 'sha256:' + hashlib.sha256(data).hexdigest(), 'Release checksum mismatch.')
            src.write_bytes(data)
        candidates, links = unpack(src, folder)
        items = []
        for path in sorted(candidates):
            kinds, inherits = components(path)
            if not kinds:
                continue
            name = path.name if path != folder else re.split(r'\.tar|\.zip|\.tgz|\.txz', Path(urllib.parse.urlsplit(source).path).name)[0]
            if not valid_name(name) or name in ('hicolor', 'default'):
                continue
            for group, keys in GROUPS.items():
                selected = [k for k in kinds if k in keys]
                if not selected:
                    continue
                target = DATA / group / name
                stamp = fingerprint(target) if os.path.lexists(target) else ''
                blocked = bool(stamp and (not removable(target) or not set(components(target)[0]).intersection(keys)))
                requires = set()
                for file, resolved in links:
                    if file.is_relative_to(path) and not resolved.is_relative_to(path):
                        # A variant can share assets with a sibling theme only
                        # when both will move to the same parent together.
                        if path == folder or not resolved.is_relative_to(path.parent) or resolved == path.parent:
                            blocked = True
                            break
                        sibling = path.parent / resolved.relative_to(path.parent).parts[0]
                        requires.add(str(sibling.relative_to(folder)))
                items.append(dict(name=name, group=group, kinds=selected, inherits=inherits, stamp=stamp,
                                  blocked=blocked, requires=sorted(requires), rel=str(path.relative_to(folder))))
                require(len(items) <= 256, 'Too many variants in one archive.')
        for item in items:
            siblings = {i['rel'] for i in items if i['group'] == item['group']}
            if not siblings.issuperset(item['requires']):
                item['blocked'] = True
        require(items, 'No ready-to-use themes found. Choose a built theme archive, not an installer.')
        (stage / 'plan.json').write_text(json.dumps(dict(items=items, release=release)))
        return dict(token=stage.name, items=items)
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise


def rename(src, dst, flags):
    # Linux RENAME_NOREPLACE or RENAME_EXCHANGE, both atomic.
    if ctypes.CDLL(None, use_errno=True).renameat2(-100, os.fsencode(src), -100, os.fsencode(dst), flags):
        raise ValueError('Cannot safely move theme. Refresh and retry.')


def commit(token, indices):
    require(re.fullmatch(r'stage-[a-z0-9_]{8}', token), 'Invalid staging folder.')
    stage = STORE / token
    require(not stage.is_symlink(), 'Invalid staging folder.')
    if not indices:
        require(not (stage / 'committing').exists(), 'Theme operation already started.')
        shutil.rmtree(stage)
        return
    plan = json.loads((stage / 'plan.json').read_text())
    moves = []
    for index in indices:
        item = plan['items'][index]
        selected = {plan['items'][i]['rel'] for i in indices if plan['items'][i]['group'] == item['group']}
        require(selected.issuperset(item['requires']), 'Also select the required base theme.')
        src = stage / 'files' / item['rel']
        dest = DATA / item['group'] / item['name']
        require(not item['blocked'] and not dest.parent.is_symlink(), 'Protected or linked theme folder.')
        dest.parent.mkdir(parents=True, exist_ok=True)
        if item['stamp']:
            require(removable(dest) and fingerprint(dest) == item['stamp'], 'Theme changed. Inspect it again.')
        else:
            require(not os.path.lexists(dest), 'A theme already exists here.')
        require(all(dest != d and not src.is_relative_to(s) and not s.is_relative_to(src) for s, d, _ in moves),
                'Choose only one variant for each destination and folder.')
        moves.append((src, dest, bool(item['stamp'])))
    # Never garbage-collect a stage that may contain a previous installation.
    (stage / 'committing').touch(exist_ok=False)
    done = []
    try:
        for src, dest, replace in moves:
            if plan['release']:
                (src / '.opsdeck-release.json').write_text(json.dumps(plan['release']))
            rename(src, dest, 2 if replace else 1)
            done.append((src, dest, replace))
    except Exception:
        for src, dest, replace in reversed(done):
            rename(dest, src, 2 if replace else 1)
        shutil.rmtree(stage, ignore_errors=True)
        raise
    if any(replace for _, _, replace in done):
        backup = Path(tempfile.mkdtemp(prefix='backup-', dir=STORE))
        for src, dest, replace in done:
            if replace:
                (backup / dest.parent.name).mkdir(exist_ok=True)
                src.rename(backup / dest.parent.name / dest.name)
        shutil.rmtree(stage)
        return str(backup)
    shutil.rmtree(stage)


def trash(path, stamp):
    from gi.repository import Gio
    row = next((e for e in inventory() if e['path'] == path and e.get('removable')), None)
    require(row and row['stamp'] == stamp, 'Protected theme or folder changed. Refresh first.')
    Gio.File.new_for_path(path).trash(None)


if __name__ == '__main__':
    try:
        actions = {'search': search, 'preview': preview, 'list': inventory, 'latest': latest, 'prepare': prepare, 'commit': commit, 'trash': trash}
        print(json.dumps(actions[sys.argv[1]](*json.load(sys.stdin))))
    except Exception as error:
        sys.exit(str(error)[:400])
