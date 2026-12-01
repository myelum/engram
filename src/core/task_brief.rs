//! RT5: pure task-brief packing under the boot budget.

use crate::contract::{
    DomainError, EffectiveBudget, EnvelopeOk, ErrorCode, ErrorDetails, TaskBriefData, WIRE_VERSION,
    encode_envelope_with_lf, fits,
};

/// Memories and symbols that budget trimming never drops.
const KEPT_ROWS: usize = 3;

/// Encodes a task brief inside `budget`, dropping in order: bodies, graphs, memories past the
/// third, symbols past the third. `omitted` records each drop. Fails with `budget_too_small` when
/// what is left still does not fit. `truncated` is set for any omission, and when `incomplete` says
/// a read stopped early and rows may be missing.
pub fn pack_task_brief(
    mut data: TaskBriefData,
    incomplete: bool,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    loop {
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            truncated: incomplete || !data.omitted.is_empty(),
            data: &data,
        };
        let (encoded, meas) = encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "task brief encode failed"))?;
        if fits(meas, budget) {
            return Ok(encoded);
        }
        if !drop_next(&mut data) {
            return Err(DomainError::new(
                ErrorCode::BudgetTooSmall,
                "task brief payload exceeds budget",
            )
            .with_details(ErrorDetails {
                needed_tokens: Some(meas.tokens),
                needed_bytes: Some(meas.bytes),
                ..ErrorDetails::default()
            }));
        }
    }
}

/// Drops the next least valuable part; false when only the floor is left.
fn drop_next(data: &mut TaskBriefData) -> bool {
    if data.symbols.iter().any(|s| s.body.is_some()) {
        for symbol in &mut data.symbols {
            symbol.body = None;
            symbol.body_truncated = false;
        }
        data.omitted.bodies = true;
    } else if data.symbols.iter().any(|s| s.graph.is_some()) {
        for symbol in &mut data.symbols {
            symbol.graph = None;
        }
        data.omitted.graph = true;
    } else if data.memories.len() > KEPT_ROWS {
        data.memories.pop();
        data.omitted.memories = data.omitted.memories.saturating_add(1);
    } else if data.symbols.len() > KEPT_ROWS {
        data.symbols.pop();
        data.omitted.symbols = data.omitted.symbols.saturating_add(1);
    } else {
        return false;
    }
    true
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "unit test fixtures")]
mod tests {
    use serde_json::{Value, json};

    use super::pack_task_brief;
    use crate::contract::{
        EffectiveBudget, ErrorCode, MatchItem, MatchReason, MemoryKind, SymbolGraph, SymbolHit,
        TaskBriefData, TaskBriefOmitted,
    };

    const ROOMY: EffectiveBudget = EffectiveBudget {
        tokens: 32_768,
        bytes: 262_144,
    };

    fn symbol(n: usize) -> SymbolHit {
        SymbolHit {
            path: format!("src/{n}.rs"),
            blob: "b".repeat(40),
            kind: "fn".to_owned(),
            name: format!("symbol_{n}"),
            signature: format!("pub fn symbol_{n}()"),
            first_line: 1,
            last_line: 9,
            enclosing_symbol: None,
            graph: Some(SymbolGraph::default()),
            body: Some("x".repeat(200)),
            body_truncated: true,
            body_redacted: false,
        }
    }

    fn memory(n: usize) -> MatchItem {
        MatchItem {
            id: format!("M-{n}"),
            rev: "r".repeat(64),
            kind: MemoryKind::Finding,
            title: None,
            text: format!("memory {n}"),
            reason: MatchReason::Search,
            status: None,
        }
    }

    fn brief(symbols: usize, memories: usize) -> TaskBriefData {
        TaskBriefData {
            task: "task".to_owned(),
            symbols: (0..symbols).map(symbol).collect(),
            memories: (0..memories).map(memory).collect(),
            test: None,
            commits: Vec::new(),
            quirks: Vec::new(),
            quirks_error: None,
            omitted: TaskBriefOmitted::default(),
        }
    }

    /// `omitted`, the memory count and the symbol count of one page.
    fn shape(env: &Value) -> (Value, usize, usize) {
        let data = &env["data"];
        let count = |key: &str| data[key].as_array().map_or(0, Vec::len);
        (data["omitted"].clone(), count("memories"), count("symbols"))
    }

    #[test]
    fn budget_drops_bodies_then_graphs_then_memories_then_symbols() {
        let mut budget = ROOMY;
        let mut seen = Vec::new();
        // Each round allows one byte less than the last page, forcing exactly the next drop.
        let floor = loop {
            match pack_task_brief(brief(5, 5), false, budget) {
                Ok(page) => {
                    let env: Value = serde_json::from_str(&page).unwrap();
                    assert_eq!(env["truncated"], !seen.is_empty(), "{env}");
                    seen.push(shape(&env));
                    budget.bytes = page.len() - 1;
                }
                Err(err) => break err,
            }
        };

        let body = json!({"bodies": true});
        let graph = json!({"bodies": true, "graph": true});
        let omitted = |memories: u32, symbols: u32| {
            let mut value = graph.clone();
            value["memories"] = json!(memories);
            if symbols > 0 {
                value["symbols"] = json!(symbols);
            }
            value
        };
        let expected = [
            (Value::Null, 5, 5),
            (body, 5, 5),
            (graph.clone(), 5, 5),
            (omitted(1, 0), 4, 5),
            (omitted(2, 0), 3, 5),
            (omitted(2, 1), 3, 4),
            (omitted(2, 2), 3, 3),
        ];
        assert_eq!(seen, expected);
        assert_eq!(floor.code, ErrorCode::BudgetTooSmall);
        let needed = floor.details.and_then(|d| d.needed_bytes).unwrap();
        assert_eq!(needed, budget.bytes + 1);
    }

    #[test]
    fn an_incomplete_read_marks_the_page_truncated() {
        let page = pack_task_brief(brief(1, 1), true, ROOMY).unwrap();
        let env: Value = serde_json::from_str(&page).unwrap();
        assert_eq!(env["truncated"], true);
        assert!(env["data"].get("omitted").is_none(), "{env}");
    }
}
