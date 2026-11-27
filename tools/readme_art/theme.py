"""Colours, the v1.0 heat rule and the SVG frame every graphic shares.

Colour means heat, from white-hot through ember and rose to a cold slate. The same palette and rule
drive the Engram page of the suite roadmap.
"""

import math


def _hex(lightness: float, chroma: float, hue: float) -> str:
    """An OKLCH colour as sRGB hex."""
    a = chroma * math.cos(math.radians(hue))
    b = chroma * math.sin(math.radians(hue))
    l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (lightness - 0.0894841775 * a - 1.2914855480 * b) ** 3
    linear = (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186168 * m + 1.7076147010 * s,
    )
    out = []
    for value in linear:
        value = min(1.0, max(0.0, value))
        gamma = 12.92 * value if value <= 0.0031308 else 1.055 * value ** (1 / 2.4) - 0.055
        out.append(round(gamma * 255))
    return "#" + "".join(f"{v:02x}" for v in out)


def _theme(bg, surface, rule, text, muted, accent, ramp) -> dict:
    keys = ("bg", "surface", "rule", "text", "muted", "accent")
    colours = {key: _hex(*value) for key, value in zip(keys, (bg, surface, rule, text, muted, accent))}
    colours["heat"] = [_hex(*value) for value in ramp]
    return colours


THEMES = {
    "dark": _theme(
        (0.125, 0.018, 290), (0.165, 0.024, 290), (0.29, 0.03, 290), (0.95, 0.008, 300), (0.73, 0.028, 295), (0.75, 0.15, 350),
        [(0.63, 0.055, 280), (0.67, 0.13, 312), (0.70, 0.19, 358), (0.75, 0.175, 42), (0.86, 0.15, 78), (0.96, 0.06, 95)],
    ),
    "light": _theme(
        (0.972, 0.005, 300), (0.994, 0.002, 300), (0.87, 0.014, 300), (0.21, 0.035, 295), (0.45, 0.03, 295), (0.47, 0.18, 350),
        [(0.55, 0.035, 285), (0.46, 0.12, 305), (0.47, 0.17, 340), (0.50, 0.19, 2), (0.52, 0.20, 20), (0.54, 0.20, 36)],
    ),
}

# Half-life in days and starting heat, from docs/ARCHITECTURE.md.
KINDS = {
    "invariant": ("Invariant", 90, 1000),
    "decision": ("Decision", 30, 950),
    "blocker": ("Open blocker", 7, 1000),
    "finding": ("Finding", 14, 800),
    "file": ("File pointer", 2, 750),
}
FLOOR = 32
RAMP_AT = (32, 150, 350, 550, 750, 1000)


def heat_of(kind: str, days: float, pinned: bool = False) -> int:
    """Heat of an entry `days` old: 1/256 half-life steps, zero after 16 half-lives."""
    if pinned:
        return 1000
    _, half_life, start = KINDS[kind]
    minutes = max(0, math.floor(days * 1440))
    steps = (256 * minutes) // (half_life * 1440)
    if steps > 16 * 256:
        return 0
    fraction = round(1e6 * 2 ** (-(steps % 256) / 256))
    return math.floor(start * fraction / (1e6 * 2 ** (steps // 256)))


def colour_of(theme: dict, heat: float) -> str:
    """The ramp colour for a heat, mixed between its two neighbouring steps."""
    ramp = theme["heat"]
    if heat <= RAMP_AT[0]:
        return ramp[0]
    upper = next(i for i, at in enumerate(RAMP_AT) if heat <= at)
    share = (heat - RAMP_AT[upper - 1]) / (RAMP_AT[upper] - RAMP_AT[upper - 1])
    low, high = (tuple(int(ramp[i][j : j + 2], 16) for j in (1, 3, 5)) for i in (upper - 1, upper))
    return "#" + "".join(f"{round(a + (b - a) * share):02x}" for a, b in zip(low, high))


def type_of(heat: float) -> tuple[float, float]:
    """(weight, width): heavy and wide when hot, light and narrow when cold."""
    warmth = 0.0 if heat < FLOOR else (heat / 1000) ** 0.85
    return 240 + warmth * 600, 76 + warmth * 46


def frame(theme: dict, width: int, height: int, title: str, body: str, style: str = "") -> str:
    """A complete SVG: titled, with a rounded ground, and a still layer for reduced motion."""
    css = ".still{display:none}@media (prefers-reduced-motion:reduce){.move{display:none}.still{display:inline}}" + style
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{title}">'
        f"<title>{title}</title><style>{css}</style>"
        f'<rect width="{width}" height="{height}" rx="20" fill="{theme["bg"]}" stroke="{theme["rule"]}"/>{body}</svg>\n'
    )


def animate(attribute: str, values, times, seconds: float, discrete: bool = False) -> str:
    """A looping SMIL animation over `values` at fractions `times` of the loop."""
    mode = ' calcMode="discrete"' if discrete else ""
    return (
        f'<animate attributeName="{attribute}" dur="{seconds}s" repeatCount="indefinite"{mode} '
        f'values="{";".join(str(v) for v in values)}" keyTimes="{";".join(f"{t:g}" for t in times)}"/>'
    )
