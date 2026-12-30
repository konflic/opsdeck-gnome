# SPDX-License-Identifier: MIT
"""Exercise the actual release ZIP against a fake GitHub API and temporary installation."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'extension/lib'))
import updater as u


class UpdateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)
        env = patch.dict(os.environ, XDG_DATA_HOME=tmp.name)
        env.start()
        self.addCleanup(env.stop)
        self.live = self.data / 'gnome-shell/extensions' / u.UUID
        shutil.copytree(ROOT / 'extension', self.live)
        metadata = self.live / 'metadata.json'
        info = json.loads(metadata.read_text())
        self.target = info['version-name']
        info['version-name'] = '0.1.0'
        metadata.write_text(json.dumps(info))
        (self.live / 'old-only').write_text('restore me')
        subprocess.run(['glib-compile-schemas', str(self.live / 'schemas')], check=True)
        self.original = self.snapshot()
        self.package((ROOT / 'dist' / u.ASSET).read_bytes())
        api = patch.object(u, 'fetch', side_effect=self.fetch)
        api.start()
        self.addCleanup(api.stop)

    def snapshot(self):
        return {p.relative_to(self.live): p.read_bytes() for p in self.live.rglob('*') if p.is_file()}

    def package(self, data):
        self.data_zip = data
        self.asset = dict(name=u.ASSET, state='uploaded', size=len(data), id=123,
                          digest='sha256:' + hashlib.sha256(data).hexdigest())
        self.releases = [dict(tag_name='v' + self.target, prerelease=False, draft=False, assets=[self.asset])]

    def fetch(self, url, limit, accept):
        if url == u.API:
            return json.dumps(self.releases)
        self.assertEqual(url, u.API + '/assets/123')
        return self.data_zip

    def request(self, action, expected='', shell='46'):
        return u.update(self.live, action, shell, 'preview', expected)

    def test_check_install_and_restore_offline(self):
        self.assertEqual(self.request('check'), {'available': self.target})
        self.assertEqual(self.snapshot(), self.original)
        self.assertEqual(self.request('install', self.target), {'installed': self.target})
        self.assertTrue((self.live / 'schemas/gschemas.compiled').is_file())
        self.assertFalse((self.live / 'old-only').exists())
        self.assertEqual(self.request('auto'), {'current': self.target})
        with patch.object(u, 'fetch', side_effect=AssertionError):
            self.assertTrue(self.request('rollback', '0.1.0')['rollback'])
        self.assertEqual(self.snapshot(), self.original)
        with self.assertRaises(u.UpdateError):
            self.request('rollback', '0.1.0')

    def test_auto_install_gnome_50(self):
        self.assertEqual(self.request('auto', shell='50'), {'installed': self.target})

    def test_channels_use_numeric_versions_and_ignore_drafts(self):
        self.releases = [dict(self.releases[0], tag_name='v' + name, prerelease=rc, draft=draft)
                         for name, rc, draft in [('1.9.9', False, False), ('1.10.0', False, False),
                                                  ('1.11.0-rc.2', True, False), ('2.0.0', False, True)]]
        self.assertEqual(u.latest('1.9.9', 'stable')[0], '1.10.0')
        self.assertEqual(u.latest('1.9.9', 'preview')[0], '1.11.0-rc.2')
        self.assertEqual(u.latest('1.11.0', 'preview'), ('1.11.0', None))

    def test_no_releases_is_distinct_from_current(self):
        self.releases.clear()
        self.assertEqual(self.request('check'), {'empty': True})
        self.assertEqual(self.request('auto'), {'empty': True})
        self.assertEqual(self.snapshot(), self.original)

    def test_reject_changed_release_and_invalid_digest(self):
        with self.assertRaisesRegex(u.UpdateError, 'changed'):
            self.request('install', '0.2.0')
        self.asset['digest'] = None
        with self.assertRaisesRegex(u.UpdateError, 'verifiable'):
            self.request('auto')
        self.asset['digest'] = 'sha256:' + '0' * 64
        with self.assertRaisesRegex(u.UpdateError, 'SHA-256'):
            self.request('auto')
        self.assertEqual(self.snapshot(), self.original)

    def test_reject_unsafe_paths(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, 'w') as archive:
            archive.writestr('../escaped', 'bad')
        self.package(data.getvalue())
        with self.assertRaisesRegex(u.UpdateError, 'Unsafe'):
            self.request('auto')
        self.assertEqual(self.snapshot(), self.original)

    def test_validate_incoming_metadata(self):
        original = self.data_zip
        for key, value in [('uuid', 'other'), ('shell-version', ['99']), ('version-name', '0.1.1')]:
            data = io.BytesIO()
            with zipfile.ZipFile(io.BytesIO(original)) as src, zipfile.ZipFile(data, 'w') as dst:
                for name in src.namelist():
                    content = src.read(name)
                    if name == 'metadata.json':
                        content = json.dumps({**json.loads(content), key: value})
                    dst.writestr(name, content)
            self.package(data.getvalue())
            with self.assertRaises(u.UpdateError):
                self.request('auto')
            self.assertEqual(self.snapshot(), self.original)

    def test_swap_failure_preserves_active_version(self):
        with patch.object(u, 'exchange', side_effect=u.UpdateError('busy')):
            with self.assertRaises(u.UpdateError):
                self.request('auto')
        self.assertEqual(self.snapshot(), self.original)

    def test_reject_external_redirects(self):
        for url in ['http://github.com/x', 'https://other.invalid/', 'https://github.com@other.invalid/']:
            with self.assertRaises(u.UpdateError):
                u.GitHubRedirect().redirect_request(None, None, 302, '', {}, url)


if __name__ == '__main__':
    unittest.main()
