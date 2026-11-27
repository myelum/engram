//! Thin binary entrypoint delegating to CLI or stdio MCP transport.

use std::process::ExitCode;

fn main() -> ExitCode {
    engram::transport::cli::run()
}
