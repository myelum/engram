//! Pure ticket DAG validation, cycle detection, topological satisfaction, and ready selection.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use crate::contract::{DomainError, ErrorCode, StoryStatus, TicketKind, TicketNeighbor};

/// Maximum total neighbor nodes expanded on one `ready` page (`ARCHITECTURE.md:105`).
pub const MAX_EXPLANATION_NODES_PER_PAGE: usize = 64;

/// Ticket state used by pure graph validation and ready queries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TicketRecord {
    pub id: String,
    pub kind: TicketKind,
    pub epic: Option<String>,
    pub title: String,
    pub priority: Option<u8>,
    pub owner: Option<String>,
    pub acceptance: Option<String>,
    pub status: Option<StoryStatus>,
}

/// Output of validating a prospective ticket + edge graph.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedGraph {
    /// Stories whose prerequisites are NOT all transitively satisfied.
    pub blocked_stories: BTreeSet<String>,
    /// Stories that are `done` AND have all prerequisites transitively satisfied.
    pub satisfied_stories: BTreeSet<String>,
}

/// Validates a complete prospective ticket + edge state (`ARCHITECTURE.md:105`):
/// - Stories reference an existing unarchived `Epic`.
/// - Edges reference existing unarchived `Story` endpoints; no self-edges or cycles.
/// - Computes topological `satisfied(S) = done(S) AND all(satisfied(P))` and `blocked(S)`.
/// - Any story in `transitioned_to_active_or_done` must have all prerequisites satisfied.
pub fn validate_ticket_graph(
    tickets: &BTreeMap<String, TicketRecord>,
    edges: &BTreeSet<(String, String)>,
    transitioned_to_active_or_done: &BTreeSet<String>,
) -> Result<ValidatedGraph, DomainError> {
    validate_ticket_records(tickets)?;
    let (requires_map, dependents_map, in_degree) = build_graph_adjacency(tickets, edges)?;
    let topo_order = topo_sort_stories(&dependents_map, in_degree)?;

    let mut satisfied_stories = BTreeSet::new();
    let mut blocked_stories = BTreeSet::new();

    for story_id in topo_order {
        let prereqs_satisfied = requires_map
            .get(story_id)
            .is_none_or(|reqs| reqs.iter().all(|r| satisfied_stories.contains(*r)));

        if !prereqs_satisfied {
            blocked_stories.insert(story_id.to_owned());
        }
        let is_done = tickets
            .get(story_id)
            .is_some_and(|t| t.status == Some(StoryStatus::Done));
        if is_done && prereqs_satisfied {
            satisfied_stories.insert(story_id.to_owned());
        }
    }

    for story_id in transitioned_to_active_or_done {
        if blocked_stories.contains(story_id) {
            return Err(DomainError::new(
                ErrorCode::InvalidTransition,
                format!("story '{story_id}' has unsatisfied prerequisites"),
            ));
        }
    }

    Ok(ValidatedGraph {
        blocked_stories,
        satisfied_stories,
    })
}

fn validate_ticket_records(tickets: &BTreeMap<String, TicketRecord>) -> Result<(), DomainError> {
    for ticket in tickets.values() {
        match ticket.kind {
            TicketKind::Epic => {
                if ticket.epic.is_some()
                    || ticket.status.is_some()
                    || ticket.priority.is_some()
                    || ticket.owner.is_some()
                    || ticket.acceptance.is_some()
                {
                    return Err(DomainError::new(
                        ErrorCode::InvalidInput,
                        format!("epic '{}' cannot carry story fields", ticket.id),
                    ));
                }
            }
            TicketKind::Story => validate_story_record(ticket, tickets)?,
        }
    }
    Ok(())
}

fn validate_story_record(
    ticket: &TicketRecord,
    tickets: &BTreeMap<String, TicketRecord>,
) -> Result<(), DomainError> {
    let Some(epic_id) = &ticket.epic else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("story '{}' missing epic", ticket.id),
        ));
    };
    if !tickets
        .get(epic_id)
        .is_some_and(|e| e.kind == TicketKind::Epic)
    {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!(
                "story '{}' references missing epic '{}'",
                ticket.id, epic_id
            ),
        ));
    }
    match ticket.status {
        Some(StoryStatus::Doing) if ticket.owner.is_none() => Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("doing story '{}' requires owner", ticket.id),
        )),
        Some(StoryStatus::Done) if ticket.acceptance.is_none() => Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("done story '{}' requires acceptance notes", ticket.id),
        )),
        Some(_) => Ok(()),
        None => Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("story '{}' missing status", ticket.id),
        )),
    }
}

type AdjacencyMaps<'a> = (
    BTreeMap<&'a str, Vec<&'a str>>,
    BTreeMap<&'a str, Vec<&'a str>>,
    BTreeMap<&'a str, usize>,
);

fn build_graph_adjacency<'a>(
    tickets: &'a BTreeMap<String, TicketRecord>,
    edges: &'a BTreeSet<(String, String)>,
) -> Result<AdjacencyMaps<'a>, DomainError> {
    let mut requires_map: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut dependents_map: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut in_degree: BTreeMap<&str, usize> = BTreeMap::new();

    for (id, t) in tickets {
        if t.kind == TicketKind::Story {
            requires_map.insert(id.as_str(), Vec::new());
            dependents_map.insert(id.as_str(), Vec::new());
            in_degree.insert(id.as_str(), 0);
        }
    }

    for (story, req) in edges {
        if story == req {
            return Err(DomainError::new(
                ErrorCode::CycleDetected,
                format!("self-edge on story '{story}'"),
            ));
        }
        let story_ok = tickets
            .get(story)
            .is_some_and(|t| t.kind == TicketKind::Story);
        let req_ok = tickets
            .get(req)
            .is_some_and(|t| t.kind == TicketKind::Story);
        if !story_ok || !req_ok {
            return Err(DomainError::new(
                ErrorCode::InvalidTransition,
                format!("edge '{story}' -> '{req}' references missing or non-story ticket"),
            ));
        }
        if let Some(v) = requires_map.get_mut(story.as_str()) {
            v.push(req.as_str());
        }
        if let Some(v) = dependents_map.get_mut(req.as_str()) {
            v.push(story.as_str());
        }
        if let Some(deg) = in_degree.get_mut(story.as_str()) {
            *deg += 1;
        }
    }

    Ok((requires_map, dependents_map, in_degree))
}

fn topo_sort_stories<'a>(
    dependents_map: &BTreeMap<&'a str, Vec<&'a str>>,
    mut in_degree: BTreeMap<&'a str, usize>,
) -> Result<Vec<&'a str>, DomainError> {
    let mut queue: VecDeque<&str> = in_degree
        .iter()
        .filter(|&(_, &deg)| deg == 0)
        .map(|(&id, _)| id)
        .collect();
    let mut topo_order: Vec<&str> = Vec::with_capacity(in_degree.len());

    while let Some(node) = queue.pop_front() {
        topo_order.push(node);
        let Some(deps) = dependents_map.get(node) else {
            continue;
        };
        for &dep in deps {
            let Some(deg) = in_degree.get_mut(dep) else {
                continue;
            };
            *deg -= 1;
            if *deg == 0 {
                queue.push_back(dep);
            }
        }
    }

    if topo_order.len() != in_degree.len() {
        return Err(DomainError::new(
            ErrorCode::CycleDetected,
            "dependency graph contains a cycle",
        ));
    }
    Ok(topo_order)
}

/// Validates archiving a ticket: no incident edges remain, and if epic, no active child stories remain.
pub fn validate_ticket_archive(
    archived_id: &str,
    prospective_tickets: &BTreeMap<String, TicketRecord>,
    prospective_edges: &BTreeSet<(String, String)>,
) -> Result<(), DomainError> {
    if prospective_edges
        .iter()
        .any(|(s, r)| s == archived_id || r == archived_id)
    {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("cannot archive ticket '{archived_id}' while incident edges remain"),
        ));
    }
    if prospective_tickets
        .values()
        .any(|t| t.epic.as_deref() == Some(archived_id))
    {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("cannot archive epic '{archived_id}' while active stories belong to it"),
        ));
    }
    Ok(())
}

/// Returns actionable `todo` stories sorted by `priority DESC, binary id ASC`.
#[must_use]
pub fn select_ready_stories<'a>(
    tickets: &'a BTreeMap<String, TicketRecord>,
    blocked_stories: &BTreeSet<String>,
    epic_filter: Option<&str>,
) -> Vec<&'a TicketRecord> {
    let mut ready: Vec<&TicketRecord> = tickets
        .values()
        .filter(|t| {
            t.kind == TicketKind::Story
                && t.status == Some(StoryStatus::Todo)
                && !blocked_stories.contains(&t.id)
                && epic_filter.is_none_or(|e| t.epic.as_deref() == Some(e))
        })
        .collect();
    ready.sort_by(|a, b| {
        b.priority
            .unwrap_or(0)
            .cmp(&a.priority.unwrap_or(0))
            .then_with(|| a.id.as_bytes().cmp(b.id.as_bytes()))
    });
    ready
}

/// Expands outgoing `requires` edges breadth-first up to `max_depth` (`0..=2`), respecting a
/// shared per-page node budget (`remaining_budget`, initially 64).
pub fn expand_neighbors_bfs(
    start_story: &str,
    max_depth: u8,
    tickets: &BTreeMap<String, TicketRecord>,
    edges: &BTreeSet<(String, String)>,
    remaining_budget: &mut usize,
) -> Vec<TicketNeighbor> {
    if max_depth == 0 || *remaining_budget == 0 {
        return Vec::new();
    }
    let mut visited: BTreeSet<&str> = BTreeSet::new();
    visited.insert(start_story);
    let mut queue: VecDeque<(&str, u8)> = VecDeque::new();
    queue.push_back((start_story, 0));
    let mut out = Vec::new();

    while let Some((cur, depth)) = queue.pop_front() {
        if depth >= max_depth || *remaining_budget == 0 {
            continue;
        }
        let mut next_nodes: Vec<&str> = edges
            .iter()
            .filter(|(s, _)| s == cur)
            .map(|(_, r)| r.as_str())
            .collect();
        next_nodes.sort_by(|a, b| a.as_bytes().cmp(b.as_bytes()));

        for req in next_nodes {
            if *remaining_budget == 0 {
                break;
            }
            if !visited.insert(req) {
                continue;
            }
            if let Some(t) = tickets.get(req)
                && let Some(status) = t.status
            {
                out.push(TicketNeighbor {
                    id: t.id.clone(),
                    status,
                    title: t.title.clone(),
                });
                *remaining_budget -= 1;
                queue.push_back((req, depth + 1));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn epic(id: &str) -> TicketRecord {
        TicketRecord {
            id: id.to_owned(),
            kind: TicketKind::Epic,
            epic: None,
            title: format!("Epic {id}"),
            priority: None,
            owner: None,
            acceptance: None,
            status: None,
        }
    }

    fn story(id: &str, ep: &str, st: StoryStatus, prio: u8) -> TicketRecord {
        TicketRecord {
            id: id.to_owned(),
            kind: TicketKind::Story,
            epic: Some(ep.to_owned()),
            title: format!("Story {id}"),
            priority: Some(prio),
            owner: (st != StoryStatus::Todo).then(|| "agent".to_owned()),
            acceptance: (st == StoryStatus::Done).then(|| "tests green".to_owned()),
            status: Some(st),
        }
    }

    #[test]
    fn reopening_a_in_c_requires_b_requires_a_blocks_c_without_reopening_b() {
        let mut tickets = BTreeMap::new();
        tickets.insert("E1".to_owned(), epic("E1"));
        tickets.insert("A".to_owned(), story("A", "E1", StoryStatus::Todo, 2));
        tickets.insert("B".to_owned(), story("B", "E1", StoryStatus::Done, 2));
        tickets.insert("C".to_owned(), story("C", "E1", StoryStatus::Todo, 3));

        let mut edges = BTreeSet::new();
        edges.insert(("C".to_owned(), "B".to_owned()));
        edges.insert(("B".to_owned(), "A".to_owned()));

        let validated = validate_ticket_graph(&tickets, &edges, &BTreeSet::new()).unwrap();
        assert!(validated.blocked_stories.contains("B"));
        assert!(validated.blocked_stories.contains("C"));
        assert!(!validated.blocked_stories.contains("A"));

        let ready = select_ready_stories(&tickets, &validated.blocked_stories, None);
        let ready_ids: Vec<&str> = ready.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ready_ids, vec!["A"]);
    }

    #[test]
    fn rejects_cycles_and_unsatisfied_doing_transition() {
        let mut tickets = BTreeMap::new();
        tickets.insert("E1".to_owned(), epic("E1"));
        tickets.insert("A".to_owned(), story("A", "E1", StoryStatus::Todo, 1));
        tickets.insert("B".to_owned(), story("B", "E1", StoryStatus::Todo, 1));
        let mut edges = BTreeSet::new();
        edges.insert(("A".to_owned(), "B".to_owned()));
        edges.insert(("B".to_owned(), "A".to_owned()));

        assert_eq!(
            validate_ticket_graph(&tickets, &edges, &BTreeSet::new())
                .unwrap_err()
                .code,
            ErrorCode::CycleDetected
        );

        edges.remove(&("B".to_owned(), "A".to_owned()));
        tickets.insert("A".to_owned(), story("A", "E1", StoryStatus::Doing, 1));
        let transitioned = BTreeSet::from(["A".to_owned()]);
        assert_eq!(
            validate_ticket_graph(&tickets, &edges, &transitioned)
                .unwrap_err()
                .code,
            ErrorCode::InvalidTransition
        );
    }
}
