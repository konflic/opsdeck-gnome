# SPDX-License-Identifier: MIT
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / 'extension/sources/notes.py'
PIN = '069701836155'


class NotesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)
        self.directory = self.data / 'opsdeck/notes'
        self.hidden = self.directory / 'hidden.enc'

    def session(self, hidden=True, no_packages=False):
        proc = subprocess.Popen([sys.executable, '-IBS' if no_packages else '-IB', HELPER,
                                 'hidden' if hidden else 'regular'], env={**os.environ, 'XDG_DATA_HOME': self.data},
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
        self.assertEqual(hidden('open'), {'locked': True, 'setup': True})
        self.assertIn('error', hidden('setup', pin='123'))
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
        self.assertEqual(locked('open'), {'locked': True, 'setup': False})
        original = self.hidden.read_bytes()
        for result in (locked('unlock', pin='99999999'), locked('delete', id=note['id']),
                       locked('setup', pin=PIN), locked('save', title='Unwanted', body='')):
            self.assertEqual(list(result), ['error'])
        self.assertEqual(self.hidden.read_bytes(), original)
        self.assertEqual(locked('unlock', pin=PIN)['notes'], [note])
        edit = locked('save', id=note['id'], title='Updated', body='New')
        self.assertEqual(edit['notes'], [dict(note, title='Updated', body='New')])
        self.assertEqual(locked('delete', id=note['id']), {'notes': []})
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
