"""Text as SVG paths from a variable font, so a README graphic can use any weight and width.

GitHub shows SVG images without web fonts, so every word is drawn. Two instances of the same text
have the same command list, which lets SVG animate one into the other.
"""

from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont


def _join(values: list[int]) -> str:
    """Numbers as compactly as SVG allows: a minus sign already separates."""
    return "".join(str(v) if i == 0 or v < 0 else f" {v}" for i, v in enumerate(values))


class _RelativePen(BasePen):
    """Writes relative path commands in tenths of a pixel; never drops or merges a segment."""

    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.parts: list[str] = []
        self.place = (0.0, 0.0, 1.0)
        self.at = (0, 0)
        self.start = (0, 0)

    def _point(self, pt) -> tuple[int, int]:
        x, y, scale = self.place
        return round((x + pt[0] * scale) * 10), round((y - pt[1] * scale) * 10)

    def _emit(self, command: str, points) -> None:
        ox, oy = self.at
        values = []
        for pt in points:
            px, py = self._point(pt)
            values += [px - ox, py - oy]
        self.parts.append(command + _join(values))
        self.at = self._point(points[-1])

    def _moveTo(self, pt):
        self._emit("m", [pt])
        self.start = self.at

    def _lineTo(self, pt):
        self._emit("l", [pt])

    def _qCurveToOne(self, p1, p2):
        self._emit("q", [p1, p2])

    def _curveToOne(self, p1, p2, p3):
        self._emit("c", [p1, p2, p3])

    def _closePath(self):
        self.parts.append("z")
        self.at = self.start


class Face:
    """One font file: measures and draws strings at a chosen weight and width."""

    def __init__(self, path: str):
        self.font = TTFont(path)
        self.upm = self.font["head"].unitsPerEm
        self.cmap = self.font.getBestCmap()
        self.axes = {axis.axisTag for axis in self.font["fvar"].axes}
        self._kerning = self._pair_tables()

    def _pair_tables(self):
        """The pair-adjustment subtables of the font's kern feature."""
        if "GPOS" not in self.font:
            return []
        table = self.font["GPOS"].table
        wanted = {i for rec in table.FeatureList.FeatureRecord if rec.FeatureTag == "kern" for i in rec.Feature.LookupListIndex}
        found = []
        for index in sorted(wanted):
            for sub in table.LookupList.Lookup[index].SubTable:
                real = getattr(sub, "ExtSubTable", sub)
                if getattr(real, "LookupType", 2) == 2 and hasattr(real, "Coverage"):
                    found.append(real)
        return found

    def _kern(self, left: str, right: str) -> int:
        for sub in self._kerning:
            if left not in sub.Coverage.glyphs:
                continue
            if sub.Format == 1:
                pairs = sub.PairSet[sub.Coverage.glyphs.index(left)].PairValueRecord
                value = next((p.Value1 for p in pairs if p.SecondGlyph == right), None)
            else:
                first = sub.ClassDef1.classDefs.get(left, 0)
                second = sub.ClassDef2.classDefs.get(right, 0)
                value = sub.Class1Record[first].Class2Record[second].Value1
            if value is not None and getattr(value, "XAdvance", 0):
                return value.XAdvance
        return 0

    def _glyphs(self, weight: float, width: float):
        location = {"wght": weight}
        if "wdth" in self.axes:
            location["wdth"] = width
        return self.font.getGlyphSet(location=location)

    def draw(self, text, x, y, size, weight=400, width=100, anchor="start") -> tuple[str, float]:
        """Returns (path data in tenths of a pixel, advance in pixels) for `text` at baseline x, y."""
        glyphs = self._glyphs(weight, width)
        scale = size / self.upm
        names = [self.cmap.get(ord(ch), ".notdef") for ch in text]
        advances = [glyphs[n].width + (self._kern(n, names[i + 1]) if i + 1 < len(names) else 0) for i, n in enumerate(names)]
        total = sum(advances) * scale
        cursor = x - {"start": 0, "middle": total / 2, "end": total}[anchor]
        pen = _RelativePen(glyphs)
        for name, advance in zip(names, advances):
            pen.place = (cursor, y, scale)
            glyphs[name].draw(pen)
            cursor += advance * scale
        return "".join(pen.parts), total

    def path(self, text, x, y, size, fill, **style) -> str:
        """A ready <path> element for static text."""
        data, _ = self.draw(text, x, y, size, **style)
        return f'<path transform="scale(.1)" fill="{fill}" d="{data}"/>'
