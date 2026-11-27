//! Single application dispatcher shared by CLI and stdio MCP transports (`ARCHITECTURE.md:14`).

use std::sync::Arc;

use jiff::Timestamp;

use crate::contract::{
    DomainError, ErrorCode, OperationV1, RequestV1, fixed_budget_floor_error,
    format_error_envelope, resolve_budget,
};
use crate::source::SourceEngine;
use crate::store::ProjectPaths;
use crate::store::ledger::LedgerStore;

/// Injectable UTC clock for deterministic tests and pure dispatch.
pub trait Clock: Send + Sync {
    /// Returns current UTC epoch seconds.
    fn now_utc_secs(&self) -> i64;
}

/// Real wall-clock UTC time source.
#[derive(Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_utc_secs(&self) -> i64 {
        Timestamp::now().as_second()
    }
}

/// Launch-bound capability flags (never model arguments, `ARCHITECTURE.md:61`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Capabilities {
    pub allow_cache_refresh: bool,
    pub allow_write: bool,
}

impl Capabilities {
    /// Full local CLI permissions (ledger writes + cache refresh).
    #[must_use]
    pub const fn full() -> Self {
        Self {
            allow_cache_refresh: true,
            allow_write: true,
        }
    }

    /// Strict read-only mode (default for MCP).
    #[must_use]
    pub const fn read_only() -> Self {
        Self {
            allow_cache_refresh: false,
            allow_write: false,
        }
    }
}

/// Dispatched application outcome: compact JSON envelope with trailing LF and CLI exit code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatchResult {
    pub json_with_lf: String,
    pub ok: bool,
    pub exit_code: u8,
}

/// Single dispatcher owning the verified `engram.db` connection and bound worktree `SourceEngine`.
pub struct AppDispatcher {
    ledger: LedgerStore,
    source: SourceEngine,
    caps: Capabilities,
    clock: Arc<dyn Clock>,
}

impl AppDispatcher {
    /// Opens the bound registered root and constructs the shared dispatcher.
    pub fn open(
        paths: ProjectPaths,
        caps: Capabilities,
        clock: Arc<dyn Clock>,
    ) -> Result<Self, DomainError> {
        let ledger = LedgerStore::open(paths.clone())?;
        let source = SourceEngine::new(
            paths.root_path,
            paths.cache_db,
            ledger.project_id().to_owned(),
            paths.root_id,
        );
        Ok(Self {
            ledger,
            source,
            caps,
            clock,
        })
    }

    /// Returns the launch-bound capability flags.
    #[must_use]
    pub const fn capabilities(&self) -> Capabilities {
        self.caps
    }

    /// Mutable access to underlying `LedgerStore` for operator CLI commands only.
    pub fn ledger_mut(&mut self) -> &mut LedgerStore {
        &mut self.ledger
    }

    /// Shared access to underlying `LedgerStore` for operator CLI commands only.
    #[must_use]
    pub fn ledger(&self) -> &LedgerStore {
        &self.ledger
    }

    /// Dispatches one validated `RequestV1` through the single canonical execution path.
    pub fn dispatch(&mut self, req: RequestV1) -> DispatchResult {
        if req.op.requires_write() && !self.caps.allow_write {
            let err = DomainError::new(
                ErrorCode::PermissionDenied,
                "ledger/lease writes are disabled; launch with --allow-write",
            );
            return err_result(&err, None);
        }
        if req.op.requires_cache_refresh() && !self.caps.allow_cache_refresh {
            let err = DomainError::new(
                ErrorCode::PermissionDenied,
                "cache indexing is disabled; launch with --allow-cache-refresh",
            );
            return err_result(&err, None);
        }

        let Ok(budget) = resolve_budget(
            req.budget.tokens,
            req.budget.bytes,
            req.op.is_boot_or_decay(),
        ) else {
            return DispatchResult {
                json_with_lf: fixed_budget_floor_error(),
                ok: false,
                exit_code: ErrorCode::BudgetTooSmall.exit_code(),
            };
        };

        let now = self.clock.now_utc_secs();
        let outcome = match req.op {
            OperationV1::Boot(a) => self.ledger.boot(&a, now, budget),
            OperationV1::MemorySearch(a) => self.ledger.memory_search(&a, budget),
            OperationV1::Decay(a) => self.ledger.decay(&a, now, budget),
            OperationV1::Ready(a) => self.ledger.ready(&a, budget),
            OperationV1::Recall(a) => {
                self.source
                    .recall(&a, self.caps.allow_cache_refresh, now, budget)
            }
            OperationV1::Outline(a) => {
                self.source
                    .outline(&a, self.caps.allow_cache_refresh, now, budget)
            }
            OperationV1::Index(a) => self.source.index(&a, now, budget),
            OperationV1::Commit(a) => self.ledger.commit(&a, now, budget),
            OperationV1::Rollback(a) => self.ledger.rollback(&a, now, budget),
            OperationV1::History(a) => self.ledger.history(&a, budget),
            OperationV1::Diff(a) => self.ledger.diff(&a, budget),
            OperationV1::Claim(a) => self.ledger.claim(&a, now, budget),
            OperationV1::Heartbeat(a) => self.ledger.heartbeat(&a, now, budget),
            OperationV1::Release(a) => self.ledger.release(&a, now, budget),
            OperationV1::Claims(a) => self.ledger.claims(&a, now, budget),
            OperationV1::Activity(a) => self.ledger.activity(&a, budget),
            OperationV1::Inspect(a) => {
                let source = &self.source;
                self.ledger
                    .inspect(&a, now, budget, |p, b| source.verify_evidence(p, b))
            }
        };

        match outcome {
            Ok(json_with_lf) => DispatchResult {
                json_with_lf,
                ok: true,
                exit_code: 0,
            },
            Err(err) => err_result(&err, Some(budget)),
        }
    }
}

fn err_result(
    err: &DomainError,
    budget: Option<crate::contract::EffectiveBudget>,
) -> DispatchResult {
    DispatchResult {
        json_with_lf: format_error_envelope(err, budget),
        ok: false,
        exit_code: err.code.exit_code(),
    }
}
