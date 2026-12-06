//! Conformance tests for D923 (v1.8): deterministic sub-50ms `engram impact --blast`
//! pre-flight blast-radius & gate radar.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "integration test helpers may panic on assertion failure"
)]

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Instant, SystemTime};

use serde_json::{Value, json};
use tempfile::TempDir;

fn engram_bin() -> &'static str {
    env!("CARGO_BIN_EXE_engram")
}

fn write_file(root: &Path, rel: &str, contents: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, contents).unwrap();
}

fn run_cli(root: &Path, data: &Path, args: &[&str], stdin_bytes: Option<&[u8]>) -> (String, i32) {
    let mut cmd = Command::new(engram_bin());
    cmd.env("ENGRAM_DATA_DIR", data)
        .env("ENGRAM_CMDLOG", "off")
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
    (String::from_utf8_lossy(&out.stdout).into_owned(), code)
}

fn run_json(root: &Path, data: &Path, args: &[&str], stdin_bytes: Option<&[u8]>) -> (Value, i32) {
    let (stdout, code) = run_cli(root, data, args, stdin_bytes);
    let parsed: Value = serde_json::from_str(stdout.trim()).unwrap_or_else(|e| {
        panic!("invalid JSON ({e}): stdout={stdout:?}");
    });
    (parsed, code)
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("HOME", dir)
        .env("XDG_CONFIG_HOME", dir)
        .args(["-c", "user.name=admin"])
        .args(["-c", "user.email=admin@example.invalid"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn snapshot_tree(dir: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
    fn record_file(
        base: &Path,
        path: &Path,
        meta: &fs::Metadata,
        out: &mut BTreeMap<PathBuf, (u64, SystemTime)>,
    ) {
        let rel = path.strip_prefix(base).unwrap().to_path_buf();
        let is_shm = rel
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with("-shm"));
        let mtime = if is_shm {
            SystemTime::UNIX_EPOCH
        } else {
            meta.modified().unwrap()
        };
        out.insert(rel, (meta.len(), mtime));
    }
    fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<PathBuf, (u64, SystemTime)>) {
        if !cur.exists() {
            return;
        }
        for entry in fs::read_dir(cur).unwrap() {
            let path = entry.unwrap().path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                walk(base, &path, out);
            } else {
                record_file(base, &path, &meta, out);
            }
        }
    }
    let mut map = BTreeMap::new();
    walk(dir, dir, &mut map);
    map
}

fn init_project(root: &Path, data: &Path) -> String {
    let (resp, code) = run_json(root, data, &["init"], None);
    assert_eq!(code, 0, "init failed: {resp}");
    let (status, code) = run_json(root, data, &["status"], None);
    assert_eq!(code, 0, "status failed: {status}");
    status["data"]["head"].as_str().unwrap().to_owned()
}

fn seed_memories(root: &Path, data: &Path, head: &str) {
    let changes = json!([
        {
            "type": "memory.put",
            "id": "D923",
            "kind": "decision",
            "title": "Keep compute_score deterministic",
            "text": "Keep compute_score deterministic and zero-egress.",
            "scopePaths": ["src/core.rs"]
        },
        {
            "type": "memory.put",
            "id": "INV-BLAST-1",
            "kind": "invariant",
            "title": "compute_score symbol must exist",
            "text": "compute_score must remain exported in src/core.rs",
            "predicate": {
                "type": "symbol_exists",
                "path": "src/core.rs",
                "symbol": "compute_score"
            }
        }
    ]);
    let (resp, code) = run_json(
        root,
        data,
        &["commit", "--expect-head", head, "--message", "seed d923"],
        Some(changes.to_string().as_bytes()),
    );
    assert_eq!(code, 0, "commit failed: {resp}");
}

fn commit_coupled_history(root: &Path) {
    git(root, &["init", "-q"]);
    git(root, &["add", "."]);
    git(root, &["commit", "-q", "-m", "initial"]);

    write_file(
        root,
        "src/core.rs",
        "pub fn compute_score(x: i32) -> i32 {\n    x + 2\n}\n\npub fn helper_rank() -> i32 {\n    compute_score(41)\n}\n",
    );
    write_file(
        root,
        "tests/core_test.rs",
        "#[test]\nfn verifies_score() {\n    let _ = radar::core::compute_score(2);\n}\n",
    );
    git(root, &["add", "src/core.rs", "tests/core_test.rs"]);
    git(root, &["commit", "-q", "-m", "couple test 1"]);

    write_file(
        root,
        "src/core.rs",
        "pub fn compute_score(x: i32) -> i32 {\n    x + 3\n}\n\npub fn helper_rank() -> i32 {\n    compute_score(41)\n}\n",
    );
    write_file(
        root,
        "src/caller.rs",
        "use crate::core::compute_score;\n\npub fn run_pipeline() -> i32 {\n    compute_score(12)\n}\n",
    );
    write_file(
        root,
        "tests/core_test.rs",
        "#[test]\nfn verifies_score() {\n    let _ = radar::core::compute_score(3);\n}\n",
    );
    git(
        root,
        &["add", "src/core.rs", "src/caller.rs", "tests/core_test.rs"],
    );
    git(root, &["commit", "-q", "-m", "couple test and caller 2"]);
}

fn build_git_fixture() -> (TempDir, PathBuf, PathBuf) {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("repo");
    let data = tmp.path().join("data");
    fs::create_dir_all(&root).unwrap();

    write_file(
        &root,
        "Cargo.toml",
        "[package]\nname = \"radar\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    );
    write_file(&root, ".config/nextest.toml", "[profile.default]\n");
    write_file(&root, "deny.toml", "[advisories]\n");
    write_file(&root, ".engram/no-egress", "offline\n");
    write_file(&root, "wincheck.sh", "#!/bin/sh\nexit 0\n");
    write_file(
        &root,
        "src/core.rs",
        "pub fn compute_score(x: i32) -> i32 {\n    x + 1\n}\n\npub fn helper_rank() -> i32 {\n    compute_score(41)\n}\n",
    );
    write_file(
        &root,
        "src/caller.rs",
        "use crate::core::compute_score;\n\npub fn run_pipeline() -> i32 {\n    compute_score(10)\n}\n",
    );
    write_file(
        &root,
        "tests/core_test.rs",
        "#[test]\nfn verifies_score() {\n    let _ = radar::core::compute_score(1);\n}\n",
    );
    write_file(
        &root,
        "src/lib.rs",
        "pub mod caller;\npub mod core;\npub mod durable_replace_windows;\n",
    );
    write_file(
        &root,
        "src/durable_replace_windows.rs",
        "pub fn replace_win() {}\n",
    );
    write_file(
        &root,
        ".github/workflows/ci.yml",
        "name: ci\non: [push]\njobs: {}\n",
    );

    commit_coupled_history(&root);
    let head = init_project(&root, &data);
    seed_memories(&root, &data, &head);
    (tmp, root, data)
}

#[test]
fn v18_impact_default_preserves_rt4b_byte_for_byte() {
    let (_tmp, root, data) = build_git_fixture();
    let (cli_out, cli_code) = run_cli(&root, &data, &["impact", "src/core.rs", "README.md"], None);
    let req = json!({"v": 1, "op": "impact", "args": {"paths": ["src/core.rs", "README.md"]}});
    let (wire_out, wire_code) =
        run_cli(&root, &data, &["request"], Some(req.to_string().as_bytes()));
    assert_eq!(cli_code, 0, "stdout={cli_out}");
    assert_eq!(wire_code, 0, "stdout={wire_out}");
    assert_eq!(cli_out, wire_out, "RT4b byte-for-byte parity broken");
    let parsed: Value = serde_json::from_str(cli_out.trim()).unwrap();
    let item = &parsed["data"]["items"][0];
    for forbidden in [
        "lineBudget",
        "cacheStatus",
        "symbols",
        "callers",
        "coChanged",
        "memories",
        "gates",
    ] {
        assert!(
            item.get(forbidden).is_none(),
            "default impact must omit {forbidden}: {item}"
        );
    }
}

#[test]
fn v18_impact_blast_read_only_missing_cache_writes_zero_files() {
    let (_tmp, root, data) = build_git_fixture();
    let data_before = snapshot_tree(&data);
    let repo_before = snapshot_tree(&root);

    let (resp, code) = run_json(
        &root,
        &data,
        &["--read-only", "impact", "--blast", "--json", "src/core.rs"],
        None,
    );
    assert_eq!(code, 0, "resp={resp}");
    assert_eq!(resp["ok"], true);
    let item = &resp["data"]["items"][0];
    assert_eq!(item["path"], "src/core.rs");
    assert_eq!(item["cacheStatus"], "missing");
    assert_eq!(item["lineBudget"]["status"], "OK");
    assert_eq!(item["lineBudget"]["softLimit"], 450);
    assert_eq!(item["lineBudget"]["hardLimit"], 600);

    assert_eq!(
        snapshot_tree(&data),
        data_before,
        "--read-only impact --blast mutated ENGRAM_DATA_DIR"
    );
    assert_eq!(
        snapshot_tree(&root),
        repo_before,
        "--read-only impact --blast mutated repo"
    );
}

fn assert_full_radar_item(item: &Value) {
    assert_eq!(item["cacheStatus"], "fresh");
    let syms: Vec<&str> = item["symbols"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    assert!(syms.contains(&"compute_score"), "syms={syms:?}");
    assert!(syms.contains(&"helper_rank"), "syms={syms:?}");

    let callers = item["callers"].as_array().unwrap();
    assert!(
        callers
            .iter()
            .any(|c| c["path"] == "src/caller.rs" && c["symbol"] == "compute_score"),
        "callers={callers:?}"
    );
    assert!(
        callers.iter().any(|c| c["path"] == "tests/core_test.rs"
            && c["symbol"] == "compute_score"
            && c["isTest"] == true),
        "callers={callers:?}"
    );
    assert!(
        callers.iter().all(|c| c["path"] != "src/core.rs"),
        "self calls must be excluded: {callers:?}"
    );

    let co_changed = item["coChanged"].as_array().unwrap();
    assert!(
        co_changed
            .iter()
            .any(|c| c["path"] == "tests/core_test.rs" && c["isTest"] == true),
        "coChanged={co_changed:?}"
    );
    assert!(
        co_changed.iter().any(|c| c["path"] == "src/caller.rs"),
        "coChanged={co_changed:?}"
    );

    let mem_ids: Vec<&str> = item["memories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert!(mem_ids.contains(&"INV-BLAST-1"), "memories={mem_ids:?}");
    assert!(mem_ids.contains(&"D923"), "memories={mem_ids:?}");

    let gate_ids: Vec<&str> = item["gates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["id"].as_str().unwrap())
        .collect();
    for expected in ["tests", "cargo-clippy", "cargo-deny", "no-egress"] {
        assert!(gate_ids.contains(&expected), "gates={gate_ids:?}");
    }
}

#[test]
fn v18_impact_blast_full_radar_symbols_callers_cochange_memories_and_latency() {
    let (_tmp, root, data) = build_git_fixture();

    let (idx, code) = run_json(&root, &data, &["index", "--all"], None);
    assert_eq!(code, 0, "index failed: {idx}");
    let data_before = snapshot_tree(&data);

    let (warm, warm_code) = run_json(
        &root,
        &data,
        &["--read-only", "impact", "--blast", "src/core.rs"],
        None,
    );
    assert_eq!(warm_code, 0, "warm={warm}");

    let t0 = Instant::now();
    let (resp, code) = run_json(
        &root,
        &data,
        &["--read-only", "impact", "--blast", "src/core.rs"],
        None,
    );
    let elapsed_ms = t0.elapsed().as_millis();
    assert_eq!(code, 0, "resp={resp}");
    assert!(
        elapsed_ms < 50,
        "impact --blast took {elapsed_ms}ms (limit 50ms)"
    );
    assert_eq!(
        snapshot_tree(&data),
        data_before,
        "--read-only impact --blast with cache must write zero files"
    );
    assert_full_radar_item(&resp["data"]["items"][0]);

    write_file(
        &root,
        "src/core.rs",
        "pub fn compute_score(x: i32) -> i32 {\n    x + 99\n}\n",
    );
    let (stale_resp, stale_code) = run_json(
        &root,
        &data,
        &["--read-only", "impact", "--blast", "src/core.rs"],
        None,
    );
    assert_eq!(stale_code, 0, "stale_resp={stale_resp}");
    assert_eq!(stale_resp["data"]["items"][0]["cacheStatus"], "stale");
}

#[test]
fn v18_impact_blast_line_budget_and_path_gates() {
    let (_tmp, root, data) = build_git_fixture();

    // Create a >= 550 line Rust product file to trigger SPLIT_REQUIRED + blocker gate.
    let mut big = String::new();
    for i in 0..560 {
        big.push_str(&format!("pub const C_{i}: usize = {i};\n"));
    }
    write_file(&root, "src/big_module.rs", &big);

    // Create a file with 300 product lines + 300 inline test lines (total 600 >= 550 -> SPLIT_REQUIRED,
    // while productLines accurately reflects 300).
    let mut mixed = String::new();
    for i in 0..300 {
        mixed.push_str(&format!("pub const P_{i}: usize = {i};\n"));
    }
    mixed.push_str("#[cfg(test)]\nmod tests {\n");
    for i in 0..298 {
        mixed.push_str(&format!("    const T_{i}: usize = {i};\n"));
    }
    mixed.push_str("}\n");
    write_file(&root, "src/mixed_tests.rs", &mixed);

    let (resp, code) = run_json(
        &root,
        &data,
        &[
            "--read-only",
            "impact",
            "--blast",
            "src/big_module.rs",
            "src/mixed_tests.rs",
            "src/durable_replace_windows.rs",
            ".github/workflows/ci.yml",
        ],
        None,
    );
    assert_eq!(code, 0, "resp={resp}");
    let items = resp["data"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 4, "resp={resp}");

    // 1. big_module.rs -> SPLIT_REQUIRED + file-size-split blocker gate.
    let big_item = &items[0];
    assert_eq!(big_item["lineBudget"]["totalLines"], 560);
    assert_eq!(big_item["lineBudget"]["productLines"], 560);
    assert_eq!(big_item["lineBudget"]["headroomToHard"], 40);
    assert_eq!(big_item["lineBudget"]["status"], "SPLIT_REQUIRED");
    assert!(
        big_item["gates"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == "file-size-split" && g["severity"] == "blocker"),
        "big_item={big_item}"
    );

    // 2. mixed_tests.rs -> productLines == 300, totalLines == 601, status == SPLIT_REQUIRED.
    let mixed_item = &items[1];
    assert_eq!(mixed_item["lineBudget"]["productLines"], 300);
    assert_eq!(mixed_item["lineBudget"]["totalLines"], 601);
    assert_eq!(mixed_item["lineBudget"]["status"], "SPLIT_REQUIRED");

    // 3. durable_replace_windows.rs -> wincheck gate.
    let win_item = &items[2];
    assert!(
        win_item["gates"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == "wincheck"),
        "win_item={win_item}"
    );

    // 4. .github/workflows/ci.yml -> workflow-40-sha gate.
    let wf_item = &items[3];
    assert!(
        wf_item["gates"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == "workflow-40-sha"),
        "wf_item={wf_item}"
    );
}

#[test]
fn v18_impact_blast_non_git_repo_gracefully_empty_cochanged() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("nongit");
    let data = tmp.path().join("data");
    write_file(&root, "Cargo.toml", "[package]\nname = \"plain\"\n");
    write_file(&root, "src/lib.rs", "pub fn plain() {}\n");
    init_project(&root, &data);

    let (resp, code) = run_json(
        &root,
        &data,
        &["--read-only", "impact", "--blast", "src/lib.rs"],
        None,
    );
    assert_eq!(code, 0, "resp={resp}");
    let item = &resp["data"]["items"][0];
    assert_eq!(item["coChanged"], json!([]));
    assert_eq!(item["lineBudget"]["status"], "OK");
}
