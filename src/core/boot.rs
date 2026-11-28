//! Pure budget-packed `boot` packet assembly and graceful `latestHandoff` degradation.

use std::collections::BTreeSet;

use crate::contract::{
    BootData, BootFocus, BootHandoffHint, BootHotItem, BootReadyItem, DomainError, EffectiveBudget,
    EnvelopeMeasurement, EnvelopeOk, ErrorCode, ErrorDetails, MemoryKind, WIRE_VERSION,
    count_tokens, encode_envelope_with_lf, fits, format_utc_timestamp,
};
use crate::core::heat::{BOOT_MIN_HEAT, PIN_HEAT, compute_heat};

/// Maximum ready stories offered to global/epic `boot` (`v1.2`).
pub const BOOT_MAX_READY_STORIES: usize = 5;
/// Maximum reference tokens permitted for the `latestHandoff` hint inside `boot`.
pub const BOOT_HANDOFF_MAX_TOKENS: usize = 1_536;
/// Maximum UTF-8 bytes permitted for the `latestHandoff` hint inside `boot`.
pub const BOOT_HANDOFF_MAX_BYTES: usize = 12_288;
/// Maximum `nextSteps` entries offered in the rich `latestHandoff` hint.
pub const BOOT_HANDOFF_MAX_NEXT_STEPS: usize = 3;
/// Maximum UTF-8 bytes of `verification` offered in the rich `latestHandoff` hint.
pub const BOOT_HANDOFF_VERIFICATION_MAX_BYTES: usize = 512;
/// First summary degradation prefix ceiling in UTF-8 bytes.
pub const BOOT_HANDOFF_SUMMARY_FALLBACK_BYTES: usize = 1_024;
/// Final summary degradation prefix ceiling in UTF-8 bytes before omission.
pub const BOOT_HANDOFF_SUMMARY_MIN_BYTES: usize = 120;

/// Active memory record projected for pure boot/decay ranking.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootCandidate {
    pub id: String,
    pub kind: MemoryKind,
    pub text: String,
    pub pinned: bool,
    pub last_touch: i64,
    pub story: Option<String>,
    pub evidence_path: Option<String>,
}

/// Optional boot scope resolved against the selected snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BootScope {
    Global,
    Story {
        story_id: String,
    },
    Epic {
        epic_id: String,
        story_ids: BTreeSet<String>,
    },
}

/// Live unresolved handoff fields fetched for the single winning row before budget packing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootHandoffCandidate {
    pub id: String,
    pub at: String,
    pub story: Option<String>,
    pub branch: Option<String>,
    pub summary: String,
    pub next_steps: Vec<String>,
    pub verification: Option<String>,
}

/// Pure inputs required to pack a deterministic boot packet.
#[derive(Debug, Clone)]
pub struct BootPackInput {
    pub snapshot: String,
    pub as_of_secs: i64,
    pub scope: BootScope,
    pub focus: Option<BootFocus>,
    pub latest_handoff: Option<BootHandoffCandidate>,
    pub ready_stories: Vec<BootReadyItem>,
    pub active_memories: Vec<BootCandidate>,
    pub budget: EffectiveBudget,
}

struct PackState {
    data: BootData,
    best_encoded: String,
    truncated: bool,
    budget: EffectiveBudget,
}

/// Packs the deterministic `boot` envelope in strict priority order under exact token/byte caps:
/// mandatory pins -> focus -> first ready story -> live `latestHandoff` -> remaining ready -> hot.
pub fn pack_boot_envelope(input: BootPackInput) -> Result<String, DomainError> {
    let as_of = format_utc_timestamp(input.as_of_secs);
    let (pins, ordinary) =
        partition_and_rank(&input.active_memories, &input.scope, input.as_of_secs);
    let pin_count = pins.len();
    let has_optional = input.focus.is_some()
        || !input.ready_stories.is_empty()
        || input.latest_handoff.is_some()
        || !ordinary.is_empty();

    let mut st = init_mandatory_pack(input.snapshot, as_of, pins, has_optional, input.budget)?;

    if let Some(focus) = input.focus {
        st.data.focus = Some(focus);
        if let Some(enc) = try_fit_boot(&st.data, st.truncated, st.budget)? {
            st.best_encoded = enc;
        } else {
            st.data.focus = None;
            st.truncated = true;
        }
    }

    let mut ready_iter = input.ready_stories.into_iter();
    if let Some(first_ready) = ready_iter.next() {
        try_push_ready(&mut st, first_ready)?;
    }
    let handoff_fallbacks = pack_handoff_hint(&mut st, input.latest_handoff.as_ref())?;
    for ready in ready_iter {
        try_push_ready(&mut st, ready)?;
    }
    for item in ordinary {
        st.data.hot.push(item);
        if let Some(enc) = try_fit_boot(&st.data, st.truncated, st.budget)? {
            st.best_encoded = enc;
        } else {
            st.data.hot.pop();
            st.truncated = true;
        }
    }

    if st.truncated {
        finalize_truncated_boot(st.data, pin_count, handoff_fallbacks, st.budget)
    } else {
        Ok(st.best_encoded)
    }
}

fn init_mandatory_pack(
    snapshot: String,
    as_of: String,
    pins: Vec<BootHotItem>,
    has_optional: bool,
    budget: EffectiveBudget,
) -> Result<PackState, DomainError> {
    let empty_data = BootData {
        snapshot,
        as_of,
        hot: Vec::new(),
        ready: Vec::new(),
        focus: None,
        latest_handoff: None,
    };
    let empty_fits = try_fit_boot(&empty_data, false, budget)?.is_some()
        || (has_optional && try_fit_boot(&empty_data, true, budget)?.is_some());
    if !empty_fits {
        let mut min_data = empty_data;
        min_data.hot = pins;
        let meas = measure_boot(&min_data, has_optional)?;
        return Err(budget_too_small_error(meas.tokens, meas.bytes));
    }

    let mut data = empty_data;
    data.hot = pins;
    if let Some(enc) = try_fit_boot(&data, false, budget)? {
        Ok(PackState {
            data,
            best_encoded: enc,
            truncated: false,
            budget,
        })
    } else if has_optional && let Some(enc) = try_fit_boot(&data, true, budget)? {
        Ok(PackState {
            data,
            best_encoded: enc,
            truncated: true,
            budget,
        })
    } else {
        let meas = measure_boot(&data, has_optional)?;
        Err(pins_over_budget_error(meas.tokens, meas.bytes))
    }
}

fn try_push_ready(st: &mut PackState, item: BootReadyItem) -> Result<(), DomainError> {
    st.data.ready.push(item);
    if let Some(enc) = try_fit_boot(&st.data, st.truncated, st.budget)? {
        st.best_encoded = enc;
    } else {
        st.data.ready.pop();
        st.truncated = true;
    }
    Ok(())
}

fn pack_handoff_hint(
    st: &mut PackState,
    candidate: Option<&BootHandoffCandidate>,
) -> Result<Vec<BootHandoffHint>, DomainError> {
    let Some(cand) = candidate else {
        return Ok(Vec::new());
    };
    let (rich, fallbacks) = build_handoff_tiers(cand);
    if hint_within_cap(&rich)? {
        st.data.latest_handoff = Some(rich);
        if let Some(enc) = try_fit_boot(&st.data, st.truncated, st.budget)? {
            st.best_encoded = enc;
            return Ok(fallbacks);
        }
    }
    st.truncated = true;
    for (idx, fb) in fallbacks.iter().enumerate() {
        if !hint_within_cap(fb)? {
            continue;
        }
        st.data.latest_handoff = Some(fb.clone());
        if let Some(enc) = try_fit_boot(&st.data, true, st.budget)? {
            st.best_encoded = enc;
            return Ok(fallbacks[idx + 1..].to_vec());
        }
    }
    st.data.latest_handoff = None;
    Ok(Vec::new())
}

fn build_handoff_tiers(c: &BootHandoffCandidate) -> (BootHandoffHint, Vec<BootHandoffHint>) {
    let rich = BootHandoffHint {
        id: c.id.clone(),
        at: c.at.clone(),
        story: c.story.clone(),
        branch: c.branch.clone(),
        summary: c.summary.clone(),
        next_steps: c
            .next_steps
            .iter()
            .take(BOOT_HANDOFF_MAX_NEXT_STEPS)
            .cloned()
            .collect(),
        verification: c
            .verification
            .as_deref()
            .map(|v| truncate_utf8_bytes(v, BOOT_HANDOFF_VERIFICATION_MAX_BYTES)),
    };
    let mut fallbacks = Vec::with_capacity(2);
    for max_bytes in [
        BOOT_HANDOFF_SUMMARY_FALLBACK_BYTES,
        BOOT_HANDOFF_SUMMARY_MIN_BYTES,
    ] {
        let fb = BootHandoffHint {
            id: c.id.clone(),
            at: c.at.clone(),
            story: c.story.clone(),
            branch: c.branch.clone(),
            summary: truncate_utf8_bytes(&c.summary, max_bytes),
            next_steps: Vec::new(),
            verification: None,
        };
        if fb != rich && fallbacks.last() != Some(&fb) {
            fallbacks.push(fb);
        }
    }
    (rich, fallbacks)
}

fn hint_within_cap(hint: &BootHandoffHint) -> Result<bool, DomainError> {
    let json = serde_json::to_string(hint)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "handoff hint encode failed"))?;
    Ok(json.len() <= BOOT_HANDOFF_MAX_BYTES && count_tokens(&json) <= BOOT_HANDOFF_MAX_TOKENS)
}

/// Truncates `s` to at most `max_bytes` UTF-8 bytes along a Unicode scalar boundary.
#[must_use]
pub fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_owned()
}

fn finalize_truncated_boot(
    mut data: BootData,
    pin_count: usize,
    handoff_fallbacks: Vec<BootHandoffHint>,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    if let Some(enc) = try_fit_boot(&data, true, budget)? {
        return Ok(enc);
    }
    while data.hot.len() > pin_count {
        data.hot.pop();
        if let Some(enc) = try_fit_boot(&data, true, budget)? {
            return Ok(enc);
        }
    }
    while data.ready.len() > 1 {
        data.ready.pop();
        if let Some(enc) = try_fit_boot(&data, true, budget)? {
            return Ok(enc);
        }
    }
    if data.latest_handoff.is_some() {
        for fb in handoff_fallbacks {
            if !hint_within_cap(&fb)? {
                continue;
            }
            data.latest_handoff = Some(fb);
            if let Some(enc) = try_fit_boot(&data, true, budget)? {
                return Ok(enc);
            }
        }
        data.latest_handoff = None;
        if let Some(enc) = try_fit_boot(&data, true, budget)? {
            return Ok(enc);
        }
    }
    if !data.ready.is_empty() {
        data.ready.clear();
        if let Some(enc) = try_fit_boot(&data, true, budget)? {
            return Ok(enc);
        }
    }
    if data.focus.is_some() {
        data.focus = None;
        if let Some(enc) = try_fit_boot(&data, true, budget)? {
            return Ok(enc);
        }
    }
    let meas = measure_boot(&data, true)?;
    let empty = BootData {
        snapshot: data.snapshot,
        as_of: data.as_of,
        hot: Vec::new(),
        ready: Vec::new(),
        focus: None,
        latest_handoff: None,
    };
    if try_fit_boot(&empty, true, budget)?.is_some() {
        Err(pins_over_budget_error(meas.tokens, meas.bytes))
    } else {
        Err(budget_too_small_error(meas.tokens, meas.bytes))
    }
}

fn measure_boot(data: &BootData, truncated: bool) -> Result<EnvelopeMeasurement, DomainError> {
    let (_, meas) = encode_envelope_with_lf(&EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data,
        truncated,
    })
    .map_err(|_| DomainError::new(ErrorCode::InternalError, "boot serialization failed"))?;
    Ok(meas)
}

fn budget_too_small_error(needed_tokens: usize, needed_bytes: usize) -> DomainError {
    DomainError::new(
        ErrorCode::BudgetTooSmall,
        "mandatory boot envelope exceeds budget",
    )
    .with_details(ErrorDetails {
        needed_tokens: Some(needed_tokens),
        needed_bytes: Some(needed_bytes),
        ..ErrorDetails::default()
    })
}

fn pins_over_budget_error(needed_tokens: usize, needed_bytes: usize) -> DomainError {
    DomainError::new(ErrorCode::PinsOverBudget, "active pins exceed boot budget").with_details(
        ErrorDetails {
            needed_tokens: Some(needed_tokens),
            needed_bytes: Some(needed_bytes),
            ..ErrorDetails::default()
        },
    )
}

fn try_fit_boot(
    data: &BootData,
    truncated: bool,
    budget: EffectiveBudget,
) -> Result<Option<String>, DomainError> {
    let env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data,
        truncated,
    };
    let (encoded, meas) = encode_envelope_with_lf(&env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "boot serialization failed"))?;
    if fits(meas, budget) {
        Ok(Some(encoded))
    } else {
        Ok(None)
    }
}

fn partition_and_rank(
    memories: &[BootCandidate],
    scope: &BootScope,
    as_of_secs: i64,
) -> (Vec<BootHotItem>, Vec<BootHotItem>) {
    let mut pins: Vec<BootHotItem> = Vec::new();
    let mut scoped_rows: Vec<(u16, i64, BootHotItem)> = Vec::new();
    let mut global_rows: Vec<(u16, i64, BootHotItem)> = Vec::new();
    let mut seen_ids = BTreeSet::new();

    for m in memories {
        if !seen_ids.insert(m.id.as_str()) {
            continue;
        }
        let path = (m.kind == MemoryKind::File)
            .then(|| m.evidence_path.clone())
            .flatten();
        if m.pinned {
            pins.push(BootHotItem {
                id: m.id.clone(),
                kind: m.kind,
                text: m.text.clone(),
                heat: PIN_HEAT,
                path,
            });
            continue;
        }
        let heat = compute_heat(m.kind, false, m.last_touch, as_of_secs);
        if heat < BOOT_MIN_HEAT {
            continue;
        }
        let item = BootHotItem {
            id: m.id.clone(),
            kind: m.kind,
            text: m.text.clone(),
            heat,
            path,
        };
        classify_ordinary_memory(
            scope,
            m.story.as_deref(),
            (heat, m.last_touch, item),
            &mut scoped_rows,
            &mut global_rows,
        );
    }

    pins.sort_by(|a, b| a.id.as_bytes().cmp(b.id.as_bytes()));
    let rank_cmp = |a: &(u16, i64, BootHotItem), b: &(u16, i64, BootHotItem)| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.2.id.as_bytes().cmp(b.2.id.as_bytes()))
    };
    scoped_rows.sort_by(rank_cmp);
    global_rows.sort_by(rank_cmp);

    let mut ordinary = Vec::with_capacity(scoped_rows.len() + global_rows.len());
    ordinary.extend(scoped_rows.into_iter().map(|(_, _, item)| item));
    ordinary.extend(global_rows.into_iter().map(|(_, _, item)| item));
    (pins, ordinary)
}

fn classify_ordinary_memory(
    scope: &BootScope,
    story: Option<&str>,
    entry: (u16, i64, BootHotItem),
    scoped_rows: &mut Vec<(u16, i64, BootHotItem)>,
    global_rows: &mut Vec<(u16, i64, BootHotItem)>,
) {
    match scope {
        BootScope::Global => global_rows.push(entry),
        BootScope::Story { story_id } => {
            if story == Some(story_id.as_str()) {
                scoped_rows.push(entry);
            } else if story.is_none() {
                global_rows.push(entry);
            }
        }
        BootScope::Epic { epic_id, story_ids } => {
            let is_scoped = story.is_some_and(|s| s == epic_id.as_str() || story_ids.contains(s));
            if is_scoped {
                scoped_rows.push(entry);
            } else if story.is_none() {
                global_rows.push(entry);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{TicketKind, count_tokens};
    use proptest::prelude::*;

    #[test]
    fn boot_story_scope_excludes_other_stories_and_enforces_exact_budget() {
        let t0 = 1_795_700_000;
        let input = BootPackInput {
            snapshot: "a".repeat(64),
            as_of_secs: t0,
            scope: BootScope::Story {
                story_id: "S42".to_owned(),
            },
            focus: Some(BootFocus {
                kind: TicketKind::Story,
                id: "S42".to_owned(),
                title: "Test same-size edits".to_owned(),
            }),
            latest_handoff: None,
            ready_stories: Vec::new(),
            active_memories: vec![
                BootCandidate {
                    id: "INV1".to_owned(),
                    kind: MemoryKind::Invariant,
                    text: "Never drop user data".to_owned(),
                    pinned: true,
                    last_touch: t0 - 86_400 * 500,
                    story: None,
                    evidence_path: None,
                },
                BootCandidate {
                    id: "D_OTHER".to_owned(),
                    kind: MemoryKind::Decision,
                    text: "Belongs to another story".to_owned(),
                    pinned: false,
                    last_touch: t0,
                    story: Some("S99".to_owned()),
                    evidence_path: None,
                },
                BootCandidate {
                    id: "D_S42".to_owned(),
                    kind: MemoryKind::Decision,
                    text: "Verify live bytes even when size and mtime match".to_owned(),
                    pinned: false,
                    last_touch: t0,
                    story: Some("S42".to_owned()),
                    evidence_path: None,
                },
                BootCandidate {
                    id: "D_GLOBAL".to_owned(),
                    kind: MemoryKind::Decision,
                    text: "Global decision".to_owned(),
                    pinned: false,
                    last_touch: t0,
                    story: None,
                    evidence_path: None,
                },
            ],
            budget: EffectiveBudget {
                tokens: 500,
                bytes: 2_048,
            },
        };
        let encoded = pack_boot_envelope(input).unwrap();
        assert!(encoded.contains("INV1"));
        assert!(encoded.contains("D_S42"));
        assert!(encoded.contains("D_GLOBAL"));
        assert!(!encoded.contains("D_OTHER"));
        assert!(count_tokens(&encoded) <= 500);
        assert!(encoded.len() <= 2_048);
    }

    #[test]
    fn empty_envelope_failure_returns_budget_too_small_while_pin_overflow_returns_pins_over_budget()
    {
        let t0 = 1_795_700_000;
        let tiny_empty = BootPackInput {
            snapshot: "a".repeat(64),
            as_of_secs: t0,
            scope: BootScope::Global,
            focus: None,
            latest_handoff: None,
            ready_stories: Vec::new(),
            active_memories: Vec::new(),
            budget: EffectiveBudget {
                tokens: 10,
                bytes: 50,
            },
        };
        let err_empty = pack_boot_envelope(tiny_empty).unwrap_err();
        assert_eq!(err_empty.code, ErrorCode::BudgetTooSmall);
        let d_empty = err_empty.details.as_ref().unwrap();
        let retry_empty = pack_boot_envelope(BootPackInput {
            snapshot: "a".repeat(64),
            as_of_secs: t0,
            scope: BootScope::Global,
            focus: None,
            latest_handoff: None,
            ready_stories: Vec::new(),
            active_memories: Vec::new(),
            budget: EffectiveBudget {
                tokens: d_empty.needed_tokens.unwrap(),
                bytes: d_empty.needed_bytes.unwrap(),
            },
        });
        assert!(retry_empty.is_ok());

        let pin_input = BootPackInput {
            snapshot: "a".repeat(64),
            as_of_secs: t0,
            scope: BootScope::Global,
            focus: None,
            latest_handoff: None,
            ready_stories: Vec::new(),
            active_memories: vec![BootCandidate {
                id: "P1".to_owned(),
                kind: MemoryKind::Invariant,
                text: "W".repeat(400),
                pinned: true,
                last_touch: t0,
                story: None,
                evidence_path: None,
            }],
            budget: EffectiveBudget {
                tokens: 128,
                bytes: 512,
            },
        };
        let err_pin = pack_boot_envelope(pin_input.clone()).unwrap_err();
        assert_eq!(err_pin.code, ErrorCode::PinsOverBudget);
        let d_pin = err_pin.details.as_ref().unwrap();
        let mut retry_pin = pin_input;
        retry_pin.budget = EffectiveBudget {
            tokens: d_pin.needed_tokens.unwrap(),
            bytes: d_pin.needed_bytes.unwrap(),
        };
        assert!(pack_boot_envelope(retry_pin).is_ok());
    }

    #[test]
    fn hint_cap_1536_tokens_degrades_oversize_rich_hint_even_under_max_budget() {
        let t0 = 1_795_700_000;
        let dense_summary = "a!b@".repeat(1_024); // 4,096 B, >2,000 tokens
        let encoded = pack_boot_envelope(BootPackInput {
            snapshot: "a".repeat(64),
            as_of_secs: t0,
            scope: BootScope::Global,
            focus: None,
            latest_handoff: Some(BootHandoffCandidate {
                id: "1".to_owned(),
                at: format_utc_timestamp(t0),
                story: None,
                branch: None,
                summary: dense_summary.clone(),
                next_steps: vec!["step 1".to_owned()],
                verification: Some("ok".to_owned()),
            }),
            ready_stories: Vec::new(),
            active_memories: Vec::new(),
            budget: EffectiveBudget {
                tokens: 32_768,
                bytes: 262_144,
            },
        })
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(v["truncated"], true);
        let hint = &v["data"]["latestHandoff"];
        let hint_str = serde_json::to_string(hint).unwrap();
        assert!(count_tokens(&hint_str) <= BOOT_HANDOFF_MAX_TOKENS);
        assert!(hint_str.len() <= BOOT_HANDOFF_MAX_BYTES);
        assert!(hint["summary"].as_str().unwrap().len() <= BOOT_HANDOFF_SUMMARY_FALLBACK_BYTES);
        assert!(hint.get("nextSteps").is_none());
    }

    proptest! {
        #[test]
        fn proptest_pins_over_budget_retry_hints_always_succeed_for_escaped_unicode(
            text in "[a-zA-Z0-9 \"\\\\\\n\\t🚀é日本語]{40,220}",
            has_opt in any::<bool>(),
            tight_tokens in 50usize..120,
            tight_bytes in 200usize..350,
        ) {
            let t0 = 1_795_700_000;
            let mut active = vec![BootCandidate {
                id: "PIN1".to_owned(),
                kind: MemoryKind::Invariant,
                text,
                pinned: true,
                last_touch: t0,
                story: None,
                evidence_path: None,
            }];
            if has_opt {
                active.push(BootCandidate {
                    id: "OPT1".to_owned(),
                    kind: MemoryKind::Decision,
                    text: "Optional memory candidate".to_owned(),
                    pinned: false,
                    last_touch: t0,
                    story: None,
                    evidence_path: None,
                });
            }
            let input = BootPackInput {
                snapshot: "a".repeat(64),
                as_of_secs: t0,
                scope: BootScope::Global,
                focus: None,
                latest_handoff: None,
                ready_stories: Vec::new(),
                active_memories: active,
                budget: EffectiveBudget {
                    tokens: tight_tokens,
                    bytes: tight_bytes,
                },
            };
            match pack_boot_envelope(input.clone()) {
                Ok(enc) => {
                    prop_assert!(count_tokens(&enc) <= tight_tokens);
                    prop_assert!(enc.len() <= tight_bytes);
                }
                Err(err) => {
                    prop_assert!(matches!(err.code, ErrorCode::PinsOverBudget | ErrorCode::BudgetTooSmall));
                    let details = err.details.expect("retry details must be populated");
                    let retry_budget = EffectiveBudget {
                        tokens: details.needed_tokens.unwrap(),
                        bytes: details.needed_bytes.unwrap(),
                    };
                    let mut retry = input;
                    retry.budget = retry_budget;
                    let ok = pack_boot_envelope(retry);
                    prop_assert!(ok.is_ok(), "retrying with exact neededTokens/neededBytes failed: {ok:?}");
                    let enc = ok.unwrap();
                    prop_assert!(count_tokens(&enc) <= retry_budget.tokens);
                    prop_assert!(enc.len() <= retry_budget.bytes);
                }
            }
        }
    }
}
