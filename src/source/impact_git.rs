//! Bounded read-only `git log -z` co-change collector for D923 `engram impact --blast`.
//!
//! Sets `GIT_OPTIONAL_LOCKS=0`, enforces a 1 MiB byte cap and hard deadline through child exit
//! via `try_wait`, kills + reaps on timeout or cap, and implements [`Drop`] so early errors never
//! leak orphaned `git` processes.

use std::collections::BTreeMap;
use std::io::Read;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::contract::ImpactCoChange;
use crate::core::impact_blast::parse_co_changed;
use crate::source::SourceEngine;

/// Hard byte cap on `git log --name-only -z` stdout (1 MiB).
const MAX_GIT_LOG_BYTES: u64 = 1_048_576;
/// Hard ceiling on waiting for the bounded `git log` child process.
const MAX_GIT_LOG_WAIT: Duration = Duration::from_millis(40);

struct GitReadResult {
    bytes: Vec<u8>,
    capped: bool,
    io_error: bool,
    finished_at: Instant,
}

/// In-flight bounded `git log` child process collecting co-changed files in parallel with SQLite reads.
pub struct GitCoChangeHandle {
    child: Option<Child>,
    rx: Option<Receiver<GitReadResult>>,
    reader: Option<JoinHandle<()>>,
    wait_cap: Duration,
}

impl Drop for GitCoChangeHandle {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            kill_and_reap(&mut child);
        }
        // Detach reader without blocking `join()` so an inherited stdout pipe held by a
        // descendant process can never hang drop past the service deadline.
        let _ = self.rx.take();
        let _ = self.reader.take();
    }
}

impl GitCoChangeHandle {
    fn from_child(mut child: Child, max_bytes: u64, wait_cap: Duration) -> Option<Self> {
        let stdout = child.stdout.take()?;
        let (tx, rx) = mpsc::sync_channel(1);
        let reader = std::thread::spawn(move || {
            let mut buf = Vec::new();
            let io_error = stdout
                .take(max_bytes.saturating_add(1))
                .read_to_end(&mut buf)
                .is_err();
            let finished_at = Instant::now();
            let capped = (buf.len() as u64) > max_bytes;
            if capped {
                buf.truncate(usize::try_from(max_bytes).unwrap_or(usize::MAX));
            }
            let _ = tx.send(GitReadResult {
                bytes: buf,
                capped,
                io_error,
                finished_at,
            });
        });
        Some(Self {
            child: Some(child),
            rx: Some(rx),
            reader: Some(reader),
            wait_cap,
        })
    }

    /// Collects bounded NUL-delimited `git log` stdout before `deadline`, enforcing the deadline
    /// through child exit with `try_wait` and killing/reaping on timeout or byte cap.
    /// Detaches the reader thread on timeout/cap/error so an inherited descendant stdout fd
    /// never blocks past the deadline. Returns `(co_changed_map, truncated)`.
    pub fn finish(
        mut self,
        target_paths: &[String],
        deadline: Instant,
    ) -> (BTreeMap<String, Vec<ImpactCoChange>>, bool) {
        let (Some(mut child), Some(rx), reader) =
            (self.child.take(), self.rx.take(), self.reader.take())
        else {
            return (empty_co_changed(target_paths), true);
        };
        let now = Instant::now();
        if now >= deadline {
            kill_and_reap(&mut child);
            drop(rx);
            drop(reader);
            return (empty_co_changed(target_paths), true);
        }
        let wait_until = (now + self.wait_cap).min(deadline);
        let recv_wait = wait_until.saturating_duration_since(Instant::now());

        let Ok(res) = rx.recv_timeout(recv_wait) else {
            kill_and_reap(&mut child);
            drop(rx);
            drop(reader); // Detach without blocking join on descendant-held pipe.
            return (empty_co_changed(target_paths), true);
        };

        if res.finished_at > wait_until {
            kill_and_reap(&mut child);
            drop(rx);
            drop(reader);
            return (empty_co_changed(target_paths), true);
        }

        if res.capped {
            kill_and_reap(&mut child);
            drop(rx);
            drop(reader);
            let complete_prefix = truncate_to_last_commit_boundary(&res.bytes);
            return (parse_co_changed(complete_prefix, target_paths), true);
        }

        if res.io_error {
            kill_and_reap(&mut child);
            drop(rx);
            drop(reader);
            return (empty_co_changed(target_paths), true);
        }

        match wait_child_until(&mut child, wait_until) {
            Some(status) if status.success() => {
                // Both EOF and child exit completed before `wait_until`; join cleanly.
                if let Some(handle) = reader {
                    let _ = handle.join();
                }
                (parse_co_changed(&res.bytes, target_paths), false)
            }
            Some(_) | None => {
                drop(reader);
                (empty_co_changed(target_paths), true)
            }
        }
    }
}

impl SourceEngine {
    /// Spawns one bounded read-only `git log -n 200 --no-renames --full-diff --format=%x1e --name-only -z`
    /// process covering all confined target paths. Returns `None` outside a git repo or on spawn failure.
    #[must_use]
    pub fn start_co_changed(&self, paths: &[String]) -> Option<GitCoChangeHandle> {
        if self.git.git_dir.is_none() || paths.is_empty() {
            return None;
        }
        let mut cmd = Command::new("git");
        cmd.arg("-C")
            .arg(self.root.path())
            .arg("--no-pager")
            .args([
                "log",
                "-n",
                "200",
                "--no-renames",
                "--full-diff",
                "--format=%x1e",
                "--name-only",
                "-z",
                "--",
            ])
            .args(paths)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let child = cmd.spawn().ok()?;
        GitCoChangeHandle::from_child(child, MAX_GIT_LOG_BYTES, MAX_GIT_LOG_WAIT)
    }
}

/// Returns an empty `coChanged` entry per requested target path.
#[must_use]
pub fn empty_co_changed(target_paths: &[String]) -> BTreeMap<String, Vec<ImpactCoChange>> {
    target_paths
        .iter()
        .map(|p| (p.clone(), Vec::new()))
        .collect()
}

fn kill_and_reap(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn wait_child_until(child: &mut Child, wait_until: Instant) -> Option<ExitStatus> {
    loop {
        if Instant::now() >= wait_until {
            kill_and_reap(child);
            return None;
        }
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) => {
                let rem = wait_until.saturating_duration_since(Instant::now());
                if rem.is_zero() {
                    kill_and_reap(child);
                    return None;
                }
                std::thread::sleep(rem.min(Duration::from_millis(1)));
            }
            Err(_) => {
                kill_and_reap(child);
                return None;
            }
        }
    }
}

/// Drops the trailing partial commit block (starting at the last `\x1e\0` marker) when stdout
/// was truncated by the 1 MiB cap, preserving every complete commit block before it.
fn truncate_to_last_commit_boundary(bytes: &[u8]) -> &[u8] {
    if bytes.len() < 2 {
        return &[];
    }
    for i in (0..=bytes.len() - 2).rev() {
        if bytes[i] == 0x1e && bytes[i + 1] == 0 {
            return &bytes[..i];
        }
    }
    &[]
}

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "unit tests for bounded subprocess timeouts, drop cleanup, and byte-cap truncation"
)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn early_stdout_close_then_hang_is_killed_within_deadline_and_marked_truncated() {
        let child = Command::new("sh")
            .args([
                "-c",
                "printf '\\036\\0\\nsrc/a.rs\\0src/b.rs\\0'; exec 1>&-; sleep 10",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let handle = GitCoChangeHandle::from_child(child, 4096, Duration::from_millis(35)).unwrap();
        let targets = vec!["src/a.rs".to_owned()];
        let t0 = Instant::now();
        let (map, truncated) = handle.finish(&targets, Instant::now() + Duration::from_secs(5));
        let elapsed = t0.elapsed();
        assert!(
            truncated,
            "hanging child after stdout EOF must be truncated"
        );
        assert!(map["src/a.rs"].is_empty());
        assert!(
            elapsed < Duration::from_millis(500),
            "must not block on hanging child (took {elapsed:?})"
        );
    }

    #[cfg(unix)]
    #[test]
    fn byte_cap_kills_child_marks_truncated_and_keeps_complete_commits() {
        let child = Command::new("sh")
            .args([
                "-c",
                "printf '\\036\\0\\nsrc/a.rs\\0src/b.rs\\0\\036\\0\\nsrc/a.rs\\0src/cccccccccccccccccccccccccccccccccccc.rs\\0'; sleep 10",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let handle = GitCoChangeHandle::from_child(child, 40, Duration::from_secs(2)).unwrap();
        let targets = vec!["src/a.rs".to_owned()];
        let t0 = Instant::now();
        let (map, truncated) = handle.finish(&targets, Instant::now() + Duration::from_secs(5));
        assert!(truncated, "exceeding byte cap must mark truncated");
        assert!(
            t0.elapsed() < Duration::from_millis(500),
            "exceeding byte cap must kill child without waiting"
        );
        assert_eq!(map["src/a.rs"].len(), 1);
        assert_eq!(map["src/a.rs"][0].path, "src/b.rs");
    }

    #[cfg(unix)]
    #[test]
    fn silent_timeout_kills_child_and_marks_truncated() {
        let child = Command::new("sh")
            .args(["-c", "sleep 10"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let handle = GitCoChangeHandle::from_child(child, 4096, Duration::from_millis(30)).unwrap();
        let targets = vec!["src/a.rs".to_owned()];
        let t0 = Instant::now();
        let (map, truncated) = handle.finish(&targets, Instant::now() + Duration::from_secs(5));
        assert!(truncated);
        assert!(map["src/a.rs"].is_empty());
        assert!(t0.elapsed() < Duration::from_millis(500));
    }

    #[cfg(unix)]
    #[test]
    fn dropping_live_handle_kills_and_reaps_child_promptly() {
        let child = Command::new("sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        let handle = GitCoChangeHandle::from_child(child, 4096, Duration::from_secs(5)).unwrap();
        let t0 = Instant::now();
        drop(handle);
        assert!(
            t0.elapsed() < Duration::from_millis(500),
            "dropping handle must kill and reap promptly"
        );
        // On Linux, a reaped process disappears from /proc/<pid> immediately.
        #[cfg(target_os = "linux")]
        assert!(
            !std::path::Path::new(&format!("/proc/{pid}")).exists(),
            "child pid {pid} must be reaped, not alive or zombie"
        );
    }

    #[cfg(unix)]
    #[test]
    fn grandchild_holding_stdout_open_never_blocks_timeout_finish_or_drop() {
        // Grandchild inherits stdout fd 1 and sleeps 5s; direct child also sleeps 5s.
        // Neither timeout `finish()` nor early `Drop` may block waiting for the grandchild pipe.
        let child_timeout = Command::new("sh")
            .args(["-c", "(sleep 5) & printf '\\036\\0\\nsrc/a.rs\\0'; sleep 5"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let handle_timeout =
            GitCoChangeHandle::from_child(child_timeout, 4096, Duration::from_millis(35)).unwrap();
        let targets = vec!["src/a.rs".to_owned()];
        let t0 = Instant::now();
        let (map, truncated) =
            handle_timeout.finish(&targets, Instant::now() + Duration::from_secs(5));
        assert!(truncated);
        assert!(map["src/a.rs"].is_empty());
        assert!(
            t0.elapsed() < Duration::from_millis(300),
            "timeout finish blocked on grandchild stdout (took {:?})",
            t0.elapsed()
        );

        let child_drop = Command::new("sh")
            .args(["-c", "(sleep 5) & sleep 5"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let handle_drop =
            GitCoChangeHandle::from_child(child_drop, 4096, Duration::from_secs(5)).unwrap();
        let t1 = Instant::now();
        drop(handle_drop);
        assert!(
            t1.elapsed() < Duration::from_millis(300),
            "Drop blocked on grandchild stdout (took {:?})",
            t1.elapsed()
        );
    }

    #[cfg(unix)]
    #[test]
    fn queued_result_past_deadline_is_marked_truncated() {
        let child = Command::new("sh")
            .args(["-c", "printf '\\036\\0\\nsrc/a.rs\\0src/b.rs\\0'"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let handle = GitCoChangeHandle::from_child(child, 4096, Duration::from_secs(2)).unwrap();
        // Wait so the child exits and queues its result in the channel before `finish()` runs.
        std::thread::sleep(Duration::from_millis(30));
        let targets = vec!["src/a.rs".to_owned()];
        let expired = Instant::now()
            .checked_sub(Duration::from_millis(1))
            .unwrap_or_else(Instant::now);
        let (map, truncated) = handle.finish(&targets, expired);
        assert!(
            truncated,
            "queued result observed after deadline must be marked truncated"
        );
        assert!(map["src/a.rs"].is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn clean_nul_output_returns_not_truncated() {
        let child = Command::new("sh")
            .args(["-c", "printf '\\036\\0\\nsrc/a.rs\\0src/b.rs\\0'"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let handle = GitCoChangeHandle::from_child(child, 4096, Duration::from_secs(2)).unwrap();
        let targets = vec!["src/a.rs".to_owned()];
        let (map, truncated) = handle.finish(&targets, Instant::now() + Duration::from_secs(5));
        assert!(!truncated);
        assert_eq!(map["src/a.rs"].len(), 1);
        assert_eq!(map["src/a.rs"][0].path, "src/b.rs");
    }
}
