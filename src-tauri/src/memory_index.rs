//! A scope's search index (memory spec 6.3): `index.db` beside `ledger.db`, FTS5 over every
//! record's text and cited file paths. Rebuildable from the ledger at any time; it holds
//! nothing the ledger does not. The ledger owns it (`Ledger::search`), so an append or a
//! purge cannot miss it.

use rusqlite::{params, Connection};
use std::path::Path;

/// FTS5 terms for a person's or an agent's words: each word of two or more letters or
/// digits, quoted, joined by OR. Nothing of FTS5's own syntax passes through. Pure.
pub fn fts_query(text: &str) -> Option<String> {
    let words: Vec<String> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 2)
        .take(32)
        .map(|w| format!("\"{}\"", w.to_lowercase()))
        .collect();
    (!words.is_empty()).then(|| words.join(" OR "))
}

pub struct Index {
    conn: Connection,
}

impl Index {
    /// Opens (or makes) `<dir>/index.db`, 0600.
    pub fn open(dir: &Path) -> Result<Index, String> {
        let db = dir.join("index.db");
        if !db.exists() {
            let mut o = std::fs::OpenOptions::new();
            o.write(true).create(true).truncate(false);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                o.mode(0o600);
            }
            o.open(&db).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(&db).map_err(|e| e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS doc (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE);
             CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
               body, files, tokenize='unicode61 remove_diacritics 2');",
        )
        .map_err(|e| e.to_string())?;
        Ok(Index { conn })
    }

    /// The newest ledger `seq` this index has seen (0: none).
    pub fn seen(&self) -> i64 {
        self.conn
            .query_row("SELECT v FROM meta WHERE k='seq'", [], |r| r.get(0))
            .unwrap_or(0)
    }

    /// The FTS row a record id has, if any. FTS5 is keyed by rowid; `doc` maps ids to it, so
    /// nothing ever scans the FTS table by id.
    fn row_of(&self, id: &str) -> Option<i64> {
        self.conn
            .query_row("SELECT n FROM doc WHERE id=?1", [id], |r| r.get(0))
            .ok()
    }

    pub fn put(&self, seq: i64, id: &str, body: &str, files: &str) -> Result<(), String> {
        if let Some(n) = self.row_of(id) {
            self.conn
                .execute("DELETE FROM fts WHERE rowid=?1", [n])
                .map_err(|e| e.to_string())?;
            self.conn
                .execute("DELETE FROM doc WHERE n=?1", [n])
                .map_err(|e| e.to_string())?;
        }
        self.conn
            .execute("INSERT INTO doc (id) VALUES (?1)", [id])
            .map_err(|e| e.to_string())?;
        let n = self.conn.last_insert_rowid();
        self.conn
            .execute(
                "INSERT INTO fts (rowid, body, files) VALUES (?1, ?2, ?3)",
                params![n, body, files],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT INTO meta (k, v) VALUES ('seq', ?1)
                 ON CONFLICT(k) DO UPDATE SET v=max(v, excluded.v)",
                [seq],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removes a record's row and leaves none of its words behind: secure delete, then the
    /// FTS merge, a VACUUM and a checkpoint (memory spec 6.4, purge).
    /// A document's page rows (`<id>#<n>`, memory stage 6) go with it.
    pub fn remove(&self, id: &str) -> Result<(), String> {
        let rows: Vec<i64> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT n FROM doc WHERE id=?1 OR substr(id, 1, length(?1) + 1) = ?1 || '#'",
                )
                .map_err(|e| e.to_string())?;
            let found = stmt
                .query_map([id], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            found
        };
        for n in rows {
            self.conn
                .execute("DELETE FROM fts WHERE rowid=?1", [n])
                .map_err(|e| e.to_string())?;
            self.conn
                .execute("DELETE FROM doc WHERE n=?1", [n])
                .map_err(|e| e.to_string())?;
        }
        self.conn
            .execute_batch(
                "INSERT INTO fts(fts) VALUES('optimize'); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);",
            )
            .map_err(|e| e.to_string())
    }

    /// Replace everything with `rows` (seq, id, body, files) in one transaction, the newest
    /// seq written last: a rebuild cut short leaves the index as it was, never half done
    /// with a `seen` that says it is whole (stage 4 review I11).
    pub fn rebuild(&self, rows: &[(i64, String, String, String)]) -> Result<(), String> {
        self.conn
            .execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| e.to_string())?;
        let run = || -> Result<(), String> {
            self.clear()?;
            for (seq, id, body, files) in rows {
                self.put(*seq, id, body, files)?;
            }
            Ok(())
        };
        match run() {
            Ok(()) => self.conn.execute_batch("COMMIT").map_err(|e| e.to_string()),
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }

    /// Empties the index, for a rebuild.
    pub fn clear(&self) -> Result<(), String> {
        self.conn
            .execute_batch("DELETE FROM fts; DELETE FROM doc; DELETE FROM meta;")
            .map_err(|e| e.to_string())
    }

    /// Record ids matching `query`, best first, each with a relevance in 0..=1 (the best hit
    /// is 1). FTS5's `bm25` is negative and better when lower; it is turned around here so
    /// scopes can be merged (stage 4 builder check 10).
    pub fn search(&self, query: &str, limit: usize) -> Vec<(String, f64)> {
        self.search_rows(query, limit, false)
    }

    /// As `search`; `records_only` leaves a document's page rows (`<id>#<n>`) out, so a
    /// long document cannot crowd records out of a fixed window (stage 6 review I6).
    pub fn search_rows(&self, query: &str, limit: usize, records_only: bool) -> Vec<(String, f64)> {
        let Some(q) = fts_query(query) else {
            return Vec::new();
        };
        let sql = if records_only {
            "SELECT doc.id, bm25(fts) FROM fts JOIN doc ON doc.n = fts.rowid
                 WHERE fts MATCH ?1 AND instr(doc.id, '#') = 0 ORDER BY bm25(fts) LIMIT ?2"
        } else {
            "SELECT doc.id, bm25(fts) FROM fts JOIN doc ON doc.n = fts.rowid
                 WHERE fts MATCH ?1 ORDER BY bm25(fts) LIMIT ?2"
        };
        let Ok(mut stmt) = self.conn.prepare(sql) else {
            return Vec::new();
        };
        let rows: Vec<(String, f64)> = stmt
            .query_map(params![q, limit as i64], |r| Ok((r.get(0)?, r.get(1)?)))
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default();
        let best = rows.iter().map(|(_, s)| -s).fold(0.0_f64, f64::max);
        rows.into_iter()
            .map(|(id, s)| {
                (
                    id,
                    if best > 0.0 {
                        (-s / best).max(0.0)
                    } else {
                        1.0
                    },
                )
            })
            .collect()
    }

    pub fn ids(&self) -> Vec<String> {
        let Ok(mut stmt) = self.conn.prepare("SELECT id FROM doc") else {
            return Vec::new();
        };
        stmt.query_map([], |r| r.get(0))
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_carries_no_fts_syntax() {
        assert_eq!(
            fts_query("Use SQLite").as_deref(),
            Some("\"use\" OR \"sqlite\"")
        );
        assert_eq!(
            fts_query("a OR NEAR( * \"x").as_deref(),
            Some("\"or\" OR \"near\"")
        );
        assert_eq!(fts_query("* -").as_deref(), None);
    }

    #[test]
    fn the_bundled_sqlite_has_fts5() {
        let c = Connection::open_in_memory().unwrap();
        let on: bool = c
            .query_row("SELECT sqlite_compileoption_used('ENABLE_FTS5')", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(on);
    }
}
