"""The quieter graphics: cooling curves, history and rollback, claims, the resume target and the road.
Every moving graphic also carries a still copy, shown when the reader asks for reduced motion."""

from theme import FLOOR, KINDS, RAMP_AT, animate, colour_of, frame, heat_of


def _both(draw) -> str:
    """A moving layer and its still twin; `draw(moving)` returns the markup for one of them."""
    return f'<g class="move">{draw(True)}</g><g class="still">{draw(False)}</g>'


def _started(markup: str, seconds: float) -> str:
    """Starts every loop `seconds` in, so the first frame is the finished picture."""
    return markup.replace('repeatCount="indefinite"', f'begin="-{seconds}s" repeatCount="indefinite"')


# Cooling: one small panel for each kind, all on the same scales.
PANEL_W, PANEL_GAP, ROW_H, TOP, BASE, COOL_SECONDS = 336, 48, 248, 90, 220, 12
DAY_STOPS = [*range(0, 20), *range(20, 121, 5)]


def _heat_y(heat: float) -> float:
    return BASE - (BASE - TOP) * heat / 1000


def _panel(face, theme, index: int, kind: str | None) -> str:
    """The name, curve and travelling dot of one kind; `None` is a pinned memory."""
    x0 = 48 + index % 3 * (PANEL_W + PANEL_GAP)
    name, half_life, start = KINDS[kind] if kind else ("Pinned", 0, 1000)
    heat = (lambda day: heat_of(kind, day)) if kind else (lambda day: 1000)
    xs = lambda day: x0 + PANEL_W * day / 120
    line = " L".join(f"{xs(d / 2):.1f} {_heat_y(heat(d / 2)):.1f}" for d in range(0, 241))
    out = [
        face.path(name, x0, 50, 25, theme["text"], weight=740, width=88),
        face.path(f"halves every {half_life} days" if kind else "never cools", x0 + PANEL_W, 50, 19, theme["muted"], anchor="end"),
        face.path(str(start), x0, _heat_y(start) - 9, 17, theme["muted"]),
        f'<path d="M{x0} {BASE}H{x0 + PANEL_W}" stroke="{theme["rule"]}"/>',
        f'<path d="M{x0} {_heat_y(FLOOR):.1f}H{x0 + PANEL_W}" stroke="{theme["muted"]}" stroke-dasharray="4 4"/>',
        f'<path d="M{line} L{x0 + PANEL_W} {BASE} L{x0} {BASE}Z" fill="url(#heat)" opacity=".16"/>',
        f'<path d="M{line}" fill="none" stroke="url(#heat)" stroke-width="3.5" stroke-linejoin="round"/>',
        face.path("0", x0, BASE + 24, 17, theme["muted"]),
        face.path("120 days", x0 + PANEL_W, BASE + 24, 17, theme["muted"], anchor="end"),
    ]
    times = [round(d / 120 * 0.9, 4) for d in DAY_STOPS] + [1]
    days = [*DAY_STOPS, 120]
    dot = f'<circle class="move" r="5.5" stroke="{theme["bg"]}" stroke-width="2" cx="{x0}" cy="{_heat_y(start):.1f}" fill="{colour_of(theme, start)}">'
    dot += animate("cx", [f"{xs(d):.1f}" for d in days], times, COOL_SECONDS)
    dot += animate("cy", [f"{_heat_y(heat(d)):.1f}" for d in days], times, COOL_SECONDS)
    dot += animate("fill", [colour_of(theme, heat(d)) for d in days], times, COOL_SECONDS)
    return f'<g transform="translate(0 {index // 3 * ROW_H})">{"".join(out)}{dot}</circle></g>'


def curves(face, theme: dict) -> str:
    """Heat against days for each kind; colour is the heat itself, top to bottom."""
    stops = "".join(f'<stop offset="{at / 1000}" stop-color="{c}"/>' for at, c in zip(RAMP_AT, theme["heat"]))
    out = [f'<defs><linearGradient id="heat" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="{BASE}" y2="{TOP}">{stops}</linearGradient></defs>']
    out += [_panel(face, theme, i, kind) for i, kind in enumerate(("file", "blocker", "finding", "decision", "invariant", None))]
    out.append(face.path("Heat since a memory was last touched. Below the dashed line, at 32, it is no longer sent. Nothing is erased.", 48, 536, 19, theme["muted"]))
    return frame(theme, 1200, 564, "Cooling: a file pointer halves every 2 days, a blocker every 7, a finding every 14, a decision every 30, an invariant every 90; pinned never cools", "".join(out))


def history(face, mono, theme: dict) -> str:
    """Three commits, then a rollback that appends R and leaves the files alone."""
    columns = [180, 460, 740, 1020]
    knew = ["Hash the file on every hit.", "Trust size and time.", "Skip the hash check.", "Hash the file on every hit."]
    files = ["files v1", "files v2", "files v3", "files still v3"]
    loop = 10

    def column(i: int) -> str:
        cx, name = columns[i], "ABCR"[i]
        fill, edge = (theme["accent"], theme["accent"]) if name == "R" else (theme["bg"], theme["text"])
        link = f'<path d="M{columns[i - 1] + 16} 182H{cx - 16}" stroke="{theme["muted"]}" stroke-width="2"/>' if i else ""
        return (
            link + face.path(name, cx, 150, 44, theme["text"], weight=760, width=80, anchor="middle")
            + f'<circle cx="{cx}" cy="182" r="10" fill="{fill}" stroke="{edge}" stroke-width="3"/>'
            + face.path(knew[i], cx, 232, 21, theme["text"], anchor="middle")
            + f'<path d="M{cx - 120} 256H{cx + 120}" stroke="{theme["rule"]}"/>'
            + mono.path(files[i], cx, 286, 17, theme["muted"], anchor="middle")
        )

    def rollback(moving: bool) -> str:
        arc = f'<path d="M1020 108C940 22 260 22 186 101" fill="none" stroke="{theme["accent"]}" stroke-width="3" pathLength="1" stroke-dasharray="1">'
        head = f'<path d="M178 110L194 102L185 93Z" fill="{theme["accent"]}">'
        if not moving:
            return column(1) + column(2) + arc + "</path>" + head + "</path>" + column(3)
        arc += animate("stroke-dashoffset", [1, 1, 0, 0, 1], [0, 0.3, 0.5, 0.94, 1], loop) + "</path>"
        head += animate("opacity", [0, 0, 1, 1, 0], [0, 0.48, 0.52, 0.94, 1], loop) + "</path>"
        # B and C step back once R restores A, but stay on the page.
        passed = f"<g>{animate('opacity', [1, 1, 0.45, 0.45, 1], [0, 0.5, 0.58, 0.94, 1], loop)}{column(1)}{column(2)}</g>"
        added = f"<g>{animate('opacity', [0, 0, 1, 1, 0], [0, 0.3, 0.5, 0.94, 1], loop)}{column(3)}</g>"
        return passed + arc + head + added

    note = face.path("Rolling back adds R, which restores what was known at A. Nothing is erased, and your files are not touched.", 600, 344, 20, theme["muted"], anchor="middle")
    return frame(theme, 1200, 380, "Rollback appends a new snapshot pointing back to A; the files stay at version 3", column(0) + _started(_both(rollback), 6) + note)


# Claims: two lanes on a 130 second clock, and the event log below.
LEFT, RIGHT, CLAIM_SECONDS = 220, 1140, 14
LOG = (
    (0, "12:00:00", "The first agent claims story S42 and gets fence 81."),
    (20, "12:00:20", "Its last heartbeat is accepted. Then the process dies."),
    (110, "12:01:50", "Ninety seconds later the claim reads as stale."),
    (111, "12:01:51", "A second agent claims S42: expired 81, then claimed 94."),
    (124, "12:02:04", "The first agent's release arrives late: lease_lost. Fence 94 stays."),
)


def _clock_x(second: float) -> float:
    return LEFT + (RIGHT - LEFT) * second / 130


def _clock_at(second: float) -> float:
    return round(0.04 + 0.66 * second / 130, 4)


def _claim_events(face, mono, theme, moving: bool) -> str:
    """Everything that appears as the clock passes it."""

    def shown(second, content):
        if not moving:
            return content
        return f"<g>{animate('opacity', [0, 1, 1], [0, _clock_at(second), 1], CLAIM_SECONDS, True)}{content}</g>"

    grow = animate("width", [0, 0, _clock_x(110) - LEFT, _clock_x(110) - LEFT], [0, _clock_at(0), _clock_at(110), 1], CLAIM_SECONDS)
    clip = f'<clipPath id="first"><rect x="{LEFT}" y="40" height="60" width="{_clock_x(110) - LEFT:.0f}">{grow}</rect></clipPath>' if moving else ""
    clipped = ' clip-path="url(#first)"' if moving else ""
    out = [clip, f'<rect x="{LEFT}" y="58" width="{_clock_x(110) - LEFT:.0f}" height="24" rx="12" fill="url(#lease)"{clipped}/>']
    out += [f'<path d="M{_clock_x(s):.0f} 52V88" stroke="{theme["text"]}" stroke-width="3"/>' for s in (0, 20)]
    out.append(shown(24, face.path("last heartbeat", _clock_x(20), 40, 18, theme["muted"], anchor="middle")))
    claim = f'<rect x="{_clock_x(111):.0f}" y="138" width="{RIGHT - _clock_x(111):.0f}" height="24" rx="12" fill="{theme["heat"][5]}" stroke="{theme["heat"][4]}"/>'
    out.append(shown(111, claim + face.path("fence 94", RIGHT - 8, 127, 18, theme["text"], anchor="end")))
    out.append(shown(124, face.path("late release, refused", RIGHT - 8, 40, 19, theme["accent"], weight=700, anchor="end")))
    for i, (second, clock, said) in enumerate(LOG):
        y = 232 + i * 39
        row = mono.path(clock, 48, y, 17, theme["muted"]) + face.path(said, LEFT, y, 20, theme["text"])
        lit = animate("opacity", [0.4, 1, 1], [0, _clock_at(second), 1], CLAIM_SECONDS, True) if moving else ""
        out.append(f"<g>{lit}{row}</g>")
    if moving:
        sweep = f'<path d="M0 46V184" stroke="{theme["text"]}" stroke-width="2" opacity=".6">'
        sweep += f'<animateTransform attributeName="transform" type="translate" dur="{CLAIM_SECONDS}s" repeatCount="indefinite" values="{LEFT} 0;{LEFT} 0;{RIGHT} 0;{RIGHT} 0" keyTimes="0;{_clock_at(0)};{_clock_at(130)};1"/>'
        out.append(sweep + animate("opacity", [0.6, 0, 0], [0, _clock_at(130), 1], CLAIM_SECONDS, True) + "</path>")
    return "".join(out)


def claims(face, mono, theme: dict) -> str:
    """A claim that lapses and passes on, with a late release that changes nothing."""
    heat = theme["heat"]
    stops = f'<stop offset="0" stop-color="{heat[4]}"/><stop offset=".3" stop-color="{heat[3]}"/><stop offset="1" stop-color="{heat[0]}"/>'
    out = [f'<defs><linearGradient id="lease" gradientUnits="userSpaceOnUse" x1="{LEFT}" x2="{_clock_x(110)}">{stops}</linearGradient></defs>']
    for label, y in (("First agent", 70), ("Second agent", 150)):
        out.append(face.path(label, 48, y + 7, 21, theme["text"], weight=700, width=90))
        out.append(f'<path d="M{LEFT} {y + 34}H{RIGHT}" stroke="{theme["rule"]}"/>')
    out.append(_started(_both(lambda moving: _claim_events(face, mono, theme, moving)), 10.1))
    return frame(theme, 1200, 416, "A lapsed claim passes to a second agent; the first agent's late release is refused", "".join(out))


def target(face, theme: dict) -> str:
    """The resume hypothesis to scale, hatched because it is not measured."""
    out = [f'<defs><pattern id="hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V10" stroke="{theme["muted"]}" stroke-width="2"/></pattern></defs>']
    for name, tokens, share, y in (("A normal handoff", "about 14,000 tokens", 1.0, 52), ("With engram", "about 420 tokens", 0.03, 112)):
        out.append(face.path(name, 48, y + 24, 22, theme["text"], weight=700, width=90))
        out.append(f'<rect x="250" y="{y}" width="{670 * share:.0f}" height="32" rx="6" fill="url(#hatch)" stroke="{theme["muted"]}" stroke-dasharray="5 4"/>')
        out.append(face.path(tokens, 1152, y + 24, 22, theme["text"], anchor="end"))
    out.append(face.path("A design target, drawn to scale. Neither number has been measured.", 48, 190, 20, theme["muted"]))
    return frame(theme, 1200, 216, "Hypothesis, not measured: about 14,000 tokens for a normal handoff, about 420 with engram", "".join(out))


def road(face, theme: dict) -> str:
    """Four stops to v1.0, all set cold because none is built."""
    stops = (
        ("v0.1", "Remember", "Snapshots, rollback, decay"),
        ("v0.2", "Coordinate", "Stories, ready queue, claims"),
        ("v0.3", "Locate", "Verified code outlines"),
        ("v1.0", "Hand off", "JSON CLI and stdio MCP"),
    )
    cold = theme["heat"][0]
    out = [f'<path d="M48 128H1152" stroke="{theme["muted"]}" stroke-width="2" stroke-dasharray="3 9"/>']
    for i, (version, name, holds) in enumerate(stops):
        x = 48 + i * 282
        out.append(face.path(version, x, 98, 80, cold, weight=270, width=80))
        out.append(f'<circle cx="{x + 8}" cy="128" r="8" fill="{theme["bg"]}" stroke="{cold}" stroke-width="3"/>')
        out.append(face.path(name, x, 176, 27, theme["text"], weight=740, width=84))
        out.append(face.path(holds, x, 206, 18, theme["muted"]))
    out.append(face.path("Cold means not built. A stop warms up as it ships.", 48, 252, 19, theme["muted"]))
    return frame(theme, 1200, 276, "The road: v0.1 Remember, v0.2 Coordinate, v0.3 Locate, v1.0 Hand off; none built yet", "".join(out))
