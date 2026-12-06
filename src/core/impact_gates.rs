//! Pure deterministic path-to-gate recipes for D923 `engram impact --blast`.
//!
//! Zero SQL, filesystem, git subprocess, harness names, or system clock access.

use crate::contract::{ImpactGate, ImpactGateSeverity, ImpactLineBudget, LineBudgetStatus};

/// Soft product-line threshold (`AGENTS.md` size gate).
pub const SOFT_LINE_LIMIT: usize = 450;
/// Threshold at or above which a file is flagged `SPLIT_REQUIRED`.
pub const SPLIT_THRESHOLD: usize = 550;
/// Hard product-line cap (`AGENTS.md` size gate).
pub const HARD_LINE_LIMIT: usize = 600;

/// Computes `ImpactLineBudget` purely from file path and UTF-8 text.
///
/// For Rust (`.rs`) files, `product_lines` stops at the first top-level inline `#[cfg(test)]`
/// `mod ...` declaration (ignoring standalone `#[cfg(test)]` items such as `thread_local!` before
/// product code). `status` is:
/// - `SPLIT_REQUIRED` when `product_lines >= 550 || total_lines >= 550`
/// - `WATCH` when `product_lines >= 450 || total_lines >= 450`
/// - `OK` otherwise.
#[must_use]
pub fn compute_line_budget(path: &str, text: &str) -> ImpactLineBudget {
    let lines: Vec<&str> = text.lines().collect();
    let total_lines = lines.len();
    let product_lines = if path.ends_with(".rs") {
        find_rust_inline_test_mod_line(&lines).unwrap_or(total_lines)
    } else {
        total_lines
    };
    let hard_i64 = i64::try_from(HARD_LINE_LIMIT).unwrap_or(600);
    let prod_i64 = i64::try_from(product_lines).unwrap_or(i64::MAX);
    let headroom_to_hard = hard_i64.saturating_sub(prod_i64);
    let status = if product_lines >= SPLIT_THRESHOLD || total_lines >= SPLIT_THRESHOLD {
        LineBudgetStatus::SplitRequired
    } else if product_lines >= SOFT_LINE_LIMIT || total_lines >= SOFT_LINE_LIMIT {
        LineBudgetStatus::Watch
    } else {
        LineBudgetStatus::Ok
    };
    ImpactLineBudget {
        total_lines,
        product_lines,
        soft_limit: SOFT_LINE_LIMIT,
        hard_limit: HARD_LINE_LIMIT,
        headroom_to_hard,
        status,
    }
}

fn find_rust_inline_test_mod_line(lines: &[&str]) -> Option<usize> {
    lines.iter().enumerate().find_map(|(i, raw)| {
        let is_top_cfg_test = raw.starts_with("#[cfg(test)]") || raw.starts_with("#[cfg(all(test,");
        (is_top_cfg_test && cfg_test_attaches_to_mod(lines, i)).then_some(i)
    })
}

fn cfg_test_attaches_to_mod(lines: &[&str], start: usize) -> bool {
    let mut j = start + 1;
    let mut attr_depth: usize = 0;
    while j < lines.len() {
        let trimmed = lines[j].trim();
        if attr_depth > 0 {
            attr_depth = update_bracket_depth(attr_depth, trimmed);
            j += 1;
            continue;
        }
        if trimmed.is_empty() || trimmed.starts_with("//") {
            j += 1;
            continue;
        }
        if trimmed.starts_with("#[") {
            attr_depth = update_bracket_depth(0, trimmed);
            j += 1;
            continue;
        }
        return trimmed.starts_with("mod ")
            || trimmed.starts_with("pub mod ")
            || trimmed.starts_with("pub(crate) mod ")
            || trimmed.starts_with("pub(super) mod ");
    }
    false
}

fn update_bracket_depth(mut depth: usize, line: &str) -> usize {
    for ch in line.chars() {
        match ch {
            '[' => depth = depth.saturating_add(1),
            ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    depth
}

/// Pure input signals for deterministic path-to-gate recipe calculation.
#[derive(Debug, Clone, Copy)]
pub struct GateContext<'a> {
    pub path: &'a str,
    pub ecosystem: Option<&'a str>,
    pub commands: &'a [String],
    pub line_budget: Option<&'a ImpactLineBudget>,
    pub has_no_egress_sentinel: bool,
    pub has_cargo_deny_toml: bool,
    pub has_wincheck_script: bool,
}

/// Computes deterministic pre-flight verification gates purely from path, ecosystem, line budget,
/// and repo sentinel flags.
#[must_use]
pub fn compute_gates(ctx: &GateContext<'_>) -> Vec<ImpactGate> {
    let mut gates = Vec::new();
    let lower = ctx.path.to_ascii_lowercase();

    push_line_budget_gate(&mut gates, ctx.line_budget);

    for cmd in ctx.commands {
        gates.push(ImpactGate {
            id: "tests".to_owned(),
            severity: ImpactGateSeverity::Required,
            reason: "Run targeted package/file tests".to_owned(),
            command: Some(cmd.clone()),
        });
    }

    let is_rust = ctx.ecosystem == Some("cargo")
        || lower.ends_with(".rs")
        || lower.ends_with("cargo.toml")
        || lower.ends_with("cargo.lock");
    if is_rust {
        push_rust_gates(&mut gates, &lower, ctx);
    } else if lower.ends_with("deny.toml") {
        gates.push(cargo_deny_gate());
    }

    if is_windows_platform_path(&lower) {
        let cmd = if ctx.has_wincheck_script {
            "./wincheck.sh"
        } else {
            "wincheck.sh"
        };
        gates.push(ImpactGate {
            id: "wincheck".to_owned(),
            severity: ImpactGateSeverity::Required,
            reason: "Windows/platform-specific path modified; run Windows verification gate"
                .to_owned(),
            command: Some(cmd.to_owned()),
        });
    }

    if is_github_workflow_path(&lower) {
        gates.push(ImpactGate {
            id: "workflow-40-sha".to_owned(),
            severity: ImpactGateSeverity::Required,
            reason: "GitHub workflow/action modified; verify all external uses: are pinned to 40-char SHAs"
                .to_owned(),
            command: Some("rg -n 'uses:' .github/workflows/".to_owned()),
        });
    }

    if ctx.has_no_egress_sentinel {
        gates.push(ImpactGate {
            id: "no-egress".to_owned(),
            severity: ImpactGateSeverity::Required,
            reason: ".engram/no-egress sentinel present; enforce zero outbound HTTP/LLM/telemetry"
                .to_owned(),
            command: Some("DECIDE_OFFLINE=1".to_owned()),
        });
    }

    if !is_rust
        && (ctx.ecosystem == Some("python") || lower.ends_with(".py"))
        && ctx.commands.is_empty()
    {
        gates.push(ImpactGate {
            id: "python-test".to_owned(),
            severity: ImpactGateSeverity::Required,
            reason: "Run Python unit tests".to_owned(),
            command: Some("python3 -m unittest".to_owned()),
        });
    }

    if lower.ends_with(".sh") && is_safe_shell_operand(ctx.path) {
        gates.push(ImpactGate {
            id: "shell-syntax".to_owned(),
            severity: ImpactGateSeverity::Required,
            reason: "Check POSIX/bash script syntax".to_owned(),
            command: Some(format!("bash -n {}", ctx.path)),
        });
    }

    gates
}

fn push_line_budget_gate(gates: &mut Vec<ImpactGate>, line_budget: Option<&ImpactLineBudget>) {
    let Some(budget) = line_budget else {
        return;
    };
    match budget.status {
        LineBudgetStatus::SplitRequired => gates.push(ImpactGate {
            id: "file-size-split".to_owned(),
            severity: ImpactGateSeverity::Blocker,
            reason: format!(
                "SPLIT_REQUIRED: {} product lines ({} total) >= {} threshold (hard cap {})",
                budget.product_lines, budget.total_lines, SPLIT_THRESHOLD, HARD_LINE_LIMIT
            ),
            command: None,
        }),
        LineBudgetStatus::Watch => gates.push(ImpactGate {
            id: "file-size-watch".to_owned(),
            severity: ImpactGateSeverity::Warning,
            reason: format!(
                "WATCH: {} product lines ({} total) >= {} soft limit ({} headroom to {})",
                budget.product_lines,
                budget.total_lines,
                SOFT_LINE_LIMIT,
                budget.headroom_to_hard,
                HARD_LINE_LIMIT
            ),
            command: None,
        }),
        LineBudgetStatus::Ok => {}
    }
}

fn push_rust_gates(gates: &mut Vec<ImpactGate>, lower: &str, ctx: &GateContext<'_>) {
    gates.push(ImpactGate {
        id: "cargo-fmt".to_owned(),
        severity: ImpactGateSeverity::Required,
        reason: "Check Rust formatting".to_owned(),
        command: Some("cargo fmt --all -- --check".to_owned()),
    });
    gates.push(ImpactGate {
        id: "cargo-clippy".to_owned(),
        severity: ImpactGateSeverity::Required,
        reason: "Lint all Rust targets with warnings denied".to_owned(),
        command: Some("cargo clippy --all-targets -- -D warnings".to_owned()),
    });
    if ctx.commands.is_empty() {
        gates.push(ImpactGate {
            id: "cargo-nextest".to_owned(),
            severity: ImpactGateSeverity::Required,
            reason: "Run Rust test suite".to_owned(),
            command: Some("cargo nextest run".to_owned()),
        });
    }
    if ctx.has_cargo_deny_toml
        || lower.ends_with("cargo.toml")
        || lower.ends_with("cargo.lock")
        || lower.ends_with("deny.toml")
    {
        gates.push(cargo_deny_gate());
    }
}

fn cargo_deny_gate() -> ImpactGate {
    ImpactGate {
        id: "cargo-deny".to_owned(),
        severity: ImpactGateSeverity::Required,
        reason: "Verify dependency advisories, licenses, and bans".to_owned(),
        command: Some("cargo deny check".to_owned()),
    }
}

fn is_windows_platform_path(lower: &str) -> bool {
    if lower.ends_with(".ps1") || lower.ends_with(".bat") || lower.ends_with(".cmd") {
        return true;
    }
    lower.contains("windows")
        || lower.contains("win32")
        || lower.contains("wincheck")
        || lower.contains("ntfs")
        || lower.contains("/win_")
        || lower.starts_with("win_")
        || lower.contains("_win.")
        || lower.contains("os_compat")
        || lower
            .split('/')
            .any(|seg| seg == "platform" || seg == "wsl")
}

fn is_github_workflow_path(lower: &str) -> bool {
    (lower.starts_with(".github/workflows/")
        && (lower.ends_with(".yml") || lower.ends_with(".yaml")))
        || lower.starts_with(".github/actions/")
}

fn is_safe_shell_operand(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('-')
        && path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '/' | '-'))
}
