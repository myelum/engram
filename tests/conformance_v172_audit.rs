//! End-to-end v1.7.2 audit regression witnesses through `AppDispatcher` and SQLite:
//! 1. Non-monotone `ready` pagination (3-story 555-byte witness and 4-story gap witness).
//! 2. Pin admission vs global boot `scopedOmitted` (3-global-pin + 1-scoped-pin witness).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "integration witnesses panic loudly on invariant violations"
)]

mod support;

use std::fs;
use std::sync::Arc;

use engram::app::{AppDispatcher, Capabilities, Clock};
use engram::contract::{PIN_ADMISSION_MAX_BYTES, PIN_ADMISSION_MAX_TOKENS, count_tokens};
use engram::store::ledger::LedgerStore;
use engram::store::{build_project_paths, compute_project_key, compute_root_id};
use serde_json::{Value, json};
use support::run_json;
use tempfile::TempDir;

const NOW: i64 = 1_795_700_000;

struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_utc_secs(&self) -> i64 {
        self.0
    }
}

fn open_app() -> (TempDir, AppDispatcher, String) {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    let canonical = fs::canonicalize(&repo).unwrap();
    let paths = build_project_paths(
        tmp.path().join("data"),
        compute_project_key(None, &canonical),
        compute_root_id(&canonical),
        canonical,
    );
    let (_, genesis, _) = LedgerStore::init_or_register_root(&paths, NOW).unwrap();
    let app = AppDispatcher::open(paths, Capabilities::full(), Arc::new(FixedClock(NOW))).unwrap();
    (tmp, app, genesis)
}

#[test]
fn v172_ready_non_monotone_three_story_555_byte_witness_succeeds() {
    let (_tmp, mut app, genesis) = open_app();
    let long_id = "B".repeat(64);
    let (committed, rc) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "commit",
            "args": {
                "expectHead": genesis,
                "requestId": "17200000-0000-4000-8000-000000000001",
                "message": "seed non-monotone pagination witness",
                "changes": [
                    {"type": "ticket.put", "id": "E", "kind": "epic", "title": "E"},
                    {"type": "ticket.put", "id": long_id, "kind": "story", "epic": "E",
                     "title": "x", "status": "todo", "priority": 3},
                    {"type": "ticket.put", "id": "C", "kind": "story", "epic": "E",
                     "title": "x", "status": "todo", "priority": 2},
                    {"type": "ticket.put", "id": "D", "kind": "story", "epic": "E",
                     "title": "x", "status": "todo", "priority": 1}
                ]
            }
        }),
    );
    assert_eq!(rc, 0, "{committed}");

    // At limit=2, budget.bytes=555: 1 item + long cursor = 561B (>555), 2 items + short cursor = 552B (<=555).
    let (page1, rc) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "ready",
            "budget": { "tokens": 32768, "bytes": 555 },
            "args": { "limit": 2 }
        }),
    );
    assert_eq!(rc, 0, "{page1}");
    assert_eq!(page1["truncated"], true, "{page1}");
    let items = page1["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{page1}");
    assert_eq!(items[0]["id"], long_id);
    assert_eq!(items[1]["id"], "C");
    let cursor = page1["data"]["nextCursor"].as_str().unwrap();

    // Following the cursor delivers the remaining story D.
    let (page2, rc) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "ready",
            "budget": { "tokens": 32768, "bytes": 555 },
            "args": { "limit": 2, "cursor": cursor }
        }),
    );
    assert_eq!(rc, 0, "{page2}");
    assert_eq!(page2["truncated"], false, "{page2}");
    let items2 = page2["data"]["items"].as_array().unwrap();
    assert_eq!(items2.len(), 1, "{page2}");
    assert_eq!(items2[0]["id"], "D");
}

#[test]
fn v172_ready_four_story_non_monotone_gap_returns_three_items_not_one() {
    let (_tmp, mut app, genesis) = open_app();
    let long_id = "B".repeat(64);
    let (committed, rc) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "commit",
            "args": {
                "expectHead": genesis,
                "requestId": "17200000-0000-4000-8000-000000000002",
                "message": "seed 4-story gap witness",
                "changes": [
                    {"type": "ticket.put", "id": "E", "kind": "epic", "title": "E"},
                    {"type": "ticket.put", "id": "A", "kind": "story", "epic": "E",
                     "title": "x", "status": "todo", "priority": 3},
                    {"type": "ticket.put", "id": long_id, "kind": "story", "epic": "E",
                     "title": "x", "status": "todo", "priority": 2},
                    {"type": "ticket.put", "id": "C", "kind": "story", "epic": "E",
                     "title": "x", "status": "todo", "priority": 1},
                    {"type": "ticket.put", "id": "D", "kind": "story", "epic": "E",
                     "title": "x", "status": "todo", "priority": 0}
                ]
            }
        }),
    );
    assert_eq!(rc, 0, "{committed}");

    // Measure exact 3-item clipped page byte size with ample budget first.
    let (probe, rc) = run_json(
        &mut app,
        json!({ "v": 1, "op": "ready", "args": { "limit": 3 } }),
    );
    assert_eq!(rc, 0, "{probe}");
    let bytes_3 = serde_json::to_string(&probe).unwrap().len() + 1;

    // At `bytes_3`, 1 item fits, 2 items exceed (long cursor on B*64), and 3 items fit (short cursor on C).
    let (page, rc) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "ready",
            "budget": { "tokens": 32768, "bytes": bytes_3 },
            "args": { "limit": 3 }
        }),
    );
    assert_eq!(rc, 0, "{page}");
    assert_eq!(
        page["data"]["items"].as_array().unwrap().len(),
        3,
        "must return 3 items across the 2-item cursor gap: {page}"
    );
}

#[test]
fn v172_admitted_global_pins_plus_scoped_pin_boot_cleanly_at_12288_bytes() {
    let (_tmp, mut app, genesis) = open_app();
    let pad = |len: usize| {
        let mut s = String::with_capacity(len);
        s.push('a');
        s.extend(std::iter::repeat_n(' ', len - 1));
        s
    };

    let (committed, rc) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "commit",
            "args": {
                "expectHead": genesis,
                "requestId": "17200000-0000-4000-8000-000000000003",
                "message": "seed 3 global pins at exact 12288B ceiling plus 1 scoped pin",
                "changes": [
                    {"type": "memory.put", "id": "P1", "kind": "invariant", "text": pad(4096), "pinned": true},
                    {"type": "memory.put", "id": "P2", "kind": "invariant", "text": pad(4096), "pinned": true},
                    {"type": "memory.put", "id": "P3", "kind": "invariant", "text": pad(3765), "pinned": true},
                    {"type": "memory.put", "id": "PS1", "kind": "invariant", "text": "scoped pin",
                     "pinned": true, "scopePaths": ["src/"]}
                ]
            }
        }),
    );
    assert_eq!(rc, 0, "pin admission must accept witness: {committed}");

    // Global boot at exact 1,536 / 12,288 admission ceiling must succeed.
    let (boot_ok, rc) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "boot",
            "budget": { "tokens": PIN_ADMISSION_MAX_TOKENS, "bytes": PIN_ADMISSION_MAX_BYTES },
            "args": {}
        }),
    );
    assert_eq!(
        rc, 0,
        "global boot must succeed at admission cap: {boot_ok}"
    );
    let encoded_ok = format!("{}\n", serde_json::to_string(&boot_ok).unwrap());
    assert!(encoded_ok.len() <= PIN_ADMISSION_MAX_BYTES);
    assert!(count_tokens(&encoded_ok) <= PIN_ADMISSION_MAX_TOKENS);
    assert_eq!(boot_ok["data"]["hot"].as_array().unwrap().len(), 3);

    // 1 byte below ceiling returns pins_over_budget with accurate 12,288-byte fallback hint.
    let (boot_err, rc): (Value, u8) = run_json(
        &mut app,
        json!({
            "v": 1, "op": "boot",
            "budget": { "tokens": PIN_ADMISSION_MAX_TOKENS, "bytes": PIN_ADMISSION_MAX_BYTES - 1 },
            "args": {}
        }),
    );
    assert_eq!(rc, 2, "{boot_err}");
    assert_eq!(boot_err["error"]["code"], "pins_over_budget");
    assert_eq!(
        boot_err["error"]["details"]["neededBytes"],
        json!(PIN_ADMISSION_MAX_BYTES),
        "retry hint must reflect actual fallback floor: {boot_err}"
    );
}
