# SPDX-License-Identifier: MIT
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile


spec = importlib.util.spec_from_file_location('themes', Path(__file__).parents[1] / 'extension/lib/themeInstaller.py')
themes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(themes)


class ThemeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        themes.HOME = self.root
        themes.DATA = self.root / 'data'
        themes.SYSTEM = [self.root / 'system']
        themes.STORE = themes.DATA / 'opsdeck/appearance'

    def file(self, path, text='data'):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        return target

    def archive(self, files):
        path = self.root / 'bundle.zip'
        with zipfile.ZipFile(path, 'w') as archive:
            for name, text in files.items():
                archive.writestr(name, text)
        return str(path)

    def test_inventory(self):
        self.file('system/icons/Both/index.theme', '[Icon Theme]\nDirectories=32\nInherits=Base')
        self.file('system/icons/Both/cursors/left_ptr')
        self.file('.icons/Both/cursors/left_ptr')
        self.file('.themes/Legacy/gtk-3.0/gtk.css')
        self.file('data/sounds/Click/index.theme', '[Sound Theme]\nDirectories=stereo')
        self.file('data/icons/hicolor/index.theme', '[Icon Theme]\nDirectories=16')
        self.file('system/gnome-shell/theme/Ocean.css')
        rows = themes.inventory()
        both = [e for e in rows if e['name'] == 'Both']
        self.assertTrue(both[0]['user'])
        self.assertEqual(both[1]['kinds'], ['icon-theme', 'cursor-theme'])
        self.assertEqual(both[1]['inherits'], ['Base'])
        self.assertFalse(both[1]['removable'])
        self.assertFalse(next(e for e in rows if e['name'] == 'hicolor')['removable'])
        self.assertEqual(set(k for e in rows for k in e['kinds']), set(sum(themes.GROUPS.values(), [])))

    def test_variants_and_backup(self):
        release = dict(repo='example/themes', tag='v1')
        src = self.archive({'pkg/Day/gtk-3.0/gtk.css': 'day', 'pkg/Night/gtk-3.0/gtk.css': 'old',
                            'pkg/Night/gnome-shell/gnome-shell.css': 'shell'})
        plan = themes.prepare(src, release)
        self.assertEqual(len(plan['items']), 2)
        themes.commit(plan['token'], [1])
        row, = themes.inventory()
        self.assertEqual(row['release'], release)
        self.assertEqual(row['kinds'], ['gtk-theme', 'shell'])
        new = self.archive({'Night/gtk-3.0/gtk.css': 'new'})
        upgrade = themes.prepare(new)
        self.assertTrue(upgrade['items'][0]['stamp'])
        backup = themes.commit(upgrade['token'], [0])
        self.assertEqual((Path(backup) / 'themes/Night/gtk-3.0/gtk.css').read_text(), 'old')
        self.assertEqual((themes.DATA / 'themes/Night/gtk-3.0/gtk.css').read_text(), 'new')

    def test_links(self):
        self.file('Bundle/Base/cursors/left_ptr')
        self.file('Bundle/Dark/cursors/arrow')
        (self.root / 'Bundle/Dark/cursors/left_ptr').symlink_to('../../Base/cursors/left_ptr')
        plan = themes.prepare(str(self.root / 'Bundle'))
        with self.assertRaises(ValueError):
            themes.commit(plan['token'], [1])
        themes.commit(plan['token'], [0, 1])
        self.assertEqual((themes.DATA / 'icons/Dark/cursors/left_ptr').read_text(), 'data')

    def test_tar_variants(self):
        for extension in ['gz', 'bz2', 'xz']:
            path = self.root / ('sample.tar.' + extension)
            with tarfile.open(path, 'w:' + extension) as archive:
                entry = tarfile.TarInfo('Sample/gnome-shell/gnome-shell.css')
                entry.size = 3
                archive.addfile(entry, io.BytesIO(b'css'))
            plan = themes.prepare(str(path))
            self.assertEqual(plan['items'][0]['kinds'], ['shell'])
            themes.commit(plan['token'], [])
            self.assertFalse((themes.STORE / plan['token']).exists())

    def test_reject_unsafe_and_changed(self):
        for path in ['../out', '/etc/test', 'install.sh']:
            with self.assertRaises(ValueError):
                themes.prepare(self.archive({path: 'x'}))
        self.file('Local/cursors/left_ptr')
        (self.root / 'Local/cursors/leak').symlink_to('../../../outside')
        with self.assertRaises(ValueError):
            themes.prepare(str(self.root / 'Local'))
        with patch.object(themes, 'UNPACKED', 2), self.assertRaises(ValueError):
            themes.prepare(self.archive({'test': 'large'}))
        plan = themes.prepare(self.archive({'Mine/gtk-3.0/gtk.css': 'new'}))
        current = self.file('data/themes/Mine/gtk-3.0/gtk.css', 'outside')
        with self.assertRaises(ValueError):
            themes.commit(plan['token'], [0])
        self.assertEqual(current.read_text(), 'outside')

    def test_download(self):
        with self.assertRaises(ValueError):
            themes.https('http://example.org')
        response = dict(tag_name='v2', assets=[dict(name='Demo.tar.xz', size=12,
                        browser_download_url='https://example.org/demo')], tarball_url='https://example.org/source')
        with patch.object(themes, 'fetch', return_value=json.dumps(response).encode()):
            self.assertEqual(themes.latest('owner/repo')['assets'][0]['name'], 'Demo.tar.xz')
            with self.assertRaisesRegex(ValueError, 'checksum'):
                themes.prepare('https://example.org/demo', digest='sha256:wrong')


if __name__ == '__main__':
    unittest.main()
