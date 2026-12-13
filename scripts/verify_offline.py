"""Developer check for the unsigned, solid LZMA NSIS x64 candidate. No extraction to disk."""
import hashlib
import json
import lzma
from pathlib import Path
import struct
import zlib


ROOT = Path(__file__).resolve().parents[1]
TAURI = ROOT / "src-tauri"
RUNTIME = "00e9d4b9a1fc262393234092f4aa5ec565479caed2801d2df01634a7429674eb"


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def verify(path):
    length = path.stat().st_size
    if not 0 < length < 512 * 1024**2:
        raise ValueError("Unexpected installer length")
    with path.open("rb") as f:
        stub = f.read(1024 * 1024)
        offset = stub.index(b"\xef\xbe\xad\xdeNullsoftInst") - 4
        _, size = struct.unpack_from("<II", stub, offset + 20)
        if offset < 512 or offset + size != length:
            raise ValueError("Unexpected NSIS header or trailing data")
        f.seek(512)
        crc = 0
        while f.tell() < length - 4:
            block = f.read(min(1024**2, length - 4 - f.tell()))
            if not block:
                raise EOFError("Truncated installer")
            crc = zlib.crc32(block, crc)
        if f.read(4) != struct.pack("<I", crc):
            raise ValueError("CRC mismatch")
        print(f"NSIS CRC32 {crc:08x}")
        f.seek(offset + 28)
        if f.read(5) != b"\x5d\0\0\x80\0":
            raise ValueError("Expected NSIS 3.13 solid LZMA with an 8 MiB dictionary")
        stream = lzma.LZMADecompressor(
            lzma.FORMAT_RAW, filters=[dict(id=lzma.FILTER_LZMA1, dict_size=8388608)]
        )
        payload = bytearray()
        while not stream.eof:
            chunk = f.read(min(1024**2, length - 4 - f.tell()))
            if not chunk:
                raise EOFError("Truncated LZMA stream")
            payload.extend(stream.decompress(chunk, max_length=512 * 1024**2 - len(payload)))
            if len(payload) >= 512 * 1024**2:
                raise ValueError("Unexpected uncompressed size")
        if stream.unused_data or f.tell() != length - 4:
            raise ValueError("Unexpected data after LZMA")
    blocks = set()
    view = memoryview(payload)
    while view:
        size = struct.unpack_from("<I", view)[0]
        if size > len(view) - 4:
            raise EOFError("Invalid NSIS block")
        blocks.add(hashlib.sha256(view[4:4 + size]).hexdigest())
        view = view[4 + size:]
    required = {
        "wepulse.exe": digest(TAURI / "target/x86_64-pc-windows-msvc/release/wepulse.exe"),
        "preset.json": digest(TAURI / "resources/preset.json"),
        "THIRD-PARTY-NOTICES.md": digest(ROOT / "THIRD-PARTY-NOTICES.md"),
        "WebView2 x64": RUNTIME,
    }
    for label, expected in required.items():
        if expected not in blocks:
            raise ValueError(f"Missing or changed payload: {label}")
        print(label, expected)
    print(path.name, length, digest(path))


if __name__ == "__main__":
    version = json.loads((TAURI / "tauri.conf.json").read_text(encoding="utf-8"))["version"]
    verify(TAURI / f"target/WePulse-{version}/WePulse_{version}_x64-offline.exe")
