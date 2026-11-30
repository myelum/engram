//! FR2a: relaxed recall query terms (stop words dropped, identifier parts added) for the single
//! labeled retry after a zero-hit literal first page.

use std::collections::BTreeSet;

use crate::core::ident::split_identifier;

/// Common English words dropped from relaxed retry terms; identifier parts are never filtered.
pub const STOP_WORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "by", "do", "does", "find", "for", "from", "how",
    "in", "into", "is", "it", "me", "of", "on", "or", "show", "that", "the", "this", "to", "was",
    "what", "when", "where", "which", "who", "why", "with",
];

/// Builds the ORed term list for one relaxed recall retry: lower-cased whitespace terms minus
/// stop words, each kept term plus its [`split_identifier`] parts (parts are never stop-filtered),
/// deduped in first-seen order. `None` when no term remains, or nothing was dropped and no term
/// splits (the retry would add nothing over the literal query).
#[must_use]
pub fn relaxed_terms(q: &str) -> Option<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut dropped = false;
    let mut split_any = false;
    for raw in q.split_whitespace() {
        let term = raw.to_lowercase();
        if STOP_WORDS.contains(&term.as_str()) {
            dropped = true;
            continue;
        }
        let parts = split_identifier(&term);
        if parts.len() > 1 || parts.first().is_some_and(|p| p != &term) {
            split_any = true;
        }
        for t in std::iter::once(term).chain(parts) {
            if seen.insert(t.clone()) {
                out.push(t);
            }
        }
    }
    if out.is_empty() || (!dropped && !split_any) {
        return None;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::relaxed_terms;

    fn terms(q: &str) -> Vec<String> {
        relaxed_terms(q).unwrap_or_default()
    }

    #[test]
    fn drops_stop_words_and_keeps_content_terms() {
        assert_eq!(
            terms("move tab into new workspace"),
            ["move", "tab", "new", "workspace"]
        );
        assert_eq!(terms("find the sheet loader"), ["sheet", "loader"]);
        assert_eq!(terms("find loader"), ["loader"]);
    }

    #[test]
    fn adds_identifier_parts_without_stop_filtering_them() {
        assert_eq!(
            terms("move_tab_to_workspace"),
            ["move_tab_to_workspace", "move", "tab", "to", "workspace"]
        );
        assert_eq!(
            terms("parse_HTTP_request"),
            ["parse_http_request", "parse", "http", "request"]
        );
        assert_eq!(terms("init_index"), ["init_index", "init", "index"]);
    }

    #[test]
    fn none_when_nothing_dropped_and_no_term_splits() {
        assert!(relaxed_terms("move tab").is_none());
        assert!(relaxed_terms("sheet loader").is_none());
        assert!(relaxed_terms("HTTPServer").is_none());
        assert!(relaxed_terms("tab tab").is_none());
    }

    #[test]
    fn none_when_no_terms_remain_or_query_empty() {
        assert!(relaxed_terms("the and of").is_none());
        assert!(relaxed_terms("").is_none());
        assert!(relaxed_terms("   ").is_none());
    }

    #[test]
    fn dedups_in_first_seen_order() {
        assert_eq!(terms("the tab tab"), ["tab"]);
        assert_eq!(terms("tab move_tab"), ["tab", "move_tab", "move"]);
    }
}
