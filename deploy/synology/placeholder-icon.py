"""写一个纯色 PNG 占位图标（App 图标还没设计）。用法：python3 placeholder-icon.py <输出路径> <边长>"""
import struct, sys, zlib

path, size = sys.argv[1], int(sys.argv[2])
color = bytes([0xC2, 0x41, 0x0C])  # 管理后台的主色
raw = b"".join(b"\x00" + color * size for _ in range(size))
def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
open(path, "wb").write(png)
