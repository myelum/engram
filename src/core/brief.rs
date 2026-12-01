//! Pure scoped-invariant matching, expected-evidence derivation, Markdown rendering,
//! and bounded packet packing for `engram brief --story ID`.
//! Zero SQL, filesystem, harness names, or system clock access.

use std::collections::BTreeSet;
use std::fmt::Write as _;

use crate::contract::{
    BriefData, CheckOutcome, DependencyChange, DomainError, DriftStatus, EffectiveBudget,
    EnvelopeOk, ErrorCode, ErrorDetails, ExpectedEvidenceItem, ResumeCheckStatus, ResumeFileStatus,
    ResumeMemoryItem, ResumeOmitted, ResumeStory, ScopedRuleItem, WIRE_VERSION,
    encode_envelope_with_lf, fits,
};
use crate::core::markdown::neutralise_active_markdown;

/// Returns `true` when a memory's `scope_paths` apply to a story's touched/tracked paths.
/// Unscoped memories (`scope_paths.is_empty()`) are global and always match.
#[must_use]
pub fn scope_matches_story_paths(scope_paths: &[String], story_paths: &BTreeSet<String>) -> bool {
    if scope_paths.is_empty() {
        return true;
    }
    for scope in scope_paths {
        let prefix = scope.trim_end_matches('/');
        if prefix.is_empty() {
            return true;
        }
        for path in story_paths {
            if path == prefix
                || (path.starts_with(prefix) && path.as_bytes().get(prefix.len()) == Some(&b'/'))
            {
                return true;
            }
        }
    }
    false
}

/// Derives concrete expected-evidence items a delegated worker should report back on completion.
#[must_use]
pub fn derive_expected_evidence(
    story: &ResumeStory,
    checks: &[ResumeCheckStatus],
) -> Vec<ExpectedEvidenceItem> {
    let mut items = Vec::new();
    for check in checks {
        if check.status == DriftStatus::NeedsRecheck {
            let reason = if check.reasons.is_empty() {
                "tracked inputs changed since handoff".to_owned()
            } else {
                check.reasons.join("; ")
            };
            items.push(ExpectedEvidenceItem {
                kind: "reverify".to_owned(),
                label: check.name.clone(),
                reason,
            });
        } else if check.outcome == CheckOutcome::Fail {
            items.push(ExpectedEvidenceItem {
                kind: "fix_and_pass".to_owned(),
                label: check.name.clone(),
                reason: check
                    .coverage
                    .clone()
                    .unwrap_or_else(|| "previously failed at handoff".to_owned()),
            });
        } else if check.outcome == CheckOutcome::Untested {
            items.push(ExpectedEvidenceItem {
                kind: "verify_untested".to_owned(),
                label: check.name.clone(),
                reason: check
                    .coverage
                    .clone()
                    .unwrap_or_else(|| "marked untested at handoff".to_owned()),
            });
        } else if check.status == DriftStatus::Unknown {
            items.push(ExpectedEvidenceItem {
                kind: "confirm_baseline".to_owned(),
                label: check.name.clone(),
                reason: check
                    .reasons
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "missing handoff baseline".to_owned()),
            });
        }
    }
    if let Some(acc) = &story.acceptance {
        items.push(ExpectedEvidenceItem {
            kind: "acceptance".to_owned(),
            label: story.id.clone(),
            reason: acc.clone(),
        });
    }
    items
}

/// Pure inputs required to pack a bounded `engram brief` response.
#[derive(Debug, Clone)]
pub struct BriefPackInput {
    pub head: String,
    pub at: String,
    pub current_git_head: Option<String>,
    pub story: ResumeStory,
    pub handoff_summary: Option<String>,
    pub applicable_rules: Vec<ScopedRuleItem>,
    pub excluded_scoped_rules: usize,
    pub input_files: Vec<ResumeFileStatus>,
    pub prior_checks: Vec<ResumeCheckStatus>,
    pub dependency_changes: Vec<DependencyChange>,
    pub next_steps: Vec<String>,
    pub open_questions: Vec<String>,
    pub memories: Vec<ResumeMemoryItem>,
    pub include_markdown: bool,
}

/// Packs a subagent `brief` envelope strictly inside `budget` with optional compact Markdown text.
pub fn pack_brief(input: BriefPackInput, budget: EffectiveBudget) -> Result<String, DomainError> {
    let objective = match &input.story.acceptance {
        Some(acc) => format!("{} — Acceptance: {acc}", input.story.title),
        None => input.story.title.clone(),
    };
    let expected_evidence = derive_expected_evidence(&input.story, &input.prior_checks);

    let mut data = BriefData {
        head: input.head,
        at: input.at,
        current_git_head: input.current_git_head,
        story: input.story,
        objective,
        handoff_summary: input.handoff_summary,
        applicable_rules: Vec::new(),
        excluded_scoped_rules: input.excluded_scoped_rules,
        input_files: input.input_files,
        prior_checks: input.prior_checks,
        dependency_changes: input.dependency_changes,
        next_steps: input.next_steps,
        open_questions: input.open_questions,
        expected_evidence,
        memories: Vec::new(),
        omitted: ResumeOmitted::default(),
        markdown: None,
    };
    let mut truncated = false;

    if let Err(needed) = try_encode(&data, true, budget) {
        return Err(DomainError::new(
            ErrorCode::BudgetTooSmall,
            "brief budget too small for story, drift state, and expected evidence",
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(needed.tokens),
            needed_bytes: Some(needed.bytes),
            ..ErrorDetails::default()
        }));
    }

    for rule in input.applicable_rules {
        let id = rule.id.clone();
        data.applicable_rules.push(rule);
        if try_encode(&data, true, budget).is_err() {
            data.applicable_rules.pop();
            data.omitted.constraint_ids.push(id);
            truncated = true;
        }
    }

    for mem in input.memories {
        let id = mem.id.clone();
        data.memories.push(mem);
        if try_encode(&data, true, budget).is_err() {
            data.memories.pop();
            data.omitted.memory_ids.push(id);
            truncated = true;
        }
    }

    if input.include_markdown {
        let md = render_brief_markdown(&data);
        data.markdown = Some(md);
        if try_encode(&data, truncated, budget).is_err() {
            data.markdown = None;
            data.omitted.notes_truncated = true;
            truncated = true;
        }
    }

    encode_final(&data, truncated, budget)
}

/// Renders a compact, ready-to-dispatch Markdown subagent brief from `BriefData`.
#[must_use]
pub fn render_brief_markdown(d: &BriefData) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "# Brief: {} — {}", d.story.id, d.story.title);
    if let Some(acc) = &d.story.acceptance {
        let _ = writeln!(out, "Acceptance: {acc}");
    }
    if let Some(summary) = &d.handoff_summary {
        let _ = writeln!(out, "\n## Handoff\n{summary}");
    }
    if !d.applicable_rules.is_empty() {
        let _ = writeln!(out, "\n## Applicable Rules");
        for r in &d.applicable_rules {
            let scope = if r.scope_paths.is_empty() {
                "global".to_owned()
            } else {
                r.scope_paths.join(", ")
            };
            let _ = writeln!(out, "- [{} | {scope}] {}", r.id, r.text);
        }
    }
    if !d.input_files.is_empty() {
        let _ = writeln!(out, "\n## Input Files");
        for f in &d.input_files {
            let _ = writeln!(out, "- `{}` ({:?})", f.path, f.freshness);
        }
    }
    if !d.prior_checks.is_empty() {
        let _ = writeln!(out, "\n## Prior Checks & Drift");
        for c in &d.prior_checks {
            let _ = write!(out, "- `{}`: {:?} ({:?})", c.name, c.outcome, c.status);
            if let Some(cov) = &c.coverage {
                let _ = write!(out, " — {cov}");
            }
            if !c.reasons.is_empty() {
                let _ = write!(out, " [{}]", c.reasons.join("; "));
            }
            out.push('\n');
        }
    }
    if !d.expected_evidence.is_empty() {
        let _ = writeln!(out, "\n## Expected Evidence on Return");
        for e in &d.expected_evidence {
            let _ = writeln!(out, "- [{}] `{}`: {}", e.kind, e.label, e.reason);
        }
    }
    // Every line carries ticket, memory or handoff text; no source code is printed here.
    neutralise_active_markdown(&out)
}

fn try_encode(
    data: &BriefData,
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
    data: &BriefData,
    truncated: bool,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    try_encode(data, truncated, budget).map_err(|needed| {
        DomainError::new(
            ErrorCode::BudgetTooSmall,
            "brief response exceeds requested budget",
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

    #[test]
    fn scope_prefix_matching_is_segment_aware() {
        let story_paths: BTreeSet<String> = [
            "crates/navo-fs/src/durable_replace.rs".to_owned(),
            "crates/navo-fs-extra/lib.rs".to_owned(),
        ]
        .into_iter()
        .collect();

        assert!(scope_matches_story_paths(&[], &story_paths));
        assert!(scope_matches_story_paths(
            &["crates/navo-fs".to_owned()],
            &story_paths
        ));
        assert!(scope_matches_story_paths(
            &["crates/navo-fs/src/durable_replace.rs".to_owned()],
            &story_paths
        ));
        assert!(!scope_matches_story_paths(
            &["crates/navo-ui".to_owned()],
            &story_paths
        ));

        let only_extra: BTreeSet<String> = ["crates/navo-fs-extra/lib.rs".to_owned()]
            .into_iter()
            .collect();
        assert!(
            !scope_matches_story_paths(&["crates/navo-fs".to_owned()], &only_extra),
            "prefix crates/navo-fs must not match sibling directory crates/navo-fs-extra"
        );
    }
}
