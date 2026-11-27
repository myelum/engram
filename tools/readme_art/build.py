# /// script
# requires-python = ">=3.12"
# dependencies = ["fonttools==4.68.0", "brotli"]
# ///
"""Draws the README graphics into assets/readme/, a dark and a light copy of each.

    uv run tools/readme_art/build.py --fonts <folder>

The folder holds mona-sans-var.woff2 and jetbrains-mono-var.woff2 (both SIL Open Font License),
as kept in the suite roadmap's fonts/ folder.
"""

import argparse
from pathlib import Path

from diagrams import claims, curves, history, road, target
from hero import hero
from theme import THEMES
from type import Face

OUT = Path(__file__).resolve().parents[2] / "assets" / "readme"


def main() -> None:
    """Writes every graphic and prints its size."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fonts", type=Path, required=True)
    fonts = parser.parse_args().fonts
    face = Face(str(fonts / "mona-sans-var.woff2"))
    mono = Face(str(fonts / "jetbrains-mono-var.woff2"))
    OUT.mkdir(parents=True, exist_ok=True)
    for name, theme in THEMES.items():
        graphics = {
            "hero": hero(face, mono, theme),
            "cooling": curves(face, theme),
            "history": history(face, mono, theme),
            "claims": claims(face, mono, theme),
            "target": target(face, theme),
            "road": road(face, theme),
        }
        for title, svg in graphics.items():
            path = OUT / f"{title}-{name}.svg"
            path.write_text(svg, encoding="utf-8")
            print(f"{path.name}: {len(svg) / 1024:.0f} KB")


if __name__ == "__main__":
    main()
