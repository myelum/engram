//! Boot candidate partitioning, scope filtering, and heat-based memory ranking.

use std::collections::BTreeSet;

use crate::contract::{BootHotItem, MemoryKind};
use crate::core::boot::{BootCandidate, BootScope};
use crate::core::heat::{BOOT_MIN_HEAT, PIN_HEAT, compute_heat};

/// Partitions active memories into sorted mandatory pins and heat-ranked ordinary candidates.
pub(crate) fn partition_and_rank(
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
