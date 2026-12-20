//! Hired agents' memory joins the ledger (memory addendum Part 2): each agent's claims in
//! the vendored Open Graph Memory store are imported once into its own `agent:<id>` scope,
//! with their dates, sources and who said them. A retraction becomes a retraction; "the same
//! as" becomes a link. Running it twice adds nothing. The old store is read from a COPY and
//! never opened for writing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde_json::json;

use crate::memory::Memory;
use crate::memory_scope::{valid_id, Scope};
use crate::memory_store::{Cite, Class, Integrity, NewRecord, Origin, Privacy, Query};

/// A source's text kept beside a claim, at most.
pub const EXCERPT_CHARS: usize = 220;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ImportReport {
    pub claims: usize,
    pub imported: usize,
    pub skipped: usize,
    pub retractions: usize,
    pub links: usize,
    pub errors: usize,
}

/// The start of a source's text, kept beside a claim; nothing when it looks like it holds
/// a secret (stage 4 review: an excerpt is neither indexed nor scanned elsewhere).
pub fn safe_excerpt(text: &str) -> String {
    let excerpt: String = text.chars().take(EXCERPT_CHARS).collect();
    if crate::store::scan_sensitivity(&excerpt).is_empty() {
        excerpt
    } else {
        String::new()
    }
}

/// Milliseconds from an ISO 8601 time or date (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`,
/// `YYYY-MM-DDTHH:MM:SS[.sss]Z`), UTC. None for anything else. Pure.
pub fn iso_ms(s: &str) -> Option<i64> {
    let s = s.trim();
    let (date, time) = s.split_once('T').unwrap_or((s, ""));
    let mut it = date.split('-');
    let y: i64 = it.next()?.parse().ok()?;
    let m: i64 = it.next().map(str::parse).transpose().ok()?.unwrap_or(1);
    let d: i64 = it.next().map(str::parse).transpose().ok()?.unwrap_or(1);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Days from the civil date (Howard Hinnant's algorithm), the inverse of
    // `diag::civil_from_days`.
    let (yy, mm) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * mm + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let mut ms = days * 86_400_000;
    let t = time.trim_end_matches('Z');
    if !t.is_empty() {
        let (hms, frac) = t.split_once('.').unwrap_or((t, "0"));
        let mut p = hms.split(':');
        let h: i64 = p.next()?.parse().ok()?;
        let mi: i64 = p.next().unwrap_or("0").parse().ok()?;
        let se: i64 = p.next().unwrap_or("0").parse().ok()?;
        let frac: String = frac
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .take(3)
            .collect();
        let milli: i64 = format!("{frac:0<3}").parse().ok()?;
        ms += ((h * 60 + mi) * 60 + se) * 1000 + milli;
    }
    Some(ms)
}

/// Copy the store and its write-ahead log into `into` (0700, files 0600), checking that
/// neither changed during the copy (size and mtime before and after; up to 3 tries).
pub fn copy_store(src: &Path, into: &Path) -> std::io::Result<PathBuf> {
    crate::memory_store::private_dir(into)?;
    let stamp = |p: &Path| {
        std::fs::metadata(p)
            .ok()
            .map(|m| (m.len(), m.modified().ok()))
    };
    let wal = PathBuf::from(format!("{}-wal", src.display()));
    let dst = into.join("memory.db");
    let dst_wal = into.join("memory.db-wal");
    for _ in 0..3 {
        let before = (stamp(src), stamp(&wal));
        let db_bytes = std::fs::read(src)?;
        let wal_bytes = std::fs::read(&wal).ok();
        if before != (stamp(src), stamp(&wal)) {
            continue;
        }
        crate::machines::write_private(&dst, &db_bytes, 0o600)?;
        match wal_bytes {
            Some(b) => crate::machines::write_private(&dst_wal, &b, 0o600)?,
            None => {
                let _ = std::fs::remove_file(&dst_wal);
            }
        }
        return Ok(dst);
    }
    Err(std::io::Error::other(
        "the store kept changing while it was copied",
    ))
}

struct Row {
    scope: String,
    id: String,
    kind: String,
    subject: String,
    text: String,
    valid_from: Option<String>,
    recorded_at: String,
    sources: Vec<String>,
    actor: String,
    retracts: Option<String>,
    object: Option<String>,
}

/// Import every claim of a COPY of the store (`copy_store`) into its agent's scope.
pub fn import_ogm(copy: &Path, memory: &Memory) -> Result<ImportReport, String> {
    let conn = Connection::open_with_flags(copy, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|e| e.to_string())?;
    let mut sources: HashMap<(String, String), (String, String, String)> = HashMap::new();
    {
        let mut st = conn
            .prepare("SELECT scope, id, session, text, at FROM source ORDER BY seq")
            .map_err(|e| e.to_string())?;
        let rows = st
            .query_map([], |r| {
                Ok((
                    (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
                    (
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ),
                ))
            })
            .map_err(|e| e.to_string())?;
        for (k, v) in rows.flatten() {
            sources.insert(k, v);
        }
    }
    let mut st = conn
        .prepare(
            "SELECT scope, id, kind, subject, text, valid_from, recorded_at, sources, actor,
                    retracts, object FROM claim ORDER BY seq",
        )
        .map_err(|e| e.to_string())?;
    let claims: Vec<Row> = st
        .query_map([], |r| {
            let sources: String = r.get(7)?;
            Ok(Row {
                scope: r.get(0)?,
                id: r.get(1)?,
                kind: r.get(2)?,
                subject: r.get(3)?,
                text: r.get(4)?,
                valid_from: r.get(5)?,
                recorded_at: r.get(6)?,
                sources: serde_json::from_str(&sources).unwrap_or_default(),
                actor: r.get(8)?,
                retracts: r.get(9)?,
                object: r.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    let mut report = ImportReport {
        claims: claims.len(),
        ..Default::default()
    };
    // Per agent: the OGM ids already imported, and which record each became.
    let mut seen: HashMap<String, HashMap<String, String>> = HashMap::new();
    for c in claims {
        if !valid_id(&c.scope) {
            report.errors += 1;
            continue;
        }
        let scope = Scope::Agent(c.scope.clone());
        let Some(l) = memory.ledger(&scope, false) else {
            report.errors += 1;
            continue;
        };
        let ids = seen.entry(c.scope.clone()).or_insert_with(|| {
            l.list(&Query {
                limit: usize::MAX,
                ..Default::default()
            })
            .into_iter()
            .filter_map(|r| r.data["ogm_id"].as_str().map(|o| (o.to_string(), r.id)))
            .collect()
        });
        if ids.contains_key(&c.id) {
            report.skipped += 1;
            continue;
        }
        let integrity = if c.actor == "user" {
            Integrity::Human
        } else {
            Integrity::Agent
        };
        let recorded_at = iso_ms(&c.recorded_at).unwrap_or(0);
        let origin = Origin {
            kind: if c.actor == "user" { "person" } else { "agent" }.into(),
            agent: Some(c.scope.clone()),
            ..Default::default()
        };
        let src: Vec<serde_json::Value> = c
            .sources
            .iter()
            .filter_map(|sid| {
                sources
                    .get(&(c.scope.clone(), sid.clone()))
                    .map(|(session, text, at)| {
                        let excerpt = safe_excerpt(text);
                        json!({ "id": sid, "session": session, "at": at, "excerpt": excerpt })
                    })
            })
            .collect();
        let mut rec = NewRecord {
            kind: "statement".into(),
            type_: "fact".into(),
            body: c.text.clone(),
            data: json!({ "ogm_id": c.id, "subject": c.subject, "sources": src }),
            privacy: Privacy::Shared,
            class: if c.actor == "user" {
                Class::Found
            } else {
                Class::Model
            },
            integrity,
            origin,
            recorded_at,
            valid_from: c.valid_from.as_deref().and_then(iso_ms),
            supersedes: None,
            retracts: None,
            cites: c
                .sources
                .iter()
                .map(|s| Cite {
                    locator: Some(format!("ogm:{s}")),
                    ..Default::default()
                })
                .collect(),
            links: Vec::new(),
        };
        match c.kind.as_str() {
            "assert" => {}
            "retract" => {
                let Some(target) = c.retracts.as_ref().and_then(|t| ids.get(t)).cloned() else {
                    report.errors += 1;
                    continue;
                };
                rec.kind = "event".into();
                rec.type_ = "retraction".into();
                rec.body = String::new();
                rec.retracts = Some(target);
                report.retractions += 1;
            }
            "same_as" | "not_same_as" => {
                rec.kind = "event".into();
                rec.type_ = c.kind.clone();
                rec.links = vec![(
                    c.kind.clone(),
                    format!("entity:{}", c.object.clone().unwrap_or_default()),
                )];
                report.links += 1;
            }
            _ => {
                report.errors += 1;
                continue;
            }
        }
        match l.append(&rec) {
            Ok(new_id) => {
                ids.insert(c.id.clone(), new_id);
                report.imported += 1;
            }
            Err(_) => report.errors += 1,
        }
    }
    Ok(report)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// The vendored library's schema (`vendor/open-graph-memory/src/store.ts`), for fixtures.
    pub(crate) const OGM_SCHEMA: &str = "
      CREATE TABLE source (scope TEXT NOT NULL, id TEXT NOT NULL, session TEXT NOT NULL,
        text TEXT NOT NULL, at TEXT NOT NULL, seq INTEGER PRIMARY KEY AUTOINCREMENT,
        UNIQUE (scope, id));
      CREATE TABLE claim (scope TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
        subject TEXT NOT NULL, predicate TEXT NOT NULL, object TEXT, qualifiers TEXT NOT NULL,
        text TEXT NOT NULL, valid_from TEXT, valid_to TEXT, recorded_at TEXT NOT NULL,
        sources TEXT NOT NULL, confidence REAL NOT NULL, actor TEXT NOT NULL,
        extractor TEXT NOT NULL, retracts TEXT, seq INTEGER PRIMARY KEY AUTOINCREMENT,
        UNIQUE (scope, id));";

    pub(crate) fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("ogm-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// One claim for [`store`]: (scope, id, kind, subject, text, retracts, actor).
    pub(crate) type Claim<'a> = (
        &'a str,
        &'a str,
        &'a str,
        &'a str,
        &'a str,
        Option<&'a str>,
        &'a str,
    );
    /// A claim whose scope and id are made in the test.
    type OwnedClaim<'a> = (
        String,
        String,
        &'a str,
        &'a str,
        &'a str,
        Option<&'a str>,
        &'a str,
    );

    /// A store with `claims`.
    pub(crate) fn store(dir: &Path, claims: &[Claim<'_>]) -> PathBuf {
        let p = dir.join("memory.db");
        let c = Connection::open(&p).unwrap();
        c.execute_batch(OGM_SCHEMA).unwrap();
        for (i, (scope, id, kind, subject, text, retracts, actor)) in claims.iter().enumerate() {
            let src = format!("m{i}");
            c.execute(
                "INSERT INTO source (scope, id, session, text, at) VALUES (?1, ?2, 'room:1', ?3, '2026-11-02T10:00:00Z')",
                rusqlite::params![scope, src, format!("The owner: {text}")],
            )
            .unwrap();
            c.execute(
                "INSERT INTO claim (scope, id, kind, subject, predicate, object, qualifiers, text,
                   valid_from, recorded_at, sources, confidence, actor, extractor, retracts)
                 VALUES (?1, ?2, ?3, ?4, 'is', NULL, '{}', ?5, '2026-11', '2026-11-02T10:00:00.250Z',
                   ?6, 0.9, ?7, 'test', ?8)",
                rusqlite::params![scope, id, kind, subject, text, format!("[\"{src}\"]"), actor, retracts],
            )
            .unwrap();
        }
        p
    }

    #[test]
    fn a_secret_in_a_source_is_not_kept_as_an_excerpt() {
        let d = tmp();
        let db = store(
            &d,
            &[(
                "a1",
                "c1",
                "assert",
                "Ana",
                "Ana's key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
                None,
                "ai",
            )],
        );
        let m = Memory::new(d.join("data"));
        let copy = copy_store(&db, &d.join("data/memory/tmp/i")).unwrap();
        import_ogm(&copy, &m).unwrap();
        let l = m.ledger(&Scope::Agent("a1".into()), false).unwrap();
        let r = &l.list(&Query {
            limit: 5,
            ..Default::default()
        })[0];
        assert_eq!(r.data["sources"][0]["excerpt"], "");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn iso_times_become_milliseconds() {
        assert_eq!(iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_ms("1970-01-02"), Some(86_400_000));
        assert_eq!(iso_ms("2026-11-02T10:00:00.250Z"), Some(1_793_613_600_250));
        assert_eq!(iso_ms("2026-11"), iso_ms("2026-11-01"));
        assert_eq!(iso_ms("soon"), None);
    }

    #[test]
    fn the_import_keeps_dates_sources_and_actors_and_runs_twice_to_the_same_count() {
        let d = tmp();
        let db = store(
            &d,
            &[
                (
                    "a1",
                    "c1",
                    "assert",
                    "Ana",
                    "Ana moved to Lisbon",
                    None,
                    "ai",
                ),
                (
                    "a1",
                    "c2",
                    "assert",
                    "Ana",
                    "Ana prefers short replies",
                    None,
                    "user",
                ),
                (
                    "a1",
                    "c3",
                    "retract",
                    "Ana",
                    "No longer held",
                    Some("c1"),
                    "user",
                ),
                (
                    "a2",
                    "c9",
                    "assert",
                    "Bo",
                    "Bo runs the Berlin office",
                    None,
                    "ai",
                ),
            ],
        );
        let before = std::fs::read(&db).unwrap();
        let m = Memory::new(d.join("data"));
        let copy = copy_store(&db, &d.join("data/memory/tmp/import")).unwrap();
        let r = import_ogm(&copy, &m).unwrap();
        assert_eq!(
            (r.claims, r.imported, r.retractions, r.errors),
            (4, 4, 1, 0)
        );
        let again = import_ogm(&copy, &m).unwrap();
        assert_eq!((again.imported, again.skipped), (0, 4));
        assert_eq!(
            std::fs::read(&db).unwrap(),
            before,
            "the old store is byte-identical"
        );
        let l = m.ledger(&Scope::Agent("a1".into()), false).unwrap();
        let all = l.list(&Query {
            limit: 100,
            ..Default::default()
        });
        assert_eq!(all.len(), 3);
        let moved = all
            .iter()
            .find(|r| r.body == "Ana moved to Lisbon")
            .unwrap();
        assert!(l.is_closed(&moved.id), "the retraction closes it");
        assert_eq!(moved.recorded_at, 1_793_613_600_250);
        assert_eq!(moved.integrity, Integrity::Agent);
        assert_eq!(
            moved.data["sources"][0]["excerpt"],
            "The owner: Ana moved to Lisbon"
        );
        let pref = all
            .iter()
            .find(|r| r.body.contains("short replies"))
            .unwrap();
        assert_eq!(pref.integrity, Integrity::Human);
        // Another agent's claims are in its own scope only.
        assert!(m
            .ledger(&Scope::Agent("a2".into()), false)
            .unwrap()
            .list(&Query {
                limit: 10,
                ..Default::default()
            })
            .iter()
            .all(|r| r.body.contains("Bo")));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Addendum 2.2's measurement, bar written before the run: for at least 8 of 10 fixed
    /// questions, the claim a person expects is in the top 5 of a hired agent's recall over
    /// imported claims (keyword search; Open Graph Memory's embeddings are not carried over).
    #[test]
    fn recall_over_imported_claims_meets_its_bar() {
        let facts: [(&str, &str); 30] = [
            ("Ana", "Ana moved to Lisbon in October"),
            ("Ana", "Ana leads the design review on Thursdays"),
            ("Ana", "Ana prefers written updates to calls"),
            ("Bo", "Bo runs the Berlin office"),
            ("Bo", "Bo is allergic to peanuts"),
            ("Bo", "Bo approves every hire in sales"),
            ("Acme", "Acme renewed their contract until March 2027"),
            ("Acme", "Acme's main contact is Priya Shah"),
            ("Acme", "Acme pays invoices within 45 days"),
            (
                "Launch",
                "The public launch moved to the second week of January",
            ),
            ("Launch", "The launch needs the Windows installer signed"),
            ("Launch", "Marketing wants a demo video before the launch"),
            (
                "Budget",
                "The cloud budget is capped at 4000 dollars a month",
            ),
            ("Budget", "Travel spending needs the founder's approval"),
            ("Budget", "The budget review happens every quarter"),
            ("Hiring", "Two backend engineers start in February"),
            (
                "Hiring",
                "The designer role is paused until the funding closes",
            ),
            ("Hiring", "Interviews use a take-home task of four hours"),
            ("Office", "The Lisbon office opens at nine"),
            ("Office", "Visitors sign in at the front desk"),
            ("Office", "The office Wi-Fi password rotates monthly"),
            ("Investors", "The seed round closed at 2.5 million"),
            (
                "Investors",
                "Investor updates go out on the first Monday of the month",
            ),
            ("Investors", "Maria from Northwind joined the board"),
            ("Support", "Support answers within four business hours"),
            ("Support", "Urgent tickets page the on-call engineer"),
            ("Support", "The support inbox is shared with Bo"),
            ("Product", "Dark mode ships in version 2"),
            ("Product", "The mobile app supports Android first"),
            ("Product", "Exports to CSV are limited to 10000 rows"),
        ];
        let questions: [(&str, &str); 10] = [
            ("Where did Ana move?", "Ana moved to Lisbon in October"),
            ("Who runs the Berlin office?", "Bo runs the Berlin office"),
            (
                "When does the Acme contract end?",
                "Acme renewed their contract until March 2027",
            ),
            (
                "When is the launch?",
                "The public launch moved to the second week of January",
            ),
            (
                "What is the cloud budget?",
                "The cloud budget is capped at 4000 dollars a month",
            ),
            (
                "When do the backend engineers start?",
                "Two backend engineers start in February",
            ),
            (
                "How big was the seed round?",
                "The seed round closed at 2.5 million",
            ),
            (
                "How fast does support answer?",
                "Support answers within four business hours",
            ),
            (
                "Which platform does the mobile app support first?",
                "The mobile app supports Android first",
            ),
            (
                "Who joined the board?",
                "Maria from Northwind joined the board",
            ),
        ];
        let d = tmp();
        let rows: Vec<OwnedClaim<'_>> = facts
            .iter()
            .enumerate()
            .map(|(i, (subj, text))| {
                (
                    "agent1".to_string(),
                    format!("c{i}"),
                    "assert",
                    *subj,
                    *text,
                    None,
                    "ai",
                )
            })
            .collect();
        let refs: Vec<Claim<'_>> = rows
            .iter()
            .map(|(a, b, c, d2, e, f, g)| (a.as_str(), b.as_str(), *c, *d2, *e, *f, *g))
            .collect();
        let db = store(&d, &refs);
        let m = Memory::new(d.join("data"));
        let copy = copy_store(&db, &d.join("data/memory/tmp/import")).unwrap();
        import_ogm(&copy, &m).unwrap();
        let caller = crate::memory_access::Caller {
            kind: crate::memory_access::CallerKind::Hired,
            agent_id: Some("agent1".into()),
            ..Default::default()
        };
        let mut hit = 0;
        let mut report = String::new();
        for (q, want) in questions {
            let top: Vec<String> = m
                .search(&caller, q, Some(&Scope::Agent("agent1".into())), 5)
                .into_iter()
                .map(|h| h.record.body)
                .collect();
            let ok = top.iter().any(|b| b == want);
            hit += ok as usize;
            report.push_str(&format!("{} {q}\n", if ok { "yes" } else { "NO " }));
        }
        report.push_str(&format!("recall {hit}/10 (bar 8)\n"));
        eprintln!("{report}");
        let _ = std::fs::write(
            std::env::temp_dir().join("conduit-recall-measurement.txt"),
            &report,
        );
        let _ = std::fs::remove_dir_all(&d);
        assert!(hit >= 8, "{report}");
    }
}
