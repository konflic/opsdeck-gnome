# SPDX-License-Identifier: MIT
"""Only scan a temporary fixture, never a mounted volume."""
from io import StringIO
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'extension/sources'))
import disk


class Disk(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.fd = os.open(self.root, disk.DIRECTORY)
        self.addCleanup(os.close, self.fd)

    def scan(self, minimum=1, nested=()):
        messages = {}
        self.worker = disk.Scan(str(self.root), self.fd, set(map(str, nested)), minimum, messages.update)
        self.worker.run()
        return messages['snapshot'], messages.get('duplicates')

    def test_mount_identity_and_boundaries(self):
        mounts = (r'7 1 8:1 / /media/Test\040disk rw - ext4 /dev/test rw' + '\n' +
                  r'8 7 8:1 /dir /media/Test\040disk/bind rw - ext4 /dev/test rw' + '\n' +
                  r'9 1 8:2 / /media/Test\040disk2 rw - ext4 /dev/other rw' + '\n')
        with patch('builtins.open', side_effect=[StringIO('mnt_id: 7\n'), StringIO(mounts)]):
            self.assertEqual(disk.mount_paths(self.fd, '/media/Test disk', '/dev/test'), {'/media/Test disk/bind'})
        with patch('builtins.open', side_effect=[StringIO('mnt_id: 7\n'), StringIO(mounts)]):
            with self.assertRaisesRegex(ValueError, 'no longer mounted'):
                disk.mount_paths(self.fd, '/media/Test disk', '/dev/replaced')

    def test_scope_and_totals(self):
        (self.root / 'docs').mkdir()
        file = self.root / 'docs/large'
        file.write_bytes(b'A' * 65536)
        (self.root / 'docs/hard link').hardlink_to(file)
        (self.root / 'docs/cycle').symlink_to(self.root)
        (self.root / 'shortcut').symlink_to(file)
        os.mkfifo(self.root / 'pipe')
        mount = self.root / 'other disk'
        mount.mkdir()
        (mount / 'ignore').write_bytes(b'A' * 65536)
        other = self.root / 'tiny'
        other.write_bytes(b'a')
        large, small = [p.stat().st_blocks * 512 for p in (file, other)]
        snapshot, matches = self.scan(nested=[mount])
        self.assertEqual(snapshot['count'], 2)
        self.assertEqual([size for size, _ in snapshot['files']], [large, small])
        page = snapshot['page']
        self.assertEqual(page['total'], large + small)
        self.assertEqual(page['rows'], [['docs', large, 0], ['tiny', small, None]])
        self.assertEqual(self.worker.page(0)['total'], large)
        self.assertFalse(matches['groups'])

    def test_browser_pages_are_complete_and_do_not_rescan(self):
        for i in range(110):
            (self.root / f'file-{i:03d}').write_bytes(b'x')
        (self.root / 'empty').touch()
        (self.root / 'empty folder').mkdir()
        snapshot, _ = self.scan(minimum=0)
        first = snapshot['page']
        self.assertEqual(len(snapshot['files']), 100)
        self.assertEqual(first['count'], 112)
        (self.root / 'file-103').unlink()
        with patch.object(os, 'scandir', side_effect=AssertionError('unexpected rescan')):
            last = self.worker.page(first['folder'], len(first['rows']))
            self.assertEqual(len(last['rows']), 12)
            self.assertIn('file-103', [row[0] for row in last['rows']])
            self.assertEqual(last['rows'][-2][:2], ['empty', 0])
            self.assertEqual(self.worker.page(last['rows'][-1][2])['rows'], [])

    def test_duplicate_contents(self):
        for name, tail in [('a', b'x'), ('b', b'y'), ('space \n here', b'x')]:
            (self.root / name).write_bytes(b'x' * 4096 + tail)
        (self.root / 'tiny').write_bytes(b'a')
        (self.root / 'tiny2').write_bytes(b'a')
        _, matches = self.scan(minimum=4096)
        self.assertEqual(matches['groups'], [(4097, 4097, 2, [str(self.root / name) for name in ('a', 'space \n here')])])
        self.assertEqual(len(self.scan()[1]['groups']), 2)
        with patch.object(disk, 'fingerprint', side_effect=AssertionError('unexpected content read')):
            self.assertIsNone(self.scan(minimum=0)[1])

    def test_replaced_paths(self):
        folder = self.root / 'dir'
        folder.mkdir()
        file = folder / 'test'
        file.write_bytes(b'old')
        before = disk.signature(file.stat())
        folder.rename(self.root / 'moved')
        folder.symlink_to('moved')
        with self.assertRaises(OSError):
            disk.fingerprint(self.fd, 'dir/test', before, False, lambda: None)
        with self.assertRaisesRegex(ValueError, 'no longer mounted'):
            disk.mount_paths(self.fd, str(self.root), '/dev/gone')

    def test_limits_and_empty_volume(self):
        self.assertEqual(self.scan()[0]['page']['rows'], [])
        for name in ['a', 'b', 'c']:
            folder = self.root / name
            folder.mkdir()
            (folder / 'copy').write_bytes(b'same')
        with patch.object(disk, 'CANDIDATES', 2):
            snapshot, matches = self.scan()
        self.assertEqual(snapshot['page']['count'], 3)
        self.assertEqual(snapshot['page']['total'],
                         sum(size for size, _ in snapshot['files']))
        self.assertEqual(matches['omitted'], 1)
        self.assertEqual(len(matches['groups']), 1)


if __name__ == '__main__':
    unittest.main()
