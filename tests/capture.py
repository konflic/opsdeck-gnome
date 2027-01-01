# SPDX-License-Identifier: MIT
"""Synthetic offline recordings. No network access or capture tools required."""
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / "extension/sources/capture.py"
IP = bytes.fromhex("450000280000000040060000 c0000201 c6336402"
                   "c00101bb 00000000 00000000 50120000 00000000")
ETHERNET = bytes(12) + bytes.fromhex("810000010800") + IP


def classic(frame, order="<", magic=0xa1b2c3d4, link=1):
    return (struct.pack(order + "IHHIIII", magic, 2, 4, 0, 0, 256, link) +
            struct.pack(order + "IIII", 1, 123, len(frame), 1500) + frame)


def block(order, kind, body):
    body += bytes(-len(body) % 4)
    size = 12 + len(body)
    return struct.pack(order + "II", kind, size) + body + struct.pack(order + "I", size)


def section(order):
    return block(order, 0x0a0d0d0a, struct.pack(order + "IHHq", 0x1a2b3c4d, 1, 0, -1))


class Capture(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file = Path(folder.name) / "capture with spaces"

    def read(self, data=None):
        if data is not None:
            self.file.write_bytes(data)
        output = subprocess.check_output([sys.executable, "-IB", HELPER, self.file], timeout=10)
        return json.loads(output)

    def test_pcap(self):
        for order, magic, fraction in [("<", 0xa1b2c3d4, "000123000"), (">", 0xa1b23c4d, "000000123")]:
            result = self.read(classic(ETHERNET, order, magic))
            self.assertEqual(result["format"], "PCAP")
            row, = result["rows"]
            self.assertEqual(row["time"], f"1970-01-01 00:00:01.{fraction} UTC")
            self.assertEqual((row["captured"], row["size"]), (len(ETHERNET), 1500))
            self.assertEqual((row["proto"], row["src"], row["dst"], row["flags"]),
                             ("TCP", "192.0.2.1:49153", "198.51.100.2:443", "SYN ACK"))
        fragment = IP[:6] + b"\0\1" + IP[8:]
        self.assertEqual(self.read(classic(fragment, link=101))["rows"][0]["src"], "192.0.2.1")
        self.assertEqual(self.read(classic(b"\x01"))["rows"][0]["hex"], "01")

    def test_interfaces_and_sections(self):
        # Linux cooked v2, IPv6 with hop-by-hop options, UDP.
        frame = bytes.fromhex("86dd") + bytes(18) + bytes.fromhex("60000000 00100040") + (
            bytes(15) + b"\x01" + bytes(15) + b"\x02" + b"\x11" + bytes(7) + bytes.fromhex("003514e900080000"))
        data = (section("<") + block("<", 1, struct.pack("<HHI", 1, 0, 256)) +
                block("<", 1, struct.pack("<HHIHHB3x", 276, 0, 256, 9, 1, 9)) +
                block("<", 6, struct.pack("<IIIII", 1, 0, 1000000001, len(frame), len(frame)) + frame) +
                section(">") + block(">", 1, struct.pack(">HHI", 113, 0, 0)) +
                block(">", 3, struct.pack(">I", 16 + len(IP)) + bytes(14) + b"\x08\x00" + IP))
        result = self.read(data)
        self.assertEqual(result["format"], "PCAPNG")
        first, second = result["rows"]
        self.assertEqual(first["time"], "1970-01-01 00:00:01.000000001 UTC")
        self.assertEqual((first["proto"], first["src"], first["dst"]), ("UDP", "[::1]:53", "[::2]:5353"))
        self.assertEqual((second["src"], second["time"]), ("192.0.2.1:49153", ""))
        self.assertIn("error", self.read(data[:-4] + bytes(4)))

    def test_har(self):
        entry = dict(request=dict(url="https://user:secret@example.test/p?q=secret#secret",
                                  method="POST", headers=[dict(name="Cookie", value="secret")]),
                     response=dict(status=201, content=dict(size=10, mimeType="text/plain", text="secret")),
                     time=15.4, timings=dict(dns=-1, wait=0))
        result = self.read(json.dumps(dict(log=dict(entries=[entry]))).encode())
        self.assertNotIn("secret", json.dumps(result))
        row, = result["rows"]
        self.assertEqual((row["url"], row["method"], row["status"]), ("https://example.test/p", "POST", 201))
        self.assertEqual((row["duration"], row["timings"]["wait"], row["timings"]["dns"]), (15.4, 0, None))
        self.assertEqual(self.read(b'{"log":{"entries":[]}}')["rows"], [])

    def test_invalid_and_limits(self):
        for data in [b"", b"bad", classic(ETHERNET)[:-1], section(">")[:8], b'{"log":{"entries":[{}]}}']:
            self.assertIn("error", self.read(data))
        with self.file.open("wb") as file:
            file.truncate(33 * 1024**2)
        self.assertIn("32 MiB", self.read()["error"])
        head = classic(b"")[:24]
        result = self.read(head + bytes(16) * 50001)
        self.assertTrue(result["limited"])
        self.assertEqual(len(result["rows"]), 50000)


if __name__ == "__main__":
    unittest.main()
