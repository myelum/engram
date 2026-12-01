//! `recall` result shaping: the global page envelope with its generation-bound cursor, and query
//! filtering and ordering of one verified file's symbols.

use std::time::Instant;

use crate::contract::{
    Coverage, CursorPayload, DomainError, EffectiveBudget, ErrorCode, RecallArgs, RecallData,
    SkippedCounts, SymbolHit,
};
use crate::core::query::{lone_term, relaxed_terms};
use crate::source::recall::VerifiedRecallOutcome;
use crate::source::{MAX_RECALL_CANDIDATES, SourceEngine};
use crate::store::cache::{CacheOpenResult, CachedSymbolRow, WorktreeCache};

/// Command suggested on recall/outline pages until a full `index --all` completes (FR4b).
const FULL_INDEX_HINT: &str = "engram admin index --all";

/// Packs a verified global recall page with its coverage and generation-bound continuation cursor.
pub(super) fn pack_global_recall_page(
    outcome: VerifiedRecallOutcome,
    filter_hash: String,
    discovery_exhausted: bool,
    skipped: SkippedCounts,
    limit: usize,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    if let Some(terms) = outcome.relaxed_terms.clone() {
        return pack_relaxed_page(outcome, discovery_exhausted, skipped, limit, budget, &terms);
    }
    let coverage = if discovery_exhausted || outcome.has_unexamined || skipped.any() {
        Coverage::Partial
    } else {
        Coverage::Indexed
    };
    let trailing = if outcome.has_unexamined {
        outcome.last_examined_key
    } else {
        None
    };
    let index_hint = outcome
        .full_index_at
        .is_none()
        .then(|| FULL_INDEX_HINT.to_owned());
    let inc = outcome.incarnation;
    let gen_val = outcome.generation;
    crate::store::ledger_read::pack_paged_list_with_tail(
        outcome.pairs,
        limit,
        trailing,
        budget,
        |key| CursorPayload {
            v: 1,
            op: "recall".to_owned(),
            filter_hash: filter_hash.clone(),
            snapshot: None,
            as_of: None,
            incarnation: Some(inc.clone()),
            generation: Some(gen_val),
            epoch: None,
            key: key.to_owned(),
        },
        |items, next_cursor| RecallData {
            items,
            coverage,
            skipped: skipped.clone(),
            next_cursor,
            relaxed: false,
            relaxed_query: None,
            index_hint: index_hint.clone(),
        },
    )
}

/// Keeps one file's symbols that match `query`, ranked and keyed by ordinal after `after_idx`.
pub(super) fn filter_path_symbols(
    query: &str,
    syms: Vec<CachedSymbolRow>,
    after_idx: Option<usize>,
) -> Vec<(String, SymbolHit)> {
    let query_terms: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    let mut matched: Vec<(bool, bool, SymbolHit)> = syms
        .into_iter()
        .filter_map(|s| {
            let exact = s.name == query;
            let hay = format!(
                "{} {}",
                s.name.to_ascii_lowercase(),
                s.signature.to_ascii_lowercase()
            );
            let all_terms = !query_terms.is_empty() && query_terms.iter().all(|t| hay.contains(t));
            if !exact && !all_terms {
                return None;
            }
            Some((
                s.is_call,
                !exact,
                SymbolHit {
                    path: s.path_key,
                    blob: s.blob_id,
                    kind: s.kind,
                    name: s.name,
                    signature: s.signature,
                    first_line: s.first_line,
                    last_line: s.last_line,
                    enclosing_symbol: s.enclosing_symbol,
                    graph: None,
                    body: None,
                    body_truncated: false,
                    body_redacted: false,
                },
            ))
        })
        .collect();
    matched.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.first_line.cmp(&b.2.first_line))
    });
    matched
        .into_iter()
        .enumerate()
        .filter(|(idx, _)| after_idx.is_none_or(|a| *idx > a))
        .map(|(idx, (_, _, hit))| (idx.to_string(), hit))
        .collect()
}

/// Envelope reference used to decode a packed recall page back into structured data (RT1).
#[derive(serde::Deserialize)]
struct RecallEnvelopeRef {
    data: RecallData,
}

impl SourceEngine {
    /// Structured recall page for in-process reuse (RT5): runs the same verified pipeline as
    /// `recall` and decodes the packed envelope, so budget clipping, cursors and relaxed
    /// retries stay identical to the wire path.
    pub fn recall_page(
        &self,
        args: &RecallArgs,
        allow_cache_refresh: bool,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<RecallData, DomainError> {
        let json = self.recall(args, allow_cache_refresh, now_secs, budget)?;
        let env: RecallEnvelopeRef = serde_json::from_str(&json)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "recall page decode failed"))?;
        Ok(env.data)
    }

    /// Suggests a full index while the cache records no completed `index --all` (FR4b).
    /// Missing or rebuilt caches qualify; busy or unreadable caches stay silent.
    pub(super) fn full_index_hint(&self) -> Option<String> {
        let absent = match WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            true,
        ) {
            Ok(CacheOpenResult::Ready(c)) => matches!(c.read_full_index_at(), Ok(None)),
            Ok(CacheOpenResult::NeedsRebuild) => true,
            _ => false,
        };
        absent.then(|| FULL_INDEX_HINT.to_owned())
    }

    /// The single retry after a first page with no hit and nothing left unexamined. A lone word
    /// repeats the literal symbol search, so its page replaces the literal one only on a hit.
    pub(super) fn retry_zero_hit(
        &self,
        cache: &mut WorktreeCache,
        query: &str,
        literal: VerifiedRecallOutcome,
        skipped: &mut SkippedCounts,
    ) -> Result<VerifiedRecallOutcome, DomainError> {
        // An unfinished literal page keeps its continuation cursor.
        if literal.has_unexamined {
            return Ok(literal);
        }
        if let Some(terms) = relaxed_terms(query) {
            return self.relaxed_outcome(cache, &terms, skipped);
        }
        if let Some(term) = lone_term(query) {
            let mut tried = skipped.clone();
            let found = self.relaxed_outcome(cache, &[term], &mut tried)?;
            if !found.pairs.is_empty() {
                *skipped = tried;
                return Ok(found);
            }
        }
        Ok(literal)
    }

    /// One relaxed retry: ORed terms over `symbol_fts` plus the file-path union, verified like
    /// literal candidates. Discovery already ran for this request, so stale rows are skipped.
    pub(super) fn relaxed_outcome(
        &self,
        cache: &mut WorktreeCache,
        terms: &[String],
        skipped: &mut SkippedCounts,
    ) -> Result<VerifiedRecallOutcome, DomainError> {
        let snap = cache.search_relaxed_snapshot(terms, MAX_RECALL_CANDIDATES)?;
        let (pairs, last_examined_key, stopped_early, verified_files) =
            self.emit_verified_candidates(snap.candidates, Instant::now(), skipped);
        Ok(VerifiedRecallOutcome {
            pairs,
            last_examined_key,
            has_unexamined: snap.more_candidates_exist || stopped_early,
            incarnation: snap.meta.incarnation,
            generation: snap.meta.generation,
            relaxed_terms: Some(terms.to_vec()),
            full_index_at: snap.meta.full_index_at,
            verified_files,
        })
    }
}

/// Packs a relaxed retry page: labeled `relaxed`/`relaxedQuery`, never a continuation cursor.
pub(super) fn pack_relaxed_page(
    outcome: VerifiedRecallOutcome,
    discovery_exhausted: bool,
    skipped: SkippedCounts,
    limit: usize,
    budget: EffectiveBudget,
    terms: &[String],
) -> Result<String, DomainError> {
    let coverage = if discovery_exhausted || outcome.has_unexamined || skipped.any() {
        Coverage::Partial
    } else {
        Coverage::Indexed
    };
    let index_hint = outcome
        .full_index_at
        .is_none()
        .then(|| FULL_INDEX_HINT.to_owned());
    let relaxed_query = terms.join(" ");
    // Keep the trailing marker so `truncated` stays true when unexamined matches remain; the
    // packer's cursor is still discarded by make_data (relaxed pages are single-shot).
    let trailing = if outcome.has_unexamined {
        outcome.last_examined_key
    } else {
        None
    };
    crate::store::ledger_read::pack_paged_list_with_tail(
        outcome.pairs,
        limit,
        trailing,
        budget,
        |key| CursorPayload {
            v: 1,
            op: "recall".to_owned(),
            filter_hash: String::new(),
            snapshot: None,
            as_of: None,
            incarnation: None,
            generation: None,
            epoch: None,
            key: key.to_owned(),
        },
        |items, _| RecallData {
            items,
            coverage,
            skipped: skipped.clone(),
            next_cursor: None,
            relaxed: true,
            relaxed_query: Some(relaxed_query.clone()),
            index_hint: index_hint.clone(),
        },
    )
}
