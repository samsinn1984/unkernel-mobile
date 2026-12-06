"""Extract a single member of a .tar.xz archive (used on Windows, where the
bundled bsdtar cannot decompress xz without an external xz.exe)."""

import os
import sys
import tarfile


def main() -> int:
    if len(sys.argv) != 4:
        print("usage: untar_xz.py ARCHIVE MEMBER DEST_DIR", file=sys.stderr)
        return 2
    archive, member, dest = sys.argv[1], sys.argv[2], sys.argv[3]
    with tarfile.open(archive, "r:xz") as tar:
        handle = tar.extractfile(member)
        if handle is None:
            print("no such member: " + member, file=sys.stderr)
            return 1
        os.makedirs(dest, exist_ok=True)
        out = os.path.join(dest, os.path.basename(member))
        with open(out, "wb") as target:
            while True:
                chunk = handle.read(1 << 20)
                if not chunk:
                    break
                target.write(chunk)
        print("extracted " + out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
