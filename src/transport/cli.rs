//! Command-line transport entrypoint.

use std::process::ExitCode;

/// Runs the `engram` CLI and returns the stable process exit code.
#[must_use]
pub fn run() -> ExitCode {
    ExitCode::SUCCESS
}
