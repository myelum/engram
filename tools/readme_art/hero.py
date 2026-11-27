"""The opening graphic: example memories cool over a looping stretch of days, their words thinning,
and stop flowing into what the next session reads. Heat is the real v1.0 rule at each keyframe."""

from theme import FLOOR, KINDS, animate, colour_of, frame, heat_of, type_of

WIDTH, HEIGHT = 1200, 700
SECONDS = 18
# (label in the card, kind, age in days on day 0, pinned, text)
MEMORIES = [
    ("Never return a stale range", "invariant", 40, True, "Never return a stale line range."),
    ("Two-writer test: no fixture", "blocker", 0, False, "The two-writer test has no fixture yet."),
    ("Hash even when stats match", "decision", 1, False, "Hash it, even if size and time match."),
    ("Edits can keep size and time", "finding", 4, False, "An edit can keep the same size and time."),
    ("blob.rs, fn verify_blob", "file", 0.5, False, "src/source/blob.rs, fn verify_blob"),
    ("One writer per database file", "invariant", 60, False, "One writer for each database file."),
]
# The loop: days shown at each keyframe, and where each keyframe sits.
DAYS = [0, 0, 12, 40, 80, 120, 120, 0]
TIMES = [0, 0.12, 0.27, 0.42, 0.57, 0.72, 0.88, 1]
# When the printed numbers change: halfway through each move.
STEPS = [(0, 0.0), (12, 0.195), (40, 0.345), (80, 0.495), (120, 0.645), (0, 0.94)]
STILL_DAY = 27

TEXT_X, ROW_Y, ROW_GAP = 132, 268, 64
CARD_X, CARD_W = 816, 336


def _heats(memory) -> list[int]:
    _, kind, age, pinned, _ = memory
    return [heat_of(kind, day + age, pinned) for day in DAYS]


def _stepped(pick, still: bool = False) -> str:
    """Content that changes with the day: one group per step, shown in turn."""
    if still:
        return pick(STILL_DAY)
    out = []
    for i, (day, at) in enumerate(STEPS):
        times = [0, *[t for _, t in STEPS[1:]]]
        shown = [1 if j == i else 0 for j in range(len(STEPS))]
        out.append(f'<g opacity="{1 if i == 0 else 0}">{animate("opacity", shown, times, SECONDS, True)}{pick(day)}</g>')
    return "".join(out)


def _knob_x(day: float) -> float:
    return 210 + 918 * (day / 120) ** (1 / 1.7)


def _timeline(face, theme, still: bool) -> str:
    def label(day):
        return face.path("Day", 48, 196, 30, theme["muted"], weight=420, width=80) + face.path(str(day), 102, 196, 30, theme["text"], weight=720, width=80)

    stops = "".join(f'<stop offset="{i / 5}" stop-color="{c}"/>' for i, c in enumerate(reversed(theme["heat"])))
    knob = f'<circle cy="186" r="10" fill="{theme["text"]}" stroke="{theme["bg"]}" stroke-width="3" cx="{_knob_x(STILL_DAY if still else 0)}">'
    knob += ("" if still else animate("cx", [f"{_knob_x(d):.0f}" for d in DAYS], TIMES, SECONDS)) + "</circle>"
    return (
        f'<defs><linearGradient id="ramp" gradientUnits="userSpaceOnUse" x1="210" x2="1128">{stops}</linearGradient></defs>'
        f'<rect x="210" y="183" width="942" height="6" rx="3" fill="url(#ramp)"/>{_stepped(label, still)}{knob}'
    )


def _line(face, theme, memory, y, still: bool) -> str:
    """One memory: its words (morphing), its heat figure and its kind."""
    _, kind, age, pinned, text = memory
    heats = [heat_of(kind, STILL_DAY + age, pinned)] if still else _heats(memory)
    frames = []
    for heat in heats:
        weight, width = type_of(heat)
        frames.append(face.draw(text, TEXT_X, y, 28, weight, width)[0])
    colours = [colour_of(theme, h) for h in heats]
    words = f'<path transform="scale(.1)" fill="{colours[0]}" d="{frames[0]}">'
    if not still:
        words += animate("d", frames, TIMES, SECONDS) + animate("fill", colours, TIMES, SECONDS)
    words += "</path>"

    def figure(day):
        heat = heat_of(kind, day + age, pinned)
        return face.path(str(heat), TEXT_X - 20, y, 22, colour_of(theme, heat), weight=type_of(heat)[0], width=90, anchor="end")

    name, half_life, _ = KINDS[kind]
    meta = f"{name}, pinned, never cools" if pinned else f"{name}, half as warm every {half_life} days"
    return words + _stepped(figure, still) + face.path(meta, TEXT_X, y + 25, 18, theme["muted"])


def _stream(face, theme, index, memory, y, still: bool) -> str:
    """Particles from the end of a memory's words into its row in the card."""
    heats = _heats(memory)
    starts = [TEXT_X + face.draw(memory[4], 0, 0, 28, *type_of(h))[1] + 16 for h in heats]
    start = max(starts)
    row = _row_y(index) - 5
    bend = (CARD_X - start) * 0.55
    route = f"M{start:.0f} {y - 9}C{start + bend:.0f} {y - 9} {CARD_X - bend:.0f} {row} {CARD_X - 4} {row}"
    colours = [colour_of(theme, h) for h in heats]
    strength = [0 if h < FLOOR else round(0.2 + 0.8 * h / 1000, 2) for h in heats]
    dots = []
    count = 16
    for k in range(count):
        dx, dy = ((k * 37) % 9) - 4, ((k * 53) % 13) - 6
        radius = 1.2 + ((k * 29) % 10) / 6
        move = f'<animateMotion dur="2.8s" begin="-{k * 2.8 / count:.2f}s" repeatCount="indefinite"><mpath href="#route{index}"/></animateMotion>'
        dots.append(f'<g transform="translate({dx} {dy})"><circle r="{radius:.1f}">{move}</circle></g>')
    # Scaling about the card edge keeps the far end still while the near end tracks the words.
    stretch = ";".join(f"{(CARD_X - s) / (CARD_X - start):.3f} 1" for s in starts)
    follow = f'<animateTransform attributeName="transform" type="scale" dur="{SECONDS}s" repeatCount="indefinite" values="{stretch}" keyTimes="{";".join(map(str, TIMES))}"/>'
    group = f'<path id="route{index}" d="{route}" fill="none"/><g class="move" fill="{colours[0]}" opacity="{strength[0]}">'
    group += animate("fill", colours, TIMES, SECONDS) + animate("opacity", strength, TIMES, SECONDS)
    return group + f'<g transform="translate({CARD_X} 0)"><g>{follow}<g transform="translate(-{CARD_X} 0)">{"".join(dots)}</g></g></g></g>'


def _row_y(index: int) -> int:
    return 346 + index * 41


def _card(face, mono, theme, still: bool) -> str:
    """What boot would send: rows dim once they cool below the floor."""
    out = [
        f'<rect x="{CARD_X}" y="236" width="{CARD_W}" height="406" rx="18" fill="{theme["surface"]}" stroke="{theme["rule"]}"/>',
        face.path("What the next session reads", CARD_X + 22, 274, 22, theme["text"], weight=720, width=90),
        mono.path("engram boot --story S42", CARD_X + 22, 305, 17, theme["accent"], weight=500),
    ]
    for index, memory in enumerate(MEMORIES):
        label, kind, age, pinned, _ = memory
        y = _row_y(index)
        heats = [heat_of(kind, STILL_DAY + age, pinned)] if still else _heats(memory)
        alpha = [1 if h >= FLOOR else 0.28 for h in heats]
        row = f'<g opacity="{alpha[0]}">' + ("" if still else animate("opacity", alpha, TIMES, SECONDS))
        dot = [colour_of(theme, h) for h in heats]
        row += f'<circle cx="{CARD_X + 26}" cy="{y - 6}" r="5.5" fill="{dot[0]}">' + ("" if still else animate("fill", dot, TIMES, SECONDS)) + "</circle>"
        out.append(row + face.path(label, CARD_X + 42, y, 18, theme["text"]) + "</g>")

    def count(day):
        sent = sum(1 for _, kind, age, pinned, _ in MEMORIES if heat_of(kind, day + age, pinned) >= FLOOR)
        said = "All 6 sent." if sent == 6 else f"{sent} of 6 sent. Search finds the rest."
        return face.path(said, CARD_X + 22, 620, 17, theme["muted"])

    return "".join(out) + _stepped(count, still)


def hero(face, mono, theme: dict) -> str:
    """The whole opening graphic for one theme."""
    head = face.path("Pick up where the last agent stopped.", 48, 92, 58, theme["text"], weight=760, width=80)
    lead = face.path("Local project memory for coding agents. Memories cool as days pass. Pinned ones never do.", 48, 136, 23, theme["muted"])
    note = face.path("Example memories. Heat follows the v1.0 rules; below 32 a memory is no longer sent, and nothing is erased.", 48, 676, 19, theme["muted"])
    moving = [_timeline(face, theme, False), _card(face, mono, theme, False)]
    stopped = [_timeline(face, theme, True).replace('id="ramp"', 'id="ramp2"').replace("url(#ramp)", "url(#ramp2)"), _card(face, mono, theme, True)]
    for index, memory in enumerate(MEMORIES):
        y = ROW_Y + index * ROW_GAP
        moving.append(_stream(face, theme, index, memory, y, False) + _line(face, theme, memory, y, False))
        stopped.append(_line(face, theme, memory, y, True))
    mark = face.path("engram", WIDTH - 48, 92, 46, theme["accent"], weight=820, width=112, anchor="end")
    body = head + mark + lead + note + f'<g class="move">{"".join(moving)}</g><g class="still">{"".join(stopped)}</g>'
    return frame(theme, WIDTH, HEIGHT, "engram: example memories cooling over 120 days and flowing into the next session", body)
