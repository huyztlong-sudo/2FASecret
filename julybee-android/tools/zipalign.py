#!/usr/bin/env python3
"""Small ZIP alignment helper for APKs (4-byte entries, 4 KiB .so files).

This implements the alignment needed by Android without requiring the
platform-specific zipalign binary. It rewrites the archive and verifies every
entry's data offset before returning successfully.
"""

import os
import struct
import sys
import zipfile

ALIGNMENT_EXTRA_ID = 0xD935
PAGE_SIZE = 4096


def alignment_for(name: str) -> int:
    return PAGE_SIZE if name.endswith(".so") else 4


def local_header_size(name: bytes, extra: bytes) -> int:
    return 30 + len(name) + len(extra)


def padding_extra(base_offset: int, name: bytes, extra: bytes, alignment: int) -> bytes:
    """Return extra bytes that make the following file data aligned."""
    remainder = (base_offset + local_header_size(name, extra)) % alignment
    if remainder == 0:
        return extra

    needed = alignment - remainder
    # A new extra field has a 4-byte header. Any length >= 4 is valid; add
    # one alignment unit when the raw padding would be only 1..3 bytes.
    padding_length = needed if needed >= 4 else needed + alignment
    if padding_length < 4:
        padding_length += 4

    padding = struct.pack(
        "<HH", ALIGNMENT_EXTRA_ID, padding_length - 4
    ) + bytes(padding_length - 4)
    return extra + padding


def align_apk(source: str, destination: str) -> None:
    with zipfile.ZipFile(source, "r") as zin:
        infos = zin.infolist()
        payloads = {info.filename: zin.read(info.filename) for info in infos}
        archive_comment = zin.comment

    offset = 0
    with zipfile.ZipFile(destination, "w") as zout:
        zout.comment = archive_comment
        for info in infos:
            name = info.filename.encode("utf-8")
            alignment = alignment_for(info.filename)
            info.extra = padding_extra(offset, name, info.extra, alignment)

            # Keep the original compression method and Unix attributes.
            zout.writestr(info, payloads[info.filename])
            offset = zout.fp.tell()

    verify_alignment(destination)


def verify_alignment(path: str) -> None:
    """Check local-header data offsets and ZIP integrity."""
    with open(path, "rb") as apk:
        offset = 0
        while True:
            header = apk.read(30)
            if len(header) < 30:
                raise ValueError("Truncated ZIP local header")
            signature = struct.unpack_from("<I", header)[0]
            if signature == 0x02014B50:
                break
            if signature != 0x04034B50:
                raise ValueError(f"Unexpected ZIP signature at offset {offset}")

            fields = struct.unpack_from("<IHHHHHIIIHH", header, 0)
            compressed_size = fields[7]
            name_length = fields[9]
            extra_length = fields[10]
            name = apk.read(name_length).decode("utf-8", "replace")
            apk.read(extra_length)
            data_offset = apk.tell()
            alignment = alignment_for(name)
            if data_offset % alignment != 0:
                raise ValueError(
                    f"{name}: data offset {data_offset} is not {alignment}-byte aligned"
                )
            apk.seek(compressed_size, os.SEEK_CUR)
            offset = apk.tell()

    with zipfile.ZipFile(path, "r") as check:
        bad_entry = check.testzip()
        if bad_entry is not None:
            raise ValueError(f"Corrupt ZIP entry: {bad_entry}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(f"Usage: {sys.argv[0]} input.apk output.apk", file=sys.stderr)
        sys.exit(2)
    align_apk(sys.argv[1], sys.argv[2])
    print(f"Aligned APK written to {sys.argv[2]}")
