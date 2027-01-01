# SPDX-License-Identifier: MIT
"""Supply a synthetic mount to the packaged worker in a private test copy."""
from pathlib import Path
import os
import sys
import time

sys.path.insert(0, str(Path(__file__).parent))
import worker

root = Path.home() / 'test disk'
assert Path(sys.argv[1]) == root
with (Path.home() / 'launches').open('a') as log:
    print(os.getpid(), file=log)


def mount_paths(fd, path, device):
    if (Path.home() / 'wait').exists():
        time.sleep(20)
    return set()


def slow_check(root_fd, relative, identity, prefix, tick):
    while True:
        tick()
        time.sleep(0.02)


if (Path.home() / 'slow-check').exists():
    worker.fingerprint = slow_check
worker.mount_paths = mount_paths
worker.main(*sys.argv[1:])
