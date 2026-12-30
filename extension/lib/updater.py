# SPDX-License-Identifier: MIT
"""OpsDeck's per-user release helper. Runs outside the compositor."""
import ctypes
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile

UUID = 'opsdeck@nasif-naseef.github.io'
ASSET = UUID + '.shell-extension.zip'
API = 'https://api.github.com/repos/konflic/opsdeck-gnome/releases'
HOSTS = {'api.github.com', 'github.com', 'release-assets.githubusercontent.com',
         'objects.githubusercontent.com'}
MAX_ZIP = 8 * 1024 * 1024
REQUIRED = {'extension.js', 'prefs.js', 'ui/main.js',
            'metadata.json', 'schemas/org.gnome.shell.extensions.opsdeck.gschema.xml'}


class UpdateError(Exception):
    pass


def version(value):
    match = re.fullmatch(r'(\d{1,8})\.(\d{1,8})\.(\d{1,8})(?:-rc\.([0-9]{1,8}))?', value)
    if not match:
        raise UpdateError('Unsupported version number.')
    major, minor, patch, rc = match.groups()
    return int(major), int(minor), int(patch), rc is None, int(rc or 0)


class GitHubRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urllib.parse.urlsplit(newurl)
        if dest.scheme != 'https' or dest.netloc not in HOSTS:
            raise UpdateError('Unexpected download destination.')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(url, limit, accept):
    request = urllib.request.Request(url, headers={'User-Agent': 'OpsDeck-Updater',
                                                  'Accept': accept})
    with urllib.request.build_opener(GitHubRedirect()).open(request, timeout=15) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise UpdateError('GitHub response exceeds the size limit.')
    return data


def latest(current, channel):
    releases = json.loads(fetch(API, 2 * 1024 * 1024, 'application/vnd.github+json'))
    best = None
    result = None
    for release in releases:
        tag = release['tag_name']
        if release['draft'] or not tag.startswith('v'):
            continue
        try:
            candidate = version(tag[1:])
        except UpdateError:
            continue
        if channel == 'stable' and (release['prerelease'] or not candidate[3]):
            continue
        if best is None or candidate > best:
            best, result = candidate, release
    if not result:
        return None, None
    if best <= version(current):
        return current, None
    asset = next((a for a in result['assets'] if a['name'] == ASSET), None)
    if not asset or asset['state'] != 'uploaded' or not re.fullmatch(
            r'sha256:[a-f0-9]{64}', asset.get('digest') or ''):
        raise UpdateError('The release has no verifiable OpsDeck package yet.')
    return result['tag_name'][1:], asset


def unpack(asset, dest):
    data = fetch(f"{API}/assets/{int(asset['id'])}", MAX_ZIP, 'application/octet-stream')
    if len(data) != asset['size'] or 'sha256:' + hashlib.sha256(data).hexdigest() != asset['digest']:
        raise UpdateError('The package failed its SHA-256 check.')
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 1024 or sum(i.file_size for i in entries) > 32 * 1024 * 1024:
            raise UpdateError('The unpacked extension would be too large.')
        for entry in entries:
            path = Path(entry.filename)
            if (path.is_absolute() or '..' in path.parts or not path.parts or
                    stat.S_ISLNK(entry.external_attr >> 16)):
                raise UpdateError('Unsafe path in the update.')
            if entry.is_dir():
                continue
            target = dest / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as src, target.open('xb') as out:
                shutil.copyfileobj(src, out)


def metadata(folder, shell):
    info = json.loads((folder / 'metadata.json').read_text())
    if info['uuid'] != UUID or info['settings-schema'] != 'org.gnome.shell.extensions.opsdeck':
        raise UpdateError('The package is not OpsDeck.')
    if shell not in info['shell-version']:
        raise UpdateError(f'This package does not support GNOME Shell {shell}.')
    name = info['version-name']
    version(name)
    return name


def exchange(first, second):
    # Linux RENAME_EXCHANGE keeps the live directory intact even on interruption.
    swap = ctypes.CDLL(None, use_errno=True).renameat2
    if swap(-100, os.fsencode(first), -100, os.fsencode(second), 2) != 0:
        raise UpdateError('Cannot safely swap extension folders on this filesystem.')


def apply(live, previous, shell, target, asset):
    with tempfile.TemporaryDirectory(dir=previous.parent) as tmp:
        ready = Path(tmp) / 'ready'
        if asset:
            ready.mkdir()
            unpack(asset, ready)
        else:
            shutil.copytree(previous, ready, symlinks=True)
        required = REQUIRED | {'lib/updater.py'} if asset else REQUIRED
        if any(p.is_symlink() for p in ready.rglob('*')) or not all((ready / n).is_file() for n in required):
            raise UpdateError('The extension is incomplete or contains links.')
        if metadata(ready, shell) != target:
            raise UpdateError('The package version does not match the release.')
        subprocess.run(['/usr/bin/glib-compile-schemas', '--strict', str(ready / 'schemas')],
                       check=True, capture_output=True, timeout=10)
        if asset:
            backup = Path(tmp) / 'backup'
            shutil.copytree(live, backup, symlinks=True)
            if previous.exists():
                exchange(backup, previous)
            else:
                backup.rename(previous)
        exchange(ready, live)


def update(live, action, shell, channel, expected=''):
    data = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
    root = data / 'gnome-shell'
    if live != root / 'extensions' / UUID or live.is_symlink():
        raise UpdateError('Updates require a regular per-user installation.')
    state = root / 'opsdeck-updates'
    state.mkdir(mode=0o700, exist_ok=True)
    previous = state / 'previous'
    with (state / 'lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise UpdateError('Another update is in progress.') from None
        current = metadata(live, shell)
        if action == 'rollback':
            target = metadata(previous, shell)
            if target != expected or version(target) >= version(current):
                raise UpdateError('No matching earlier backup is available.')
            apply(live, previous, shell, target, None)
            return {'installed': target, 'rollback': True}

        target, asset = latest(current, channel)
        if not target:
            return {'empty': True}
        if not asset:
            return {'current': current}
        if action == 'check':
            return {'available': target}
        if action == 'install' and expected != target:
            raise UpdateError('The release changed. Check again before installing.')
        apply(live, previous, shell, target, asset)
        return {'installed': target}


if __name__ == '__main__':
    try:
        if (len(sys.argv) not in (4, 5) or sys.argv[1] not in ('check', 'install', 'auto', 'rollback')
                or sys.argv[3] not in ('stable', 'preview')):
            raise UpdateError('Invalid update request.')
        result = update(Path(__file__).absolute().parents[1], *sys.argv[1:])
    except UpdateError as e:
        result = {'error': str(e)}
    except urllib.error.HTTPError as e:
        result = {'error': f'GitHub returned HTTP {e.code}. Try again later.'}
    except (urllib.error.URLError, TimeoutError):
        result = {'error': 'Cannot reach GitHub. Check your connection and try again.'}
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError, zipfile.BadZipFile):
        result = {'error': 'Could not read the release or prepare the extension files.'}
    print(json.dumps(result))
