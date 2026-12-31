# SPDX-License-Identifier: MIT
"""Short-lived GTK helper. Work relative to the opened ~/.ssh directory."""
import difflib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

BACKUP = '.opsdeck-config.bak'
NAME = re.compile(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,199}')
RESERVED = {'config', 'authorized_keys', 'authorized_keys2', 'known_hosts', 'known_hosts2',
            'environment', 'rc'}
KEYGEN = '/usr/bin/ssh-keygen'


def regular(info):
    return stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1


def open_file(name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    if not regular(os.fstat(fd)):
        os.close(fd)
        raise ValueError('Expected a regular file owned by you with no other links.')
    return os.fdopen(fd, 'rb')


def read_text(name, limit):
    with open_file(name) as stream:
        data = stream.read(limit + 1)
    if len(data) > limit or b'\0' in data or b'PRIVATE KEY-----' in data:
        raise ValueError('Unexpected file contents or size.')
    return data.decode('utf-8')


def key_name(name):
    if not NAME.fullmatch(name) or name in RESERVED or name.endswith(('.pub', '-cert')):
        raise ValueError('Choose a simple key name without a path or .pub suffix.')
    return name


def fingerprint(public=None, fd=None):
    # The fd path prevents ssh-keygen from silently falling back to a
    # same-named .pub file when checking a different private key.
    result = subprocess.run([KEYGEN, '-E', 'sha256', '-lf', '-' if fd is None else f'/proc/self/fd/{fd}'],
                            input=public, pass_fds=() if fd is None else (fd,),
                            capture_output=True, timeout=3)
    if result.returncode:
        raise ValueError('OpenSSH could not verify this key.')
    bits, digest, _ = result.stdout.split(b' ', 2)
    return bits.decode('ascii'), digest.decode('ascii')


def inspect_key(name):
    key_name(name)
    public = read_text(name + '.pub', 65536).rstrip('\r\n')
    match = re.fullmatch(r'((?:ssh-|ecdsa-|sk-)[\w@.-]+)[ \t]+([a-zA-Z0-9+/]+=*)(?:[ \t]+([^\r\n]*))?', public)
    if not match or '-cert-' in match[1] or not all(c.isprintable() for c in match[3] or ''):
        raise ValueError('Expected one OpenSSH public key.')
    bits, digest = fingerprint(f'{match[1]} {match[2]}\n'.encode())
    kind = match[1].removeprefix('ssh-').upper()
    pair = False
    if os.path.lexists(name):
        try:
            with open_file(name) as stream:
                # Exclude duplicate public files. Only OpenSSH reads past
                # the format marker. No private bytes enter the JSON reply.
                marker = b'-----BEGIN OPENSSH PRIVATE KEY-----'
                if os.pread(stream.fileno(), len(marker), 0) == marker:
                    pair = fingerprint(fd=stream.fileno())[1] == digest
        except (ValueError, OSError):
            pass
    return dict(name=name, fingerprint=digest, type=f'{kind} {bits}' if kind == 'RSA' else kind,
                comment=match[3] or '', pair=pair), public


def keys():
    if not os.access(KEYGEN, os.X_OK):
        raise ValueError('Install openssh-client to manage keys.')
    rows = []
    for path in sorted(Path('.').glob('*.pub')):
        try:
            rows.append(inspect_key(path.stem)[0])
        except (ValueError, OSError):
            continue
    return rows


def check_new(name, comment):
    key_name(name)
    if any(os.path.lexists(p) for p in (name, name + '.pub')):
        raise ValueError('A file with this name already exists.')
    if len(comment) > 256 or not all(c.isprintable() for c in comment):
        raise ValueError('Use a single-line comment of at most 256 characters.')


def generate(name, comment):
    check_new(name, comment)
    # ssh-keygen owns the TTY and passphrase. Publish with no-clobber
    # links even if someone created the destination during the prompt.
    with tempfile.TemporaryDirectory(dir='.') as folder:
        path = folder + '/key'
        subprocess.run([KEYGEN, '-t', 'ed25519', '-C', comment, '-f', path], check=True)
        os.link(path, name)
        try:
            os.link(path + '.pub', name + '.pub')
        except OSError:
            # Never remove the newly generated private key on partial failure.
            raise ValueError('Private key created but public file could not be installed.')


def key_action(action, data):
    name = key_name(data['name'])
    paths = [name + '.pub']
    if data['pair']:
        paths.append(name)

    def versions():
        result = []
        for path in paths:
            info = os.lstat(path)
            if not regular(info):
                raise ValueError('Unsafe key file. Refresh and retry.')
            result.append((info.st_dev, info.st_ino, info.st_ctime_ns))
        return result

    before = versions()
    info, public = inspect_key(name)
    if info != data or versions() != before:
        raise ValueError('Key changed. Refresh and retry.')
    if action == 'copy':
        return public
    if action == 'delete':
        for path in reversed(paths):
            os.unlink(path)
    elif not info['pair']:
        raise ValueError('No verified key pair.')
    return None


# Keep the original lines as the source of truth. Never evaluate Match exec,
# expand Includes, or run ssh -G on a user's configuration.
FIELDS = {'Host': 'alias', 'HostName': 'host', 'User': 'user', 'Port': 'port',
          'IdentityFile': 'identity', 'ProxyJump': 'jump'}
DIRECTIVES = {k.lower(): v for k, v in FIELDS.items()}
LINE = re.compile(r'^([ \t]*([A-Za-z0-9]+)(?:[ \t]*=[ \t]*|[ \t]+))([^#\r\n]*?)([ \t]*(?:#[^\r\n]*)?\r?\n?)$')


def valid(field, value):
    if field == 'port':
        return bool(re.fullmatch(r'[0-9]{1,5}', value)) and 0 < int(value) <= 65535
    if field == 'host':
        return bool(re.fullmatch(r'[a-zA-Z0-9_:][a-zA-Z0-9_.:-]*', value))
    if field == 'identity':
        return bool(re.fullmatch(r'(?:~/|/)[a-zA-Z0-9_.@/-]+', value))
    return bool(NAME.fullmatch(value))


def parse(text):
    blocks, refs = [], []
    lines = text.splitlines(keepends=True)
    for i, line in enumerate(lines):
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        match = LINE.fullmatch(line)
        if not match:
            raise ValueError('Unsupported SSH config syntax. Use Open config to edit this file.')
        directive, value = match[2].lower(), match[3]
        if directive in ('host', 'match'):
            blocks.append(dict(start=i, title=value, kind=directive, values={}, indices={}, readonly=directive == 'match'))
        if directive == 'identityfile':
            title = blocks[-1]['title'] if blocks else 'Global defaults'
            refs.append([value.strip('"'), 'Match rule' if blocks and blocks[-1]['kind'] == 'match' else title])
        if not blocks:
            continue
        block = blocks[-1]
        field = DIRECTIVES.get(directive)
        if directive == 'include':
            block['readonly'] = True
        if field:
            if field in block['values'] or not valid(field, value):
                block['readonly'] = True
            else:
                block['values'][field] = value
                block['indices'][field] = i
    seen = {}
    for block in blocks:
        if block['kind'] == 'host':
            for alias in block['title'].split():
                other = seen.setdefault(alias.lower(), block)
                if other is not block:
                    other['readonly'] = block['readonly'] = True
    return lines, blocks, refs


def config(name='config'):
    try:
        text = read_text(name, 1024 * 1024)
    except FileNotFoundError:
        return '', None
    return text, hashlib.sha256(text.encode()).hexdigest()


def hosts():
    text, revision = config()
    _, blocks, _ = parse(text)
    rows = [dict(title=b['title'], values=b['values'], readonly=b['readonly'], start=b['start'])
            for b in blocks if b['kind'] == 'host']
    return dict(rows=rows, revision=revision, exists=revision is not None, backup=os.path.lexists(BACKUP),
                complex=any(b['kind'] == 'match' for b in blocks) or
                bool(re.search(r'^\s*Include[\s=]', text, re.I | re.M)))


def edit(text, start, values):
    lines, blocks, _ = parse(text)
    block = next((b for b in blocks if b['start'] == start), None)
    if start is not None and (not block or block['readonly']):
        raise ValueError('This block is read-only.')
    if values is None:
        if not block:
            raise ValueError('Choose a host to remove.')
        end = next((b['start'] for b in blocks if b['start'] > start), len(lines))
        # Preserve standalone comments, including headings for the next block.
        lines[start:end] = [line for line in lines[start:end] if line.lstrip().startswith('#')]
        return ''.join(lines)
    if not values.get('alias') or (not block and not values.get('host')):
        raise ValueError('Enter an alias and host name.')
    for field, value in values.items():
        if field not in FIELDS.values() or value and not valid(field, value):
            raise ValueError(f'Check the {field} field.')
    alias = values['alias'].lower()
    if any(b is not block and b['kind'] == 'host' and alias in b['title'].lower().split() for b in blocks):
        raise ValueError('This alias already exists.')
    if values.get('jump', '').lower() == alias:
        raise ValueError('Choose a different jump host.')
    newline = '\r\n' if '\r\n' in text else '\n'
    additions = []
    for keyword, field in FIELDS.items():
        value = values.get(field, '')
        if block and field in block['indices']:
            index = block['indices'][field]
            m = LINE.fullmatch(lines[index])
            if value != m[3]:
                lines[index] = m[1] + value + m[4] if value else (m[4] if '#' in m[4] else '')
        elif value:
            indent = '' if field == 'alias' else '    '
            additions.append(f'{indent}{keyword} {value}{newline}')
    if additions:
        # Keep global options global and place new aliases before wildcards.
        at = start + 1 if block else (blocks[0]['start'] if blocks else len(lines))
        if at and not lines[at - 1].endswith('\n'):
            lines[at - 1] += newline
        lines[at:at] = additions if block else additions + [newline]
    return ''.join(lines)


def replace(name, text):
    with tempfile.NamedTemporaryFile(dir='.', delete=False) as out:
        try:
            out.write(text.encode())
            out.flush()
            os.fsync(out.fileno())
            os.replace(out.name, name)
        finally:
            Path(out.name).unlink(missing_ok=True)


def change(data, save):
    before, revision = config()
    if revision != data['revision']:
        raise ValueError('SSH config changed on disk. Refresh and try again.')
    if data.get('restore'):
        after, backup = config(BACKUP)
        if not backup:
            raise ValueError('No backup available.')
    else:
        after = edit(before, data['start'], data['values'])
    if after == before:
        raise ValueError('No changes to save.')
    target = hashlib.sha256(after.encode()).hexdigest()
    if not save:
        diff = difflib.unified_diff(before.splitlines(), after.splitlines(), n=0, lineterm='')
        return dict(target=target, diff='\n'.join(line for line in list(diff)[2:] if not line.startswith('@@')))
    if data['target'] != target:
        raise ValueError('Review the updated changes before saving.')
    if revision is not None:
        config(BACKUP)  # Reject links and unexpected files before replacement.
        replace(BACKUP, before)
    if config()[1] != revision:
        raise ValueError('SSH config changed on disk. Refresh and try again.')
    replace('config', after)


def dispatch(action, data):
    if action == 'keys':
        return keys()
    if action == 'open':
        if config()[1] is None:
            raise ValueError('No SSH config file found.')
        return None
    if action == 'hosts':
        return hosts()
    if action == 'refs':
        name = data['name']
        paths = {name, '~/.ssh/' + name, str(Path.home() / '.ssh' / name)}
        return sorted({title for path, title in parse(config()[0])[2] if path in paths})
    if action in ('preview', 'save'):
        return change(data, action == 'save')
    if action == 'check':
        return check_new(data['name'], data['comment'])
    if action in ('copy', 'delete', 'verify'):
        return key_action(action, data)
    raise ValueError('Unknown SSH action.')


def main(action, *args):
    root = Path.home() / '.ssh'
    if action in ('generate', 'save'):
        root.mkdir(mode=0o700, exist_ok=True)
    if not os.path.lexists(root) and action in ('keys', 'hosts', 'check', 'preview', 'refs'):
        # Preview before the first save must not create ~/.ssh.
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            return dispatch(action, json.load(sys.stdin))
    fd = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    info = os.fstat(fd)
    if info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError('Check ~/.ssh ownership and permissions.')
    os.fchdir(fd)
    if action == 'generate':
        return generate(*args)
    if action in ('save', 'delete'):
        fcntl.flock(fd, fcntl.LOCK_EX)
    return dispatch(action, json.load(sys.stdin))


if __name__ == '__main__':
    try:
        result = main(*sys.argv[1:])
        if sys.argv[1] != 'generate':
            print(json.dumps(dict(value=result)))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        message = error.strerror if isinstance(error, OSError) else str(error)
        if sys.argv[1] == 'generate':
            print(message, file=sys.stderr)
            if sys.stdin.isatty():
                input('Press Enter to close.')
            sys.exit(1)
        print(json.dumps(dict(error=message)))
