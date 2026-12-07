//! Application dispatch for `impact` (v1.6 RT8 + v1.8 D923 `--blast` radar).

use std::sync::Arc;
use std::time::Instant;

use crate::app::match_op::Probes;
use crate::app::{AppDispatcher, Capabilities, Clock};
use crate::contract::{DomainError, EffectiveBudget, ImpactArgs, ImpactData, ImpactItem};
use crate::core::heat::floor_to_minute_secs;
use crate::core::impact_blast::{
    GateContext, compute_gates, compute_line_budget, pack_impact_envelope, rank_blast_memories,
};
use crate::source::impact_blast::{LiveFileBlastInfo, empty_co_changed};
use crate::source::{L2_SERVICE_DEADLINE, SourceEngine};
use crate::store::ProjectPaths;
use crate::store::ledger::LedgerStore;
use crate::store::ledger_sets::StoredMemoryRev;

impl AppDispatcher {
    /// Strictly zero-write dispatcher open for `impact --blast`: opens `engram.db` read-only
    /// without creating missing WAL sidecars and sets `Capabilities::read_only()`.
    pub fn open_strict_read_only(
        paths: ProjectPaths,
        clock: Arc<dyn Clock>,
    ) -> Result<Self, DomainError> {
        let deadline = Instant::now() + L2_SERVICE_DEADLINE;
        let ledger = LedgerStore::open_strict_read_only_until(paths.clone(), Some(deadline))?;
        let mut source = SourceEngine::new(
            paths.root_path.clone(),
            paths.cache_db.clone(),
            ledger.project_id().to_owned(),
            paths.root_id.clone(),
            ledger.root_fs_identity().to_owned(),
        )?;
        source.set_strict_zero_write(true);
        Ok(Self {
            ledger: Some(ledger),
            source,
            paths,
            caps: Capabilities::read_only(),
            clock,
        })
    }
    /// Handles `impact`: fixed-template test commands (default, RT4b/RT8 exact parity) or
    /// full read-only pre-flight blast-radius & gate radar when `args.blast` is true (D923).
    pub(super) fn impact_op(
        &mut self,
        args: ImpactArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        if !args.blast {
            return self.source.impact(&args, budget);
        }
        self.impact_blast_op(&args, budget)
    }

    fn impact_blast_op(
        &mut self,
        args: &ImpactArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let deadline = Instant::now() + L2_SERVICE_DEADLINE;
        let mut items = Vec::with_capacity(args.paths.len());
        let mut unknown = Vec::new();
        for path in &args.paths {
            if let Some(item) = self.source.resolve_impact_item(path) {
                items.push(item);
            } else if self.source.path_chain_confined(path) {
                items.push(ImpactItem::basic(
                    path.clone(),
                    None,
                    None,
                    Vec::new(),
                    false,
                ));
            } else {
                unknown.push(path.clone());
            }
        }

        let confined_paths: Vec<String> = items.iter().map(|i| i.path.clone()).collect();
        // Spawn bounded read-only git log first so it overlaps local SQLite and file reads.
        let git_handle = self.source.start_co_changed(&confined_paths);
        let signals = self.source.repo_gate_signals();

        let live_files: Vec<Option<LiveFileBlastInfo>> = confined_paths
            .iter()
            .map(|p| self.source.read_live_blast_file(p))
            .collect();
        let cache_targets: Vec<(String, Option<&LiveFileBlastInfo>)> = confined_paths
            .iter()
            .zip(live_files.iter())
            .map(|(p, live)| (p.clone(), live.as_ref()))
            .collect();
        let (cache_results, cache_incomplete) =
            self.source.collect_cache_blast(&cache_targets, deadline);

        let as_of_secs = floor_to_minute_secs(self.clock.now_utc_secs());
        let stored_live: Vec<StoredMemoryRev> = self
            .ledger_mut()?
            .head_live_memories(as_of_secs)?
            .into_iter()
            .map(|lm| lm.memory)
            .collect();
        let probes = Probes::new(&self.source);

        let (mut co_changed_map, git_timed_out) = match git_handle {
            Some(handle) => handle.finish(&confined_paths, deadline),
            None => (empty_co_changed(&confined_paths), false),
        };

        for ((item, live), cache) in items.iter_mut().zip(live_files.iter()).zip(cache_results) {
            let line_budget = live
                .as_ref()
                .map(|info| compute_line_budget(&item.path, &info.text));
            let gates = compute_gates(&GateContext {
                path: &item.path,
                ecosystem: item.ecosystem.as_deref(),
                commands: &item.commands,
                line_budget: line_budget.as_ref(),
                has_no_egress_sentinel: signals.has_no_egress_sentinel,
                wincheck_script: signals.wincheck_script.as_deref(),
            });
            let mem_candidates = probes.matches(&stored_live, &item.path, as_of_secs);
            item.line_budget = line_budget;
            item.cache_status = Some(cache.cache_status);
            item.symbols = Some(cache.symbols);
            item.callers = Some(cache.callers);
            item.co_changed = Some(co_changed_map.remove(&item.path).unwrap_or_default());
            item.memories = Some(rank_blast_memories(mem_candidates));
            item.gates = Some(gates);
        }

        let truncated = cache_incomplete || git_timed_out || probes.skipped.get();
        pack_impact_envelope(ImpactData { items, unknown }, truncated, budget)
    }
}
