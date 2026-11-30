//! Pure domain state transitions: zero SQL, filesystem, harness names, or system clock access.

pub mod activity;
pub mod boot;
pub mod boot_rank;
pub mod brief;
pub mod heat;
pub mod ident;
pub mod ledger;
pub mod ledger_request;
pub mod resume;
pub mod tickets;
