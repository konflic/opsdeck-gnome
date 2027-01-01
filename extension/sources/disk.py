# SPDX-License-Identifier: MIT
"""Scan once, then serve pages of the read-only snapshot to GTK."""
from collections import defaultdict
import hashlib
import heapq
import json
import os
import re
import stat
import sys
import threading
import time

PAGE = 100
FILES = 100
CANDIDATES = 100000
GROUPS = 50
COPIES = 20
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def mount_paths(fd, root, device):
    # Check the opened directory, not just its name. A removable drive may
    # have gone away since the user opened the window.
    with open(f'/proc/self/fdinfo/{fd}') as info:
        mount_id = next(line.split()[1] for line in info if line.startswith('mnt_id:'))

    def unescape(value):
        return re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), value)

    found = False
    nested = set()
    with open('/proc/self/mountinfo', errors='surrogateescape') as mounts:
        for line in mounts:
            fields, fs = line.rstrip().split(' - ', 1)
            parts = fields.split()
            path = unescape(parts[4])
            if parts[0] == mount_id:
                found = path == root and unescape(fs.split()[1]) == device
            elif path.startswith(root.rstrip('/') + '/') and path != root:
                nested.add(path)
    if not found:
        raise ValueError('The selected disk is no longer mounted here. Reopen it from System.')
    return nested


def keep(heap, item, limit):
    if len(heap) < limit:
        heapq.heappush(heap, item)
    elif item > heap[0]:
        heapq.heapreplace(heap, item)


def fingerprint(root_fd, relative, identity, prefix, tick):
    # Reopen relative to the original mount. A renamed directory or file
    # must not redirect a content read through a symlink.
    *parents, name = relative.split('/')
    directory = os.dup(root_fd)
    try:
        for part in parents:
            child = os.open(part, DIRECTORY, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    finally:
        os.close(directory)

    def verify():
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or signature(info) != identity:
            raise OSError('File changed during scan')

    with os.fdopen(fd, 'rb') as stream:
        verify()
        digest = hashlib.sha256()
        remaining = min(4096, identity[2]) if prefix else identity[2]
        while remaining:
            chunk = stream.read(min(1024 * 1024, remaining))
            if not chunk:
                raise OSError('Short read')
            digest.update(chunk)
            remaining -= len(chunk)
            tick()
        verify()
        return digest.digest()


def signature(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns


class ChecksCancelled(Exception):
    pass


class Scan:
    def __init__(self, root, fd, nested, minimum, send):
        self.root, self.fd, self.nested = root, fd, nested
        self.device = os.fstat(fd).st_dev
        self.minimum, self.send = minimum, send
        self.links = set()
        self.files, self.folders, self.candidates = [], [], []
        self.count = self.skipped = self.eligible = 0
        self.last = 0
        self.stop_checks = False

    def progress(self, **values):
        now = time.monotonic()
        if now - self.last >= 0.25:
            if 'files' in values:
                values['largest'] = heapq.nlargest(8, self.files)
            self.send(progress=values)
            self.last = now

    def walk(self, fd, path):
        rows = []
        total = 0
        with os.scandir(fd) as entries:
            for entry in entries:
                child = os.path.join(path, entry.name)
                if child in self.nested:
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                    if info.st_dev != self.device:
                        continue
                    if stat.S_ISDIR(info.st_mode):
                        sub = os.open(entry.name, DIRECTORY, dir_fd=fd)
                        try:
                            if os.fstat(sub).st_dev == self.device:
                                size, folder = self.walk(sub, child)
                                total += size
                                rows.append((entry.name, size, folder))
                        finally:
                            os.close(sub)
                    elif stat.S_ISREG(info.st_mode):
                        if info.st_nlink > 1:
                            if info.st_ino in self.links:
                                continue
                            self.links.add(info.st_ino)
                        size = info.st_blocks * 512
                        self.count += 1
                        total += size
                        rows.append((entry.name, size, None))
                        if size:
                            keep(self.files, (size, child), FILES)
                        if self.minimum and info.st_size >= self.minimum and size:
                            self.eligible += 1
                            keep(self.candidates, (size, child, signature(info)), CANDIDATES)
                        if self.count % 256 == 0:
                            self.progress(files=self.count)
                except (OSError, RecursionError):
                    self.skipped += 1
        # Keep names once, relative to their parent. Compact pages avoid
        # retaining a Python or GTK object for every file on a system disk.
        rows.sort(key=lambda row: (-row[1], row[0]))
        pages = [json.dumps(rows[i:i + PAGE], separators=(',', ':')).encode('ascii')
                 for i in range(0, len(rows), PAGE)]
        folder = len(self.folders)
        self.folders.append((total, len(rows), pages))
        return total, folder

    def page(self, folder, start=0):
        total, count, pages = self.folders[folder]
        rows = json.loads(pages[start // PAGE]) if pages else []
        return dict(folder=folder, total=total, count=count, start=start, rows=rows)

    def duplicates(self):
        by_size = defaultdict(list)
        for _, path, identity in self.candidates:
            by_size[identity[2]].append((path, identity))
        self.candidates.clear()
        checked = errors = 0
        count = sum(len(items) for items in by_size.values() if len(items) > 1)

        def tick():
            if self.stop_checks:
                raise ChecksCancelled()
            self.progress(checked=checked, count=count)

        def group(items, prefix):
            nonlocal errors
            matches = defaultdict(list)
            for path, identity in items:
                try:
                    key = fingerprint(self.fd, os.path.relpath(path, self.root), identity, prefix, tick)
                    matches[key].append((path, identity))
                except OSError:
                    errors += 1
            return [items for items in matches.values() if len(items) > 1]

        groups = []
        for size, items in by_size.items():
            tick()
            if len(items) < 2:
                continue
            # Only read whole large files when the first 4 KiB also match.
            batches = group(items, True) if size > 4096 else [items]
            for batch in batches:
                for copies in group(batch, False):
                    paths = sorted(path for path, _ in copies)
                    keep(groups, (size * (len(paths) - 1), size, len(paths), paths[:COPIES]), GROUPS)
            checked += len(items)
        self.send(duplicates=dict(groups=sorted(groups, reverse=True), errors=errors,
                                  omitted=max(0, self.eligible - CANDIDATES), minimum=self.minimum))

    def run(self):
        _, root = self.walk(self.fd, self.root)
        self.links.clear()
        self.send(snapshot=dict(files=sorted(self.files, reverse=True), count=self.count, skipped=self.skipped,
                                page=self.page(root)))
        if self.minimum:
            try:
                self.duplicates()
            except ChecksCancelled:
                self.send(stopped=True)


def send(**message):
    # Navigation and duplicate progress can arrive from different threads.
    with output_lock:
        print(json.dumps(message), flush=True)


output_lock = threading.Lock()


def main(root, device, minimum):
    scan = None

    def measure():
        nonlocal scan
        try:
            fd = os.open(root, DIRECTORY)
            try:
                scan = Scan(root, fd, mount_paths(fd, root, device), int(minimum), send)
                scan.run()
            finally:
                os.close(fd)
        except (OSError, ValueError) as error:
            send(error=str(error))
        except Exception:
            send(error='Disk analysis stopped unexpectedly.')

    # Even during a long scan the input pipe must remain responsive. EOF
    # means the window was closed, or the user canceled before results.
    threading.Thread(target=measure, daemon=True).start()
    for line in sys.stdin:
        request = json.loads(line)
        if request.get('stop'):
            scan.stop_checks = True
        else:
            send(page=scan.page(request['folder'], request['start']))
    os._exit(0)


if __name__ == '__main__':
    main(*sys.argv[1:])
