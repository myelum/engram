//! Pure drift evaluation and budget-packed assembly for `engram resume --story ID`.
//! Zero SQL, filesystem, harness names, or system clock access.

use std::collections::BTreeMap;

use crate::contract::{
    BootHotItem, DependencyChange, DomainError, DriftStatus, EffectiveBudget, EnvelopeOk,
    ErrorCode, ErrorDetails, EvidenceFreshness, HandoffCheck, ResumeBaseline, ResumeCheckStatus,
    ResumeData, ResumeFileStatus, ResumeMemoryItem, ResumeOmitted, ResumeStory, WIRE_VERSION,
    encode_envelope_with_lf, fits,
};

/// Truncation ceiling in UTF-8 bytes when full `baseline.notes` cannot fit in the resume packet.
const RESUME_NOTES_FALLBACK_BYTES: usize = 1_024;
/// Minimum short prefix of `baseline.notes` tried before omitting notes completely.
const RESUME_NOTES_MIN_BYTES: usize = 256;

/// Pure inputs required to assemble a bounded `resume` response.
#[derive(Debug, Clone)]
pub struct ResumePackInput {
    pub head: String,
    pub at: String,
    pub current_git_head: Option<String>,
    pub story: ResumeStory,
    pub baseline: Option<ResumeBaseline>,
    pub dependency_changes: Vec<DependencyChange>,
    pub tracked_files: Vec<ResumeFileStatus>,
    pub checks: Vec<ResumeCheckStatus>,
    pub constraints: Vec<BootHotItem>,
    pub memories: Vec<ResumeMemoryItem>,
}

/// Evaluates each recorded handoff verification check against live worktree file freshness,
/// Git HEAD movement, and story dependency changes.
#[must_use]
pub fn evaluate_resume_checks(
    baseline_git_head: Option<&str>,
    current_git_head: Option<&str>,
    tracked_files: &[ResumeFileStatus],
    checks: &[HandoffCheck],
    dependency_changes: &[DependencyChange],
) -> Vec<ResumeCheckStatus> {
    let freshness_by_path: BTreeMap<&str, EvidenceFreshness> = tracked_files
        .iter()
        .map(|f| (f.path.as_str(), f.freshness))
        .collect();
    checks
        .iter()
        .map(|check| {
            let (status, reasons) = evaluate_one_check(
                check,
                baseline_git_head,
                current_git_head,
                tracked_files,
                &freshness_by_path,
                dependency_changes,
            );
            ResumeCheckStatus {
                name: check.name.clone(),
                platform: check.platform.clone(),
                command: check.command.clone(),
                outcome: check.outcome,
                coverage: check.coverage.clone(),
                files: check.files.clone(),
                reported_by: check.reported_by.clone(),
                status,
                reasons,
            }
        })
        .collect()
}

fn evaluate_one_check(
    check: &HandoffCheck,
    baseline_git_head: Option<&str>,
    current_git_head: Option<&str>,
    tracked_files: &[ResumeFileStatus],
    freshness_by_path: &BTreeMap<&str, EvidenceFreshness>,
    dependency_changes: &[DependencyChange],
) -> (DriftStatus, Vec<String>) {
    if !check.files.is_empty() {
        return evaluate_scoped_files(&check.files, freshness_by_path);
    }
    let mut reasons = Vec::new();
    let mut needs_recheck = false;
    let mut has_unknown = false;

    for dep in dependency_changes {
        needs_recheck = true;
        reasons.push(format!("dependency changed: {}", dep.id));
    }
    if !tracked_files.is_empty() {
        for f in tracked_files {
            classify_file_freshness(
                &f.path,
                f.freshness,
                &mut needs_recheck,
                &mut has_unknown,
                &mut reasons,
            );
        }
    } else {
        match (baseline_git_head, current_git_head) {
            (Some(prev), Some(curr)) if prev != curr => {
                needs_recheck = true;
                reasons.push("git HEAD changed without tracked file hashes".to_owned());
            }
            (Some(_), Some(_)) => {
                has_unknown = true;
                reasons.push("no tracked file hashes to detect uncommitted edits".to_owned());
            }
            _ => {
                has_unknown = true;
                reasons.push("missing handoff baseline".to_owned());
            }
        }
    }

    if needs_recheck {
        (DriftStatus::NeedsRecheck, reasons)
    } else if has_unknown {
        (DriftStatus::Unknown, reasons)
    } else {
        (DriftStatus::Matching, reasons)
    }
}

fn evaluate_scoped_files(
    files: &[String],
    freshness_by_path: &BTreeMap<&str, EvidenceFreshness>,
) -> (DriftStatus, Vec<String>) {
    let mut reasons = Vec::new();
    let mut needs_recheck = false;
    let mut has_unknown = false;
    for path in files {
        match freshness_by_path.get(path.as_str()).copied() {
            Some(f) => {
                classify_file_freshness(path, f, &mut needs_recheck, &mut has_unknown, &mut reasons)
            }
            None => {
                has_unknown = true;
                reasons.push(format!("no baseline hash for file: {path}"));
            }
        }
    }
    if needs_recheck {
        (DriftStatus::NeedsRecheck, reasons)
    } else if has_unknown {
        (DriftStatus::Unknown, reasons)
    } else {
        (DriftStatus::Matching, reasons)
    }
}

fn classify_file_freshness(
    path: &str,
    freshness: EvidenceFreshness,
    needs_recheck: &mut bool,
    has_unknown: &mut bool,
    reasons: &mut Vec<String>,
) {
    match freshness {
        EvidenceFreshness::Matching | EvidenceFreshness::Relocated => {}
        EvidenceFreshness::Changed => {
            *needs_recheck = true;
            reasons.push(format!("file changed: {path}"));
        }
        EvidenceFreshness::Missing => {
            *needs_recheck = true;
            reasons.push(format!("file missing: {path}"));
        }
        EvidenceFreshness::Unknown => {
            *has_unknown = true;
            reasons.push(format!("file unreadable or unverified: {path}"));
        }
    }
}

/// Packs a `resume` envelope inside `budget` following task-first priority:
/// 1. story + drift/checks/files/dependency changes
/// 2. handoff baseline (degrading notes gracefully when tight)
/// 3. applicable constraints (pinned invariants)
/// 4. story-linked memories (recording omitted IDs explicitly)
pub fn pack_resume(input: ResumePackInput, budget: EffectiveBudget) -> Result<String, DomainError> {
    let mut data = ResumeData {
        head: input.head,
        at: input.at,
        current_git_head: input.current_git_head,
        story: input.story,
        baseline: None,
        dependency_changes: input.dependency_changes,
        tracked_files: input.tracked_files,
        checks: input.checks,
        constraints: Vec::new(),
        memories: Vec::new(),
        omitted: ResumeOmitted::default(),
    };
    let mut truncated = false;

    // 1. Verify mandatory core (story + drift + checks) fits.
    if let Err(needed) = try_encode(&data, true, budget) {
        return Err(DomainError::new(
            ErrorCode::BudgetTooSmall,
            "resume budget too small for story and verification state",
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(needed.tokens),
            needed_bytes: Some(needed.bytes),
            ..ErrorDetails::default()
        }));
    }

    // 2. Pack handoff baseline with graceful notes degradation.
    if let Some(base) = input.baseline {
        pack_baseline(&mut data, base, budget, &mut truncated)?;
    }

    // 3. Pack constraints (pinned invariants); record any that do not fit.
    for item in input.constraints {
        let id = item.id.clone();
        data.constraints.push(item);
        if try_encode(&data, true, budget).is_err() {
            data.constraints.pop();
            data.omitted.constraint_ids.push(id);
            truncated = true;
        }
    }

    // 4. Pack story-linked evidence memories in descending heat order.
    for mem in input.memories {
        let id = mem.id.clone();
        data.memories.push(mem);
        if try_encode(&data, true, budget).is_err() {
            data.memories.pop();
            data.omitted.memory_ids.push(id);
            truncated = true;
        }
    }

    // Re-verify omitted inventory fits; trim trailing omitted IDs only if extreme budget pressure.
    while try_encode(&data, truncated, budget).is_err() {
        if data.memories.pop().is_some() {
            truncated = true;
            continue;
        }
        if data.constraints.pop().is_some() {
            truncated = true;
            continue;
        }
        break;
    }

    encode_final(&data, truncated, budget)
}

fn pack_baseline(
    data: &mut ResumeData,
    base: ResumeBaseline,
    budget: EffectiveBudget,
    truncated: &mut bool,
) -> Result<(), DomainError> {
    data.baseline = Some(base.clone());
    if try_encode(data, true, budget).is_ok() {
        return Ok(());
    }
    if let Some(full_notes) = base.notes.as_deref() {
        for max_bytes in [RESUME_NOTES_FALLBACK_BYTES, RESUME_NOTES_MIN_BYTES] {
            let mut degraded = base.clone();
            degraded.notes = Some(truncate_utf8(full_notes, max_bytes));
            data.baseline = Some(degraded);
            data.omitted.notes_truncated = true;
            if try_encode(data, true, budget).is_ok() {
                *truncated = true;
                return Ok(());
            }
        }
    }
    let mut no_notes = base;
    let had_notes = no_notes.notes.take().is_some();
    data.baseline = Some(no_notes);
    data.omitted.notes_truncated = had_notes;
    if try_encode(data, true, budget).is_ok() {
        *truncated = true;
        return Ok(());
    }
    data.baseline = None;
    data.omitted.notes_truncated = had_notes;
    *truncated = true;
    Ok(())
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &text[..end])
}

fn try_encode(
    data: &ResumeData,
    truncated: bool,
    budget: EffectiveBudget,
) -> Result<String, crate::contract::EnvelopeMeasurement> {
    let env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data,
        truncated,
    };
    let Ok((encoded, meas)) = encode_envelope_with_lf(&env) else {
        return Err(crate::contract::EnvelopeMeasurement {
            tokens: usize::MAX,
            bytes: usize::MAX,
        });
    };
    if fits(meas, budget) {
        Ok(encoded)
    } else {
        Err(meas)
    }
}

fn encode_final(
    data: &ResumeData,
    truncated: bool,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    try_encode(data, truncated, budget).map_err(|needed| {
        DomainError::new(
            ErrorCode::BudgetTooSmall,
            "resume response exceeds requested budget",
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(needed.tokens),
            needed_bytes: Some(needed.bytes),
            ..ErrorDetails::default()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{CheckOutcome, StoryStatus};

    fn check(name: &str, outcome: CheckOutcome, files: &[&str]) -> HandoffCheck {
        HandoffCheck {
            name: name.to_owned(),
            platform: Some("windows-vm".to_owned()),
            command: Some("cargo test -p navo-fs".to_owned()),
            outcome,
            coverage: Some("replace routine only; F3 GUI untested".to_owned()),
            files: files.iter().map(|s| (*s).to_owned()).collect(),
            reported_by: Some("astra".to_owned()),
        }
    }

    #[test]
    fn unrelated_commit_keeps_tracked_file_check_matching() {
        let files = vec![ResumeFileStatus {
            path: "crates/navo-fs/src/durable_replace.rs".to_owned(),
            expected_blob: "sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
            freshness: EvidenceFreshness::Matching,
        }];
        let checks = vec![check(
            "ntfs-ads-check",
            CheckOutcome::Pass,
            &["crates/navo-fs/src/durable_replace.rs"],
        )];
        let res = evaluate_resume_checks(
            Some("1111111111111111111111111111111111111111"),
            Some("2222222222222222222222222222222222222222"),
            &files,
            &checks,
            &[],
        );
        assert_eq!(res[0].status, DriftStatus::Matching);
        assert!(res[0].reasons.is_empty());
    }

    #[test]
    fn relocated_tracked_file_stays_matching() {
        let files = vec![ResumeFileStatus {
            path: "crates/navo-fs/src/durable_replace.rs".to_owned(),
            expected_blob: "sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
            freshness: EvidenceFreshness::Relocated,
        }];
        let checks = vec![check(
            "ntfs-ads-check",
            CheckOutcome::Pass,
            &["crates/navo-fs/src/durable_replace.rs"],
        )];
        let res = evaluate_resume_checks(
            Some("1111111111111111111111111111111111111111"),
            Some("2222222222222222222222222222222222222222"),
            &files,
            &checks,
            &[],
        );
        assert_eq!(res[0].status, DriftStatus::Matching);
        assert!(res[0].reasons.is_empty());
    }

    #[test]
    fn local_uncommitted_edit_same_commit_marks_needs_recheck() {
        let files = vec![ResumeFileStatus {
            path: "crates/navo-fs/src/durable_replace.rs".to_owned(),
            expected_blob: "sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
            freshness: EvidenceFreshness::Changed,
        }];
        let checks = vec![check(
            "ntfs-ads-check",
            CheckOutcome::Pass,
            &["crates/navo-fs/src/durable_replace.rs"],
        )];
        let same_head = Some("1111111111111111111111111111111111111111");
        let res = evaluate_resume_checks(same_head, same_head, &files, &checks, &[]);
        assert_eq!(res[0].status, DriftStatus::NeedsRecheck);
        assert!(res[0].reasons[0].contains("file changed"));
    }

    #[test]
    fn missing_tracked_file_marks_needs_recheck() {
        let files = vec![ResumeFileStatus {
            path: "crates/navo-fs/src/durable_replace.rs".to_owned(),
            expected_blob: "sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
            freshness: EvidenceFreshness::Missing,
        }];
        let checks = vec![check(
            "ntfs-ads-check",
            CheckOutcome::Pass,
            &["crates/navo-fs/src/durable_replace.rs"],
        )];
        let res = evaluate_resume_checks(None, None, &files, &checks, &[]);
        assert_eq!(res[0].status, DriftStatus::NeedsRecheck);
        assert!(res[0].reasons[0].contains("file missing"));
    }

    #[test]
    fn legacy_handoff_without_baseline_marks_unknown_and_dep_change_marks_recheck() {
        let checks = vec![check("suite-check", CheckOutcome::Pass, &[])];
        let unknown = evaluate_resume_checks(None, None, &[], &checks, &[]);
        assert_eq!(unknown[0].status, DriftStatus::Unknown);

        let deps = vec![DependencyChange {
            id: "S1".to_owned(),
            title: "Upstream".to_owned(),
            before: Some(StoryStatus::Doing),
            after: Some(StoryStatus::Done),
        }];
        let drifted = evaluate_resume_checks(None, None, &[], &checks, &deps);
        assert_eq!(drifted[0].status, DriftStatus::NeedsRecheck);
        assert!(drifted[0].reasons[0].contains("dependency changed: S1"));
    }
}
