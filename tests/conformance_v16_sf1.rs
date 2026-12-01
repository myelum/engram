//! Engram v1.6 SF1 conformance: `engram ticket ready|show|new|set|link|unlink` wraps `ready`,
//! `inspect` and `commit` (D7: `ticket` is an advertised verb).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "end-to-end CLI conformance tests"
)]

use std::process::Command;

use serde_json::Value;
use tempfile::TempDir;

/// Captured process result.
#[derive(Debug, PartialEq, Eq)]
struct Run {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

struct Project {
    root: TempDir,
    data: TempDir,
}

impl Project {
    fn init() -> Self {
        let project = Self {
            root: TempDir::new().unwrap(),
            data: TempDir::new().unwrap(),
        };
        project.ok(&["init"]);
        project
    }

    fn run(&self, args: &[&str]) -> Run {
        let out = Command::new(env!("CARGO_BIN_EXE_engram"))
            .env("ENGRAM_DATA_DIR", self.data.path().join("engram-data"))
            .arg("--root")
            .arg(self.root.path())
            .args(args)
            .output()
            .unwrap();
        Run {
            code: out.status.code(),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        }
    }

    fn ok(&self, args: &[&str]) -> Value {
        let run = self.run(args);
        assert_eq!(run.code, Some(0), "{args:?}: {run:?}");
        serde_json::from_str(&run.stdout).unwrap()
    }

    /// Runs a refused command and returns its error object.
    fn error(&self, args: &[&str]) -> Value {
        let run = self.run(args);
        assert_ne!(run.code, Some(0), "{args:?}: {run:?}");
        let envelope: Value = serde_json::from_str(&run.stdout).unwrap();
        assert_eq!(envelope["ok"], false, "{args:?}: {envelope}");
        envelope["error"].clone()
    }

    fn head(&self) -> String {
        self.ok(&["status"])["data"]["head"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn ready_ids(&self) -> Vec<String> {
        self.ok(&["ticket", "ready"])["data"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_owned())
            .collect()
    }

    /// The `ticket` spelling and the op it wraps give the same bytes. `inspect` carries a
    /// wall-clock `observedAt`, so a pair that straddles a second boundary is run again.
    fn assert_same(&self, ticket: &[&str], wrapped: &[&str]) {
        let mut pair = (self.run(ticket), self.run(wrapped));
        for _ in 0..4 {
            if pair.0 == pair.1 {
                break;
            }
            pair = (self.run(ticket), self.run(wrapped));
        }
        assert_eq!(pair.0, pair.1, "{ticket:?} differs from {wrapped:?}");
        assert_eq!(pair.0.code, Some(0), "{ticket:?}: {:?}", pair.0);
    }

    /// Epic `E1` with stories `S1` (priority 2) and `S2` (priority 1); `ready` lists the higher
    /// priority first.
    fn seed_epic_and_stories(&self) {
        self.ok(&["ticket", "new", "E1", "--kind", "epic", "--title", "Epic"]);
        for (id, priority) in [("S1", "2"), ("S2", "1")] {
            self.ok(&[
                "ticket",
                "new",
                id,
                "--title",
                id,
                "--epic",
                "E1",
                "--status",
                "todo",
                "--priority",
                priority,
            ]);
        }
    }
}

#[test]
fn v16_ticket_verb_roundtrip() {
    let p = Project::init();
    p.seed_epic_and_stories();
    assert_eq!(p.ready_ids(), ["S1", "S2"]);

    let linked = p.ok(&["ticket", "link", "S2", "S1"]);
    assert_eq!(linked["data"]["applied"]["edgesAdded"], 1, "{linked}");
    assert_eq!(p.ready_ids(), ["S1"]);

    // `--kind` defaults to story.
    let shown = p.ok(&["ticket", "show", "S2"]);
    let item = &shown["data"]["item"];
    assert_eq!(item["kind"], "story", "{shown}");
    assert_eq!(item["blocked"], true, "{shown}");
    assert_eq!(item["requires"][0]["id"], "S1", "{shown}");

    p.assert_same(&["ticket", "ready"], &["ready"]);
    p.assert_same(
        &["ticket", "ready", "--limit", "1"],
        &["ready", "--limit", "1"],
    );
    p.assert_same(
        &["--budget-bytes", "4000", "ticket", "show", "S2"],
        &[
            "--budget-bytes",
            "4000",
            "inspect",
            "--kind",
            "ticket",
            "--id",
            "S2",
            "--view",
            "story",
        ],
    );

    let doing = p.ok(&[
        "ticket", "set", "S1", "--status", "doing", "--owner", "admin",
    ]);
    assert_eq!(doing["data"]["applied"]["tickets"][0]["action"], "patch");
    p.ok(&[
        "ticket",
        "set",
        "S1",
        "--status",
        "done",
        "--acceptance",
        "shipped",
        "--title",
        "First story",
        "--priority",
        "0",
    ]);
    let done = p.ok(&["ticket", "show", "S1"]);
    let item = &done["data"]["item"];
    for (field, value) in [
        ("status", "done"),
        ("owner", "admin"),
        ("acceptance", "shipped"),
        ("title", "First story"),
    ] {
        assert_eq!(item[field], value, "{field}: {done}");
    }
    assert_eq!(item["priority"], 0, "{done}");
    assert_eq!(p.ready_ids(), ["S2"]);

    let unlinked = p.ok(&["ticket", "unlink", "S2", "S1"]);
    assert_eq!(unlinked["data"]["applied"]["edgesRemoved"], 1, "{unlinked}");
    let free = p.ok(&["ticket", "show", "S2"]);
    assert_eq!(free["data"]["item"]["requires"], serde_json::json!([]));

    let log = p.ok(&["history", "--limit", "1"]);
    assert!(
        log.to_string().contains("ticket unlink S2 S1"),
        "commit message: {log}"
    );
}

#[test]
fn v16_ticket_writes_are_refused_under_read_only() {
    let p = Project::init();
    p.seed_epic_and_stories();
    let head = p.head();
    for args in [
        &["ticket", "new", "E2", "--kind", "epic", "--title", "No"][..],
        &["ticket", "set", "S1", "--title", "No"],
        &["ticket", "link", "S2", "S1"],
        &["ticket", "unlink", "S2", "S1"],
    ] {
        let mut read_only = vec!["--read-only"];
        read_only.extend_from_slice(args);
        let error = p.error(&read_only);
        assert_eq!(error["code"], "permission_denied", "{args:?}: {error}");
    }
    assert_eq!(p.head(), head, "a refused write moves no HEAD");
    p.ok(&["--read-only", "ticket", "ready"]);
    p.ok(&["--read-only", "ticket", "show", "S1"]);
}

#[test]
fn v16_ticket_invalid_writes_commit_nothing() {
    let p = Project::init();
    p.seed_epic_and_stories();
    let head = p.head();
    for (args, code) in [
        (
            &["ticket", "new", "S3", "--title", "No epic"][..],
            "invalid_input",
        ),
        (
            &[
                "ticket",
                "new",
                "S3",
                "--title",
                "No status",
                "--epic",
                "E1",
            ],
            "invalid_input",
        ),
        (
            &["ticket", "new", "S3", "--title", "T", "--kind", "task"],
            "invalid_input",
        ),
        (
            &["ticket", "set", "S1", "--status", "later"],
            "invalid_input",
        ),
        (&["ticket", "set", "S1"], "invalid_input"),
        (&["ticket", "set", "S9", "--title", "Missing"], "not_found"),
        (
            &["ticket", "set", "S1", "--status", "done"],
            "invalid_transition",
        ),
        (&["ticket", "link", "S1", "S1"], "cycle_detected"),
        (&["ticket", "show", "S9"], "not_found"),
    ] {
        let error = p.error(args);
        assert_eq!(error["code"], code, "{args:?}: {error}");
    }
    assert_eq!(p.head(), head, "a refused write moves no HEAD");
}

#[test]
fn v16_ticket_new_refuses_an_existing_id() {
    let p = Project::init();
    p.seed_epic_and_stories();
    p.ok(&[
        "ticket", "set", "S1", "--status", "doing", "--owner", "admin",
    ]);
    let head = p.head();
    for args in [
        &[
            "ticket",
            "new",
            "S1",
            "--title",
            "Again",
            "--epic",
            "E1",
            "--status",
            "todo",
            "--priority",
            "3",
        ][..],
        &["ticket", "new", "E1", "--kind", "epic", "--title", "Again"],
        &["ticket", "new", "E1", "--title", "Other kind"],
    ] {
        let error = p.error(args);
        assert_eq!(error["code"], "invalid_transition", "{args:?}: {error}");
        let message = error["message"].as_str().unwrap();
        assert!(message.contains("ticket set"), "{args:?}: {error}");
    }
    assert_eq!(p.head(), head, "a refused write moves no HEAD");
    let kept = p.ok(&["ticket", "show", "S1"]);
    assert_eq!(kept["data"]["item"]["status"], "doing", "{kept}");
    assert_eq!(kept["data"]["item"]["owner"], "admin", "{kept}");
}

#[test]
fn v16_ticket_show_shows_an_epic() {
    let p = Project::init();
    p.seed_epic_and_stories();
    let shown = p.ok(&["--read-only", "ticket", "show", "E1"]);
    assert_eq!(shown["data"]["item"]["kind"], "epic", "{shown}");
    p.assert_same(
        &["ticket", "show", "E1"],
        &["inspect", "--kind", "ticket", "--id", "E1"],
    );
}
