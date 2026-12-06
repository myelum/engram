//! Pure D923 blast-radius & pre-flight gate domain logic (`engram impact --blast`).
//!
//! Zero SQL, filesystem, git subprocess, harness names, or system clock access.

use std::collections::{BTreeMap, BTreeSet};

use crate::contract::{
    DomainError, EffectiveBudget, EnvelopeOk, ErrorCode, ErrorDetails, ImpactCaller,
    ImpactCoChange, ImpactData, ImpactSymbol, MatchItem, MatchReason, MemoryKind, PredicateStatus,
    WIRE_VERSION, detect_secret, encode_envelope_if_fits, encode_envelope_with_lf, retry_hint,
    validate_relative_path,
};
use crate::core::boot::truncate_utf8_bytes;
pub use crate::core::impact_gates::{
    GateContext, HARD_LINE_LIMIT, SOFT_LINE_LIMIT, SPLIT_THRESHOLD, compute_gates,
    compute_line_budget,
};
use crate::core::matching::MatchCandidate;

/// Per-file caps for bounded `--blast` envelopes.
pub const MAX_BLAST_SYMBOLS: usize = 20;
pub const MAX_BLAST_CALLERS: usize = 12;
pub const MAX_BLAST_COCHANGED: usize = 5;
pub const MAX_BLAST_MEMORIES: usize = 8;
/// Commits touching more than this many files are treated as bulk sweeps and ignored for coupling.
pub const MAX_COCHANGE_COMMIT_FILES: usize = 200;

const MAX_CALLERS_PER_FILE_PASS: usize = 3;
const MAX_MEMORY_TEXT_BYTES: usize = 400;

/// Ultra-generic lifecycle/trait method names skipped when querying cross-file callers
/// unless no domain-specific symbols exist in the file.
const GENERIC_CALLER_NAMES: &[&str] = &[
    "new",
    "default",
    "fmt",
    "from",
    "into",
    "clone",
    "drop",
    "eq",
    "ne",
    "cmp",
    "partial_cmp",
    "hash",
    "as_ref",
    "as_mut",
    "deref",
    "deref_mut",
    "index",
    "next",
    "main",
    "test",
];

/// Pure input representation of one declared symbol from L2 `cache.db`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawSymbol {
    pub name: String,
    pub kind: String,
    pub signature: String,
    pub first_line: u32,
    pub enclosing_symbol: Option<String>,
}

/// Pure input representation of one syntactic call site from L2 `cache.db`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawCaller {
    pub path: String,
    pub symbol: String,
    pub enclosing_symbol: Option<String>,
    pub line: u32,
}

/// Selects public and top-level symbols in source order, deduplicated and capped.
#[must_use]
pub fn select_blast_symbols(raw: &[RawSymbol]) -> Vec<ImpactSymbol> {
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    for sym in raw {
        let is_top_level = sym.enclosing_symbol.is_none();
        let sig = sym.signature.trim_start();
        let is_public =
            sig.starts_with("pub ") || sig.starts_with("pub(") || sig.starts_with("export ");
        if !is_top_level && !is_public {
            continue;
        }
        if seen.insert((sym.name.clone(), sym.kind.clone(), sym.first_line)) {
            out.push(ImpactSymbol {
                name: sym.name.clone(),
                kind: sym.kind.clone(),
                line: sym.first_line,
                enclosing_symbol: sym.enclosing_symbol.clone(),
            });
            if out.len() >= MAX_BLAST_SYMBOLS {
                break;
            }
        }
    }
    out
}

/// Picks distinct symbol names to query for cross-file callers, skipping generic trait/lifecycle
/// names unless the file declares only generic names.
#[must_use]
pub fn caller_query_names(symbols: &[ImpactSymbol], cap: usize) -> Vec<String> {
    let mut specific = Vec::new();
    let mut generic = Vec::new();
    let mut seen = BTreeSet::new();
    for sym in symbols {
        if !seen.insert(sym.name.as_str()) {
            continue;
        }
        if GENERIC_CALLER_NAMES.contains(&sym.name.as_str()) {
            generic.push(sym.name.clone());
        } else {
            specific.push(sym.name.clone());
        }
    }
    let chosen = if specific.is_empty() {
        generic
    } else {
        specific
    };
    chosen.into_iter().take(cap).collect()
}

/// Deduplicates, excludes self-calls, classifies test callers, and ranks cross-file call sites.
#[must_use]
pub fn rank_blast_callers(target_path: &str, raw: Vec<RawCaller>) -> Vec<ImpactCaller> {
    let mut deduped = Vec::new();
    let mut seen = BTreeSet::new();
    for c in raw {
        if c.path == target_path {
            continue;
        }
        if seen.insert((c.path.clone(), c.symbol.clone(), c.line)) {
            let is_test = is_test_path(&c.path);
            deduped.push(ImpactCaller {
                path: c.path,
                symbol: c.symbol,
                enclosing_symbol: c.enclosing_symbol,
                line: c.line,
                is_test,
            });
        }
    }
    deduped.sort_by(|a, b| {
        b.is_test
            .cmp(&a.is_test)
            .then_with(|| a.path.cmp(&b.path))
            .then_with(|| a.line.cmp(&b.line))
            .then_with(|| a.symbol.cmp(&b.symbol))
    });
    // First pass: at most MAX_CALLERS_PER_FILE_PASS per caller file so distinct files surface.
    let mut per_file: BTreeMap<String, usize> = BTreeMap::new();
    let mut primary = Vec::new();
    let mut overflow = Vec::new();
    for caller in deduped {
        let count = per_file.entry(caller.path.clone()).or_insert(0);
        if *count < MAX_CALLERS_PER_FILE_PASS {
            *count += 1;
            primary.push(caller);
        } else {
            overflow.push(caller);
        }
    }
    primary.extend(overflow);
    primary.truncate(MAX_BLAST_CALLERS);
    primary
}

/// Parses `\x1e`-delimited `git log --format=%x1e --name-only` stdout into top-5 historically
/// coupled files per target path, ignoring bulk mega-commits (`> 200` files).
#[must_use]
pub fn parse_co_changed(
    git_log_stdout: &str,
    target_paths: &[String],
) -> BTreeMap<String, Vec<ImpactCoChange>> {
    let target_set: BTreeSet<&str> = target_paths.iter().map(String::as_str).collect();
    let mut counts: BTreeMap<&str, BTreeMap<String, u32>> = BTreeMap::new();

    for block in git_log_stdout.split('\x1e') {
        let mut commit_files: BTreeSet<&str> = BTreeSet::new();
        for raw_line in block.lines() {
            let path = raw_line.trim();
            if path.is_empty() {
                continue;
            }
            if validate_relative_path(path, "coChanged").is_ok() && detect_secret(path).is_none() {
                commit_files.insert(path);
            }
        }
        if commit_files.len() < 2 || commit_files.len() > MAX_COCHANGE_COMMIT_FILES {
            continue;
        }
        for target in &target_set {
            if commit_files.contains(target) {
                record_commit_siblings(counts.entry(target).or_default(), target, &commit_files);
            }
        }
    }

    let mut out = BTreeMap::new();
    for target in target_paths {
        let target_parent = parent_dir(target);
        let mut items: Vec<ImpactCoChange> = counts
            .remove(target.as_str())
            .unwrap_or_default()
            .into_iter()
            .map(|(path, commits)| ImpactCoChange {
                is_test: is_test_path(&path),
                path,
                commits,
            })
            .collect();
        items.sort_by(|a, b| {
            b.commits
                .cmp(&a.commits)
                .then_with(|| b.is_test.cmp(&a.is_test))
                .then_with(|| {
                    (parent_dir(&b.path) == target_parent)
                        .cmp(&(parent_dir(&a.path) == target_parent))
                })
                .then_with(|| a.path.cmp(&b.path))
        });
        items.truncate(MAX_BLAST_COCHANGED);
        out.insert(target.clone(), items);
    }
    out
}

fn record_commit_siblings(
    entry: &mut BTreeMap<String, u32>,
    target: &str,
    commit_files: &BTreeSet<&str>,
) {
    for sibling in commit_files {
        if *sibling != target {
            let counter = entry.entry((*sibling).to_owned()).or_insert(0);
            *counter = counter.saturating_add(1);
        }
    }
}

/// Ranks matched ledger memories for `--blast`: violated invariants, dead ends, invariants,
/// decisions (`D*`), anchored rows, then scoped rows, breaking ties by heat DESC then id ASC.
#[must_use]
pub fn rank_blast_memories(mut candidates: Vec<MatchCandidate>) -> Vec<MatchItem> {
    candidates.sort_by(|a, b| {
        blast_memory_tier(&a.item)
            .cmp(&blast_memory_tier(&b.item))
            .then_with(|| b.heat.cmp(&a.heat))
            .then_with(|| a.item.id.cmp(&b.item.id))
    });
    let mut seen = BTreeSet::new();
    candidates.retain(|c| seen.insert(c.item.id.clone()));
    candidates
        .into_iter()
        .take(MAX_BLAST_MEMORIES)
        .map(|c| trim_memory_text(c.item))
        .collect()
}

fn blast_memory_tier(item: &MatchItem) -> u8 {
    match item.reason {
        MatchReason::Invariant if item.status == Some(PredicateStatus::Violated) => 0,
        MatchReason::DeadEnd => 1,
        MatchReason::Invariant => 2,
        _ if item.kind == MemoryKind::Invariant => 2,
        _ if item.kind == MemoryKind::Decision || item.id.starts_with('D') => 3,
        MatchReason::Anchor => 4,
        MatchReason::Scope => 5,
        MatchReason::Search => 6,
    }
}

fn trim_memory_text(mut item: MatchItem) -> MatchItem {
    let body = item
        .title
        .as_deref()
        .and_then(|title| item.text.strip_prefix(title)?.strip_prefix('\n'));
    item.text = truncate_utf8_bytes(body.unwrap_or(&item.text), MAX_MEMORY_TEXT_BYTES);
    item
}

/// Encodes `ImpactData` into a budget-fitting `EnvelopeOk`, trimming optional `--blast` lists
/// in priority order before failing with `BudgetTooSmall`.
///
/// Uses [`encode_envelope_if_fits`] on the fast path so ordinary payloads whose UTF-8 byte length
/// already fits both token and byte ceilings never pay `cl100k_base` BPE startup latency.
pub fn pack_impact_envelope(
    mut data: ImpactData,
    mut truncated: bool,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    loop {
        {
            let env = EnvelopeOk {
                v: WIRE_VERSION,
                ok: true,
                data: &data,
                truncated,
            };
            if let Some(encoded) = encode_envelope_if_fits(&env, budget)
                .map_err(|_| DomainError::new(ErrorCode::InternalError, "impact encode failed"))?
            {
                return Ok(encoded);
            }
        }
        if trim_one_blast_entry(&mut data) {
            truncated = true;
            continue;
        }
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data: &data,
            truncated,
        };
        let (_, meas) = encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "impact encode failed"))?;
        let needed = retry_hint(meas);
        return Err(
            DomainError::new(ErrorCode::BudgetTooSmall, "impact payload exceeds budget")
                .with_details(ErrorDetails {
                    needed_tokens: Some(needed.tokens),
                    needed_bytes: Some(needed.bytes),
                    ..ErrorDetails::default()
                }),
        );
    }
}

/// Drops one lowest-priority `--blast` entry across items, keeping `lineBudget`, `gates`, and `commands`.
fn trim_one_blast_entry(data: &mut ImpactData) -> bool {
    for item in data.items.iter_mut().rev() {
        if let Some(callers) = item.callers.as_mut()
            && callers.pop().is_some()
        {
            return true;
        }
    }
    for item in data.items.iter_mut().rev() {
        if let Some(symbols) = item.symbols.as_mut()
            && symbols.pop().is_some()
        {
            return true;
        }
    }
    for item in data.items.iter_mut().rev() {
        if let Some(co) = item.co_changed.as_mut()
            && co.pop().is_some()
        {
            return true;
        }
    }
    for item in data.items.iter_mut().rev() {
        if let Some(memories) = item.memories.as_mut()
            && memories.pop().is_some()
        {
            return true;
        }
    }
    false
}

/// Conventional test path classifier matching `source::graph::is_test_path`.
#[must_use]
pub fn is_test_path(path: &str) -> bool {
    let mut components = path.split('/');
    let file = components.next_back().unwrap_or("");
    components.any(|c| matches!(c, "tests" | "test" | "__tests__"))
        || file.contains("_test.")
        || file.contains(".test.")
        || file.contains(".spec.")
        || (file.starts_with("test_") && file.ends_with(".py"))
}

fn parent_dir(path: &str) -> &str {
    match path.rfind('/') {
        Some(idx) => &path[..idx],
        None => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{ImpactLineBudget, LineBudgetStatus};

    #[test]
    fn line_budget_thresholds_and_rust_inline_tests() {
        let ok_src = "pub fn a() {}\n".repeat(100);
        let b = compute_line_budget("src/ok.rs", &ok_src);
        assert_eq!(b.total_lines, 100);
        assert_eq!(b.product_lines, 100);
        assert_eq!(b.headroom_to_hard, 500);
        assert_eq!(b.status, LineBudgetStatus::Ok);

        let watch_src = "pub fn a() {}\n".repeat(450);
        assert_eq!(
            compute_line_budget("src/watch.rs", &watch_src).status,
            LineBudgetStatus::Watch
        );

        let split_src = "pub fn a() {}\n".repeat(550);
        assert_eq!(
            compute_line_budget("src/split.rs", &split_src).status,
            LineBudgetStatus::SplitRequired
        );

        // Standalone #[cfg(test)] item before product code must NOT cut product_lines early.
        let with_seam = format!(
            "#[cfg(test)]\nthread_local!(static X: u8 = const {{ 0 }});\n{}#[cfg(test)]\n#[allow(\n    clippy::unwrap_used\n)]\nmod tests {{\n{}}}\n",
            "pub fn p() {}\n".repeat(100),
            "    #[test] fn t() {}\n".repeat(50),
        );
        let b_seam = compute_line_budget("src/seam.rs", &with_seam);
        assert_eq!(b_seam.product_lines, 102);
        assert_eq!(b_seam.total_lines, 158);
        assert_eq!(b_seam.status, LineBudgetStatus::Ok);
    }

    #[test]
    fn parse_co_changed_skips_mega_commits_and_ranks_tests() {
        let log = "\x1esrc/a.rs\ntests/a_test.rs\nsrc/b.rs\n\x1esrc/a.rs\ntests/a_test.rs\n";
        let targets = vec!["src/a.rs".to_owned()];
        let map = parse_co_changed(log, &targets);
        let items = &map["src/a.rs"];
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].path, "tests/a_test.rs");
        assert_eq!(items[0].commits, 2);
        assert!(items[0].is_test);
        assert_eq!(items[1].path, "src/b.rs");
        assert_eq!(items[1].commits, 1);
    }

    #[test]
    fn compute_gates_emits_expected_recipes() {
        let split_budget = ImpactLineBudget {
            total_lines: 560,
            product_lines: 560,
            soft_limit: 450,
            hard_limit: 600,
            headroom_to_hard: 40,
            status: LineBudgetStatus::SplitRequired,
        };
        let gates = compute_gates(&GateContext {
            path: "src/durable_replace_windows.rs",
            ecosystem: Some("cargo"),
            commands: &["cargo nextest run -p navo".to_owned()],
            line_budget: Some(&split_budget),
            has_no_egress_sentinel: true,
            has_cargo_deny_toml: true,
            has_wincheck_script: true,
        });
        let ids: Vec<&str> = gates.iter().map(|g| g.id.as_str()).collect();
        assert!(ids.contains(&"file-size-split"));
        assert!(ids.contains(&"tests"));
        assert!(ids.contains(&"cargo-fmt"));
        assert!(ids.contains(&"cargo-clippy"));
        assert!(ids.contains(&"cargo-deny"));
        assert!(ids.contains(&"wincheck"));
        assert!(ids.contains(&"no-egress"));

        let wf_gates = compute_gates(&GateContext {
            path: ".github/workflows/ci.yml",
            ecosystem: None,
            commands: &[],
            line_budget: None,
            has_no_egress_sentinel: false,
            has_cargo_deny_toml: false,
            has_wincheck_script: false,
        });
        assert!(wf_gates.iter().any(|g| g.id == "workflow-40-sha"));
    }
}
