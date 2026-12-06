//! Pure deterministic Rust-aware line-budget calculator for D923 `engram impact --blast`.
//!
//! Zero SQL, filesystem, git subprocess, harness names, or system clock access.

use crate::contract::{ImpactLineBudget, LineBudgetStatus};

/// Soft product-line threshold (`AGENTS.md` size gate).
pub const SOFT_LINE_LIMIT: usize = 450;
/// Threshold at or above which a file is flagged `SPLIT_REQUIRED`.
pub const SPLIT_THRESHOLD: usize = 550;
/// Hard product-line cap (`AGENTS.md` size gate).
pub const HARD_LINE_LIMIT: usize = 600;

/// Computes `ImpactLineBudget` purely from file path and UTF-8 text.
///
/// For Rust (`.rs`) files, `product_lines` counts every line outside actual inline
/// `#[cfg(test)]` `mod ... { ... }` blocks (so standalone `#[cfg(test)]` items and product code
/// appearing after an inline test module are both counted, while inline test modules are excluded
/// per `AGENTS.md`). `status` is evaluated strictly on `product_lines`:
/// - `SPLIT_REQUIRED` when `product_lines >= 550`
/// - `WATCH` when `product_lines >= 450`
/// - `OK` otherwise.
#[must_use]
pub fn compute_line_budget(path: &str, text: &str) -> ImpactLineBudget {
    let lines: Vec<&str> = text.lines().collect();
    let total_lines = lines.len();
    let product_lines = if path.ends_with(".rs") {
        count_rust_product_lines(&lines)
    } else {
        total_lines
    };
    let hard_i64 = i64::try_from(HARD_LINE_LIMIT).unwrap_or(600);
    let prod_i64 = i64::try_from(product_lines).unwrap_or(i64::MAX);
    let headroom_to_hard = hard_i64.saturating_sub(prod_i64);
    let status = if product_lines >= SPLIT_THRESHOLD {
        LineBudgetStatus::SplitRequired
    } else if product_lines >= SOFT_LINE_LIMIT {
        LineBudgetStatus::Watch
    } else {
        LineBudgetStatus::Ok
    };
    ImpactLineBudget {
        total_lines,
        product_lines,
        soft_limit: SOFT_LINE_LIMIT,
        hard_limit: HARD_LINE_LIMIT,
        headroom_to_hard,
        status,
    }
}

/// Counts lines outside all inline Rust `#[cfg(test)] ... mod <name> { ... }` blocks.
fn count_rust_product_lines(lines: &[&str]) -> usize {
    let mut product = 0;
    let mut i = 0;
    while i < lines.len() {
        let trimmed = lines[i].trim_start();
        let is_cfg_test =
            trimmed.starts_with("#[cfg(test)]") || trimmed.starts_with("#[cfg(all(test,");
        if is_cfg_test && let Some(end_idx) = find_inline_test_mod_end(lines, i) {
            i = end_idx + 1;
            continue;
        }
        product += 1;
        i += 1;
    }
    product
}

/// If the `#[cfg(test)]` attribute at `start` attaches to an inline `mod <name> { ... }` block,
/// returns the inclusive closing line index of that block. Returns `None` for standalone items
/// (e.g. `thread_local!`) and external `mod tests;` declarations.
fn find_inline_test_mod_end(lines: &[&str], start: usize) -> Option<usize> {
    let mod_line = cfg_test_mod_decl_line(lines, start)?;
    let mut lex = RustLexState::default();
    let mut brace_depth: usize = 0;
    let mut saw_open = false;

    for (idx, line) in lines.iter().enumerate().skip(mod_line) {
        let outcome = lex.scan_line(line, &mut brace_depth, &mut saw_open);
        if outcome == ScanOutcome::ExternalMod {
            return None;
        }
        if saw_open && brace_depth == 0 {
            return Some(idx);
        }
    }
    saw_open.then_some(lines.len().saturating_sub(1))
}

fn cfg_test_mod_decl_line(lines: &[&str], start: usize) -> Option<usize> {
    let mut j = start + 1;
    let mut attr_depth = update_bracket_depth(0, lines[start].trim());
    while j < lines.len() {
        let trimmed = lines[j].trim();
        if attr_depth > 0 {
            attr_depth = update_bracket_depth(attr_depth, trimmed);
            j += 1;
            continue;
        }
        if trimmed.is_empty() || trimmed.starts_with("//") {
            j += 1;
            continue;
        }
        if trimmed.starts_with("#[") {
            attr_depth = update_bracket_depth(0, trimmed);
            j += 1;
            continue;
        }
        let is_mod = trimmed.starts_with("mod ")
            || trimmed.starts_with("pub mod ")
            || trimmed.starts_with("pub(crate) mod ")
            || trimmed.starts_with("pub(super) mod ")
            || (trimmed.starts_with("pub(in ") && trimmed.contains(") mod "));
        return is_mod.then_some(j);
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScanOutcome {
    Continue,
    ExternalMod,
}

#[derive(Debug, Default)]
struct RustLexState {
    block_comment_depth: usize,
    in_string: bool,
    raw_string_hashes: Option<usize>,
}

impl RustLexState {
    fn step_active_mode(&mut self, b: &[u8], i: usize) -> Option<usize> {
        if self.block_comment_depth > 0 {
            return Some(self.step_block_comment(b, i));
        }
        if let Some(hashes) = self.raw_string_hashes {
            return Some(self.step_raw_string(b, i, hashes));
        }
        if self.in_string {
            return Some(self.step_string(b, i));
        }
        None
    }

    fn step_block_comment(&mut self, b: &[u8], i: usize) -> usize {
        if b.get(i..i + 2) == Some(b"/*") {
            self.block_comment_depth += 1;
            return i + 2;
        }
        if b.get(i..i + 2) == Some(b"*/") {
            self.block_comment_depth -= 1;
            return i + 2;
        }
        i + 1
    }

    fn step_raw_string(&mut self, b: &[u8], i: usize, hashes: usize) -> usize {
        let closes = b[i] == b'"'
            && b.get(i + 1..i + 1 + hashes)
                .is_some_and(|s| s.iter().all(|&c| c == b'#'));
        if closes {
            self.raw_string_hashes = None;
            return i + 1 + hashes;
        }
        i + 1
    }

    fn step_string(&mut self, b: &[u8], i: usize) -> usize {
        if b[i] == b'\\' {
            return i + 2;
        }
        self.in_string = b[i] != b'"';
        i + 1
    }

    fn scan_line(
        &mut self,
        line: &str,
        brace_depth: &mut usize,
        saw_open: &mut bool,
    ) -> ScanOutcome {
        let b = line.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if let Some(next_i) = self.step_active_mode(b, i) {
                i = next_i;
                continue;
            }
            if b.get(i..i + 2) == Some(b"//") {
                break;
            }
            if b.get(i..i + 2) == Some(b"/*") {
                self.block_comment_depth = 1;
                i += 2;
                continue;
            }
            if let Some((hashes, next_i)) = try_raw_string_start(b, i) {
                self.raw_string_hashes = Some(hashes);
                i = next_i;
                continue;
            }
            if b[i] == b'"' {
                self.in_string = true;
                i += 1;
                continue;
            }
            if b[i] == b'\''
                && let Some(next_i) = try_skip_char_literal(b, i)
            {
                i = next_i;
                continue;
            }
            match step_brace_byte(b[i], brace_depth, saw_open) {
                BraceStep::ExternalMod => return ScanOutcome::ExternalMod,
                BraceStep::Closed => return ScanOutcome::Continue,
                BraceStep::Next => i += 1,
            }
        }
        ScanOutcome::Continue
    }
}

enum BraceStep {
    Next,
    Closed,
    ExternalMod,
}

fn step_brace_byte(byte: u8, brace_depth: &mut usize, saw_open: &mut bool) -> BraceStep {
    match byte {
        b';' if !*saw_open => BraceStep::ExternalMod,
        b'{' => {
            *saw_open = true;
            *brace_depth = brace_depth.saturating_add(1);
            BraceStep::Next
        }
        b'}' if *saw_open => {
            *brace_depth = brace_depth.saturating_sub(1);
            if *brace_depth == 0 {
                BraceStep::Closed
            } else {
                BraceStep::Next
            }
        }
        _ => BraceStep::Next,
    }
}

fn try_raw_string_start(b: &[u8], i: usize) -> Option<(usize, usize)> {
    let start = if b[i] == b'r' {
        i + 1
    } else if b[i] == b'b' && b.get(i + 1) == Some(&b'r') {
        i + 2
    } else {
        return None;
    };
    if i > 0 && (b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_') {
        return None;
    }
    let mut j = start;
    while j < b.len() && b[j] == b'#' {
        j += 1;
    }
    (b.get(j) == Some(&b'"')).then_some((j - start, j + 1))
}

fn try_skip_char_literal(b: &[u8], i: usize) -> Option<usize> {
    if i + 2 >= b.len() {
        return None;
    }
    if b[i + 1] == b'\\' {
        let mut j = i + 2;
        while j < b.len() && j <= i + 10 {
            if b[j] == b'\'' {
                return Some(j + 1);
            }
            j += 1;
        }
        return None;
    }
    let rest = std::str::from_utf8(&b[i + 1..]).ok()?;
    let ch = rest.chars().next()?;
    let close_idx = i + 1 + ch.len_utf8();
    (b.get(close_idx) == Some(&b'\'')).then_some(close_idx + 1)
}

fn update_bracket_depth(mut depth: usize, line: &str) -> usize {
    for ch in line.chars() {
        match ch {
            '[' => depth = depth.saturating_add(1),
            ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    depth
}
