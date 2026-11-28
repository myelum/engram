#!/usr/bin/env python3
"""Gate 2: count non-blank non-comment product lines per src module (inline test mods excluded)."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIMIT = 600
AIM = 450


def nbnc(path: Path) -> int:
    lines = path.read_text().splitlines()
    # Cut inline test module (last top-level #[cfg(test)]).
    cut = len(lines)
    for i, ln in enumerate(lines):
        if ln.startswith("#[cfg(test)]"):
            cut = i
    count = 0
    in_block = False
    for ln in lines[:cut]:
        s = ln.strip()
        if not s:
            continue
        if in_block:
            if "*/" in s:
                in_block = False
                s = s.split("*/", 1)[1].strip()
                if not s:
                    continue
            else:
                continue
        if s.startswith("//"):
            continue
        if s.startswith("/*"):
            if "*/" not in s[2:]:
                in_block = True
            continue
        count += 1
    return count


def main() -> int:
    worst = 0
    over = []
    for p in sorted((ROOT / "src").rglob("*.rs")):
        n = nbnc(p)
        worst = max(worst, n)
        rel = p.relative_to(ROOT)
        if n > LIMIT:
            over.append(f"{rel}: {n} > {LIMIT}")
        elif n > AIM:
            print(f"AIM  {rel}: {n}")
    for line in over:
        print(f"FAIL {line}")
    print(f"nbnc gate: worst={worst}, limit={LIMIT}, violations={len(over)}")
    return 1 if over else 0


if __name__ == "__main__":
    sys.exit(main())
