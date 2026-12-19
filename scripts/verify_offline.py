"""Check unsigned x64 solid NSIS (LZMA or zlib) payloads without extracting to disk."""
import argparse
import hashlib
import json
import lzma
from pathlib import Path
import struct
import zlib


ROOT = Path(__file__).resolve().parents[1]
TAURI = ROOT / "src-tauri"
RUNTIME = "00e9d4b9a1fc262393234092f4aa5ec565479caed2801d2df01634a7429674eb"
LIMIT = 1024**3


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def weflow_payload(resources):
    release = json.loads((ROOT / "scripts/weflow-windows.json").read_text(encoding="utf-8"))
    expected = release["files"]
    metadata = {".gitignore", "README.md", "WEFLOW-NOTICE.txt"}
    actual = {p.relative_to(resources).as_posix() for p in resources.rglob("*") if p.is_file()}
    if not expected or actual != set(expected) | metadata:
        raise ValueError("Unexpected or missing WeFlow package files")
    result = {}
    for name in sorted(actual):
        path = resources / name
        value = digest(path)
        if name in expected and value != expected[name]:
            raise ValueError(f"Not the pinned WeFlow {release['version']} file: {name}")
        result[str(Path("weflow") / name)] = value
    return result


def block_hashes(f, end):
    start = f.tell()
    is_lzma = f.read(5) == b"\x5d\0\0\x80\0"
    if is_lzma:
        stream = lzma.LZMADecompressor(
            lzma.FORMAT_RAW, filters=[dict(id=lzma.FILTER_LZMA1, dict_size=8388608)]
        )
    else:
        f.seek(start)
        stream = zlib.decompressobj(-15)
    header = bytearray()
    total = remaining = 0
    blocks = set()
    while not stream.eof:
        if is_lzma and not stream.needs_input:
            chunk = b""
        elif not is_lzma and stream.unconsumed_tail:
            chunk = stream.unconsumed_tail
        else:
            chunk = f.read(min(1024**2, end - f.tell()))
            if not chunk:
                raise EOFError("Truncated compressed stream")
        view = memoryview(stream.decompress(chunk, 1024**2))
        total += len(view)
        if total > LIMIT:
            raise ValueError("Unexpected uncompressed size")
        while view:
            if not remaining:
                n = min(4 - len(header), len(view))
                header.extend(view[:n])
                view = view[n:]
                if len(header) < 4:
                    continue
                remaining = struct.unpack("<I", header)[0]
                header.clear()
                block = hashlib.sha256()
            n = min(remaining, len(view))
            block.update(view[:n])
            remaining -= n
            view = view[n:]
            if not remaining:
                blocks.add(block.hexdigest())
    if stream.unused_data or f.tell() != end or header or remaining:
        raise ValueError("Invalid NSIS block or trailing data")
    return blocks


def verify(path):
    length = path.stat().st_size
    if not 0 < length < LIMIT:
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
        blocks = block_hashes(f, length - 4)
    # Tauri CLI builds into target/release on this host; cargo --target builds
    # into the triple directory. Prefer the executable fresh from the bundle
    # run, falling back to the legacy triple path on older checkouts.
    exe_path = TAURI / "target/release/wepulse.exe"
    if not exe_path.is_file():
        exe_path = TAURI / "target/x86_64-pc-windows-msvc/release/wepulse.exe"
    exe = exe_path.read_bytes()
    # Tauri temporarily patches the bundle type only while building the NSIS file.
    raw = hashlib.sha256(exe).hexdigest()
    if raw not in blocks:
        marker = b"__TAURI_BUNDLE_TYPE_VAR_"
        if exe.count(marker + b"UNK") != 1:
            raise ValueError("Cannot identify Tauri bundle marker")
        raw = hashlib.sha256(exe.replace(marker + b"UNK", marker + b"NSS")).hexdigest()
    required = {
        "wepulse.exe": raw,
        "preset.json": digest(TAURI / "resources/preset.json"),
        "THIRD-PARTY-NOTICES.md": digest(ROOT / "THIRD-PARTY-NOTICES.md"),
        "WebView2 x64": RUNTIME,
    }
    required.update(weflow_payload(TAURI / "resources/weflow"))
    for label, expected in required.items():
        if expected not in blocks:
            raise ValueError(f"Missing or changed payload: {label}")
        print(label, expected)
    print(path.name, length, digest(path))


if __name__ == "__main__":
    version = json.loads((TAURI / "tauri.conf.json").read_text(encoding="utf-8"))["version"]
    parser = argparse.ArgumentParser()
    default = TAURI / f"target/x86_64-pc-windows-msvc/release/bundle/nsis/WePulse_{version}_x64-setup.exe"
    parser.add_argument("installer", nargs="?", type=Path, default=default)
    verify(parser.parse_args().installer)
