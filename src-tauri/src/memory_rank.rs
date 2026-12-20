//! How a remembered record ranks when it is read (memory spec 6.11). Pure. Nothing stores a
//! weight: rank is relevance times a time factor (by the record's type's half-life), times
//! who wrote it, times how often it was confirmed. A closed record always ranks below every
//! open one. Rank orders results; it never hides a record.

use crate::memory_store::Integrity;

const DAY_MS: f64 = 86_400_000.0;

/// Days for a record's weight to halve, by type (from R03's table; tuned later).
pub fn half_life_days(type_: &str) -> f64 {
    match type_ {
        "ruling" => 730.0,
        "decision" | "preference" | "document" | "source" => 365.0,
        "fact" => 180.0,
        "question" => 30.0,
        "log" => 14.0,
        _ => 30.0,
    }
}

pub fn integrity_weight(i: Integrity) -> f64 {
    match i {
        Integrity::Human => 1.5,
        Integrity::Reviewed => 1.3,
        Integrity::System => 1.0,
        Integrity::Agent => 0.8,
        Integrity::External => 0.7,
    }
}

/// Confirmations counted, at most.
pub const CONFIRMATIONS_MAX: u32 = 5;
/// A closed record's rank is this share of what it would be open: always below any open
/// record with relevance above it, and still listed.
pub const CLOSED_FACTOR: f64 = 0.01;

#[derive(Clone, Debug, PartialEq)]
pub struct RankInput {
    /// 0..=1, from the index.
    pub relevance: f64,
    pub type_: String,
    pub closed: bool,
    pub integrity: Integrity,
    pub recorded_at: i64,
    pub confirmations: u32,
}

pub fn rank(r: &RankInput, now_ms: i64) -> f64 {
    let age_days = ((now_ms - r.recorded_at).max(0) as f64) / DAY_MS;
    let time = 0.5_f64.powf(age_days / half_life_days(&r.type_));
    let confirm = 1.0 + 0.1 * r.confirmations.min(CONFIRMATIONS_MAX) as f64;
    let open = r.relevance.max(0.0) * time * integrity_weight(r.integrity) * confirm;
    if r.closed {
        // Below every open record: an open record's rank is at least its relevance times
        // the smallest factors; a closed one is pushed under that floor.
        open * CLOSED_FACTOR - 1.0
    } else {
        open
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_766_000_000_000;
    const DAY: i64 = 86_400_000;

    #[test]
    fn a_source_document_keeps_as_long_as_a_document() {
        assert_eq!(half_life_days("source"), half_life_days("document"));
    }

    fn r(type_: &str, age_days: i64, integrity: Integrity) -> RankInput {
        RankInput {
            relevance: 1.0,
            type_: type_.into(),
            closed: false,
            integrity,
            recorded_at: NOW - age_days * DAY,
            confirmations: 0,
        }
    }

    #[test]
    fn a_closed_record_ranks_below_every_open_one() {
        let mut closed = r("decision", 0, Integrity::Human);
        closed.closed = true;
        let mut weak = r("log", 3650, Integrity::External);
        weak.relevance = 0.01;
        assert!(rank(&closed, NOW) < rank(&weak, NOW));
    }

    #[test]
    fn newer_beats_older_and_a_person_beats_an_agent() {
        assert!(
            rank(&r("decision", 1, Integrity::Agent), NOW)
                > rank(&r("decision", 400, Integrity::Agent), NOW)
        );
        assert!(
            rank(&r("fact", 10, Integrity::Human), NOW)
                > rank(&r("fact", 10, Integrity::Agent), NOW)
        );
    }

    #[test]
    fn the_half_life_halves_the_time_factor() {
        let fresh = rank(&r("fact", 0, Integrity::System), NOW);
        let half = rank(&r("fact", 180, Integrity::System), NOW);
        assert!((half / fresh - 0.5).abs() < 1e-9);
    }

    #[test]
    fn confirmations_count_up_to_a_cap() {
        let mut a = r("fact", 0, Integrity::System);
        a.confirmations = 50;
        let mut b = a.clone();
        b.confirmations = CONFIRMATIONS_MAX;
        assert_eq!(rank(&a, NOW), rank(&b, NOW));
    }
}
