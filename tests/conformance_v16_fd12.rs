//! Conformance tests for FD12: v1.6 operation wire decoding, validation, and app stubs.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "integration test helpers may panic on failure"
)]

use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;

const REQ_UUID: &str = "550e8400-e29b-41d4-a716-446655440000";

fn engram_bin() -> &'static str {
    env!("CARGO_BIN_EXE_engram")
}

fn run_cli(root: &Path, data: &Path, args: &[&str], stdin_bytes: Option<&[u8]>) -> (Value, i32) {
    let mut cmd = Command::new(engram_bin());
    cmd.env("ENGRAM_DATA_DIR", data)
        .args(["--root", root.to_str().unwrap()])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if stdin_bytes.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd.spawn().unwrap();
    if let Some(bytes) = stdin_bytes {
        child.stdin.take().unwrap().write_all(bytes).unwrap();
    }
    let out = child.wait_with_output().unwrap();
    let code = out.status.code().unwrap_or(-1);
    let parsed: Value = serde_json::from_slice(&out.stdout).unwrap_or_else(|e| {
        panic!(
            "CLI did not emit valid JSON ({e}): stdout={:?} stderr={:?}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        )
    });
    (parsed, code)
}

fn v16_op_fixtures() -> [(&'static str, Value, bool); 10] {
    let rev_hex = "a".repeat(64);
    [
        ("settings", json!({}), false),
        (
            "settings_set",
            json!({
                "requestId": REQ_UUID,
                "key": "agentWrites",
                "value": "provisional"
            }),
            true,
        ),
        ("review", json!({ "limit": 50 }), false),
        (
            "handoff_resolve",
            json!({ "requestId": REQ_UUID, "id": "42" }),
            true,
        ),
        (
            "match",
            json!({ "path": "src/lib.rs", "exclude": [rev_hex] }),
            false,
        ),
        ("impact", json!({ "paths": ["src/lib.rs"] }), false),
        (
            "capture",
            json!({
                "requestId": REQ_UUID,
                "commits": 3,
                "test": {
                    "name": "smoke",
                    "outcome": "pass",
                    "path": "src/lib.rs"
                }
            }),
            true,
        ),
        ("quirk_list", json!({}), false),
        (
            "quirk_add",
            json!({
                "requestId": REQ_UUID,
                "text": "Always quote globs in zsh.",
                "tags": ["zsh", "shell"]
            }),
            true,
        ),
        (
            "quirk_remove",
            json!({ "requestId": REQ_UUID, "id": "Q-0123abcd" }),
            true,
        ),
    ]
}

#[test]
fn v16_new_ops_decode_and_report_not_available() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("proj");
    let data = tmp.path().join("data");
    fs::create_dir_all(root.join("src")).unwrap();

    let (init_val, init_code) = run_cli(&root, &data, &["init"], None);
    assert_eq!(init_code, 0, "init failed: {init_val}");

    for (op_name, args, is_write) in v16_op_fixtures() {
        let req = json!({ "v": 1, "op": op_name, "args": args }).to_string();
        let expected_msg = format!("{op_name} is not available in this build");

        let (resp, code) = run_cli(&root, &data, &["request"], Some(req.as_bytes()));
        assert_eq!(code, 2, "op={op_name} resp={resp}");
        assert_eq!(resp["v"], 1, "op={op_name}");
        assert_eq!(resp["ok"], false, "op={op_name}");
        assert_eq!(resp["error"]["code"], "invalid_input", "op={op_name}");
        assert_eq!(resp["error"]["message"], expected_msg, "op={op_name}");

        let (ro_resp, ro_code) = run_cli(
            &root,
            &data,
            &["--read-only", "request"],
            Some(req.as_bytes()),
        );
        if is_write {
            assert_ne!(ro_code, 0, "read-only write op={op_name}");
            assert_eq!(
                ro_resp["error"]["code"], "permission_denied",
                "read-only write op={op_name} resp={ro_resp}"
            );
        } else {
            assert_eq!(ro_code, 2, "read-only read op={op_name} resp={ro_resp}");
            assert_eq!(ro_resp["error"]["code"], "invalid_input", "op={op_name}");
            assert_eq!(ro_resp["error"]["message"], expected_msg, "op={op_name}");
        }
    }

    // Invalid input is rejected at the wire boundary before reaching the app stub.
    let bad_review = json!({ "v": 1, "op": "review", "args": { "limit": 201 } }).to_string();
    let (bad_resp, bad_code) = run_cli(&root, &data, &["request"], Some(bad_review.as_bytes()));
    assert_eq!(bad_code, 2);
    assert_eq!(bad_resp["error"]["code"], "invalid_input");
    assert_ne!(
        bad_resp["error"]["message"],
        "review is not available in this build"
    );
}
