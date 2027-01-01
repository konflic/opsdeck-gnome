# SPDX-License-Identifier: MIT
"""Read a local capture without running capture tools or resolving hostnames."""
import json
import os
import resource
import socket
import stat
import struct
import sys
from datetime import datetime, timezone
from urllib.parse import urlsplit

MAX_BYTES = 32 * 1024 * 1024
MAX_ROWS = 50_000
PCAP = {
    bytes.fromhex("d4c3b2a1"): ("<", 10**6), bytes.fromhex("a1b2c3d4"): (">", 10**6),
    bytes.fromhex("4d3cb2a1"): ("<", 10**9), bytes.fromhex("a1b23c4d"): (">", 10**9),
}
SECTION = b"\x0a\x0d\x0d\x0a"
LINKS = {1: "Ethernet", 101: "Raw IP", 113: "Linux SLL", 276: "Linux SLL2",
         228: "IPv4", 229: "IPv6", 0: "Loopback", 108: "Loopback"}


def require(condition):
    if not condition:
        raise ValueError()


def timestamp(seconds, fraction, resolution):
    stamp = datetime.fromtimestamp(seconds, timezone.utc)
    nanos = fraction * 10**9 // resolution
    return f"{stamp:%Y-%m-%d %H:%M:%S}.{nanos:09d} UTC"


def endpoints(frame, link):
    """Decode only complete headers. Short or unfamiliar frames still get a byte preview."""
    if link in (1, 113, 276):
        offset, field = {1: (14, 12), 113: (16, 14), 276: (20, 0)}[link]
        if len(frame) < offset:
            return "Short frame", "", "", ""
        kind = struct.unpack_from("!H", frame, field)[0]
        while kind in (0x8100, 0x88a8) and len(frame) >= offset + 4:
            kind = struct.unpack_from("!H", frame, offset + 2)[0]
            offset += 4
        if kind not in (0x0800, 0x86dd):
            return "ARP" if kind == 0x0806 else f"0x{kind:04x}", "", "", ""
        frame = frame[offset:]
    elif link in (0, 108):
        frame = frame[4:]
    elif link not in LINKS:
        return "Unknown", "", "", ""

    version = frame[0] >> 4 if frame else 0
    if version == 4 and len(frame) >= 20:
        src, dst = socket.inet_ntoa(frame[12:16]), socket.inet_ntoa(frame[16:20])
        proto, offset = frame[9], (frame[0] & 15) * 4
        frame = frame[:int.from_bytes(frame[2:4], "big")]
        if offset < 20 or int.from_bytes(frame[6:8], "big") & 0x1fff:
            return "IPv4", src, dst, ""
    elif version == 6 and len(frame) >= 40:
        src, dst = (socket.inet_ntop(socket.AF_INET6, frame[i:i+16]) for i in (8, 24))
        proto, offset = frame[6], 40
        frame = frame[:40 + int.from_bytes(frame[4:6], "big")]
        while proto in (0, 43, 44, 60) and len(frame) >= offset + 8:
            if proto == 44 and int.from_bytes(frame[offset+2:offset+4], "big") & 0xfff8:
                return "IPv6", src, dst, ""
            size = 8 if proto == 44 else (frame[offset+1] + 1) * 8
            proto, offset = frame[offset], offset + size
    else:
        return "Undecoded", "", "", ""

    name = {6: "TCP", 17: "UDP", 1: "ICMP", 58: "ICMPv6"}.get(proto, f"IP {proto}")
    flags = ""
    if proto in (6, 17) and len(frame) >= offset + 4:
        sport, dport = struct.unpack_from("!HH", frame, offset)
        if version == 6:
            src, dst = f"[{src}]", f"[{dst}]"
        src, dst = f"{src}:{sport}", f"{dst}:{dport}"
        if proto == 6 and len(frame) >= offset + 14:
            names = ("FIN", "SYN", "RST", "PSH", "ACK", "URG", "ECE", "CWR")
            flags = " ".join(n for bit, n in enumerate(names) if frame[offset+13] & (1 << bit))
    return name, src, dst, flags


def packet(frame, link, stamp, original):
    require(len(frame) <= original)
    proto, src, dst, flags = endpoints(frame, link)
    return dict(time=stamp, link=LINKS.get(link, f"Link type {link}"), size=original,
                captured=len(frame), proto=proto, src=src, dst=dst, flags=flags, hex=frame[:128].hex())


def pcap(data):
    order, resolution = PCAP[data[:4]]
    major, minor, _, _, snap, link = struct.unpack_from(order + "HHIIII", data, 4)
    require((major, minor) == (2, 4))
    pos = 24
    while pos < len(data):
        sec, frac, length, original = struct.unpack_from(order + "IIII", data, pos)
        pos += 16
        require(frac < resolution and length <= snap and pos + length <= len(data))
        yield packet(data[pos:pos+length], link & 0xffff, timestamp(sec, frac, resolution), original)
        pos += length


def interface(body, order):
    link, snap = struct.unpack_from(order + "H2xI", body)
    resolution, offset = 10**6, 0
    pos = 8
    while pos < len(body):
        code, size = struct.unpack_from(order + "HH", body, pos)
        pos += 4
        require(pos + size <= len(body))
        if code == 0:
            break
        if code == 9:  # if_tsresol
            require(size == 1)
            value = body[pos]
            resolution = (2 if value & 128 else 10) ** (value & 127)
        if code == 14:  # if_tsoffset
            require(size == 8)
            offset = struct.unpack_from(order + "q", body, pos)[0]
        pos += (size + 3) & ~3
    return link, snap, resolution, offset


def pcapng(data):
    pos = 0
    while pos < len(data):
        if data[pos:pos+4] == SECTION:
            order = {b"\x4d\x3c\x2b\x1a": "<", b"\x1a\x2b\x3c\x4d": ">"}[data[pos+8:pos+12]]
            interfaces = []
        kind, size = struct.unpack_from(order + "II", data, pos)
        require(size >= 12 and size % 4 == 0 and pos + size <= len(data))
        require(struct.unpack_from(order + "I", data, pos + size - 4)[0] == size)
        body = memoryview(data)[pos+8:pos+size-4]
        pos += size
        if kind == 0x0a0d0d0a:
            require(size >= 28 and struct.unpack_from(order + "H", body, 4)[0] == 1)
        elif kind == 1:
            interfaces.append(interface(body, order))
        elif kind in (2, 6):  # Original and enhanced packet blocks
            fields = "H2xIIII" if kind == 2 else "IIIII"
            index, high, low, length, original = struct.unpack_from(order + fields, body)
            link, snap, resolution, offset = interfaces[index]
            require((not snap or length <= snap) and 20 + length <= len(body))
            sec, frac = divmod(high << 32 | low, resolution)
            yield packet(body[20:20+length], link, timestamp(sec + offset, frac, resolution), original)
        elif kind == 3:  # Simple packet blocks use interface zero and have no timestamp.
            link, snap, _, _ = interfaces[0]
            original = struct.unpack_from(order + "I", body)[0]
            length = min(original, snap or original)
            require(len(body) == 4 + ((length + 3) & ~3))
            yield packet(body[4:4+length], link, "", original)


def text(value, limit=128):
    if not isinstance(value, str):
        return ""
    return "".join(c if c.isprintable() else " " for c in value[:limit])


def number(value):
    if type(value) in (float, int) and 0 <= value < 2**53:
        return round(value, 3)
    return None


def har(data):
    entries = json.loads(data)["log"]["entries"]
    require(isinstance(entries, list))
    for entry in entries:
        request, response = entry["request"], entry["response"]
        method, url = text(request["method"], 24), request["url"]
        require(method and isinstance(url, str) and url and isinstance(response, dict))
        # Never pass URL credentials, query strings, headers or bodies to GTK.
        parts = urlsplit(url)
        address = (f"{parts.scheme}://{parts.netloc.split('@')[-1]}{parts.path}"
                   if parts.netloc else f"{parts.scheme or 'local'} (URL hidden)")
        content = response.get("content") or {}
        timings = entry.get("timings") or {}
        yield dict(method=method, url=text(address, 2048), status=number(response.get("status")),
                   time=text(entry.get("startedDateTime")), duration=number(entry.get("time")),
                   server=text(entry.get("serverIPAddress")), version=text(response.get("httpVersion")),
                   mime=text(content.get("mimeType")), size=number(content.get("size")),
                   timings={k: number(timings.get(k)) for k in
                            ("blocked", "dns", "connect", "ssl", "send", "wait", "receive")})


def read_capture(path):
    with open(path, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NONBLOCK)) as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode):
            return dict(error="Choose a regular local file.")
        if info.st_size > MAX_BYTES:
            return dict(error="Choose a capture of 32 MiB or less.")
        data = file.read(MAX_BYTES + 1)
        require(len(data) <= MAX_BYTES)
    if data[:4] in PCAP:
        name, records = "PCAP", pcap(data)
    elif data[:4] == SECTION:
        name, records = "PCAPNG", pcapng(data)
    else:
        name, records = "HAR", har(data)
    rows = []
    for row in records:
        if len(rows) == MAX_ROWS:
            return dict(format=name, rows=rows, limited=True)
        rows.append(row)
    return dict(format=name, rows=rows)


if __name__ == "__main__":
    # Bound JSON expansion even for a deeply nested or malformed archive.
    soft, hard = resource.getrlimit(resource.RLIMIT_AS)
    limit = 384 * 1024**2
    if soft == resource.RLIM_INFINITY or soft > limit:
        resource.setrlimit(resource.RLIMIT_AS, (limit, hard))
    try:
        result = read_capture(sys.argv[1])
    except OSError:
        result = dict(error="Cannot read this file. Check its location and permissions.")
    except (ValueError, KeyError, TypeError, IndexError, AttributeError, struct.error,
            OverflowError, RecursionError, MemoryError):
        result = dict(error="Invalid or incomplete capture. Choose a PCAP, PCAPNG or HAR file.")
    json.dump(result, sys.stdout, separators=(",", ":"), allow_nan=False)
