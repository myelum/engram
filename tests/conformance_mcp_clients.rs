//! Real-client MCP conformance: replays captured Claude Code and Codex stdio transcripts and checks
//! that strict-parser rejections still answer the request's `id`.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "integration test helpers may panic on failure"
)]

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};
use tempfile::TempDir;

const INITIALIZE: &[u8] = b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"test\"}}}\n";
const INITIALIZED: &[u8] = b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n";

struct Mcp {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    _tmp: TempDir,
}

impl Mcp {
    /// Initializes a fresh registered root and launches read-only `engram mcp` against it.
    fn launch() -> Self {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("proj");
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&root).unwrap();
        let init = engram(&root, &data).arg("init").output().unwrap();
        assert!(init.status.success(), "init must succeed: {init:?}");
        let mut child = engram(&root, &data)
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            stdout,
            _tmp: tmp,
        }
    }

    fn write(&mut self, raw: &[u8]) {
        self.stdin.write_all(raw).unwrap();
        self.stdin.flush().unwrap();
    }

    fn request(&mut self, raw: &[u8]) -> Value {
        self.write(raw);
        let mut line = String::new();
        self.stdout.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap_or_else(|e| panic!("reply is not JSON ({e}): {line:?}"))
    }

    fn ready() -> Self {
        let mut mcp = Self::launch();
        assert!(mcp.request(INITIALIZE)["result"].is_object());
        mcp.write(INITIALIZED);
        mcp
    }

    fn close(self) {
        drop(self.stdin);
        let mut child = self.child;
        assert!(
            child.wait().unwrap().success(),
            "mcp must exit cleanly on EOF"
        );
    }
}

fn engram(root: &Path, data: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_engram"));
    cmd.env("ENGRAM_DATA_DIR", data)
        .arg("--root")
        .arg(root)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd
}

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/mcp")
        .join(name)
}

/// Replays every captured frame and returns `(request, reply)` pairs for frames carrying an `id`.
fn replay(name: &str) -> Vec<(Value, Value)> {
    let text = std::fs::read_to_string(fixture(name)).unwrap();
    let mut mcp = Mcp::launch();
    let mut pairs = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let request: Value = serde_json::from_str(line).unwrap();
        let raw = format!("{line}\n");
        if request.get("id").is_some() {
            let reply = mcp.request(raw.as_bytes());
            assert_eq!(
                reply["id"], request["id"],
                "reply must echo the id: {reply}"
            );
            pairs.push((request, reply));
        } else {
            mcp.write(raw.as_bytes());
        }
    }
    mcp.close();
    pairs
}

fn assert_every_request_answered(pairs: &[(Value, Value)]) {
    for (request, reply) in pairs {
        if request["method"] == "server/discover" {
            assert_eq!(reply["error"]["code"], -32601, "{reply}");
            continue;
        }
        assert!(
            reply["result"].is_object(),
            "{} must succeed: {reply}",
            request["method"]
        );
    }
}

fn tools_list_names(reply: &Value) -> Vec<&str> {
    reply["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect()
}

#[test]
fn mcp_replays_claude_code_transcript() {
    let pairs = replay("claude-code-2.1.332.jsonl");
    assert_every_request_answered(&pairs);
    let first_page = &pairs.iter().find(|(r, _)| r["id"] == 1).unwrap().1;
    assert!(
        first_page["result"]["nextCursor"].is_null(),
        "all tools fit one page"
    );
    assert!(tools_list_names(first_page).contains(&"engram_boot"));
    let boot = &pairs.iter().find(|(r, _)| r["id"] == 3).unwrap().1;
    assert_eq!(boot["result"]["isError"], false, "{boot}");
}

#[test]
fn mcp_replays_codex_transcript() {
    let pairs = replay("codex-0.172.0.jsonl");
    assert_every_request_answered(&pairs);
    let list = &pairs.iter().find(|(r, _)| r["id"] == 1).unwrap().1;
    assert_eq!(tools_list_names(list).len(), 14, "{list}");
}

#[test]
fn mcp_float_frame_error_keeps_request_id() {
    let mut mcp = Mcp::ready();
    let float = mcp.request(b"{\"jsonrpc\":\"2.0\",\"id\":9,\"method\":\"tools/call\",\"params\":{\"name\":\"engram_recall\",\"arguments\":{\"args\":{\"query\":\"x\",\"limit\":2.0}}}}\n");
    assert_eq!(float["id"], 9, "{float}");
    assert_eq!(float["error"]["code"], -32600);
    assert!(!float["error"]["message"].as_str().unwrap().contains("2.0"));

    let dup = mcp.request(b"{\"jsonrpc\":\"2.0\",\"id\":\"req-a\",\"method\":\"tools/call\",\"params\":{\"name\":\"engram_boot\",\"arguments\":{\"args\":{},\"args\":{}}}}\n");
    assert_eq!(dup["id"], "req-a", "{dup}");
    assert_eq!(dup["error"]["code"], -32600);
    mcp.close();
}

#[test]
fn mcp_unrecoverable_id_keeps_null_parse_error() {
    let mut mcp = Mcp::ready();
    let long_id = "x".repeat(70);
    let oversized = format!(
        "{{\"jsonrpc\":\"2.0\",\"id\":\"{long_id}\",\"method\":\"ping\",\"params\":{{\"n\":1.5}}}}\n"
    );
    for raw in [
        oversized.as_bytes(),
        b"{\"jsonrpc\":\"2.0\",\"id\":1,\"id\":2,\"method\":\"ping\",\"params\":{\"n\":1.5}}\n",
        b"{\"jsonrpc\":\"2.0\",\"id\":1.0,\"method\":\"ping\"}\n",
        b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\n",
    ] {
        let reply = mcp.request(raw);
        assert!(reply["id"].is_null(), "{reply}");
        assert_eq!(reply["error"]["code"], -32700, "{reply}");
    }
    mcp.close();
}

#[test]
fn mcp_meta_is_ignored_but_other_params_stay_strict() {
    let mut mcp = Mcp::launch();
    let init = mcp.request(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"t\"},\"_meta\":{},\"futureField\":true}}\n");
    assert!(init["result"].is_object(), "{init}");
    mcp.write(INITIALIZED);
    let ping = mcp.request(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\",\"params\":{\"_meta\":{\"progressToken\":1}}}\n");
    assert_eq!(ping["result"], json!({}));
    let old_cursor = mcp.request(b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{\"cursor\":\"10\",\"_meta\":{}}}\n");
    assert_eq!(tools_list_names(&old_cursor).len(), 4, "{old_cursor}");

    let rejected: [&[u8]; 4] = [
        b"{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/list\",\"params\":{\"extra\":1}}\n",
        b"{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"engram_boot\",\"arguments\":{},\"task\":{}}}\n",
        b"{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"tools/call\",\"params\":{\"name\":\"engram_boot\",\"arguments\":{\"_meta\":{}}}}\n",
        b"{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"engram_boot\",\"arguments\":{\"args\":{\"_meta\":{}}}}}\n",
    ];
    for raw in rejected {
        let reply = mcp.request(raw);
        assert_eq!(reply["error"]["code"], -32602, "{reply}");
    }
    let envelope =
        mcp.request(b"{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"ping\",\"_meta\":{}}\n");
    assert_eq!(envelope["error"]["code"], -32600, "{envelope}");
    mcp.close();
}
