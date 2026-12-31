# SPDX-License-Identifier: MIT
"""Exercise the packaged helper against a disposable HOME only."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / 'extension/lib/ssh_files.py'


class Files(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.env = dict(os.environ, HOME=temp.name, SSH_ASKPASS_REQUIRE='never')
        self.root = Path(temp.name) / '.ssh'
        self.config = self.root / 'config'

    def invoke(self, action, data=None, error=False):
        result = subprocess.run([sys.executable, '-IB', HELPER, action], input=json.dumps(data),
                                text=True, capture_output=True, check=True, env=self.env)
        answer = json.loads(result.stdout)
        self.assertEqual('error' in answer, error, answer)
        return answer.get('value')

    def make_key(self, name='test', password=''):
        self.root.mkdir(exist_ok=True, mode=0o700)
        subprocess.run(['/usr/bin/ssh-keygen', '-q', '-t', 'ed25519', '-C', 'sample comment',
                        '-N', password, '-f', self.root / name], check=True, env=self.env)

    def test_key_pair(self):
        self.make_key(password='sample passphrase')
        pair, = self.invoke('keys')
        self.assertTrue(pair['pair'])
        self.assertEqual(pair['comment'], 'sample comment')
        self.assertTrue(pair['fingerprint'].startswith('SHA256:'))
        self.assertNotIn('PRIVATE', json.dumps(pair))
        self.invoke('verify', pair)
        self.assertEqual(self.invoke('copy', pair), (self.root / 'test.pub').read_text().strip())
        self.invoke('check', {'name': 'test', 'comment': ''}, error=True)
        self.invoke('delete', pair)
        self.assertFalse(list(self.root.iterdir()))

    def test_generate(self):
        subprocess.run([sys.executable, '-IB', HELPER, 'generate', 'lab', 'lab key'],
                       input=b'\n\n', capture_output=True, start_new_session=True,
                       check=True, env=self.env, timeout=10)
        pair, = self.invoke('keys')
        self.assertTrue(pair['pair'])
        self.assertEqual(pair['name'], 'lab')
        self.assertEqual((self.root / 'lab').stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.root.stat().st_mode & 0o777, 0o700)

    def test_unrelated_files(self):
        self.make_key()
        pair, = self.invoke('keys')
        self.make_key('other')
        (self.root / 'other').replace(self.root / 'test')
        (self.root / 'other.pub').unlink()
        (self.root / 'fake.pub').write_bytes((self.root / 'test').read_bytes())
        (self.root / 'linked.pub').symlink_to('test.pub')
        (self.root / 'bad.pub').write_text('ssh-ed25519 invalid\n')
        (self.root / 'authorized_keys.pub').write_bytes((self.root / 'test.pub').read_bytes())
        self.invoke('delete', pair, error=True)
        public, = self.invoke('keys')
        self.assertFalse(public['pair'])
        self.invoke('verify', public, error=True)
        self.invoke('delete', public)
        self.assertTrue((self.root / 'test').exists())
        self.assertFalse((self.root / 'test.pub').exists())
        for name in ['config', 'known_hosts', 'authorized_keys', 'test', '../lab', '.hidden', 'foo.pub']:
            self.invoke('check', {'name': name, 'comment': ''}, error=True)

    def test_first_save_and_restore(self):
        self.assertEqual(self.invoke('keys'), [])
        self.assertEqual(self.invoke('hosts')['rows'], [])
        data = dict(start=None, revision=None, values=dict(alias='dev', host='::1', port='2222', user='alex',
                                                          identity='~/.ssh/lab', jump='gateway'))
        preview = self.invoke('preview', data)
        self.assertIn('+    IdentityFile ~/.ssh/lab', preview['diff'])
        self.assertFalse(self.root.exists())
        self.invoke('save', dict(data, target=preview['target']))
        original = self.config.read_bytes()
        self.assertEqual(self.config.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.invoke('refs', {'name': 'lab'}), ['dev'])
        config = self.invoke('hosts')
        remove = dict(start=0, revision=config['revision'], values=None)
        self.invoke('save', dict(remove, target=self.invoke('preview', remove)['target']))
        self.assertEqual(self.invoke('hosts')['rows'], [])
        restore = dict(restore=True, revision=self.invoke('hosts')['revision'])
        self.invoke('save', dict(restore, target=self.invoke('preview', restore)['target']))
        self.assertEqual(self.config.read_bytes(), original)

    def test_preserve_and_conflict(self):
        self.root.mkdir(mode=0o700)
        text = ('# My config\r\nInclude config.d/*\r\nHost dev\r\n  HostName = old # keep\r\n'
                '  ForwardAgent no\r\nHost *\r\n  User bob\r\nMatch exec "false"\r\n User custom')
        self.config.write_bytes(text.encode())
        config = self.invoke('hosts')
        dev, wildcard = config['rows']
        self.assertTrue(wildcard['readonly'])
        self.assertTrue(config['complex'])
        edit = dict(revision=config['revision'], start=dev['start'], values=dict(alias='dev', host='new'))
        change = self.invoke('preview', edit)
        self.assertIn('+  HostName = new # keep', change['diff'])
        self.invoke('save', dict(edit, target=change['target']))
        self.assertEqual(self.config.read_bytes(), text.replace('old', 'new').encode())
        self.invoke('save', dict(edit, target=change['target']), error=True)
        self.assertEqual((self.root / '.opsdeck-config.bak').read_bytes(), text.encode())

    def test_external_change_during_review(self):
        self.root.mkdir(mode=0o700)
        self.config.write_text('Host dev\n  HostName old\n# Production\nHost prod\n  HostName live\n')
        data = dict(start=0, revision=self.invoke('hosts')['revision'], values=None)
        preview = self.invoke('preview', data)
        self.assertNotIn('Production', preview['diff'])
        external = self.config.read_text() + '  User another\n'
        self.config.write_text(external)
        self.invoke('save', dict(data, target=preview['target']), error=True)
        self.assertEqual(self.config.read_text(), external)
        self.assertFalse((self.root / '.opsdeck-config.bak').exists())

    def test_reject_unsafe_edits(self):
        self.root.mkdir(mode=0o700)
        self.config.write_text('Host dev\n Include more\nHost a b\nHost *\nHost repeat\nHost repeat\n')
        config = self.invoke('hosts')
        for row in config['rows']:
            self.assertTrue(row['readonly'])
            self.invoke('preview', dict(start=row['start'], values=None, revision=config['revision']), error=True)
        for values in [dict(alias='dev', host='new'), dict(alias='-bad', host='test'),
                       dict(alias='lab', host='x\nProxyCommand evil'), dict(alias='lab', host='test', port='65536')]:
            self.invoke('preview', dict(start=None, values=values, revision=config['revision']), error=True)
        self.config.rename(self.root / 'real')
        self.config.symlink_to('real')
        self.invoke('hosts', error=True)
        self.root.rename(self.root.with_name('real-root'))
        self.root.symlink_to('real-root')
        self.invoke('keys', error=True)


if __name__ == '__main__':
    unittest.main()
