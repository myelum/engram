# Renders one `engram match` envelope for `engram-match.sh`, one prefixed line per output line:
# `T <text>` is a line of the block, `S <id> <rev>` a row it shows, `C` marks rows cut by the cap.
# Stored text is data: every row is one indented line under the header.
# Inputs: $path (matched file), $seen (`id rev` lines), $max_items, $max_bytes.

# Harness control-tag names; a `<` or `</` before one of them becomes U+2039.
def control_tag_re:
  "<(?<slash>/?)(?=(system-reminder|system|assistant|user|human|task-notification|agent-message"
  + "|antml|function_calls|invoke|parameter|tool_use|command-name|pasted_content)(?![A-Za-z0-9_-]))";

# Replaces control characters (C0 except LF, DEL, C1) and the U+2028/U+2029 line separators with a
# space, so LF stays the only line break; defuses control-like tags; ordinary `<T>` stays.
def clean:
  tostring | gsub("\r\n?"; "\n") | gsub("[\\x00-\\x09\\x0b-\\x1f\u007f-\u009f  ]"; " ")
  | gsub(control_tag_re; "‹\(.slash)"; "i");

# Trims a string to at most `n` UTF-8 bytes on a codepoint boundary.
def cap_bytes(n):
  if n <= 0 then ""
  elif utf8bytelength <= n then .
  else .[0:((length * n / utf8bytelength) | floor)] | cap_bytes(n) end;

# The first non-blank line of a stored value, or "".
def first_line: clean | split("\n") | map(select(test("\\S"))) | .[0] // "";

# A row is usable only when its id and revision can be written to the seen file and matched later.
def usable:
  (.id | type == "string" and test("\\A[A-Za-z0-9._:-]{1,128}\\z"))
  and (.rev | type == "string" and test("\\A[0-9a-f]{64}\\z"));

def row:
  ((.title // "" | first_line) as $title
    | if $title != "" then $title else (.text // "" | first_line) end) as $label
  | "  [\(.reason | tostring | first_line)] \(.id): \($label)";

($seen | split("\n") | map(select(. != "") | {key: (split(" ")[1]), value: true}) | from_entries) as $old
| [.data.items // [] | .[] | select(usable) | select($old[.rev] | not)][:$max_items] as $rows
| "engram memories for \($path | clean | gsub("\n"; " ") | cap_bytes(512)):" as $header
# Rows stay in rank order: the first row over the byte cap ends the block.
| (reduce $rows[] as $item ({shown: [], bytes: ($header | utf8bytelength), cut: false};
    if .cut then .
    else
      ($item | row) as $line
      | (.bytes + 1 + ($line | utf8bytelength)) as $next
      | if $next > $max_bytes then .cut = true
        else .shown += [{id: $item.id, rev: $item.rev, line: $line}] | .bytes = $next end
    end)) as $fit
| if ($fit.shown | length) == 0 then empty
  else
    "T \($header)",
    ($fit.shown[] | "T \(.line)", "S \(.id) \(.rev)"),
    (if $fit.cut then "C" else empty end)
  end
