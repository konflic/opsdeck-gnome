# SPDX-License-Identifier: MIT
"""One notebook per private GTK pipe. Closing the pipe ends the key's lifetime."""
import fcntl
import json
import os
from pathlib import Path
import resource
import signal
import stat
import sys
import tempfile
import uuid

# Version 1: prefix, 16-byte scrypt salt, 12-byte GCM nonce, ciphertext and tag.
PREFIX = b'OpsDeck Notes\x01'
LIMIT = 8 * 1024 * 1024


class NoteError(Exception):
    """Only these fixed messages may be shown in GTK."""


def decode(data):
    notes = json.loads(data)
    if not isinstance(notes, list) or not all(
        isinstance(note, dict) and all(isinstance(note.get(k), str) for k in ('id', 'title', 'body'))
        for note in notes
    ) or len({note['id'] for note in notes}) != len(notes):
        raise NoteError('Invalid notes file.')
    return notes


class Notebook:
    def __init__(self, directory, hidden):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise NoteError('Notes requires a private folder owned by your account.')
        self.path = directory / ('hidden.enc' if hidden else 'regular.json')
        self.hidden = hidden
        self.raw = self.read()
        self.notes = None if hidden else ([] if self.raw is None else decode(self.raw))

    def read(self):
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            return None
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > LIMIT:
                raise NoteError('Invalid or oversized notes file.')
            return stream.read(LIMIT + 1)

    def unlock(self, pin, setup):
        from cryptography.exceptions import InvalidTag
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

        if setup != (self.raw is None):
            raise NoteError('Reopen Hidden notes before continuing.')
        if setup and len(pin.strip()) < 8:
            raise NoteError('Use at least 8 digits or a longer passphrase.')
        if setup:
            header = PREFIX + os.urandom(16)
        else:
            if not self.raw.startswith(PREFIX) or len(self.raw) < len(PREFIX) + 16 + 12 + 16:
                raise NoteError('Invalid hidden notes file.')
            header = self.raw[:len(PREFIX) + 16]
        key = Scrypt(salt=header[-16:], length=32, n=2**17, r=8, p=1).derive(pin.encode())
        cipher = AESGCM(key)
        if setup:
            notes = []
        else:
            payload = self.raw[len(header):]
            try:
                notes = decode(cipher.decrypt(payload[:12], payload[12:], header))
            except InvalidTag:
                raise NoteError('Incorrect PIN or damaged hidden notes.') from None
        self.header, self.cipher = header, cipher
        if setup:
            self.write(notes)
        self.notes = notes

    def write(self, notes):
        data = json.dumps(notes, ensure_ascii=False).encode()
        if self.hidden:
            nonce = os.urandom(12)
            data = self.header + nonce + self.cipher.encrypt(nonce, data, self.header)
        if len(data) > LIMIT:
            raise NoteError('This notebook exceeds 8 MiB. Shorten the note and try again.')

        # Only the final bytes reach disk, including in the temporary file.
        directory = os.open(self.path.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(directory, fcntl.LOCK_EX)
            if self.read() != self.raw:
                raise NoteError('Notes changed elsewhere. Reopen this section before saving.')
            with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as temp:
                try:
                    temp.write(data)
                    temp.flush()
                    os.fsync(temp.fileno())
                    os.replace(temp.name, self.path)
                finally:
                    Path(temp.name).unlink(missing_ok=True)
            self.raw = data
        finally:
            os.close(directory)

    def request(self, message):
        action = message['action']
        if self.notes is None:
            if action == 'open':
                return {'locked': True, 'setup': self.raw is None}
            if action not in ('setup', 'unlock'):
                raise NoteError('Unlock hidden notes first.')
            self.unlock(message['pin'], action == 'setup')
        elif action in ('save', 'delete'):
            uid = message.get('id')
            notes = [note for note in self.notes if note['id'] != uid]
            if uid is not None and len(notes) == len(self.notes):
                raise NoteError('Note not found.')
            if action == 'save':
                title, body = message['title'].strip(), message['body']
                if not title and not body.strip():
                    raise NoteError('Enter a title or note text.')
                notes.insert(0, {'id': uid or uuid.uuid4().hex, 'title': title, 'body': body})
            self.write(notes)
            self.notes = notes
        elif action != 'open':
            raise NoteError('Invalid notes action.')
        return {'notes': self.notes}


def main():
    if sys.argv[1:] not in (['regular'], ['hidden']):
        raise SystemExit(1)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    # A lock can close the reader while a large response is being written.
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    directory = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'opsdeck/notes'
    notebook = None
    for line in sys.stdin.buffer:
        try:
            if notebook is None:
                notebook = Notebook(directory, sys.argv[1] == 'hidden')
            result = notebook.request(json.loads(line))
        except NoteError as error:
            result = {'error': str(error)}
        except ImportError:
            result = {'error': 'Install python3-cryptography to use hidden notes.'}
        except Exception:
            # Never include exception text, requests or note contents in logs.
            result = {'error': 'Could not open or save notes. Check the data folder and available space.'}
        print(json.dumps(result), flush=True)
        del line, result


if __name__ == '__main__':
    main()
