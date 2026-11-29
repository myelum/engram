//! Domain-tagged SHA-256 hashing over RFC 8785 canonical JSON and 32-bucket set partitioning.

use sha2::{Digest, Sha256};

use crate::contract::{
    CanonicalValue, ChangeOp, CommitArgs, EvidenceRef, HandoffSaveArgs, MemoryKind,
    ReleaseClaimSpec, RollbackArgs, StoryStatus, TicketKind, VerificationStatus, canonical_obj,
    to_canonical_json,
};

/// Number of radix buckets in every sealed set (`ARCHITECTURE.md:90`).
pub const NUM_BUCKETS: usize = 32;

/// Maximum active memories in a committed state (`ARCHITECTURE.md:103`).
pub const MAX_ACTIVE_MEMORIES: usize = 4_096;
/// Maximum unarchived tickets in a committed state.
pub const MAX_TICKETS: usize = 2_048;
/// Maximum dependency edges in a committed state.
pub const MAX_EDGES: usize = 8_192;

/// Snapshot hash format version tag.
pub const SNAPSHOT_FORMAT_TAG: &str = "engram.snapshot.v1";

/// Computes `SHA-256(domain_tag || 0x00 || canonical_json(val))`.
#[must_use]
pub fn hash_domain(domain_tag: &str, val: &CanonicalValue) -> [u8; 32] {
    let canonical = to_canonical_json(val);
    let mut hasher = Sha256::new();
    hasher.update(domain_tag.as_bytes());
    hasher.update([0u8]);
    hasher.update(canonical.as_bytes());
    let out = hasher.finalize();
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&out);
    bytes
}

/// Computes the 32-bucket index (`0..32`) from the first 5 bits of `SHA-256(logical_id)`.
#[must_use]
pub fn bucket_index(logical_id: &str) -> u8 {
    let digest = Sha256::digest(logical_id.as_bytes());
    digest[0] >> 3
}

/// Content hash for interned `memory_text` payload.
#[must_use]
pub fn hash_memory_text(text: &str) -> [u8; 32] {
    hash_domain(
        "engram.v1.memory_text",
        &CanonicalValue::String(text.to_owned()),
    )
}

/// Immutable memory revision inputs hashed into `memory_rev.rev`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryRevPreimage {
    pub id: String,
    pub kind: MemoryKind,
    pub text_hash: [u8; 32],
    pub story: Option<String>,
    pub archived: bool,
    pub pinned: bool,
    pub last_touch: i64,
    pub origin: String,
    pub verification_status: VerificationStatus,
    pub evidence: Option<EvidenceRef>,
    pub supersedes: Vec<String>,
    pub contradicts: Vec<String>,
    pub scope_paths: Vec<String>,
}

/// Computes canonical SHA-256 revision digest for a `memory_rev` row (never uses local `textId`).
#[must_use]
pub fn hash_memory_rev(m: &MemoryRevPreimage) -> [u8; 32] {
    let ev = match &m.evidence {
        Some(e) => canonical_obj([
            ("blob", CanonicalValue::String(e.blob.clone())),
            ("path", CanonicalValue::String(e.path.clone())),
            (
                "symbol",
                e.symbol
                    .as_ref()
                    .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
            ),
        ]),
        None => CanonicalValue::Null,
    };
    let mut sup = m.supersedes.clone();
    sup.sort();
    let mut con = m.contradicts.clone();
    con.sort();
    let mut val = canonical_obj([
        ("archived", CanonicalValue::Bool(m.archived)),
        (
            "contradicts",
            CanonicalValue::Array(con.into_iter().map(CanonicalValue::String).collect()),
        ),
        ("evidence", ev),
        ("id", CanonicalValue::String(m.id.clone())),
        ("kind", CanonicalValue::String(m.kind.as_str().to_owned())),
        ("lastTouch", CanonicalValue::Int(m.last_touch)),
        ("origin", CanonicalValue::String(m.origin.clone())),
        ("pinned", CanonicalValue::Bool(m.pinned)),
        (
            "story",
            m.story
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        (
            "supersedes",
            CanonicalValue::Array(sup.into_iter().map(CanonicalValue::String).collect()),
        ),
        ("textHash", CanonicalValue::String(hex::encode(m.text_hash))),
        (
            "verificationStatus",
            CanonicalValue::String(m.verification_status.as_str().to_owned()),
        ),
    ]);
    if !m.scope_paths.is_empty()
        && let CanonicalValue::Object(map) = &mut val
    {
        let mut scopes = normalize_scope_paths(&m.scope_paths);
        scopes.sort();
        scopes.dedup();
        map.insert(
            "scopePaths".to_owned(),
            CanonicalValue::Array(scopes.into_iter().map(CanonicalValue::String).collect()),
        );
    }
    hash_domain("engram.v1.memory_rev", &val)
}

/// Normalizes repo-relative scope prefixes (strips trailing `/`, sorts, deduplicates).
#[must_use]
pub fn normalize_scope_paths(paths: &[String]) -> Vec<String> {
    let mut out: Vec<String> = paths
        .iter()
        .map(|p| p.trim_end_matches('/').to_owned())
        .filter(|p| !p.is_empty())
        .collect();
    out.sort();
    out.dedup();
    out
}

/// Immutable ticket revision inputs hashed into `ticket_rev.rev`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TicketRevPreimage {
    pub id: String,
    pub kind: TicketKind,
    pub epic: Option<String>,
    pub title: String,
    pub priority: Option<u8>,
    pub owner: Option<String>,
    pub acceptance: Option<String>,
    pub status: Option<StoryStatus>,
}

/// Computes canonical SHA-256 revision digest for a `ticket_rev` row.
#[must_use]
pub fn hash_ticket_rev(t: &TicketRevPreimage) -> [u8; 32] {
    let val = canonical_obj([
        (
            "acceptance",
            t.acceptance
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        (
            "epic",
            t.epic
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        ("id", CanonicalValue::String(t.id.clone())),
        ("kind", CanonicalValue::String(t.kind.as_str().to_owned())),
        (
            "owner",
            t.owner
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        (
            "priority",
            t.priority
                .map_or(CanonicalValue::Null, |p| CanonicalValue::Int(i64::from(p))),
        ),
        (
            "status",
            t.status.map_or(CanonicalValue::Null, |s| {
                CanonicalValue::String(s.as_str().to_owned())
            }),
        ),
        ("title", CanonicalValue::String(t.title.clone())),
    ]);
    hash_domain("engram.v1.ticket_rev", &val)
}

/// Computes the deterministic bucket digest for `(id -> rev)` membership rows,
/// sorting members by binary UTF-8 logical ID.
#[must_use]
pub fn hash_id_rev_bucket(domain_tag: &str, members: &[(String, [u8; 32])]) -> [u8; 32] {
    let mut sorted: Vec<(&str, &[u8; 32])> =
        members.iter().map(|(id, rev)| (id.as_str(), rev)).collect();
    sorted.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    let arr = sorted
        .into_iter()
        .map(|(id, rev)| {
            CanonicalValue::Array(vec![
                CanonicalValue::String(id.to_owned()),
                CanonicalValue::String(hex::encode(rev)),
            ])
        })
        .collect();
    hash_domain(domain_tag, &CanonicalValue::Array(arr))
}

/// Computes the deterministic bucket digest for edge rows `(story, requires)`,
/// sorting by binary `(story, requires)`.
#[must_use]
pub fn hash_edge_bucket(edges: &[(String, String)]) -> [u8; 32] {
    let mut sorted: Vec<(&str, &str)> = edges
        .iter()
        .map(|(s, r)| (s.as_str(), r.as_str()))
        .collect();
    sorted.sort_by(|a, b| {
        a.0.as_bytes()
            .cmp(b.0.as_bytes())
            .then_with(|| a.1.as_bytes().cmp(b.1.as_bytes()))
    });
    let arr = sorted
        .into_iter()
        .map(|(s, r)| {
            CanonicalValue::Array(vec![
                CanonicalValue::String(s.to_owned()),
                CanonicalValue::String(r.to_owned()),
            ])
        })
        .collect();
    hash_domain("engram.v1.bucket.edge", &CanonicalValue::Array(arr))
}

/// Computes the set root digest over its ordered 32-element bucket hash vector.
#[must_use]
pub fn hash_set_root(set_kind_tag: &str, buckets: &[[u8; 32]; NUM_BUCKETS]) -> [u8; 32] {
    let arr = buckets
        .iter()
        .map(|b| CanonicalValue::String(hex::encode(b)))
        .collect();
    hash_domain(set_kind_tag, &CanonicalValue::Array(arr))
}

/// Computes canonical ordered changes digest for `commit.changes[]`.
#[must_use]
pub fn hash_changes(changes: &[ChangeOp]) -> [u8; 32] {
    let arr = changes.iter().map(change_to_canonical).collect();
    hash_domain("engram.v1.changes", &CanonicalValue::Array(arr))
}

/// Computes canonical semantic request digest for `commit` (includes `releaseClaim`, excludes budget/transport).
#[must_use]
pub fn hash_commit_request(args: &CommitArgs, actor: &str) -> [u8; 32] {
    let rc = args
        .release_claim
        .as_ref()
        .map_or(CanonicalValue::Null, release_claim_canonical);
    let val = canonical_obj([
        ("actor", CanonicalValue::String(actor.to_owned())),
        (
            "changes",
            CanonicalValue::Array(args.changes.iter().map(change_to_canonical).collect()),
        ),
        (
            "expectHead",
            CanonicalValue::String(args.expect_head.clone()),
        ),
        ("message", CanonicalValue::String(args.message.clone())),
        ("op", CanonicalValue::String("commit".to_owned())),
        ("releaseClaim", rc),
    ]);
    hash_domain("engram.v1.request", &val)
}

/// Computes canonical semantic request digest for `rollback`.
#[must_use]
pub fn hash_rollback_request(args: &RollbackArgs, actor: &str) -> [u8; 32] {
    let val = canonical_obj([
        ("actor", CanonicalValue::String(actor.to_owned())),
        (
            "expectHead",
            CanonicalValue::String(args.expect_head.clone()),
        ),
        ("op", CanonicalValue::String("rollback".to_owned())),
        ("target", CanonicalValue::String(args.target.clone())),
    ]);
    hash_domain("engram.v1.request", &val)
}

/// Computes canonical semantic request digest for `handoff_save`.
///
/// Preserves the exact v1.1 preimage when `args.notes` is `None` (so pre-migration receipts replay
/// identically after v2 -> v3 migration), and includes `"notes"` when `Some` so notes affect idempotency.
#[must_use]
pub fn hash_handoff_save_request(args: &HandoffSaveArgs) -> [u8; 32] {
    let opt_s = |v: &Option<String>| {
        v.as_ref()
            .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone()))
    };
    let arr = |xs: &[String]| {
        CanonicalValue::Array(
            xs.iter()
                .map(|s| CanonicalValue::String(s.clone()))
                .collect(),
        )
    };
    let mut val = canonical_obj([
        ("branch", opt_s(&args.branch)),
        ("completed", arr(&args.completed)),
        ("harness", opt_s(&args.harness)),
        ("model", opt_s(&args.model)),
        ("nextSteps", arr(&args.next_steps)),
        ("op", CanonicalValue::String("handoff_save".to_owned())),
        ("openQuestions", arr(&args.open_questions)),
        ("session", opt_s(&args.session)),
        ("story", opt_s(&args.story)),
        ("summary", CanonicalValue::String(args.summary.clone())),
        ("supersedesId", opt_s(&args.supersedes_id)),
        (
            "tokenCount",
            args.token_count.map_or(CanonicalValue::Null, |n| {
                CanonicalValue::Int(i64::try_from(n).unwrap_or(i64::MAX))
            }),
        ),
        ("touchedFiles", arr(&args.touched_files)),
        ("verification", opt_s(&args.verification)),
    ]);
    if let CanonicalValue::Object(map) = &mut val {
        if let Some(notes) = &args.notes {
            map.insert("notes".to_owned(), CanonicalValue::String(notes.clone()));
        }
        if let Some(git_head) = &args.git_head {
            map.insert(
                "gitHead".to_owned(),
                CanonicalValue::String(git_head.clone()),
            );
        }
        if !args.tracked_files.is_empty() {
            let tf = args
                .tracked_files
                .iter()
                .map(|f| {
                    canonical_obj([
                        ("blob", CanonicalValue::String(f.blob.clone())),
                        ("path", CanonicalValue::String(f.path.clone())),
                    ])
                })
                .collect();
            map.insert("trackedFiles".to_owned(), CanonicalValue::Array(tf));
        }
        if !args.checks.is_empty() {
            let checks = args.checks.iter().map(handoff_check_canonical).collect();
            map.insert("checks".to_owned(), CanonicalValue::Array(checks));
        }
    }
    hash_domain("engram.v1.request.handoff_save", &val)
}

fn handoff_check_canonical(check: &crate::contract::HandoffCheck) -> CanonicalValue {
    let opt_s = |v: &Option<String>| {
        v.as_ref()
            .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone()))
    };
    let outcome = match check.outcome {
        crate::contract::CheckOutcome::Pass => "pass",
        crate::contract::CheckOutcome::Fail => "fail",
        crate::contract::CheckOutcome::Untested => "untested",
    };
    canonical_obj([
        ("command", opt_s(&check.command)),
        ("coverage", opt_s(&check.coverage)),
        (
            "files",
            CanonicalValue::Array(
                check
                    .files
                    .iter()
                    .map(|p| CanonicalValue::String(p.clone()))
                    .collect(),
            ),
        ),
        ("name", CanonicalValue::String(check.name.clone())),
        ("outcome", CanonicalValue::String(outcome.to_owned())),
        ("platform", opt_s(&check.platform)),
        ("reportedBy", opt_s(&check.reported_by)),
    ])
}

/// Snapshot preimage fields (`ARCHITECTURE.md:101`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotPreimage {
    pub project_id: String,
    pub seq: i64,
    pub parent: Option<[u8; 32]>,
    pub restored_from: Option<[u8; 32]>,
    pub active_memory_set: [u8; 32],
    pub archived_memory_set: [u8; 32],
    pub ticket_set: [u8; 32],
    pub edge_set: [u8; 32],
    pub changes_digest: [u8; 32],
    pub message: String,
    pub actor: String,
    pub at: i64,
}

/// Computes the deterministic SHA-256 snapshot hash.
#[must_use]
pub fn hash_snapshot(s: &SnapshotPreimage) -> [u8; 32] {
    let val = canonical_obj([
        (
            "activeMemorySet",
            CanonicalValue::String(hex::encode(s.active_memory_set)),
        ),
        ("actor", CanonicalValue::String(s.actor.clone())),
        (
            "archivedMemorySet",
            CanonicalValue::String(hex::encode(s.archived_memory_set)),
        ),
        ("at", CanonicalValue::Int(s.at)),
        (
            "changesDigest",
            CanonicalValue::String(hex::encode(s.changes_digest)),
        ),
        ("edgeSet", CanonicalValue::String(hex::encode(s.edge_set))),
        (
            "format",
            CanonicalValue::String(SNAPSHOT_FORMAT_TAG.to_owned()),
        ),
        ("message", CanonicalValue::String(s.message.clone())),
        (
            "parent",
            s.parent.map_or(CanonicalValue::Null, |h| {
                CanonicalValue::String(hex::encode(h))
            }),
        ),
        ("projectId", CanonicalValue::String(s.project_id.clone())),
        (
            "restoredFrom",
            s.restored_from.map_or(CanonicalValue::Null, |h| {
                CanonicalValue::String(hex::encode(h))
            }),
        ),
        ("seq", CanonicalValue::Int(s.seq)),
        (
            "ticketSet",
            CanonicalValue::String(hex::encode(s.ticket_set)),
        ),
    ]);
    hash_domain("engram.v1.snapshot", &val)
}

fn release_claim_canonical(rc: &ReleaseClaimSpec) -> CanonicalValue {
    canonical_obj([
        ("claimId", CanonicalValue::String(rc.claim_id.clone())),
        ("run", CanonicalValue::String(rc.run.clone())),
        ("story", CanonicalValue::String(rc.story.clone())),
    ])
}

fn change_to_canonical(c: &ChangeOp) -> CanonicalValue {
    match c {
        ChangeOp::MemoryPut { .. } => memory_put_canonical(c),
        ChangeOp::MemoryTouch { id } => canonical_obj([
            ("id", CanonicalValue::String(id.clone())),
            ("type", CanonicalValue::String("memory.touch".to_owned())),
        ]),
        ChangeOp::MemoryArchive { id } => canonical_obj([
            ("id", CanonicalValue::String(id.clone())),
            ("type", CanonicalValue::String("memory.archive".to_owned())),
        ]),
        ChangeOp::MemoryRestore { id } => canonical_obj([
            ("id", CanonicalValue::String(id.clone())),
            ("type", CanonicalValue::String("memory.restore".to_owned())),
        ]),
        ChangeOp::TicketPut { .. } => ticket_put_canonical(c),
        ChangeOp::TicketPatch { .. } => ticket_patch_canonical(c),
        ChangeOp::TicketArchive { id } => canonical_obj([
            ("id", CanonicalValue::String(id.clone())),
            ("type", CanonicalValue::String("ticket.archive".to_owned())),
        ]),
        ChangeOp::EdgeAdd { story, requires } => canonical_obj([
            ("requires", CanonicalValue::String(requires.clone())),
            ("story", CanonicalValue::String(story.clone())),
            ("type", CanonicalValue::String("edge.add".to_owned())),
        ]),
        ChangeOp::EdgeRemove { story, requires } => canonical_obj([
            ("requires", CanonicalValue::String(requires.clone())),
            ("story", CanonicalValue::String(story.clone())),
            ("type", CanonicalValue::String("edge.remove".to_owned())),
        ]),
    }
}

fn memory_put_canonical(c: &ChangeOp) -> CanonicalValue {
    let ChangeOp::MemoryPut {
        id,
        kind,
        text,
        pinned,
        story,
        origin,
        verification_status,
        evidence,
        supersedes,
        contradicts,
        scope_paths,
    } = c
    else {
        return CanonicalValue::Null;
    };
    let ev = evidence.as_ref().map_or(CanonicalValue::Null, |e| {
        canonical_obj([
            ("blob", CanonicalValue::String(e.blob.clone())),
            ("path", CanonicalValue::String(e.path.clone())),
            (
                "symbol",
                e.symbol
                    .as_ref()
                    .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
            ),
        ])
    });
    let mut obj = canonical_obj([
        (
            "contradicts",
            CanonicalValue::Array(
                contradicts
                    .iter()
                    .map(|s| CanonicalValue::String(s.clone()))
                    .collect(),
            ),
        ),
        ("evidence", ev),
        ("id", CanonicalValue::String(id.clone())),
        ("kind", CanonicalValue::String(kind.as_str().to_owned())),
        ("origin", CanonicalValue::String(origin.clone())),
        ("pinned", CanonicalValue::Bool(*pinned)),
        (
            "story",
            story
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        (
            "supersedes",
            CanonicalValue::Array(
                supersedes
                    .iter()
                    .map(|s| CanonicalValue::String(s.clone()))
                    .collect(),
            ),
        ),
        ("text", CanonicalValue::String(text.clone())),
        ("type", CanonicalValue::String("memory.put".to_owned())),
        (
            "verificationStatus",
            CanonicalValue::String(verification_status.as_str().to_owned()),
        ),
    ]);
    if !scope_paths.is_empty()
        && let CanonicalValue::Object(map) = &mut obj
    {
        let scopes = normalize_scope_paths(scope_paths);
        map.insert(
            "scopePaths".to_owned(),
            CanonicalValue::Array(scopes.into_iter().map(CanonicalValue::String).collect()),
        );
    }
    obj
}

fn ticket_put_canonical(c: &ChangeOp) -> CanonicalValue {
    let ChangeOp::TicketPut {
        id,
        kind,
        title,
        epic,
        status,
        priority,
        owner,
        acceptance,
    } = c
    else {
        return CanonicalValue::Null;
    };
    canonical_obj([
        (
            "acceptance",
            acceptance
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        (
            "epic",
            epic.as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        ("id", CanonicalValue::String(id.clone())),
        ("kind", CanonicalValue::String(kind.as_str().to_owned())),
        (
            "owner",
            owner
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        (
            "priority",
            priority.map_or(CanonicalValue::Null, |p| CanonicalValue::Int(i64::from(p))),
        ),
        (
            "status",
            status.map_or(CanonicalValue::Null, |s| {
                CanonicalValue::String(s.as_str().to_owned())
            }),
        ),
        ("title", CanonicalValue::String(title.clone())),
        ("type", CanonicalValue::String("ticket.put".to_owned())),
    ])
}

fn ticket_patch_canonical(c: &ChangeOp) -> CanonicalValue {
    let ChangeOp::TicketPatch {
        id,
        title,
        status,
        priority,
        owner,
        acceptance,
    } = c
    else {
        return CanonicalValue::Null;
    };
    canonical_obj([
        (
            "acceptance",
            acceptance
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        ("id", CanonicalValue::String(id.clone())),
        (
            "owner",
            owner
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        (
            "priority",
            priority.map_or(CanonicalValue::Null, |p| CanonicalValue::Int(i64::from(p))),
        ),
        (
            "status",
            status.map_or(CanonicalValue::Null, |s| {
                CanonicalValue::String(s.as_str().to_owned())
            }),
        ),
        (
            "title",
            title
                .as_ref()
                .map_or(CanonicalValue::Null, |s| CanonicalValue::String(s.clone())),
        ),
        ("type", CanonicalValue::String("ticket.patch".to_owned())),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bucket_index_stays_in_0_to_31_and_hashes_are_golden_deterministic() {
        for i in 0..200 {
            let idx = bucket_index(&format!("D{i}"));
            assert!(idx < 32);
        }
        let h1 = hash_memory_text("Return spans, not files");
        let mut independent = Sha256::new();
        independent.update(b"engram.v1.memory_text\0\"Return spans, not files\"");
        let expected: [u8; 32] = independent.finalize().into();
        assert_eq!(
            h1, expected,
            "memory_text digest must match independent SHA-256 preimage"
        );
        assert_eq!(hex::encode(h1).len(), 64);

        let rev = hash_memory_rev(&MemoryRevPreimage {
            id: "D17".to_owned(),
            kind: MemoryKind::Decision,
            text_hash: h1,
            story: Some("S42".to_owned()),
            archived: false,
            pinned: false,
            last_touch: 1_795_700_000,
            origin: "agent".to_owned(),
            verification_status: VerificationStatus::Unverified,
            evidence: None,
            supersedes: vec![],
            contradicts: vec![],
            scope_paths: vec![],
        });
        let expected_rev_preimage = format!(
            "engram.v1.memory_rev\0{{\"archived\":false,\"contradicts\":[],\"evidence\":null,\"id\":\"D17\",\"kind\":\"decision\",\"lastTouch\":1795700000,\"origin\":\"agent\",\"pinned\":false,\"story\":\"S42\",\"supersedes\":[],\"textHash\":\"{}\",\"verificationStatus\":\"unverified\"}}",
            hex::encode(h1)
        );
        let expected_rev: [u8; 32] = Sha256::digest(expected_rev_preimage.as_bytes()).into();
        assert_eq!(rev, expected_rev, "memory_rev golden preimage mismatch");

        let bucket = hash_id_rev_bucket("engram.v1.bucket.active_mem", &[("D17".to_owned(), rev)]);
        let expected_bucket_preimage = format!(
            "engram.v1.bucket.active_mem\0[[\"D17\",\"{}\"]]",
            hex::encode(rev)
        );
        let expected_bucket: [u8; 32] = Sha256::digest(expected_bucket_preimage.as_bytes()).into();
        assert_eq!(bucket, expected_bucket, "bucket golden preimage mismatch");

        let buckets = [bucket; NUM_BUCKETS];
        let set_root = hash_set_root("engram.v1.set.active_mem", &buckets);
        let bucket_hex = hex::encode(bucket);
        let items: Vec<String> = (0..NUM_BUCKETS)
            .map(|_| format!("\"{bucket_hex}\""))
            .collect();
        let expected_set_preimage = format!("engram.v1.set.active_mem\0[{}]", items.join(","));
        let expected_set: [u8; 32] = Sha256::digest(expected_set_preimage.as_bytes()).into();
        assert_eq!(set_root, expected_set, "set_root golden preimage mismatch");

        let snap = hash_snapshot(&SnapshotPreimage {
            project_id: "00000000-0000-4000-8000-000000000001".to_owned(),
            seq: 1,
            parent: None,
            restored_from: None,
            at: 1_795_700_000,
            actor: "admin".to_owned(),
            message: "genesis".to_owned(),
            active_memory_set: set_root,
            archived_memory_set: set_root,
            ticket_set: set_root,
            edge_set: set_root,
            changes_digest: expected_bucket,
        });
        let s_hex = hex::encode(set_root);
        let c_hex = hex::encode(expected_bucket);
        let expected_snap_preimage = format!(
            "engram.v1.snapshot\0{{\"activeMemorySet\":\"{s_hex}\",\"actor\":\"admin\",\"archivedMemorySet\":\"{s_hex}\",\"at\":1795700000,\"changesDigest\":\"{c_hex}\",\"edgeSet\":\"{s_hex}\",\"format\":\"engram.snapshot.v1\",\"message\":\"genesis\",\"parent\":null,\"projectId\":\"00000000-0000-4000-8000-000000000001\",\"restoredFrom\":null,\"seq\":1,\"ticketSet\":\"{s_hex}\"}}"
        );
        let expected_snap: [u8; 32] = Sha256::digest(expected_snap_preimage.as_bytes()).into();
        assert_eq!(snap, expected_snap, "snapshot golden preimage mismatch");
    }

    #[test]
    fn handoff_save_request_digest_preserves_v11_preimage_when_notes_absent_and_changes_when_present()
     {
        let base = HandoffSaveArgs {
            request_id: "55550000-0000-4000-8000-000000000002".to_owned(),
            story: Some("S1".to_owned()),
            branch: Some("main".to_owned()),
            session: None,
            harness: None,
            model: None,
            token_count: Some(250_000),
            summary: "checkpoint".to_owned(),
            completed: vec!["a".to_owned()],
            next_steps: vec!["b".to_owned()],
            touched_files: vec!["src/lib.rs".to_owned()],
            open_questions: vec![],
            verification: Some("ok".to_owned()),
            notes: None,
            git_head: None,
            tracked_files: vec![],
            checks: vec![],
            supersedes_id: None,
        };
        let d_none = hash_handoff_save_request(&base);
        let expected_v11_preimage = "engram.v1.request.handoff_save\0{\"branch\":\"main\",\"completed\":[\"a\"],\"harness\":null,\"model\":null,\"nextSteps\":[\"b\"],\"op\":\"handoff_save\",\"openQuestions\":[],\"session\":null,\"story\":\"S1\",\"summary\":\"checkpoint\",\"supersedesId\":null,\"tokenCount\":250000,\"touchedFiles\":[\"src/lib.rs\"],\"verification\":\"ok\"}";
        let expected_v11: [u8; 32] = Sha256::digest(expected_v11_preimage.as_bytes()).into();
        assert_eq!(
            d_none, expected_v11,
            "absent notes must preserve exact v1.1 digest preimage"
        );

        let mut with_notes = base;
        with_notes.notes = Some("debug log".to_owned());
        let d_some = hash_handoff_save_request(&with_notes);
        assert_ne!(
            d_some, d_none,
            "present notes must change handoff_save idempotency digest"
        );
    }
}
