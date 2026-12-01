//! Task-shaped `brief` (RT5): the verified symbols a task names, the memories linked to them and
//! one evidenced test. A read: predicates are evaluated and test commands printed, never executed.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use serde::Deserialize;

use crate::app::AppDispatcher;
use crate::contract::{
    DomainError, EffectiveBudget, ErrorCode, EvidenceFreshness, EvidenceProbe, EvidenceRef,
    MAX_BUDGET_BYTES, MAX_BUDGET_TOKENS, MAX_LIST_LIMIT, MatchReason, MemoryKind, MemorySearchArgs,
    MemorySetStatus, Predicate, PredicateStatus, RecallArgs, SymbolHit, TaskBriefData,
    TaskBriefOmitted, TaskBriefTest,
};
use crate::core::heat::floor_to_minute_secs;
use crate::core::matching::{MatchCandidate, rank_matches};
use crate::core::task_brief::pack_task_brief;
use crate::source::L2_SERVICE_DEADLINE;
use crate::source::facts::SourceFacts;
use crate::store::ledger_sets::StoredMemoryRev;
use crate::store::match_store::{candidate, match_reason};

/// Symbol hits a task brief asks `recall` for.
const SYMBOL_LIMIT: usize = 5;
/// Distinct hit files whose memories are looked up, in hit order.
const HIT_PATHS: usize = 4;
/// Live memories taken from the task-text search.
const SEARCH_HITS: usize = 3;
/// Room for the inner reads; the caller's budget applies only to the final pack.
const INNER_BUDGET: EffectiveBudget = EffectiveBudget {
    tokens: MAX_BUDGET_TOKENS,
    bytes: MAX_BUDGET_BYTES,
};

/// The part of a `memory_search` envelope a task brief reads.
#[derive(Deserialize)]
struct SearchPage {
    data: SearchData,
}

#[derive(Deserialize)]
struct SearchData {
    items: Vec<SearchRow>,
}

#[derive(Deserialize)]
struct SearchRow {
    rev: String,
}

impl AppDispatcher {
    /// Handles `brief` with a `task`, judged at the current minute like `match`.
    pub(super) fn task_brief_op(
        &mut self,
        task: String,
        body: bool,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let now_secs = self.clock.now_utc_secs();
        let (symbols, unread) = self.task_symbols(&task, body, now_secs)?;
        let (candidates, probes_skipped) = self.task_memories(&task, &symbols, now_secs)?;
        let ranked = rank_matches(candidates, &[]);
        let data = TaskBriefData {
            task,
            test: self.task_test(&symbols),
            symbols,
            memories: ranked.items,
            commits: Vec::new(),
            quirks: Vec::new(),
            quirks_error: None,
            omitted: TaskBriefOmitted {
                memories: ranked.omitted,
                ..TaskBriefOmitted::default()
            },
        };
        pack_task_brief(data, unread || probes_skipped, budget)
    }

    /// The verified symbol hits for the task text. The flag is true when the code index was cold,
    /// busy, out of time or unreadable, so hits may be missing.
    fn task_symbols(
        &self,
        task: &str,
        body: bool,
        now_secs: i64,
    ) -> Result<(Vec<SymbolHit>, bool), DomainError> {
        let recall = RecallArgs {
            query: task.to_owned(),
            path: None,
            include_calls: false,
            limit: Some(SYMBOL_LIMIT),
            cursor: None,
            graph: true,
            body,
        };
        let refresh = self.caps.allow_cache_refresh;
        match self
            .source
            .recall_page(&recall, refresh, now_secs, INNER_BUDGET)
        {
            Ok(page) => {
                let skipped = &page.skipped;
                let unread =
                    skipped.busy > 0 || skipped.discovery_limit > 0 || skipped.needs_index > 0;
                Ok((page.items, unread))
            }
            // A code index fault is not a ledger fault: passed on, it would make the dispatcher
            // drop and reopen the ledger.
            Err(e) if matches!(e.code, ErrorCode::IoError | ErrorCode::Corrupt) => {
                Ok((Vec::new(), true))
            }
            Err(e) => Err(e),
        }
    }

    /// What `match` says about each hit file, plus the top live search hits for the task text.
    /// Drafts, expired and superseded rows are out of both. The flag is true when the shared probe
    /// deadline skipped a check.
    fn task_memories(
        &mut self,
        task: &str,
        symbols: &[SymbolHit],
        now_secs: i64,
    ) -> Result<(Vec<MatchCandidate>, bool), DomainError> {
        let as_of_secs = floor_to_minute_secs(now_secs);
        let searched = self.search_revs(task, now_secs)?;
        let live: Vec<StoredMemoryRev> = self
            .ledger_mut()?
            .head_live_memories(as_of_secs)?
            .into_iter()
            .map(|l| l.memory)
            .collect();
        let source = &self.source;
        let facts = SourceFacts::new(source);
        // One bound for all probes together, as for `match`.
        let deadline = Instant::now() + 3 * L2_SERVICE_DEADLINE;
        let skipped = Cell::new(false);
        let expired = || {
            let is_expired = Instant::now() >= deadline;
            skipped.set(skipped.get() || is_expired);
            is_expired
        };
        let mut evidence = |ev: &EvidenceRef| -> EvidenceProbe {
            if expired() {
                EvidenceFreshness::Unknown.into()
            } else {
                source.probe_evidence(ev)
            }
        };
        let mut predicate = |p: &Predicate| {
            if expired() {
                PredicateStatus::Unknown
            } else {
                crate::core::predicate::evaluate(p, &facts)
            }
        };
        let mut candidates = Vec::new();
        for path in hit_paths(symbols) {
            candidates.extend(live.iter().filter_map(|m| {
                let (reason, status) = match_reason(m, path, &mut evidence, &mut predicate)?;
                Some(candidate(m.clone(), reason, status, as_of_secs))
            }));
        }
        let by_rev: BTreeMap<String, &StoredMemoryRev> =
            live.iter().map(|m| (hex::encode(m.rev), m)).collect();
        let found = searched
            .iter()
            .filter_map(|rev| by_rev.get(rev).copied())
            .filter(|m| dead_end_stands(m, &mut evidence))
            .take(SEARCH_HITS);
        for m in found {
            let status = m.predicate.as_ref().map(&mut predicate);
            candidates.push(candidate(
                m.clone(),
                MatchReason::Search,
                status,
                as_of_secs,
            ));
        }
        Ok((candidates, skipped.get()))
    }

    /// Revisions on the first `memory_search` page for the task text, best first. The page still
    /// holds drafts, expired and superseded rows.
    fn search_revs(&mut self, task: &str, now_secs: i64) -> Result<Vec<String>, DomainError> {
        let args = MemorySearchArgs {
            query: task.to_owned(),
            snapshot: None,
            kind: None,
            story: None,
            path: None,
            status: MemorySetStatus::Active,
            limit: Some(MAX_LIST_LIMIT),
            cursor: None,
        };
        let encoded = self
            .ledger_mut()?
            .memory_search(&args, now_secs, INNER_BUDGET)?;
        let page: SearchPage = serde_json::from_str(&encoded).map_err(|_| {
            DomainError::new(ErrorCode::InternalError, "memory search page decode failed")
        })?;
        Ok(page.data.items.into_iter().map(|row| row.rev).collect())
    }

    /// The first graph test of the top hit with the `impact` commands for its file; without one,
    /// the commands for the top hit's own file.
    fn task_test(&self, symbols: &[SymbolHit]) -> Option<TaskBriefTest> {
        let top = symbols.first()?;
        let found = top.graph.as_ref().and_then(|g| g.tests.first());
        let path = found.map_or(&top.path, |t| &t.path);
        let test = TaskBriefTest {
            name: found.map(|t| t.name.clone()),
            path: found.map(|t| t.path.clone()),
            line: found.map(|t| t.line),
            commands: self
                .source
                .resolve_impact_item(path)
                .map(|item| item.commands)
                .unwrap_or_default(),
        };
        (!test.is_empty()).then_some(test)
    }
}

/// The first distinct files among the symbol hits.
fn hit_paths(symbols: &[SymbolHit]) -> Vec<&str> {
    let mut seen = BTreeSet::new();
    symbols
        .iter()
        .map(|s| s.path.as_str())
        .filter(|path| seen.insert(*path))
        .take(HIT_PATHS)
        .collect()
}

/// A search hit follows the `match` rule for dead ends: one tied to code shows only while the code
/// of its primary evidence still stands.
fn dead_end_stands(
    m: &StoredMemoryRev,
    evidence: &mut impl FnMut(&EvidenceRef) -> EvidenceProbe,
) -> bool {
    let tied_to_code = m.evidence.is_some() || !m.extra_evidence.is_empty();
    if m.kind != MemoryKind::DeadEnd || !tied_to_code {
        return true;
    }
    matches!(
        m.evidence.as_ref().map(|ev| evidence(ev).freshness),
        Some(EvidenceFreshness::Matching | EvidenceFreshness::Relocated)
    )
}
