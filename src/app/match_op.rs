//! Application dispatch for `match` (v1.6): what memory says about one file path.

use std::cell::Cell;
use std::time::Instant;

use crate::app::AppDispatcher;
use crate::contract::{
    DomainError, EffectiveBudget, ErrorCode, EvidenceFreshness, MatchArgs, PredicateStatus,
};
use crate::core::heat::floor_to_minute_secs;
use crate::core::matching::{pack_match_envelope, rank_matches};
use crate::source::L2_SERVICE_DEADLINE;
use crate::source::facts::SourceFacts;

impl AppDispatcher {
    /// Handles `match`: the live memories anchored, scoped or checked at one path, judged at the
    /// current minute like `boot`. A read: stored predicates are evaluated, never executed.
    pub(super) fn match_op(
        &mut self,
        args: MatchArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        // One bound for all probes together: a hook waits on this at every file tool call.
        let deadline = Instant::now() + 3 * L2_SERVICE_DEADLINE;
        self.match_before(&args, budget, deadline)
    }

    /// `match` with its probe deadline given. A probe due at or after `deadline` is skipped and
    /// reads as unknown, which drops a dead end; the answer then says `truncated`.
    fn match_before(
        &mut self,
        args: &MatchArgs,
        budget: EffectiveBudget,
        deadline: Instant,
    ) -> Result<String, DomainError> {
        let as_of_secs = floor_to_minute_secs(self.clock.now_utc_secs());
        let source = &self.source;
        let facts = SourceFacts::new(source);
        // Not `ledger_mut()`: it borrows the whole dispatcher, and the closures hold `source`.
        let ledger = self.ledger.as_mut().ok_or_else(|| {
            DomainError::new(
                ErrorCode::Corrupt,
                "ledger closed after integrity failure; restore from verified backup",
            )
        })?;
        let skipped = Cell::new(false);
        let expired = || {
            let is_expired = Instant::now() >= deadline;
            skipped.set(skipped.get() || is_expired);
            is_expired
        };
        let candidates = ledger.match_candidates(
            &args.path,
            as_of_secs,
            |evidence| {
                if expired() {
                    EvidenceFreshness::Unknown.into()
                } else {
                    source.probe_evidence(evidence)
                }
            },
            |predicate| {
                if expired() {
                    PredicateStatus::Unknown
                } else {
                    crate::core::predicate::evaluate(predicate, &facts)
                }
            },
        )?;
        let ranked = rank_matches(candidates, &args.exclude);
        pack_match_envelope(ranked, skipped.get(), budget)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "unit test fixture setup")]
mod tests {
    use std::fs;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use serde_json::{Value, json};
    use tempfile::TempDir;

    use crate::app::{AppDispatcher, Capabilities, Clock};
    use crate::contract::{EffectiveBudget, MatchArgs, decode_and_validate_request};
    use crate::source::git::{BlobHashAlg, hash_working_blob};
    use crate::store::ledger::LedgerStore;
    use crate::store::{build_project_paths, compute_project_key, compute_root_id};

    const T0: i64 = 1_795_700_000;
    const DEMO: &str = "fn rt4a_demo() {}\n";

    struct FixedClock;
    impl Clock for FixedClock {
        fn now_utc_secs(&self) -> i64 {
            T0
        }
    }

    fn dispatch(app: &mut AppDispatcher, op: &str, args: &Value) {
        let raw = serde_json::to_vec(&json!({"v": 1, "op": op, "args": args})).unwrap();
        let res = app.dispatch(decode_and_validate_request(&raw).unwrap());
        assert!(res.ok, "{op} must succeed: {}", res.json_with_lf);
    }

    /// A ledger with a dead end, a plain finding and a checked invariant, all on `src/a.rs`.
    fn project() -> (TempDir, AppDispatcher) {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/a.rs"), DEMO).unwrap();
        let canonical = fs::canonicalize(&root).unwrap();
        let paths = build_project_paths(
            tmp.path().join("data"),
            compute_project_key(None, &canonical),
            compute_root_id(&canonical),
            canonical,
        );
        LedgerStore::init_or_register_root(&paths, T0).unwrap();
        let mut app =
            AppDispatcher::open(paths, Capabilities::full(), Arc::new(FixedClock)).unwrap();
        let on_a = json!({"path": "src/a.rs",
                          "blob": hash_working_blob(BlobHashAlg::Sha256, DEMO.as_bytes())});
        let holds = json!({"type": "symbol_exists", "path": "src/a.rs", "symbol": "rt4a_demo"});
        let put = |id: &str, kind: &str, key: &str, value: &Value| {
            let mut change = json!({"type": "memory.put", "id": id, "kind": kind, "text": id});
            change[key] = value.clone();
            change
        };
        let commit = json!({
            "expectHead": app.head_hash().unwrap(),
            "requestId": "164a0000-0000-4000-8000-000000000001",
            "message": "rt4a deadline",
            "changes": [
                put("DEAD", "dead_end", "evidence", &on_a),
                put("FND", "finding", "evidence", &on_a),
                put("INV", "invariant", "predicate", &holds),
            ],
        });
        dispatch(&mut app, "commit", &commit);
        (tmp, app)
    }

    fn matched(app: &mut AppDispatcher, path: &str, deadline: Instant) -> Value {
        let args = MatchArgs {
            path: path.to_owned(),
            exclude: Vec::new(),
        };
        let budget = EffectiveBudget {
            tokens: 4_096,
            bytes: 16_384,
        };
        let encoded = app.match_before(&args, budget, deadline).unwrap();
        serde_json::from_str(&encoded).unwrap()
    }

    fn rows(env: &Value) -> Vec<(&str, &str)> {
        env["data"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| {
                let status = i["status"].as_str().unwrap_or("-");
                (i["id"].as_str().unwrap(), status)
            })
            .collect()
    }

    #[test]
    fn an_expired_deadline_probes_nothing_and_says_so() {
        let (_tmp, mut app) = project();

        let in_time = matched(
            &mut app,
            "src/a.rs",
            Instant::now() + Duration::from_secs(60),
        );
        assert_eq!(
            rows(&in_time),
            [("DEAD", "-"), ("INV", "holds"), ("FND", "-")]
        );
        assert_eq!(in_time["truncated"], false);

        let late = matched(&mut app, "src/a.rs", Instant::now());
        assert_eq!(rows(&late), [("INV", "unknown"), ("FND", "-")], "{late}");
        assert_eq!(late["truncated"], true, "{late}");

        // Nothing here needed a probe, so nothing can be missing.
        let idle = matched(&mut app, "README.md", Instant::now());
        assert_eq!(idle["truncated"], false, "{idle}");
    }
}
