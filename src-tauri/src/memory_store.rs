//! One scope's ledger (memory spec 6.4): an append-only SQLite file, `ledger.db`, beside
//! a `blobs/` folder of texts kept by their SHA-256.
//!
//! - **Append only, by trigger.** `UPDATE` on `record`, `source`, `cite` and `link` aborts,
//!   and so does `DELETE` unless a `tombstone` row names the record. A correction is a new
//!   record that `supersedes`; a withdrawal one that `retracts`.
//! - **Purge is the one way content leaves** (`Ledger::purge`): tombstone first (who, a
//!   reason class, never content), then the row with its cites and links, then each blob
//!   no other record names, then a checkpoint and `VACUUM`.
//! - Files are created 0600 and folders 0700. One connection per ledger behind a mutex: an
//!   append and its cites and links are one transaction.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS source   (id TEXT PRIMARY KEY, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
                       has_blob INTEGER NOT NULL, first_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sighting (source_id TEXT NOT NULL, root TEXT NOT NULL, rel_path TEXT NOT NULL,
                       seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS record   (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
                       kind TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
                       data TEXT NOT NULL DEFAULT '{}', privacy TEXT NOT NULL, class TEXT NOT NULL,
                       integrity TEXT NOT NULL, origin_kind TEXT NOT NULL, origin_id TEXT,
                       origin_agent TEXT, parent_session TEXT, recorded_at INTEGER NOT NULL,
                       valid_from INTEGER, supersedes TEXT, retracts TEXT);
CREATE TABLE IF NOT EXISTS cite     (record_id TEXT NOT NULL, source_id TEXT, locator TEXT,
                       file_path TEXT, commit_id TEXT);
CREATE TABLE IF NOT EXISTS link     (from_id TEXT NOT NULL, rel TEXT NOT NULL, to_ref TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tombstone(record_id TEXT PRIMARY KEY, purged_at INTEGER NOT NULL, by TEXT NOT NULL,
                       reason TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cite_record ON cite(record_id);
CREATE INDEX IF NOT EXISTS cite_path ON cite(file_path);
CREATE INDEX IF NOT EXISTS cite_commit ON cite(commit_id);
CREATE INDEX IF NOT EXISTS link_from ON link(from_id);
CREATE INDEX IF NOT EXISTS record_supersedes ON record(supersedes);
CREATE INDEX IF NOT EXISTS record_retracts ON record(retracts);
CREATE INDEX IF NOT EXISTS record_type ON record(type);
CREATE TRIGGER IF NOT EXISTS record_no_update BEFORE UPDATE ON record
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
CREATE TRIGGER IF NOT EXISTS source_no_update BEFORE UPDATE ON source
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
CREATE TRIGGER IF NOT EXISTS cite_no_update BEFORE UPDATE ON cite
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
CREATE TRIGGER IF NOT EXISTS link_no_update BEFORE UPDATE ON link
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
CREATE TRIGGER IF NOT EXISTS record_no_delete BEFORE DELETE ON record
  WHEN NOT EXISTS (SELECT 1 FROM tombstone WHERE record_id = OLD.id)
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
CREATE TRIGGER IF NOT EXISTS cite_no_delete BEFORE DELETE ON cite
  WHEN NOT EXISTS (SELECT 1 FROM tombstone WHERE record_id = OLD.record_id)
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
CREATE TRIGGER IF NOT EXISTS link_no_delete BEFORE DELETE ON link
  WHEN NOT EXISTS (SELECT 1 FROM tombstone WHERE record_id = OLD.from_id)
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
CREATE TRIGGER IF NOT EXISTS source_no_delete BEFORE DELETE ON source
  BEGIN SELECT RAISE(ABORT, 'the ledger is append only'); END;
";

macro_rules! label {
    ($name:ident { $($variant:ident => $word:literal),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase", from = "String")]
        pub enum $name { $($variant),+ }
        impl From<String> for $name {
            fn from(s: String) -> $name {
                $name::from_word(&s)
            }
        }
        impl $name {
            pub fn as_str(&self) -> &'static str {
                match self { $($name::$variant => $word),+ }
            }
            /// An unknown word reads as the most cautious value: the first variant.
            fn from_word(s: &str) -> $name {
                match s { $($word => $name::$variant,)+ _ => label!(@first $($name::$variant),+) }
            }
        }
    };
    (@first $first:expr $(, $rest:expr)*) => { $first };
}

label!(Privacy { Sealed => "sealed", Shared => "shared" });
label!(Class { Model => "model", Rule => "rule", Found => "found" });
label!(Integrity {
    External => "external",
    Agent => "agent",
    System => "system",
    Reviewed => "reviewed",
    Human => "human",
});

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Origin {
    pub kind: String,
    pub id: Option<String>,
    pub agent: Option<String>,
    pub parent_session: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Cite {
    pub source_id: Option<String>,
    pub locator: Option<String>,
    pub file_path: Option<String>,
    pub commit_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewRecord {
    pub kind: String,
    #[serde(rename = "type")]
    pub type_: String,
    pub body: String,
    pub data: serde_json::Value,
    pub privacy: Privacy,
    pub class: Class,
    pub integrity: Integrity,
    pub origin: Origin,
    pub recorded_at: i64,
    pub valid_from: Option<i64>,
    pub supersedes: Option<String>,
    pub retracts: Option<String>,
    pub cites: Vec<Cite>,
    /// (rel, to_ref)
    pub links: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub seq: i64,
    pub id: String,
    pub kind: String,
    #[serde(rename = "type")]
    pub type_: String,
    pub body: String,
    pub data: serde_json::Value,
    pub privacy: Privacy,
    pub class: Class,
    pub integrity: Integrity,
    pub origin: Origin,
    pub recorded_at: i64,
    pub valid_from: Option<i64>,
    pub supersedes: Option<String>,
    pub retracts: Option<String>,
    pub cites: Vec<Cite>,
    pub links: Vec<(String, String)>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Query {
    /// Empty: every type.
    pub types: Vec<String>,
    /// Only records with a higher `seq`.
    pub after_seq: Option<i64>,
    /// Only records with a cite naming exactly this path.
    pub file_path: Option<String>,
    pub limit: usize,
}

/// Copy a kept text from one ledger's blobs to another's. False when `from` does not hold it.
pub fn copy_blob(from: &Ledger, to: &Ledger, hash: &str) -> bool {
    match from.blob(hash) {
        Some(bytes) => to.put_blob(&bytes).is_ok(),
        None => false,
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// What the index holds of a record: its body with the names a person searches by
/// (`data.name`, `data.subject`), and its cited file paths. Proposals' copied items are not
/// indexed: the records they copy are.
fn index_text(r: &Record) -> (String, String) {
    let mut body = r.body.clone();
    for key in ["name", "subject"] {
        if let Some(v) = r.data.get(key).and_then(|v| v.as_str()) {
            body.push(' ');
            body.push_str(v);
        }
    }
    let files = r
        .cites
        .iter()
        .filter_map(|c| c.file_path.as_deref())
        .collect::<Vec<_>>()
        .join(" ");
    (body, files)
}

fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[allow(dead_code)] // purge's clock
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Create `dir` (and missing parents) 0700.
pub(crate) fn private_dir(dir: &Path) -> std::io::Result<()> {
    let mut b = fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub struct Ledger {
    dir: PathBuf,
    conn: Mutex<Connection>,
    /// The scope's search index (`memory_index`), kept in step by `append` and `purge`. None
    /// when it could not be opened: search then finds nothing, nothing else changes.
    index: Mutex<Option<crate::memory_index::Index>>,
}

/// What closed a record (`Ledger::closed_by`).
#[derive(Clone, Debug, PartialEq)]
pub enum Closer {
    Record(Box<Record>),
    /// The record that closed it was purged; only its tombstone is left.
    Purged(Tombstone),
}

/// What is left of a purged record: when, by whom, the class of reason. Never content.
#[derive(Clone, Debug, PartialEq)]
pub struct Tombstone {
    pub record_id: String,
    pub purged_at: i64,
    pub by: String,
    pub reason: String,
}

/// The most a ledger's write-ahead log may hold on disk between checkpoints (memory
/// acceptance finding 6: a log never shrank, 118 MB of logs for 3.5 MB of ledgers). The
/// bound a test holds the settings below to.
#[cfg(test)]
const WAL_MAX_BYTES: u64 = 1024 * 1024;
/// Pages written before SQLite checkpoints by itself (its default is 1,000, about 4 MB).
const WAL_AUTOCHECKPOINT_PAGES: i64 = 200;
/// What the log is cut back to after a checkpoint.
const WAL_KEEP_BYTES: i64 = 256 * 1024;

impl Ledger {
    /// Move the write-ahead log into the database and cut the log to nothing.
    pub fn checkpoint(&self) {
        let _ = self
            .conn()
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
}

impl Drop for Ledger {
    fn drop(&mut self) {
        let _ = self
            .conn()
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
}

impl Ledger {
    pub fn open(dir: &Path) -> Result<Ledger, String> {
        private_dir(dir).map_err(|e| e.to_string())?;
        let db = dir.join("ledger.db");
        if !db.exists() {
            // Created 0600 before SQLite opens it; its -wal and -shm take the same mode.
            let mut o = fs::OpenOptions::new();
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
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "wal_autocheckpoint", WAL_AUTOCHECKPOINT_PAGES)
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "journal_size_limit", WAL_KEEP_BYTES)
            .map_err(|e| e.to_string())?;
        // A log left large by an older build, or by a crash, is cut back now.
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        // What a purged record had closed, so the record it closed stays closed (a stale
        // decision must not come back when its correction is purged). An id, never content.
        let has_closes: bool = conn
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM pragma_table_info('tombstone') WHERE name='closes')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(true);
        if !has_closes {
            conn.execute_batch("ALTER TABLE tombstone ADD COLUMN closes TEXT;")
                .map_err(|e| e.to_string())?;
        }
        // Purged pages are overwritten, not only unlinked (memory spec 6.4).
        let _ = conn.execute_batch("PRAGMA secure_delete=ON;");
        let ledger = Ledger {
            dir: dir.to_path_buf(),
            conn: Mutex::new(conn),
            index: Mutex::new(None),
        };
        ledger.open_index();
        Ok(ledger)
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn index(&self) -> std::sync::MutexGuard<'_, Option<crate::memory_index::Index>> {
        self.index.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Open the index and bring it in step: drop every id the ledger has a tombstone for (a
    /// crash between a purge and its index), and rebuild when it is behind the ledger.
    fn open_index(&self) {
        let Ok(ix) = crate::memory_index::Index::open(&self.dir) else {
            crate::diag::warn_once(
                "memory-index",
                "memory",
                "a search index could not be opened",
            );
            return;
        };
        let purged: Vec<String> = {
            let conn = self.conn();
            let Ok(mut stmt) = conn.prepare("SELECT record_id FROM tombstone") else {
                return;
            };
            stmt.query_map([], |r| r.get(0))
                .map(|it| it.filter_map(Result::ok).collect())
                .unwrap_or_default()
        };
        // A page row (`<id>#<n>`) counts as its document.
        let indexed: std::collections::HashSet<String> = ix
            .ids()
            .into_iter()
            .map(|i| i.split('#').next().unwrap_or_default().to_string())
            .collect();
        for id in purged.iter().filter(|id| indexed.contains(*id)) {
            let _ = ix.remove(id);
        }
        let newest: i64 = self
            .conn()
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM record", [], |r| r.get(0))
            .unwrap_or(0);
        if ix.seen() < newest {
            let rows: Vec<(i64, String, String, String)> = self
                .list(&Query {
                    limit: usize::MAX,
                    ..Default::default()
                })
                .into_iter()
                .rev()
                .flat_map(|r| {
                    let (body, files) = index_text(&r);
                    let mut out = vec![(r.seq, r.id.clone(), body, files)];
                    for (n, text) in self.pages_of(&r).into_iter().enumerate() {
                        out.push((r.seq, format!("{}#{}", r.id, n + 1), text, String::new()));
                    }
                    out
                })
                .collect();
            let _ = ix.rebuild(&rows);
        }
        *self.index() = Some(ix);
    }

    /// Records matching `query`, best first, with a relevance in 0..=1.
    /// Page rows are left out: this is the search that compares records (the
    /// contradiction check); `search_pages` is the one people and agents read.
    pub fn search(&self, query: &str, limit: usize) -> Vec<(Record, f64)> {
        let hits = match self.index().as_ref() {
            Some(ix) => ix.search_rows(query, limit, true),
            None => return Vec::new(),
        };
        hits.into_iter()
            .filter_map(|(id, score)| self.get(&id).map(|r| (r, score)))
            .collect()
    }

    /// As `search`, with the page a document matched on (1-based). One answer per record:
    /// its best row (memory stage 6).
    pub fn search_pages(&self, query: &str, limit: usize) -> Vec<(Record, f64, Option<usize>)> {
        let hits = match self.index().as_ref() {
            Some(ix) => ix.search(query, limit.saturating_mul(4).max(limit)),
            None => return Vec::new(),
        };
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for (row, score) in hits {
            let (id, page) = match row.split_once('#') {
                Some((id, n)) => (id.to_string(), n.parse::<usize>().ok()),
                None => (row, None),
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            if let Some(r) = self.get(&id) {
                out.push((r, score, page));
            }
            if out.len() >= limit {
                break;
            }
        }
        out
    }

    /// Whether a source document has left the vault: its latest `source.moved` or
    /// `source.gone` event says gone (memory stage 6).
    pub fn source_gone(&self, id: &str) -> bool {
        self.conn()
            .query_row(
                "SELECT r.type FROM record r JOIN link k ON k.from_id = r.id
                 WHERE k.rel = 'source' AND k.to_ref = ?1
                   AND r.type IN ('source.moved', 'source.gone')
                 ORDER BY r.seq DESC LIMIT 1",
                [id],
                |r| r.get::<_, String>(0),
            )
            .map(|t| t == "source.gone")
            .unwrap_or(false)
    }

    /// The newest source document read in from a file with this hash (memory stage 6).
    pub fn find_source(&self, hash: &str) -> Option<Record> {
        let id: String = self
            .conn()
            .query_row(
                "SELECT id FROM record WHERE type = 'source' AND json_extract(data, '$.hash') = ?1
                 ORDER BY seq DESC LIMIT 1",
                [hash],
                |r| r.get(0),
            )
            .ok()?;
        self.get(&id)
    }

    /// The page texts a source document keeps in its text blob (memory stage 6).
    pub fn pages_of(&self, r: &Record) -> Vec<String> {
        if r.kind != "document" || r.type_ != "source" {
            return Vec::new();
        }
        r.data["text"]
            .as_str()
            .filter(|h| is_hash(h))
            .and_then(|h| self.blob(h))
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    /// Index a source document's pages as `<id>#<n>` rows.
    pub fn index_pages(&self, id: &str, pages: &[String]) -> Result<(), String> {
        let Some(r) = self.get(id) else {
            return Err("There is no such record.".into());
        };
        if let Some(ix) = self.index().as_ref() {
            for (n, text) in pages.iter().enumerate() {
                ix.put(r.seq, &format!("{id}#{}", n + 1), text, "")?;
            }
        }
        Ok(())
    }

    /// What closed `id`: the record that supersedes or retracts it, or the tombstone of one
    /// that did and was purged. None while it is in force.
    pub fn closed_by(&self, id: &str) -> Option<Closer> {
        let closer: Option<String> = self
            .conn()
            .query_row(
                "SELECT id FROM record WHERE supersedes=?1 OR retracts=?1 ORDER BY seq LIMIT 1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        if let Some(c) = closer.and_then(|c| self.get(&c)) {
            return Some(Closer::Record(Box::new(c)));
        }
        self.conn()
            .query_row(
                "SELECT record_id, purged_at, by, reason FROM tombstone WHERE closes=?1 LIMIT 1",
                [id],
                |r| {
                    Ok(Tombstone {
                        record_id: r.get(0)?,
                        purged_at: r.get(1)?,
                        by: r.get(2)?,
                        reason: r.get(3)?,
                    })
                },
            )
            .optional()
            .ok()
            .flatten()
            .map(Closer::Purged)
    }

    /// How many times a person confirmed `id` in this ledger: `promotion.accepted` and
    /// `review.kept` records that settle or carry it (memory spec 6.11).
    pub fn confirmations(&self, id: &str) -> u32 {
        self.conn()
            .query_row(
                "SELECT COUNT(DISTINCT link.from_id) FROM link JOIN record r ON r.id = link.from_id
                 WHERE link.to_ref = ?1 AND link.rel IN ('carries', 'settles')
                   AND r.type IN ('promotion.accepted', 'review.kept')",
                [id],
                |r| r.get::<_, u32>(0),
            )
            .unwrap_or(0)
    }

    /// Records whose closer was purged (`tombstone.closes`).
    pub fn closed_by_purged(&self) -> Vec<String> {
        let conn = self.conn();
        let Ok(mut st) = conn.prepare("SELECT closes FROM tombstone WHERE closes IS NOT NULL")
        else {
            return Vec::new();
        };
        st.query_map([], |r| r.get(0))
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default()
    }

    /// Whether `id` names a purged record (a `supersedes` that names one reads "purged").
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn is_purged(&self, id: &str) -> bool {
        self.conn()
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM tombstone WHERE record_id=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(false)
    }

    /// Append one record with its cites and links, in one transaction. Answers its new id.
    pub fn append(&self, r: &NewRecord) -> Result<String, String> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO record (id, kind, type, body, data, privacy, class, integrity,
               origin_kind, origin_id, origin_agent, parent_session, recorded_at, valid_from,
               supersedes, retracts)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![
                id,
                r.kind,
                r.type_,
                r.body,
                r.data.to_string(),
                r.privacy.as_str(),
                r.class.as_str(),
                r.integrity.as_str(),
                r.origin.kind,
                r.origin.id,
                r.origin.agent,
                r.origin.parent_session,
                r.recorded_at,
                r.valid_from,
                r.supersedes,
                r.retracts,
            ],
        )
        .map_err(|e| e.to_string())?;
        for c in &r.cites {
            tx.execute(
                "INSERT INTO cite (record_id, source_id, locator, file_path, commit_id)
                 VALUES (?1,?2,?3,?4,?5)",
                params![id, c.source_id, c.locator, c.file_path, c.commit_id],
            )
            .map_err(|e| e.to_string())?;
        }
        for (rel, to) in &r.links {
            tx.execute(
                "INSERT INTO link (from_id, rel, to_ref) VALUES (?1,?2,?3)",
                params![id, rel, to],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        drop(conn);
        if let (Some(rec), Some(ix)) = (self.get(&id), self.index().as_ref()) {
            let (body, files) = index_text(&rec);
            let _ = ix.put(rec.seq, &rec.id, &body, &files);
        }
        Ok(id)
    }

    fn blob_path(&self, hash: &str) -> PathBuf {
        self.dir.join("blobs").join(&hash[..2]).join(hash)
    }

    /// Keep `bytes` under their SHA-256 and answer the hash. Stored once.
    pub fn put_blob(&self, bytes: &[u8]) -> Result<String, String> {
        let hash = sha256_hex(bytes);
        let path = self.blob_path(&hash);
        if !path.exists() {
            private_dir(path.parent().expect("blob has a folder")).map_err(|e| e.to_string())?;
            let mut tmp = path.as_os_str().to_owned();
            tmp.push(format!(".{}", uuid::Uuid::new_v4().simple()));
            let tmp = PathBuf::from(tmp);
            crate::machines::write_private(&tmp, bytes, 0o600).map_err(|e| e.to_string())?;
            fs::rename(&tmp, &path).map_err(|e| {
                let _ = fs::remove_file(&tmp);
                e.to_string()
            })?;
        }
        Ok(hash)
    }

    /// A kept text, by hash. Only a lowercase 64-hex name is ever looked up.
    pub fn blob(&self, hash: &str) -> Option<Vec<u8>> {
        if !is_hash(hash) {
            return None;
        }
        fs::read(self.blob_path(hash)).ok()
    }

    fn read_row(conn: &Connection, row: &rusqlite::Row) -> rusqlite::Result<Record> {
        let id: String = row.get(1)?;
        let data: String = row.get(5)?;
        let privacy: String = row.get(6)?;
        let class: String = row.get(7)?;
        let integrity: String = row.get(8)?;
        let mut cites = Vec::new();
        let mut stmt = conn.prepare_cached(
            "SELECT source_id, locator, file_path, commit_id FROM cite WHERE record_id=?1 ORDER BY rowid",
        )?;
        for c in stmt.query_map([&id], |r| {
            Ok(Cite {
                source_id: r.get(0)?,
                locator: r.get(1)?,
                file_path: r.get(2)?,
                commit_id: r.get(3)?,
            })
        })? {
            cites.push(c?);
        }
        let mut links = Vec::new();
        let mut stmt =
            conn.prepare_cached("SELECT rel, to_ref FROM link WHERE from_id=?1 ORDER BY rowid")?;
        for l in stmt.query_map([&id], |r| Ok((r.get(0)?, r.get(1)?)))? {
            links.push(l?);
        }
        Ok(Record {
            seq: row.get(0)?,
            id,
            kind: row.get(2)?,
            type_: row.get(3)?,
            body: row.get(4)?,
            data: serde_json::from_str(&data).unwrap_or(serde_json::Value::Null),
            privacy: Privacy::from_word(&privacy),
            class: Class::from_word(&class),
            integrity: Integrity::from_word(&integrity),
            origin: Origin {
                kind: row.get(9)?,
                id: row.get(10)?,
                agent: row.get(11)?,
                parent_session: row.get(12)?,
            },
            recorded_at: row.get(13)?,
            valid_from: row.get(14)?,
            supersedes: row.get(15)?,
            retracts: row.get(16)?,
            cites,
            links,
        })
    }

    const COLUMNS: &'static str = "seq, id, kind, type, body, data, privacy, class, integrity,
        origin_kind, origin_id, origin_agent, parent_session, recorded_at, valid_from,
        supersedes, retracts";

    /// Records matching `q`, newest first. A read error answers an empty list.
    pub fn list(&self, q: &Query) -> Vec<Record> {
        let conn = self.conn();
        let mut sql = format!("SELECT {} FROM record WHERE 1=1", Self::COLUMNS);
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if !q.types.is_empty() {
            let marks: Vec<String> = q
                .types
                .iter()
                .map(|t| {
                    args.push(Box::new(t.clone()));
                    format!("?{}", args.len())
                })
                .collect();
            sql.push_str(&format!(" AND type IN ({})", marks.join(",")));
        }
        if let Some(after) = q.after_seq {
            args.push(Box::new(after));
            sql.push_str(&format!(" AND seq > ?{}", args.len()));
        }
        if let Some(path) = &q.file_path {
            args.push(Box::new(path.clone()));
            sql.push_str(&format!(
                " AND id IN (SELECT record_id FROM cite WHERE file_path = ?{})",
                args.len()
            ));
        }
        args.push(Box::new(q.limit.min(i64::MAX as usize) as i64));
        sql.push_str(&format!(" ORDER BY seq DESC LIMIT ?{}", args.len()));
        let Ok(mut stmt) = conn.prepare(&sql) else {
            return Vec::new();
        };
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let rows = stmt.query_map(refs.as_slice(), |row| Self::read_row(&conn, row));
        match rows {
            Ok(rows) => rows.filter_map(Result::ok).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn get(&self, id: &str) -> Option<Record> {
        let conn = self.conn();
        conn.query_row(
            &format!("SELECT {} FROM record WHERE id=?1", Self::COLUMNS),
            [id],
            |row| Self::read_row(&conn, row),
        )
        .optional()
        .ok()
        .flatten()
    }

    /// Whether a later record supersedes or retracts `id`.
    pub fn is_closed(&self, id: &str) -> bool {
        self.conn()
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM record WHERE supersedes=?1 OR retracts=?1)
                   OR EXISTS (SELECT 1 FROM tombstone WHERE closes=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(false)
    }

    /// Whether any record cites this commit.
    pub fn cites_commit(&self, commit_id: &str) -> bool {
        self.conn()
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM cite WHERE commit_id=?1)",
                [commit_id],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(false)
    }

    /// Remove a record for good. `reason` is a class of reason, never content. Offered to
    /// the person in stage 4 (purge with its dialog).
    #[allow(dead_code)]
    pub fn purge(&self, id: &str, by: &str, reason: &str) -> Result<(), String> {
        let mut conn = self.conn();
        let row: Option<(String, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT data, supersedes, retracts FROM record WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((data, supersedes, retracts)) = row else {
            return Err("There is no such record.".into());
        };
        let data: serde_json::Value = serde_json::from_str(&data).unwrap_or_default();
        // Every blob it names: a write's two texts, a document's text, and the same in each
        // item a proposal carries.
        let mut named: Vec<String> = Vec::new();
        let mut collect = |d: &serde_json::Value| {
            for key in ["before", "after", "hash", "text"] {
                if let Some(h) = d.get(key).and_then(|v| v.as_str()).filter(|h| is_hash(h)) {
                    named.push(h.to_string());
                }
            }
        };
        collect(&data);
        for item in data["items"].as_array().into_iter().flatten() {
            collect(&item["data"]);
        }
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR IGNORE INTO tombstone (record_id, purged_at, by, reason, closes)
             VALUES (?1,?2,?3,?4,?5)",
            params![id, now_ms(), by, reason, supersedes.or(retracts)],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM cite WHERE record_id=?1", [id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM link WHERE from_id=?1", [id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM record WHERE id=?1", [id])
            .map_err(|e| e.to_string())?;
        let mut orphans = Vec::new();
        for hash in named {
            let still: bool = tx
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM record WHERE json_extract(data,'$.before')=?1
                       OR json_extract(data,'$.after')=?1 OR json_extract(data,'$.hash')=?1
                       OR instr(data, ?1) > 0)",
                    [&hash],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !still {
                orphans.push(hash);
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        for h in orphans {
            let _ = fs::remove_file(self.blob_path(&h));
        }
        // VACUUM writes the rewritten pages into the log; the checkpoint after it is what
        // leaves none of the old pages in either file.
        let _ = conn.execute_batch(
            "PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);",
        );
        drop(conn);
        if let Some(ix) = self.index().as_ref() {
            ix.remove(id)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        std::env::temp_dir().join(format!("ledger-{}", uuid::Uuid::new_v4().simple()))
    }

    fn event(body: &str) -> NewRecord {
        NewRecord {
            kind: "event".into(),
            type_: "file.edited".into(),
            body: body.into(),
            data: serde_json::json!({}),
            privacy: Privacy::Shared,
            class: Class::Found,
            integrity: Integrity::System,
            origin: Origin {
                kind: "conduit".into(),
                id: Some("s1".into()),
                agent: Some("claude".into()),
                parent_session: None,
            },
            recorded_at: 1,
            valid_from: None,
            supersedes: None,
            retracts: None,
            cites: vec![Cite {
                file_path: Some(format!("src/{body}.rs")),
                ..Default::default()
            }],
            links: vec![("session".into(), "session:s1".into())],
        }
    }

    #[test]
    fn a_record_round_trips_through_json() {
        let mut r = event("a");
        r.privacy = Privacy::Sealed;
        r.integrity = Integrity::Reviewed;
        let back: NewRecord = serde_json::from_value(serde_json::to_value(&r).unwrap()).unwrap();
        assert_eq!(back, r);
        // An unknown label word reads as the cautious value.
        let mut v = serde_json::to_value(&r).unwrap();
        v["integrity"] = serde_json::json!("superhuman");
        let back: NewRecord = serde_json::from_value(v).unwrap();
        assert_eq!(back.integrity, Integrity::External);
    }

    #[test]
    fn a_blob_copies_between_ledgers() {
        let (a, b) = (tmp(), tmp());
        let (la, lb) = (Ledger::open(&a).unwrap(), Ledger::open(&b).unwrap());
        let h = la.put_blob(b"text").unwrap();
        assert!(copy_blob(&la, &lb, &h));
        assert_eq!(lb.blob(&h).as_deref(), Some(&b"text"[..]));
        assert!(!copy_blob(&la, &lb, &"0".repeat(64)));
        let _ = std::fs::remove_dir_all(&a);
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn append_then_list_returns_it_newest_first() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let a = l.append(&event("a")).unwrap();
        let b = l.append(&event("b")).unwrap();
        let all = l.list(&Query {
            limit: 10,
            ..Default::default()
        });
        assert_eq!(
            all.iter().map(|r| r.id.clone()).collect::<Vec<_>>(),
            vec![b.clone(), a]
        );
        assert_eq!(all[0].cites[0].file_path.as_deref(), Some("src/b.rs"));
        assert_eq!(
            all[0].links,
            vec![("session".to_string(), "session:s1".to_string())]
        );
        let one = l.list(&Query {
            file_path: Some("src/b.rs".into()),
            limit: 10,
            ..Default::default()
        });
        assert_eq!(one.len(), 1);
        assert_eq!(l.get(&b).unwrap().body, "b");
        let after = l.list(&Query {
            after_seq: Some(all[1].seq),
            limit: 10,
            ..Default::default()
        });
        assert_eq!(after.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_database_refuses_update_and_delete() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        l.append(&event("a")).unwrap();
        let raw = rusqlite::Connection::open(dir.join("ledger.db")).unwrap();
        assert!(raw.execute("UPDATE record SET body='x'", []).is_err());
        assert!(raw.execute("DELETE FROM record", []).is_err());
        assert!(raw.execute("DELETE FROM cite", []).is_err());
        assert!(raw.execute("UPDATE link SET rel='x'", []).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_superseding_record_closes_the_old_one() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let a = l.append(&event("a")).unwrap();
        assert!(!l.is_closed(&a));
        let mut b = event("b");
        b.supersedes = Some(a.clone());
        let b = l.append(&b).unwrap();
        assert!(l.is_closed(&a));
        assert!(!l.is_closed(&b));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_blob_is_stored_once_under_its_hash_and_bad_names_read_nothing() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let h = l.put_blob(b"hello").unwrap();
        assert_eq!(
            h,
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        assert_eq!(l.put_blob(b"hello").unwrap(), h);
        assert_eq!(l.blob(&h).as_deref(), Some(&b"hello"[..]));
        assert!(dir.join("blobs").join("2c").join(&h).exists());
        assert_eq!(l.blob("../../x"), None);
        assert_eq!(l.blob(&h.to_uppercase()), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn purge_removes_the_row_and_its_uncited_blob_and_leaves_a_tombstone() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let kept = l.put_blob(b"shared").unwrap();
        let gone = l.put_blob(b"secret").unwrap();
        let mut a = event("a");
        a.data = serde_json::json!({"before": kept, "after": gone});
        let a = l.append(&a).unwrap();
        let mut b = event("b");
        b.data = serde_json::json!({"before": null, "after": kept});
        let b = l.append(&b).unwrap();
        l.purge(&a, "person", "secret").unwrap();
        assert!(l.get(&a).is_none());
        assert!(l.get(&b).is_some());
        assert_eq!(l.blob(&gone), None);
        assert!(l.blob(&kept).is_some());
        let raw = rusqlite::Connection::open(dir.join("ledger.db")).unwrap();
        let (by, reason): (String, String) = raw
            .query_row(
                "SELECT by, reason FROM tombstone WHERE record_id=?1",
                [&a],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((by.as_str(), reason.as_str()), ("person", "secret"));
        let cites: i64 = raw
            .query_row("SELECT count(*) FROM cite WHERE record_id=?1", [&a], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(cites, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn it_survives_reopen() {
        let dir = tmp();
        let id = Ledger::open(&dir).unwrap().append(&event("a")).unwrap();
        let l = Ledger::open(&dir).unwrap();
        assert_eq!(l.get(&id).unwrap().body, "a");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn files_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let h = l.put_blob(b"x").unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir.join("ledger.db")), 0o600);
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join("blobs").join(&h[..2]).join(&h)), 0o600);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn bytes_contain(path: &Path, needle: &str) -> bool {
        fs::read(path)
            .map(|b| b.windows(needle.len()).any(|w| w == needle.as_bytes()))
            .unwrap_or(false)
    }

    #[test]
    fn a_record_is_found_by_its_words_and_its_files() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let mut r = event("x");
        r.body = "Fix the login redirect".into();
        r.cites = vec![Cite {
            file_path: Some("src/auth/session.rs".into()),
            ..Default::default()
        }];
        let id = l.append(&r).unwrap();
        l.append(&event("unrelated")).unwrap();
        let hit = |q: &str| {
            l.search(q, 10)
                .into_iter()
                .map(|(r, _)| r.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(hit("login"), vec![id.clone()]);
        assert_eq!(hit("session"), vec![id.clone()]);
        assert!(hit("NEAR( OR *").is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn purge_leaves_nothing_in_the_ledger_its_blobs_or_the_index() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let secret = "SECRETTOKENABC123";
        let hash = l
            .put_blob(format!("the key is {secret}").as_bytes())
            .unwrap();
        let mut r = event("x");
        r.kind = "document".into();
        r.type_ = "document".into();
        r.body = format!("notes holding {secret}");
        r.data = serde_json::json!({ "hash": hash, "name": "notes" });
        let id = l.append(&r).unwrap();
        let mut later = event("y");
        later.supersedes = Some(id.clone());
        later.body = "the rotated key lives elsewhere".into();
        l.append(&later).unwrap();
        assert_eq!(l.search(secret, 5).len(), 1);
        l.purge(&id, "person", "secret").unwrap();
        assert!(l.search(secret, 5).is_empty());
        assert!(!l.blob_path(&hash).exists(), "the document's blob is gone");
        for f in ["ledger.db", "ledger.db-wal", "index.db", "index.db-wal"] {
            assert!(!bytes_contain(&dir.join(f), secret), "{f} still holds it");
        }
        assert!(l.is_purged(&id), "the purged record reads as purged");
        drop(l);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_deleted_index_is_rebuilt_and_a_purged_id_is_dropped_on_open() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let mut r = event("x");
        r.body = "rebuild me".into();
        let keep = l.append(&r).unwrap();
        let mut g = event("y");
        g.body = "forget me".into();
        let gone = l.append(&g).unwrap();
        l.purge(&gone, "person", "wrong").unwrap();
        drop(l);
        // A crash between the purge and the index: the id is back in the index.
        let ix = crate::memory_index::Index::open(&dir).unwrap();
        ix.put(99, &gone, "forget me", "").unwrap();
        drop(ix);
        let l = Ledger::open(&dir).unwrap();
        assert!(
            l.search("forget", 5).is_empty(),
            "a tombstoned id is dropped"
        );
        drop(l);
        for f in ["index.db", "index.db-wal", "index.db-shm"] {
            let _ = fs::remove_file(dir.join(f));
        }
        let l = Ledger::open(&dir).unwrap();
        assert_eq!(l.search("rebuild", 5)[0].0.id, keep);
        drop(l);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_later_record_reads_replaced_by_and_a_purged_one_reads_purged() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let old = l.append(&event("old")).unwrap();
        let mut new = event("new");
        new.supersedes = Some(old.clone());
        let new_id = l.append(&new).unwrap();
        assert!(matches!(l.closed_by(&old), Some(Closer::Record(r)) if r.id == new_id));
        l.purge(&new_id, "person", "wrong").unwrap();
        // The record it replaced is still closed, by a purged record.
        assert!(matches!(l.closed_by(&old), Some(Closer::Purged(_))));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_documents_pages_are_found_by_page_and_purged_with_it() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let pages = vec![
            "intro words".to_string(),
            "the PAGETWOWORD lives here".to_string(),
        ];
        let text = l
            .put_blob(serde_json::to_string(&pages).unwrap().as_bytes())
            .unwrap();
        let mut r = event("x");
        r.kind = "document".into();
        r.type_ = "source".into();
        r.body = "Report.pdf".into();
        r.data = serde_json::json!({ "hash": "f".repeat(64), "text": text, "pages": [] });
        let id = l.append(&r).unwrap();
        l.index_pages(&id, &pages).unwrap();
        let hits = l.search_pages("PAGETWOWORD", 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].0.id, id);
        assert_eq!(hits[0].2, Some(2));
        drop(l);
        // A rebuild puts the page rows back from the text blob.
        for f in ["index.db", "index.db-wal", "index.db-shm"] {
            let _ = fs::remove_file(dir.join(f));
        }
        let l = Ledger::open(&dir).unwrap();
        assert_eq!(l.search_pages("PAGETWOWORD", 5)[0].2, Some(2));
        l.purge(&id, "person", "secret").unwrap();
        assert!(l.search_pages("PAGETWOWORD", 5).is_empty());
        assert!(!l.blob_path(&text).exists(), "the text blob goes");
        for f in ["index.db", "index.db-wal", "ledger.db", "ledger.db-wal"] {
            assert!(!bytes_contain(&dir.join(f), "PAGETWOWORD"), "{f}");
        }
        drop(l);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_long_documents_pages_do_not_hide_a_record_from_record_search() {
        let dir = tmp();
        let l = Ledger::open(&dir).unwrap();
        let mut dec = event("x");
        dec.kind = "statement".into();
        dec.type_ = "decision".into();
        dec.body = "Use SQLite for the ledger store".into();
        let id = l.append(&dec).unwrap();
        let pages: Vec<String> = (0..120)
            .map(|i| format!("use sqlite for the ledger store {i}"))
            .collect();
        let mut r = event("x");
        r.kind = "document".into();
        r.type_ = "source".into();
        r.body = "Big.pdf".into();
        let doc = l.append(&r).unwrap();
        l.index_pages(&doc, &pages).unwrap();
        let ids: Vec<String> = l
            .search("Use SQLite for the ledger store", 20)
            .into_iter()
            .map(|(r, _)| r.id)
            .collect();
        assert!(ids.contains(&id), "{ids:?}");
        drop(l);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_write_ahead_log_stays_small() {
        let dir = tmp();
        let wal = dir.join("ledger.db-wal");
        let size = |p: &Path| fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        {
            let l = Ledger::open(&dir).unwrap();
            let big = "x".repeat(2000);
            for i in 0..3000 {
                l.append(&event(&format!("{i}{big}"))).unwrap();
            }
            assert!(size(&wal) < WAL_MAX_BYTES, "wal {} bytes", size(&wal));
        }
        // Closed: nothing is left in the log.
        assert_eq!(size(&wal), 0, "a closed ledger truncates its log");
        // A large log left by an older build is truncated when the ledger opens.
        {
            let c = Connection::open(dir.join("ledger.db")).unwrap();
            c.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
            for i in 0..2000 {
                c.execute(
                    "INSERT INTO record (id, kind, type, body, data, privacy, class, integrity, origin_kind, recorded_at) VALUES (?1, 'event', 'x', ?2, '{}', 'shared', 'found', 'system', 'conduit', 1)",
                    rusqlite::params![format!("old-{i}"), "y".repeat(2000)],
                )
                .unwrap();
            }
            assert!(size(&wal) > WAL_MAX_BYTES);
            std::mem::forget(c);
        }
        let l = Ledger::open(&dir).unwrap();
        assert!(size(&wal) < WAL_MAX_BYTES, "wal {} bytes", size(&wal));
        drop(l);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_threads_appending_lose_nothing() {
        let dir = tmp();
        let l = std::sync::Arc::new(Ledger::open(&dir).unwrap());
        let hs: Vec<_> = (0..2)
            .map(|t| {
                let l = l.clone();
                std::thread::spawn(move || {
                    for i in 0..200 {
                        l.append(&event(&format!("t{t}-{i}"))).unwrap();
                    }
                })
            })
            .collect();
        for h in hs {
            h.join().unwrap();
        }
        let all = l.list(&Query {
            limit: 1000,
            ..Default::default()
        });
        assert_eq!(all.len(), 400);
        for t in 0..2 {
            let mine: Vec<_> = all
                .iter()
                .rev()
                .filter(|r| r.body.starts_with(&format!("t{t}-")))
                .map(|r| r.body.clone())
                .collect();
            let want: Vec<_> = (0..200).map(|i| format!("t{t}-{i}")).collect();
            assert_eq!(mine, want);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
