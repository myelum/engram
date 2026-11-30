# Maps a handoff markdown file (read with `jq -Rs`) to `engram handoff-save` content fields.
# The file is data only. Counts and lengths are capped so the injected boot hint stays small and
# the stored checkpoint fits one default `engram handoff` read. Inputs: $marker (first notes line)
# and $path (the handoff file).

# CR becomes LF; other control characters (the ledger rejects them) become spaces.
def clean: gsub("\r\n?"; "\n") | gsub("[\\x00-\\x09\\x0b-\\x1f\u007f-\u009f]"; " ");

def strip: sub("^\\s+"; "") | sub("\\s+$"; "");

# Trims to at most `n` UTF-8 bytes on a codepoint boundary.
def cap_bytes(n):
  if utf8bytelength <= n then .
  else .[0:((length * n / utf8bytelength) | floor)] | cap_bytes(n) end;

# Cuts at a word boundary and marks the cut. Never leaves half a word, because a cut secret
# could be too short for engram's screening to recognise.
def clip(n):
  if utf8bytelength <= n then .
  else (cap_bytes(n - 6) | sub("\\s+\\S*$"; "")) + " [...]" end;

# Like clip, but a cut item still ends with its verdict; any [owner] wins over [safe].
# The context renderer cuts at 400 bytes after growing a defused `<` by 2 bytes.
def clip_step:
  ([390 - 2 * ([scan("<")] | length), 80] | max) as $n
  | if utf8bytelength <= $n then .
    else (if test("\\[owner\\b"; "i") then " [owner]"
          elif test("\\[safe\\b"; "i") then " [safe]" else "" end) as $tag
      | (gsub("`?\\[(safe|owner)\\b[^\\]]*\\]`?"; ""; "i") | strip | clip($n - ($tag | length)))
        + $tag
    end;

# Ends the summary with the handoff file path, both within the 1200-byte cap. The context renderer
# cuts at 1500 bytes after growing a defused `<` by 2 bytes, so many `<` lower the cap further.
# A very long path is left to the notes marker line.
def with_path($file):
  ("\n\nFull handoff: " + ($file | clean | gsub("\n"; " "))) as $tail
  | ($tail | utf8bytelength) as $size
  | if . == "" or $size > 600 then clip(1200)
    else ([(. + $tail) | scan("<")] | length) as $angles
      | clip(([[1200, 1490 - 2 * $angles] | min, 700] | max) - $size) + $tail
    end;

# {lowercased level-2 heading: [body lines]}; text before the first heading is dropped.
def sections:
  reduce split("\n")[] as $line ({key: null, out: {}};
    if $line | test("^##\\s") then .key = ($line[2:] | strip | ascii_downcase)
    elif .key then .out[.key] += [$line]
    else . end)
  | .out;

# Body lines of every heading that starts with `$name`.
def section($name): [to_entries[] | select(.key | startswith($name)) | .value[]];

# List items of a section: bullets and numbers at the shallowest indent, with their deeper and
# continuation lines. A section without list markers yields its paragraphs. "none" is dropped.
def items:
  "^(?<indent> *)([-*+]|[0-9]{1,3}[.)]) +(?<text>.*)$" as $re
  | ([.[] | capture($re) | .indent | length] | min) as $base
  | reduce .[] as $line ({items: [], open: false, gap: false};
      ([$line | capture($re)][0]) as $m
      | if $line | test("^\\s*$") then .gap = true
        elif $m != null and ($m.indent | length) == $base then
          .items += [$m.text] | .open = true | .gap = false
        elif .open and ((.gap | not) or ($base != null and ($line | startswith(" ")))) then
          .items[-1] += " " + $line | .gap = false
        elif $base == null then .items += [$line] | .open = true | .gap = false
        else .open = false end)
  | .items
  | map(gsub("\\s+"; " ") | strip
      | select(. != "" and (test("^\\(?none\\)?[.!]?$"; "i") | not)));

# One notes block, or nothing when the section is empty or "none".
def note($title):
  join("\n") | gsub("\n{3,}"; "\n\n") | strip
  | select(. != "" and (test("^[-*]? *\\(?none\\)?[.!]?$"; "i") | not))
  | "## \($title)\n" + clip(1200);

(clean | sections) as $s
| {
    summary: ($s | section("goal and current state") | join("\n")
      | gsub("\n{3,}"; "\n\n") | strip | with_path($path)),
    completed: ($s | section("done this session") | items | .[:8] | map(clip(240))),
    nextSteps: ($s | section("next steps") | items | .[:10] | map(clip_step)),
    openQuestions: ($s | section("open questions") | items | .[:6] | map(clip(240))),
    notes: ([
      ($marker | clean | gsub("\n"; " ")),
      ($s | section("in progress") | note("In progress")),
      ($s | section("decisions and standing") | note("Decisions and standing user preferences")),
      ($s | section("gotchas and traps") | note("Gotchas and traps found"))
    ] | join("\n\n"))
  }
