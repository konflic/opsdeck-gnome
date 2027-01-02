# SPDX-License-Identifier: MIT
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / 'extension/sources/notes.py'
PIN = '0697'


class NotesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Never access the developer's login keyring.
        home = tempfile.TemporaryDirectory()
        cls.addClassCleanup(home.cleanup)
        root = home.name
        env = dict(os.environ, HOME=root, XDG_RUNTIME_DIR=root, XDG_DATA_HOME=root + '/data',
                   XDG_CONFIG_HOME=root + '/config', XDG_CACHE_HOME=root + '/cache',
                   GNOME_KEYRING_CONTROL=root + '/keyring')
        bus = subprocess.Popen(['dbus-daemon', '--session', '--nofork', '--print-address=1'],
                               stdout=subprocess.PIPE, text=True, env=env)
        cls.addClassCleanup(bus.wait, timeout=5)
        cls.addClassCleanup(bus.terminate)
        cls.addClassCleanup(bus.stdout.close)
        env['DBUS_SESSION_BUS_ADDRESS'] = bus.stdout.readline().strip()
        if not env['DBUS_SESSION_BUS_ADDRESS']:
            raise RuntimeError('Could not start the private D-Bus session')
        subprocess.run(['gnome-keyring-daemon', '--unlock', '--components=secrets',
                        '--control-directory=' + env['GNOME_KEYRING_CONTROL']],
                       env=env, input=b'test-only', stdout=subprocess.DEVNULL, check=True, timeout=10)
        cls.env = env

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)
        self.directory = self.data / 'opsdeck/notes'
        self.hidden = self.directory / 'hidden.enc'

    def session(self, hidden=True, no_packages=False, no_keyring=False):
        env = dict(self.env, XDG_DATA_HOME=self.data)
        if no_keyring:
            env['DBUS_SESSION_BUS_ADDRESS'] = 'disabled:'
        proc = subprocess.Popen([sys.executable, '-IBS' if no_packages else '-IB', HELPER,
                                 'hidden' if hidden else 'regular'], env=env,
                                text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        def finish():
            out, errors = proc.communicate(timeout=5)
            self.assertEqual((proc.returncode, out, errors), (0, '', ''))
        self.addCleanup(finish)

        def request(action, **values):
            print(json.dumps(dict(action=action, **values)), file=proc.stdin, flush=True)
            return json.loads(proc.stdout.readline())
        return request

    def test_isolation_lock_and_reopen(self):
        regular = self.session(False)
        regular('save', title='Shopping', body='Grapes')
        hidden = self.session()
        self.assertEqual(hidden('open'), {'locked': True, 'setup': True, 'legacy': False})
        for pin in ('', '123', '12345', '12ab', '12 3', '１２３４', 1234):
            self.assertIn('error', hidden('setup', pin=pin))
        self.assertFalse(self.hidden.exists())
        self.assertEqual(hidden('setup', pin=PIN), {'notes': []})
        note = hidden('save', title='Private title', body='Private message\n🔒')['notes'][0]
        before = self.hidden.read_bytes()
        hidden('save', **note)
        self.assertNotEqual(before, self.hidden.read_bytes())
        for path in self.directory.iterdir():
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            for value in (b'Private title', b'Private message', PIN.encode()):
                self.assertNotIn(value, path.read_bytes())
        self.assertEqual(self.session(False)('open')['notes'][0]['title'], 'Shopping')
        locked = self.session()
        self.assertEqual(locked('open'), {'locked': True, 'setup': False, 'legacy': False})
        original = self.hidden.read_bytes()
        for result in (locked('unlock', pin='9999'), locked('delete', id=note['id']),
                       locked('setup', pin=PIN), locked('save', title='Unwanted', body='')):
            self.assertEqual(list(result), ['error'])
        self.assertEqual(self.hidden.read_bytes(), original)
        self.assertEqual(locked('unlock', pin=PIN)['notes'], [note])
        edit = locked('save', id=note['id'], title='Updated', body='New')
        self.assertEqual(edit['notes'], [dict(note, title='Updated', body='New')])
        self.assertEqual(locked('delete', id=note['id']), {'notes': []})
        self.assertEqual(self.session()('unlock', pin=PIN), {'notes': []})

    def test_reset_requires_confirmation_and_preserves_regular_notes(self):
        regular = self.session(False)
        public = regular('save', title='Shopping', body='Grapes')
        worker = self.session()
        worker('setup', pin=PIN)
        worker('save', title='Private', body='Text')
        previous = self.hidden.read_bytes()
        reset = self.session()
        self.assertIn('error', reset('reset', pin='0007'))
        self.assertIn('error', reset('reset', pin='12ab', deleteHidden=True))
        self.assertIn('error', regular('reset', pin='0007', deleteHidden=True))
        offline = self.session(no_keyring=True)
        self.assertIn('error', offline('unlock', pin=PIN))
        self.assertIn('error', offline('reset', pin='0007', deleteHidden=True))
        self.assertEqual(self.hidden.read_bytes(), previous)
        self.assertEqual(reset('reset', pin='0007', deleteHidden=True), {'notes': []})
        self.assertIn('error', worker('reset', pin='1234', deleteHidden=True))
        self.assertIn('error', worker('save', title='Stale', body=''))
        self.assertIn('error', self.session()('unlock', pin=PIN))
        self.assertEqual(self.session()('unlock', pin='0007'), {'notes': []})
        self.assertEqual(self.session(False)('open'), public)

    def test_incorrect_pin_cooldown(self):
        self.session()('setup', pin=PIN)
        locked = self.session()
        for _ in range(5):
            self.assertIn('error', locked('unlock', pin='5555'))
        self.assertIn('Try again in', locked('unlock', pin=PIN)['error'])

    def test_existing_passphrase_works_until_reset(self):
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
        salt, nonce = os.urandom(16), os.urandom(12)
        header = b'OpsDeck Notes\x01' + salt
        old = 'original passphrase'
        key = Scrypt(salt=salt, length=32, n=2**17, r=8, p=1).derive(old.encode())
        notes = [{'id': 'first', 'title': 'Old note', 'body': 'Keep this'}]
        self.directory.mkdir(mode=0o700, parents=True)
        self.hidden.write_bytes(header + nonce + AESGCM(key).encrypt(nonce, json.dumps(notes).encode(), header))
        worker = self.session(no_keyring=True)
        self.assertTrue(worker('open')['legacy'])
        self.assertEqual(worker('unlock', pin=old)['notes'], notes)
        self.assertIn('error', worker('reset', pin=PIN, deleteHidden=True))
        worker('save', title='Second', body='Still works')
        current = self.session()
        self.assertEqual(len(current('unlock', pin=old)['notes']), 2)
        self.assertEqual(current('reset', pin=PIN, deleteHidden=True), {'notes': []})
        self.assertEqual(self.session()('unlock', pin=PIN), {'notes': []})

    def test_damage_and_missing_crypto_fail_closed(self):
        self.assertIn('error', self.session(no_packages=True)('setup', pin=PIN))
        self.assertFalse(self.hidden.exists())
        self.session()('setup', pin=PIN)
        original = self.hidden.read_bytes()
        for data in (b'', original[:-1] + bytes([original[-1] ^ 1])):
            self.hidden.write_bytes(data)
            locked = self.session()
            self.assertFalse(locked('open')['setup'])
            self.assertIn('error', locked('unlock', pin=PIN))
            self.assertIn('error', locked('setup', pin=PIN))
            self.assertEqual(self.hidden.read_bytes(), data)

    def test_concurrent_edits_and_links(self):
        one, two = self.session(False), self.session(False)
        self.assertEqual(one('open'), two('open'))
        one('save', title='Original', body='')
        self.assertIn('error', two('save', title='Stale', body=''))
        self.hidden.symlink_to(self.directory / 'regular.json')
        self.assertIn('error', self.session()('open'))
        self.assertEqual(self.session(False)('open')['notes'][0]['title'], 'Original')


if __name__ == '__main__':
    unittest.main()
