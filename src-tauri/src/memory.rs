//! The managed memory state: settings, the ledgers per scope, the work record (memory spec
//! 6.3, 6.7). Tauri commands for the "What changed" screen live at the end.
//!
//! Where records go:
//! - A shared session's events go to its project's ledger.
//! - A private session's events go ONLY to its sealed ledger,
//!   `<dataDir>/memory/private/session-<id>/`. Its project's ledger gets `private.worked`
//!   with times and nothing else: no path, no name, no session id.
//! - A write through the docs tools goes to the global ledger as `vault.wrote`.
//!
//! Nothing here runs on the hook server's accept loop. `record_hook` runs on the hook
//! worker; anything that runs git runs on its own thread.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::memory_record::{event_from_hook, parse_commits_with_files, Commit, SessionFacts};
use crate::memory_scope::Scope;
use crate::memory_settings::{MemorySettings, SettingsFile};
use crate::memory_store::{
    Cite, Class, Integrity, Ledger, NewRecord, Origin, Privacy, Query, Record,
};

/// Texts larger than this are recorded by hash only (memory spec 6.4).
pub const BLOB_MAX_BYTES: usize = 1024 * 1024;
/// The most commits one turn end records.
pub const COMMITS_PER_TURN: usize = 50;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// How pages learn session and project names, without `memory` reading the store.
#[derive(Clone)]
pub struct Namer {
    pub session: NameOf,
    pub project: NameOf,
}

/// A name by id, or None.
pub type NameOf = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// One `Memory::search` result.
#[derive(Clone, Debug)]
pub struct Hit {
    pub scope: Scope,
    /// Found in a private session's compartment.
    pub sealed: bool,
    pub record: Record,
    pub closed: bool,
    /// When it was replaced or withdrawn, if it was.
    pub replaced_at: Option<i64>,
    pub score: f64,
    /// The page of a source document the query matched on (memory stage 6).
    pub page: Option<usize>,
    /// A source document that is no longer in the vault.
    pub gone: bool,
}

/// Ledgers kept open at once. Each costs up to six file descriptors (ledger and index, each
/// with its log and shared memory), and a Mac app may start with a limit of 256 in all.
const MAX_OPEN_LEDGERS: usize = 12;

struct OpenLedger {
    ledger: Arc<Ledger>,
    used: std::time::Instant,
}

/// Close the least recently used ledgers until there is room for one more. One somebody
/// still holds stays: every new holder clones from this map under its lock, so a count of
/// one means nobody has it and nobody can get it meanwhile.
fn make_room(map: &mut HashMap<(Scope, bool), OpenLedger>) {
    while map.len() >= MAX_OPEN_LEDGERS {
        let oldest = map
            .iter()
            .filter(|(_, o)| Arc::strong_count(&o.ledger) == 1)
            .min_by_key(|(_, o)| o.used)
            .map(|(k, _)| k.clone());
        let Some(key) = oldest else { return };
        map.remove(&key);
    }
}

pub struct Memory {
    data_dir: PathBuf,
    settings: SettingsFile,
    /// The ledgers open now, at most `MAX_OPEN_LEDGERS` unless more are in use at once.
    ledgers: Mutex<HashMap<(Scope, bool), OpenLedger>>,
    /// A private session's open `private.worked` record this run: (record id, start).
    worked: Mutex<HashMap<String, (String, i64)>>,
    /// The branch head each session's last scan saw (`memory/heads.json`).
    heads: Mutex<HashMap<String, String>>,
    /// When each session's commits were last looked for (`scan_soon`).
    last_scan: Mutex<HashMap<String, std::time::Instant>>,
    /// Held while commits are checked and appended, so one commit lands once.
    commit_lock: Mutex<()>,
    /// Per session, the changed files its folder held at the last look, by content hash
    /// (`scan_files`). Runtime only: after a restart the first look is the baseline.
    file_maps: Mutex<HashMap<String, HashMap<String, String>>>,
    /// Scopes with a render already on its way (`after_change`).
    render_pending: Mutex<std::collections::HashSet<Scope>>,
    namer: Mutex<Option<Namer>>,
    /// Held while `memory/consolidated.json` is read and written back.
    cursor_lock: Mutex<()>,
    /// Sessions being read into statements right now (`end_of_session`).
    consolidating: Mutex<std::collections::HashSet<String>>,
    /// Per session, how much of its transcript is copied (`memory/mirror.json`).
    mirrors: Mutex<Option<HashMap<String, crate::memory_mirror::Cursor>>>,
    /// Sessions whose end is recorded and which have done nothing since: a stop in the app
    /// records the end, then the agent's own end hook arrives as it is killed, and that is
    /// one end, not two (memory acceptance finding 8).
    ended: Mutex<std::collections::HashSet<String>>,
}

impl Memory {
    pub fn new(data_dir: PathBuf) -> Memory {
        let settings = SettingsFile::at(data_dir.join("memory.json"));
        // A memory.json written before it owned the global scope (stage 1) may name no vault
        // while docs.json does: adopt docs.json's vault and project grants once.
        if settings
            .get()
            .scopes
            .get(&Scope::Global.key())
            .and_then(|g| g.vault_path.as_ref())
            .is_none()
        {
            let docs = std::fs::read(data_dir.join("docs.json"))
                .ok()
                .and_then(|b| serde_json::from_slice::<crate::vault::DocsConfig>(&b).ok())
                .unwrap_or_default();
            if let Some(global) = MemorySettings::from_docs(&docs)
                .scopes
                .remove(&Scope::Global.key())
            {
                let _ = settings.update(|s| {
                    s.scopes.insert(Scope::Global.key(), global);
                });
            }
        }
        let heads = std::fs::read(data_dir.join("memory").join("heads.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Memory {
            data_dir,
            settings,
            ledgers: Mutex::new(HashMap::new()),
            worked: Mutex::new(HashMap::new()),
            heads: Mutex::new(heads),
            last_scan: Mutex::new(HashMap::new()),
            commit_lock: Mutex::new(()),
            file_maps: Mutex::new(HashMap::new()),
            render_pending: Mutex::new(Default::default()),
            namer: Mutex::new(None),
            ended: Mutex::new(Default::default()),
            mirrors: Mutex::new(None),
            consolidating: Mutex::new(Default::default()),
            cursor_lock: Mutex::new(()),
        }
    }

    /// The settings in force (`memory.json`, which owns every scope from stage 2; Docs
    /// keeps it in step through `set_global_vault` and `set_global_readers`).
    pub fn settings(&self) -> MemorySettings {
        self.settings.get()
    }

    /// Docs attached or created the global vault: point the global scope at it. A person who
    /// switched global memory off keeps it off.
    pub fn set_global_vault(&self, path: &str, created: bool) {
        let r = self.settings.update(|s| {
            let g = s.scopes.entry(Scope::Global.key()).or_default();
            g.set_folder(Some(path.to_string()), created);
            if g.on != Some(false) {
                g.on = Some(true);
            }
        });
        if let Err(e) = r {
            crate::diag::warn("memory", format!("could not record the vault: {e}"));
        }
    }

    /// `set_global_vault` only when the global scope names no vault yet.
    pub fn adopt_global_vault(&self, path: &str) {
        let named = self
            .settings()
            .scopes
            .get(&Scope::Global.key())
            .and_then(|g| g.vault_path.clone());
        if named.is_none() {
            self.set_global_vault(path, false);
        }
    }

    /// Settings → Docs changed which projects may read the notes: the global scope's readers.
    pub fn set_global_readers(&self, access: &crate::docs_access::AgentAccess) {
        let r = self.settings.update(|s| {
            let g = s.scopes.entry(Scope::Global.key()).or_default();
            g.readers.all_projects = access.all_projects;
            g.readers.project_ids = access.project_ids.clone();
        });
        if let Err(e) = r {
            crate::diag::warn("memory", format!("could not record the readers: {e}"));
        }
    }

    /// A scope's vault and pages folders, created (0700) when Conduit owns them.
    pub fn vault(&self, scope: &Scope, sealed: bool) -> Option<crate::memory_vault::ScopeVault> {
        let v = crate::memory_vault::scope_vault(&self.data_dir, &self.settings(), scope, sealed)?;
        if v.kind == crate::memory_vault::VaultKind::Created && v.root.starts_with(&self.data_dir) {
            crate::memory_store::private_dir(&v.root).ok()?;
        }
        if v.pages_root.starts_with(&self.data_dir) {
            crate::memory_store::private_dir(&v.pages_root).ok()?;
        }
        Some(v)
    }

    /// Point the global scope at a vault the way Docs does, through `docs.json`.
    #[cfg(test)]
    pub fn turn_global_on_for_test(&self) {
        self.set_global_vault("/v", false);
    }

    #[allow(dead_code)] // Settings for memory arrive in stage 2; tests use it now.
    pub fn settings_file(&self) -> &SettingsFile {
        &self.settings
    }

    /// The folder of a scope's ledger. Sealed: a private session's compartment, which only
    /// a session scope has.
    fn ledger_dir(&self, scope: &Scope, sealed: bool) -> Option<PathBuf> {
        let name = scope.dir_name()?;
        let mem = self.data_dir.join("memory");
        match (sealed, scope) {
            (true, Scope::Session(_)) => Some(mem.join("private").join(name)),
            (true, _) => None,
            (false, _) => Some(mem.join("scopes").join(name)),
        }
    }

    /// The scope's ledger, kept open while it is among the last used. None when the scope is off, its id names no
    /// folder, or it cannot be opened.
    pub fn ledger(&self, scope: &Scope, sealed: bool) -> Option<Arc<Ledger>> {
        if !self.settings().is_on(scope) {
            return None;
        }
        let dir = self.ledger_dir(scope, sealed)?;
        let mut map = self.ledgers.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(o) = map.get_mut(&(scope.clone(), sealed)) {
            o.used = std::time::Instant::now();
            return Some(o.ledger.clone());
        }
        make_room(&mut map);
        match Ledger::open(&dir) {
            Ok(l) => {
                let l = Arc::new(l);
                map.insert(
                    (scope.clone(), sealed),
                    OpenLedger {
                        ledger: l.clone(),
                        used: std::time::Instant::now(),
                    },
                );
                Some(l)
            }
            Err(e) => {
                crate::diag::warn_once(
                    &format!("memory-open-{}", scope.key()),
                    "memory",
                    format!("could not open a ledger: {e}"),
                );
                None
            }
        }
    }

    /// Change one scope's settings (Settings, Memory).
    pub fn set_scope(
        &self,
        scope: &Scope,
        patch: &crate::memory_settings::ScopePatch,
    ) -> Result<(), String> {
        let sending = self
            .settings()
            .scopes
            .get(&scope.key())
            .is_some_and(|s| s.enrich_since.is_some());
        // Taken before the switch is stored: what is in the vault now is never sent, and
        // without the list the switch stays off.
        if patch.enrich == Some(true) && !sending {
            if let Some(v) = self.vault(scope, false) {
                crate::memory_ingest::take_enrich_baseline(&v)?;
            }
        }
        self.settings.update(|s| {
            let entry = s.scopes.entry(scope.key()).or_default();
            crate::memory_settings::apply_patch(entry, patch);
        })
    }

    pub(crate) fn data_dir(&self) -> &std::path::Path {
        &self.data_dir
    }

    /// Whether the session has ever been private: it has a sealed compartment. Such a session
    /// is never mirrored into a shared folder nor consolidated, whatever it is now (stage 4
    /// builder check 2): its transcript holds what it said while private.
    pub fn ever_private(&self, session_id: &str) -> bool {
        Scope::Session(session_id.to_string())
            .dir_name()
            .is_some_and(|d| {
                self.data_dir
                    .join("memory")
                    .join("private")
                    .join(d)
                    .exists()
            })
    }

    /// Where a session's transcript copy lives: its compartment when private, its own
    /// shared scope folder otherwise, none for a session that was ever private.
    pub fn mirror_path(&self, facts: &SessionFacts) -> Option<PathBuf> {
        let dir = Scope::Session(facts.session_id.clone()).dir_name()?;
        let mem = self.data_dir.join("memory");
        if facts.private {
            Some(mem.join("private").join(dir).join("transcript.jsonl"))
        } else if self.ever_private(&facts.session_id) {
            None
        } else {
            Some(mem.join("scopes").join(dir).join("transcript.jsonl"))
        }
    }

    /// Copy what is new in the session's transcript into its mirror (`memory_mirror`).
    pub fn mirror(&self, facts: &SessionFacts) {
        let (Some(src), Some(conv), Some(dst)) = (
            facts.transcript.as_deref(),
            facts.conversation_id.as_deref(),
            self.mirror_path(facts),
        ) else {
            return;
        };
        // Memory switched off for the session or its project: nothing is copied.
        let settings = self.settings();
        if !settings.is_on(&Scope::Session(facts.session_id.clone()))
            || !settings.is_on(&Scope::Project(facts.project_id.clone()))
        {
            return;
        }
        let file = self.data_dir.join("memory").join("mirror.json");
        let mut guard = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
        let cursors = guard.get_or_insert_with(|| {
            std::fs::read(&file)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default()
        });
        if cursors.get(&facts.session_id).is_some_and(|c| c.deleted) {
            return;
        }
        match crate::memory_mirror::save(
            std::path::Path::new(src),
            &dst,
            conv,
            cursors.get(&facts.session_id),
        ) {
            Ok(c) => {
                cursors.insert(facts.session_id.clone(), c);
                if let Ok(bytes) = serde_json::to_vec(&*cursors) {
                    let _ = crate::machines::write_private(&file, &bytes, 0o600);
                }
            }
            Err(e) => crate::diag::warn_once(
                "memory-mirror",
                "memory",
                format!("a transcript could not be copied: {}", e.kind()),
            ),
        }
    }

    /// A session was stopped in the app: its end is recorded and its records are bundled
    /// for its project, as when the agent reports its own end.
    pub fn session_stopped(self: &Arc<Self>, facts: SessionFacts) {
        self.mirror(&facts);
        self.record_hook_as(&facts, "sessionend", &json!({}), true);
        self.end_of_session(facts.clone());
        self.scan_soon(facts);
    }

    /// Something in `scope` changed that its pages show: render them again on another
    /// thread (project, profile and global scopes only). Tests render explicitly instead.
    pub fn after_change(self: &Arc<Self>, scope: Scope) {
        if matches!(scope, Scope::Session(_) | Scope::Agent(_)) || cfg!(test) {
            return;
        }
        {
            let mut pending = self
                .render_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if !pending.insert(scope.clone()) {
                return;
            }
        }
        let me = self.clone();
        std::thread::spawn(move || {
            me.render_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&scope);
            crate::memory_render::render(&me, &scope);
        });
    }

    /// The person withdraws a record: a `retracts` record closes it (never deleted).
    pub fn retract(self: &Arc<Self>, scope: &Scope, id: &str) -> Result<(), String> {
        let l = self
            .ledger(scope, false)
            .ok_or(crate::memory_propose::SCOPE_OFF)?;
        l.get(id).ok_or("There is no such record.")?;
        if l.is_closed(id) {
            return Err("That record was already replaced or withdrawn.".into());
        }
        l.append(&NewRecord {
            kind: "event".into(),
            type_: "retraction".into(),
            body: String::new(),
            data: json!({}),
            privacy: Privacy::Shared,
            class: Class::Found,
            integrity: Integrity::Human,
            origin: Origin {
                kind: "person".into(),
                ..Default::default()
            },
            recorded_at: now_ms(),
            valid_from: None,
            supersedes: None,
            retracts: Some(id.to_string()),
            cites: Vec::new(),
            links: Vec::new(),
        })?;
        self.after_change(scope.clone());
        Ok(())
    }

    /// Remembered records matching `query` that `caller` may read (`memory_access::readable`,
    /// asked first, so nothing is ranked or counted beyond it), best first by
    /// `memory_rank::rank`. `scope`: only that one, and only if it is readable; otherwise
    /// nothing, as for a scope that does not exist (addendum 1.6).
    pub fn search(
        &self,
        caller: &crate::memory_access::Caller,
        query: &str,
        scope: Option<&Scope>,
        limit: usize,
    ) -> Vec<Hit> {
        let scopes: Vec<(Scope, bool)> = crate::memory_access::readable(&self.settings(), caller)
            .into_iter()
            .filter(|s| scope.is_none_or(|want| want == s))
            .map(|s| {
                let sealed = crate::memory_access::sealed_for(caller, &s);
                (s, sealed)
            })
            .collect();
        self.search_in(&scopes, query, limit, false)
    }

    /// Every ledger on disk: each scope folder, and each private compartment (sealed).
    pub fn ledgers_on_disk(&self) -> Vec<(Scope, bool)> {
        let mem = self.data_dir.join("memory");
        let names = |dir: PathBuf| -> Vec<String> {
            std::fs::read_dir(dir)
                .map(|rd| {
                    rd.filter_map(Result::ok)
                        .filter(|e| e.path().is_dir())
                        .map(|e| e.file_name().to_string_lossy().into_owned())
                        .collect()
                })
                .unwrap_or_default()
        };
        let mut out: Vec<(Scope, bool)> = names(mem.join("scopes"))
            .iter()
            .filter_map(|n| Scope::from_dir_name(n))
            .map(|s| (s, false))
            .collect();
        out.extend(
            names(mem.join("private"))
                .iter()
                .filter_map(|n| Scope::from_dir_name(n))
                .filter(|s| matches!(s, Scope::Session(_)))
                .map(|s| (s, true)),
        );
        out
    }

    /// The person's search (Settings, Memory): every ledger on disk that `keep` lets through
    /// (the window passes the active profile's), private compartments included. The person
    /// reads any scope (design 6.6); nothing here reaches an agent.
    pub fn person_search(
        &self,
        keep: &dyn Fn(&Scope) -> bool,
        query: &str,
        limit: usize,
    ) -> Vec<Hit> {
        let scopes: Vec<(Scope, bool)> = self
            .ledgers_on_disk()
            .into_iter()
            .filter(|(s, _)| keep(s))
            .collect();
        self.search_in(&scopes, query, limit, true)
    }

    /// Search the given ledgers, rank, best first.
    /// `person`: the person's search, which also reads switched-off scopes and does not keep
    /// every ledger it opens.
    fn search_in(
        &self,
        scopes: &[(Scope, bool)],
        query: &str,
        limit: usize,
        person: bool,
    ) -> Vec<Hit> {
        let now = now_ms();
        let mut hits: Vec<Hit> = Vec::new();
        for (s, sealed) in scopes {
            let s = s.clone();
            // Scopes switched off are searched only by the person (`person_search` passes
            // them); an agent's `readable` list never holds one.
            let opened = if person {
                self.ledger_any(&s, *sealed)
            } else {
                self.ledger(&s, *sealed)
            };
            let Some(l) = opened else {
                continue;
            };
            for (record, relevance, page) in
                l.search_pages(query, limit.saturating_mul(3).max(limit))
            {
                let gone = record.type_ == "source" && l.source_gone(&record.id);
                let closed = l.is_closed(&record.id);
                let score = crate::memory_rank::rank(
                    &crate::memory_rank::RankInput {
                        relevance,
                        type_: record.type_.clone(),
                        closed,
                        integrity: record.integrity,
                        recorded_at: record.recorded_at,
                        confirmations: l.confirmations(&record.id),
                    },
                    now,
                );
                let replaced_at = if closed {
                    match l.closed_by(&record.id) {
                        Some(crate::memory_store::Closer::Record(c)) => Some(c.recorded_at),
                        Some(crate::memory_store::Closer::Purged(t)) => Some(t.purged_at),
                        None => None,
                    }
                } else {
                    None
                };
                hits.push(Hit {
                    scope: s.clone(),
                    sealed: *sealed,
                    record,
                    closed,
                    replaced_at,
                    score,
                    page,
                    gone,
                });
            }
        }
        hits.sort_by(|a, b| b.score.total_cmp(&a.score));
        hits.truncate(limit);
        hits
    }

    /// The model that reads text into statements, as chosen in Settings, Memory.
    pub fn reader(&self, config_dir: Option<String>) -> crate::memory_extract::ClaudeReader {
        crate::memory_extract::ClaudeReader::new(
            self.data_dir
                .join("memory")
                .join("tmp")
                .join(uuid::Uuid::new_v4().simple().to_string()),
            config_dir,
            self.settings().reader_model(),
        )
    }

    /// Whether a session's end is read into statements: its project's memory is on and its
    /// person switched reading on for that project (stage 4 review I7).
    fn reads_ended(&self, facts: &SessionFacts) -> bool {
        let s = self.settings();
        s.is_on(&Scope::Project(facts.project_id.clone()))
            && s.is_on(&Scope::Session(facts.session_id.clone()))
            && s.consolidates(&facts.project_id)
    }

    /// Read what is new in a shared session's transcript copy into statements in its own
    /// scope, through `model` (memory stage 4, `memory_extract`). Never for a session that
    /// is or ever was private, nor where its project switched it off. Each statement is
    /// `class: model`, `integrity: agent`, cites its transcript lines, and carries
    /// `data.extractor`, so its bundle always waits for a look. Answers how many it kept.
    pub fn consolidate(
        &self,
        facts: &SessionFacts,
        model: &dyn crate::memory_extract::Model,
    ) -> usize {
        use crate::memory_extract::{chunks, lines_from_jsonl, parse, prompt};
        if facts.private || self.ever_private(&facts.session_id) || !self.reads_ended(facts) {
            return 0;
        }
        let Some(path) = self.mirror_path(facts) else {
            return 0;
        };
        let Ok(text) = std::fs::read_to_string(&path) else {
            return 0;
        };
        let file = self.data_dir.join("memory").join("consolidated.json");
        let done: HashMap<String, usize> = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let from = done.get(&facts.session_id).copied().unwrap_or(0);
        let (lines, read) = lines_from_jsonl(&text, from);
        if read == from {
            return 0;
        }
        let Some(l) = self.ledger(&Scope::Session(facts.session_id.clone()), false) else {
            return 0;
        };
        let mut kept = 0;
        let mut answered = true;
        for chunk in chunks(&lines) {
            let Ok(answer) = model.complete(&prompt(&chunk)) else {
                crate::diag::warn_once("memory-extract", "memory", "the extractor did not answer");
                answered = false;
                continue;
            };
            for e in parse(&answer, &chunk) {
                let mut data = json!({ "extractor": model.name() });
                if let Some(s) = &e.subject {
                    data["subject"] = json!(s);
                }
                let rec = NewRecord {
                    kind: "statement".into(),
                    type_: e.type_,
                    body: e.body,
                    data,
                    privacy: Privacy::Shared,
                    class: Class::Model,
                    integrity: Integrity::Agent,
                    origin: Origin {
                        kind: "conduit".into(),
                        id: Some(facts.session_id.clone()),
                        agent: Some(facts.agent.clone()),
                        parent_session: facts.parent_session.clone(),
                    },
                    recorded_at: now_ms(),
                    valid_from: None,
                    supersedes: None,
                    retracts: None,
                    cites: e
                        .lines
                        .iter()
                        .map(|n| crate::memory_store::Cite {
                            locator: Some(format!("transcript:{n}")),
                            ..Default::default()
                        })
                        .collect(),
                    links: vec![("session".into(), format!("session:{}", facts.session_id))],
                };
                if self.append(&l, &rec).is_some() {
                    kept += 1;
                }
            }
        }
        // Only a reading that was answered moves the cursor: a rate-limited end is read
        // again at the next one (stage 4 review I9). Written under a lock, re-read first, so
        // two sessions ending together keep both cursors (I8).
        if answered {
            let _one = self.cursor_lock.lock().unwrap_or_else(|e| e.into_inner());
            let mut fresh: HashMap<String, usize> = std::fs::read(&file)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            fresh.insert(facts.session_id.clone(), read);
            if let Ok(bytes) = serde_json::to_vec(&fresh) {
                let _ = crate::machines::write_private(&file, &bytes, 0o600);
            }
        }
        drop(done);
        kept
    }

    /// A session ended: read it into statements (on its own thread, a model call can take
    /// up to two minutes), then bundle its records for its project. The bundle waits for
    /// the reading, so what the extractor found rides it (stage 4 builder check 7).
    pub fn end_of_session(self: &Arc<Self>, facts: SessionFacts) {
        let reads = !cfg!(test)
            && !facts.private
            && facts.transcript.is_some()
            && !self.ever_private(&facts.session_id)
            && self.reads_ended(&facts);
        // What the session recorded itself is bundled now, whatever happens to the reading
        // (stage 4 review I10: a quit during it must not lose them).
        crate::memory_propose::bundle_on_end(self, &facts);
        // One stop can end a session twice (the app's stop, then the agent's own end hook):
        // one reading at a time, checked and claimed under one lock (I8).
        {
            let mut busy = self.consolidating.lock().unwrap_or_else(|e| e.into_inner());
            if !reads || !busy.insert(facts.session_id.clone()) {
                return;
            }
        }
        let me = self.clone();
        std::thread::spawn(move || {
            // The session's account: its transcript's config folder, unless that is the
            // default one (then no redirect at all, as the session itself ran).
            let default_root = dirs::home_dir().map(|h| h.join(".claude"));
            let config_dir = facts.transcript.as_deref().and_then(|t| {
                std::path::Path::new(t)
                    .ancestors()
                    .nth(3)
                    .filter(|p| default_root.as_deref() != Some(*p))
                    .map(|p| p.to_string_lossy().into_owned())
            });
            let model = me.reader(config_dir);
            me.consolidate(&facts, &model);
            let _ = std::fs::remove_dir_all(&model.scratch);
            crate::memory_propose::bundle_on_end(&me, &facts);
            me.consolidating
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&facts.session_id);
        });
    }

    /// The person purges a record for good (memory spec 6.4), and with it every copy Conduit
    /// made: proposals that carry it or hold it as an item, and the same statement or
    /// document accepted into another scope. Each scope with pages renders again, which
    /// rewrites them. Answers how many records went.
    pub fn purge(
        self: &Arc<Self>,
        scope: &Scope,
        sealed: bool,
        id: &str,
        reason: &str,
    ) -> Result<usize, String> {
        let l = self
            .ledger_any(scope, sealed)
            .ok_or(crate::memory_propose::SCOPE_OFF)?;
        let gone = l.get(id).ok_or("There is no such record.")?;
        l.purge(id, "person", reason)?;
        let mut count = 1;
        // A document read in from a vault: its other versions go too (each edit is one), and
        // so do their move and gone events and statements cited from them (stage 6 review I1).
        if gone.kind == "document" && gone.type_ == "source" {
            let versions: Vec<String> = l
                .list(&Query {
                    types: vec!["source".into()],
                    limit: usize::MAX,
                    ..Default::default()
                })
                .into_iter()
                .filter(|r| {
                    r.supersedes.as_deref() == Some(id)
                        || gone.supersedes.as_deref() == Some(r.id.as_str())
                })
                .map(|r| r.id)
                .collect();
            for v in versions {
                if let Ok(n) = self.purge(scope, sealed, &v, reason) {
                    count += n;
                }
            }
        }
        // A copy is the same text: a statement's type and body, a document's kept text (its
        // hash), never a document's name alone (stage 4 review C1).
        let gone_hash = gone.data["hash"].as_str().unwrap_or("").to_string();
        let same_item = |kind: &str, type_: &str, body: &str, hash: &str| match gone.kind.as_str() {
            "document" => kind == "document" && !gone_hash.is_empty() && hash == gone_hash,
            "statement" => kind == "statement" && type_ == gone.type_ && body == gone.body,
            _ => false,
        };
        let same = |r: &Record| {
            same_item(
                &r.kind,
                &r.type_,
                &r.body,
                r.data["hash"].as_str().unwrap_or(""),
            )
        };
        for (s, sealed_s) in self.ledgers_on_disk() {
            let Some(other) = self.ledger_any(&s, sealed_s) else {
                continue;
            };
            // A line of the record quoted elsewhere: a ruling's diff, or a correction whose
            // kept page texts hold it. Short texts are never matched this way.
            let quoted = |r: &Record| {
                if gone.body.chars().count() < 8 {
                    return false;
                }
                if r.data["diff"]
                    .as_str()
                    .is_some_and(|d| d.contains(&gone.body))
                {
                    return true;
                }
                r.type_ == "correction.proposed"
                    && r.data["items"].as_array().is_some_and(|items| {
                        items.iter().any(|i| {
                            ["before", "after"].iter().any(|k| {
                                i["data"][*k]
                                    .as_str()
                                    .and_then(|h| other.blob(h))
                                    .is_some_and(|b| {
                                        String::from_utf8_lossy(&b).contains(&gone.body)
                                    })
                            })
                        })
                    })
            };
            let mut doomed: Vec<String> = Vec::new();
            for r in other.list(&Query {
                limit: usize::MAX,
                ..Default::default()
            }) {
                let carries = r
                    .links
                    .iter()
                    .any(|(rel, to)| (rel == "carries" || rel == "source") && to == id)
                    || r.cites.iter().any(|c| c.source_id.as_deref() == Some(id));
                let holds = r.data["items"].as_array().is_some_and(|items| {
                    items.iter().any(|i| {
                        same_item(
                            i["kind"].as_str().unwrap_or(""),
                            i["type"].as_str().unwrap_or(""),
                            i["body"].as_str().unwrap_or(""),
                            i["data"]["hash"].as_str().unwrap_or(""),
                        )
                    })
                });
                if carries || holds || same(&r) || quoted(&r) {
                    doomed.push(r.id);
                }
            }
            for d in &doomed {
                if other.purge(d, "person", reason).is_ok() {
                    count += 1;
                }
            }
            if !doomed.is_empty() {
                self.after_change(s);
            }
        }
        self.after_change(scope.clone());
        Ok(count)
    }

    /// Delete a session's transcript copy (the purge dialog offers it).
    pub fn delete_mirror(&self, session_id: &str) {
        let Some(dir) = Scope::Session(session_id.to_string()).dir_name() else {
            return;
        };
        let mem = self.data_dir.join("memory");
        for p in [
            mem.join("scopes").join(&dir).join("transcript.jsonl"),
            mem.join("private").join(&dir).join("transcript.jsonl"),
        ] {
            let _ = std::fs::remove_file(p);
        }
        // Remembered for good, so the next turn end does not copy it all back.
        let file = mem.join("mirror.json");
        let mut guard = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
        let cursors = guard.get_or_insert_with(|| {
            std::fs::read(&file)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default()
        });
        cursors.insert(
            session_id.to_string(),
            crate::memory_mirror::Cursor {
                deleted: true,
                ..Default::default()
            },
        );
        if let Ok(bytes) = serde_json::to_vec(&*cursors) {
            let _ = crate::machines::write_private(&file, &bytes, 0o600);
        }
    }

    /// A scope's ledger whether or not its scope is switched on, and without keeping it open
    /// when it was not open already: for the person's search and purge, which visit every
    /// ledger on disk (stage 4 review: switched-off scopes, open descriptors).
    fn ledger_any(&self, scope: &Scope, sealed: bool) -> Option<Arc<Ledger>> {
        if let Some(o) = self
            .ledgers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&(scope.clone(), sealed))
        {
            return Some(o.ledger.clone());
        }
        let dir = self.ledger_dir(scope, sealed)?;
        dir.join("ledger.db")
            .exists()
            .then(|| Ledger::open(&dir).ok().map(Arc::new))
            .flatten()
    }

    /// A hired agent's exchange, read into statements in its own scope on another thread
    /// (the same extractor as sessions'; memory addendum 2.2). `sources` are the engine's
    /// `{id, session, at, text, where}`. Nothing happens under `cfg(test)`.
    pub fn ingest_for_agent(&self, agent_id: &str, sources: Vec<Value>) {
        if cfg!(test) || !crate::memory_scope::valid_id(agent_id) || sources.is_empty() {
            return;
        }
        let Some(me) = installed() else {
            return;
        };
        let agent_id = agent_id.to_string();
        std::thread::spawn(move || {
            use crate::memory_extract::{chunks, parse, prompt, Line, Model};
            let lines: Vec<Line> = sources
                .iter()
                .enumerate()
                .filter_map(|(i, s)| {
                    let text = s["text"]
                        .as_str()?
                        .chars()
                        .take(crate::memory_extract::LINE_MAX_CHARS)
                        .collect();
                    Some(Line {
                        n: i + 1,
                        who: "person",
                        text,
                    })
                })
                .collect();
            let Some(l) = me.ledger(&Scope::Agent(agent_id.clone()), false) else {
                return;
            };
            let model = me.reader(None);
            for chunk in chunks(&lines) {
                let Ok(answer) = model.complete(&prompt(&chunk)) else {
                    continue;
                };
                for e in parse(&answer, &chunk) {
                    let cited: Vec<Value> = e
                        .lines
                        .iter()
                        .filter_map(|n| sources.get(n - 1))
                        .map(|s| {
                            let excerpt = crate::memory_import::safe_excerpt(
                                s["text"].as_str().unwrap_or(""),
                            );
                            json!({ "id": s["id"], "session": s["session"], "at": s["at"],
                                    "where": s["where"], "excerpt": excerpt })
                        })
                        .collect();
                    let mut data = json!({ "extractor": model.name(), "sources": cited });
                    if let Some(subj) = &e.subject {
                        data["subject"] = json!(subj);
                    }
                    let _ = l.append(&NewRecord {
                        kind: "statement".into(),
                        type_: e.type_,
                        body: e.body,
                        data,
                        privacy: Privacy::Shared,
                        class: Class::Model,
                        integrity: Integrity::Agent,
                        origin: Origin {
                            kind: "agent".into(),
                            agent: Some(agent_id.clone()),
                            ..Default::default()
                        },
                        recorded_at: now_ms(),
                        valid_from: None,
                        supersedes: None,
                        retracts: None,
                        cites: Vec::new(),
                        links: Vec::new(),
                    });
                }
            }
            let _ = std::fs::remove_dir_all(&model.scratch);
        });
    }

    /// Hired agents' memory joins the ledger, once (memory addendum 2.3): with no record of
    /// it yet, the engine's Open Graph Memory store is copied and imported. A clean import
    /// switches hired agents to the ledger; one with errors leaves them on Open Graph
    /// Memory. With no store there is nothing to import and the ledger is used.
    pub fn import_hired_agents_once(&self) {
        if self.settings().hired_agents.is_some() {
            return;
        }
        let db = self.data_dir.join("agents").join("memory.db");
        let mode = if db.exists() {
            let tmp = self
                .data_dir
                .join("memory")
                .join("tmp")
                .join(format!("import-{}", uuid::Uuid::new_v4().simple()));
            let outcome = crate::memory_import::copy_store(&db, &tmp)
                .map_err(|e| e.to_string())
                .and_then(|copy| crate::memory_import::import_ogm(&copy, self));
            let _ = std::fs::remove_dir_all(&tmp);
            match outcome {
                Ok(r) if r.errors == 0 => {
                    crate::diag::info(
                        "memory",
                        format!("hired agents' memory imported: {} claims", r.imported),
                    );
                    "ledger"
                }
                Ok(r) => {
                    crate::diag::warn(
                        "memory",
                        format!(
                            "hired agents stay on their own memory: {} claims did not import",
                            r.errors
                        ),
                    );
                    "ogm"
                }
                Err(e) => {
                    crate::diag::warn(
                        "memory",
                        format!("hired agents' memory was not imported: {e}"),
                    );
                    "ogm"
                }
            }
        } else {
            "ledger"
        };
        let _ = self
            .settings
            .update(|s| s.hired_agents = Some(mode.to_string()));
        crate::docs_mcp::refresh_endpoint(&self.data_dir);
    }

    /// Conduit started the session's program: whatever it does next is new work, so its next
    /// end is recorded. Agents that post no lifecycle hooks (Antigravity) need this.
    pub fn session_spawned(&self, session_id: &str) {
        self.ended
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
    }

    /// Cut back the write-ahead log of every ledger open in this run. Quitting closes
    /// none of them: the quit paths call this (memory acceptance finding 6).
    pub fn checkpoint_all(&self) {
        let open: Vec<Arc<Ledger>> = self
            .ledgers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|o| o.ledger.clone())
            .collect();
        for l in open {
            l.checkpoint();
        }
    }

    /// Where names come from (the store), set once when the app starts.
    pub fn set_namer(&self, namer: Namer) {
        *self.namer.lock().unwrap_or_else(|e| e.into_inner()) = Some(namer);
    }

    /// A session's name, for pages.
    pub fn session_name(&self, id: &str) -> Option<String> {
        let n = self
            .namer
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()?;
        (n.session)(id)
    }

    /// A project's name, for pages.
    pub fn project_name(&self, id: &str) -> Option<String> {
        let n = self
            .namer
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()?;
        (n.project)(id)
    }

    /// Keep the heads across restarts. A head is a commit id, not content; a private
    /// session's head is a commit in the shared repository either way.
    fn save_heads(&self, heads: &HashMap<String, String>) {
        let dir = self.data_dir.join("memory");
        if crate::memory_store::private_dir(&dir).is_err() {
            return;
        }
        if let Ok(bytes) = serde_json::to_vec(heads) {
            let _ = crate::machines::write_private(&dir.join("heads.json"), &bytes, 0o600);
        }
    }

    /// The brief this session starts with (memory spec 6.8, `memory_brief`). `scopes` are the
    /// words for what it can read; the caller decides whether it may read at all. Reads the
    /// project ledger's SHARED records only, and a private session's own sealed records:
    /// never another session's sealed work.
    pub fn brief_for(
        &self,
        facts: &SessionFacts,
        scopes: &[String],
        can_record: bool,
        now: i64,
    ) -> String {
        use crate::memory_brief::{build, BriefInput, BriefLine};
        use crate::memory_record::one_line;
        use crate::memory_render::date_of;
        let list = |l: &Ledger, types: &[&str]| -> Vec<Record> {
            l.list(&Query {
                types: types.iter().map(|t| t.to_string()).collect(),
                limit: 2000,
                ..Default::default()
            })
        };
        let project = self.ledger(&Scope::Project(facts.project_id.clone()), false);
        let own = self.session_ledger(facts);
        let since = own.as_ref().and_then(|l| {
            list(l, &["session.ended"])
                .into_iter()
                .filter(|r| r.origin.id.as_deref() == Some(facts.session_id.as_str()))
                .map(|r| r.recorded_at)
                .max()
        });
        let start = since.unwrap_or(now - 3 * 86_400_000);
        // Shared project records, then the private session's own sealed ones. An isolated
        // session reads its own session scope only (memory addendum 1.4).
        let mut sources: Vec<(Arc<Ledger>, bool)> = Vec::new();
        if facts.isolated {
            if let Some(o) = self.ledger(&Scope::Session(facts.session_id.clone()), facts.private) {
                sources.push((o, true));
            }
        } else {
            if let Some(p) = &project {
                sources.push((p.clone(), false));
            }
            if facts.private {
                if let Some(o) = &own {
                    sources.push((o.clone(), true));
                }
            }
        }
        let usable = |r: &Record, sealed_own: bool| {
            if sealed_own {
                r.origin.id.as_deref() == Some(facts.session_id.as_str())
            } else {
                r.privacy == crate::memory_store::Privacy::Shared
            }
        };
        let mut decisions: Vec<(i64, BriefLine)> = Vec::new();
        let mut commits: Vec<(i64, BriefLine)> = Vec::new();
        let mut files: Vec<(i64, String)> = Vec::new();
        for (l, sealed_own) in &sources {
            if !sealed_own || facts.isolated {
                for r in list(l, &["decision", "ruling"]) {
                    if r.kind == "statement" && usable(&r, *sealed_own) && !l.is_closed(&r.id) {
                        let title = crate::memory_render::decision_title(&r);
                        decisions.push((
                            r.recorded_at,
                            BriefLine {
                                date: date_of(r.recorded_at),
                                text: one_line(&title, 160),
                            },
                        ));
                    }
                }
            }
            for r in list(l, &["commit.made"]) {
                if r.recorded_at > start && usable(&r, *sealed_own) {
                    commits.push((
                        r.recorded_at,
                        BriefLine {
                            date: date_of(r.recorded_at),
                            text: one_line(&r.body, 120),
                        },
                    ));
                }
            }
            for r in list(l, &["file.edited"]) {
                if r.recorded_at > start && usable(&r, *sealed_own) {
                    for c in &r.cites {
                        if let Some(p) = &c.file_path {
                            files.push((r.recorded_at, one_line(p, 160)));
                        }
                    }
                }
            }
        }
        decisions.sort_by_key(|a| std::cmp::Reverse(a.0));
        commits.sort_by_key(|a| std::cmp::Reverse(a.0));
        files.sort_by_key(|a| std::cmp::Reverse(a.0));
        let mut seen = std::collections::HashSet::new();
        let files: Vec<String> = files
            .into_iter()
            .map(|(_, p)| p)
            .filter(|p| seen.insert(p.clone()))
            .collect();
        build(&BriefInput {
            date: date_of(now),
            scopes: scopes.to_vec(),
            decisions: decisions.into_iter().map(|(_, d)| d).collect(),
            since: since.map(date_of),
            commits: commits.into_iter().map(|(_, c)| c).collect(),
            files,
            can_record,
        })
    }

    /// Where a session's own events go: its project's ledger, or its sealed one.
    pub(crate) fn session_ledger(&self, facts: &SessionFacts) -> Option<Arc<Ledger>> {
        if facts.private {
            self.ledger(&Scope::Session(facts.session_id.clone()), true)
        } else {
            self.ledger(&Scope::Project(facts.project_id.clone()), false)
        }
    }

    fn append(&self, l: &Ledger, r: &NewRecord) -> Option<String> {
        match l.append(r) {
            Ok(id) => Some(id),
            Err(e) => {
                crate::diag::warn_once("memory-append", "memory", format!("append failed: {e}"));
                None
            }
        }
    }

    /// A record of a private session's work in its project's ledger: times only.
    fn worked_record(data: Value, supersedes: Option<String>) -> NewRecord {
        NewRecord {
            kind: "event".into(),
            type_: "private.worked".into(),
            body: String::new(),
            data,
            privacy: Privacy::Shared,
            class: Class::Found,
            integrity: Integrity::System,
            origin: Origin {
                kind: "conduit".into(),
                ..Default::default()
            },
            recorded_at: now_ms(),
            valid_from: None,
            supersedes,
            retracts: None,
            cites: Vec::new(),
            links: Vec::new(),
        }
    }

    /// The project ledger's side of a private session's event.
    fn note_private_work(&self, facts: &SessionFacts, verb: &str) {
        let Some(project) = self.ledger(&Scope::Project(facts.project_id.clone()), false) else {
            return;
        };
        let mut worked = self.worked.lock().unwrap_or_else(|e| e.into_inner());
        let now = now_ms();
        if !worked.contains_key(&facts.session_id) {
            if let Some(id) =
                self.append(&project, &Self::worked_record(json!({"start": now}), None))
            {
                worked.insert(facts.session_id.clone(), (id, now));
            }
        }
        if verb == "sessionend" {
            if let Some((id, start)) = worked.remove(&facts.session_id) {
                self.append(
                    &project,
                    &Self::worked_record(json!({"start": start, "end": now}), Some(id)),
                );
            }
        }
    }

    /// `record_hook_as` for a post that proved its key: what the tests call.
    #[cfg(test)]
    pub fn record_hook(&self, facts: &SessionFacts, verb: &str, body: &Value) {
        self.record_hook_as(facts, verb, body, true);
    }

    /// `record_hook`, saying whether the post proved the session's hook key. One that did
    /// not (a session started by an older build, or an agent that posts for itself) is the
    /// agent's claim, not Conduit's observation: `integrity: agent`, `data.unproved`.
    pub fn record_hook_as(&self, facts: &SessionFacts, verb: &str, body: &Value, keyed: bool) {
        {
            let mut ended = self.ended.lock().unwrap_or_else(|e| e.into_inner());
            match verb {
                "sessionend" if !ended.insert(facts.session_id.clone()) => return,
                // A turn's end, a failure or a notice is not new work.
                "sessionend" | "stop" | "stopfailure" | "notification" => {}
                _ => {
                    ended.remove(&facts.session_id);
                }
            }
        }
        let Some(mut rec) = event_from_hook(verb, body, facts, now_ms()) else {
            return;
        };
        if !keyed {
            rec.integrity = Integrity::Agent;
            rec.data["unproved"] = json!(true);
        }
        if let Some(l) = self.session_ledger(facts) {
            self.append(&l, &rec);
            if verb == "sessionend" {
                l.checkpoint();
            }
        }
        if facts.private {
            self.note_private_work(facts, verb);
        }
    }

    /// `record_hook`, then a look for new commits at every turn and session boundary. Git
    /// runs on its own thread, never the hook worker.
    pub fn on_hook(self: &Arc<Self>, facts: SessionFacts, verb: &str, body: &Value, keyed: bool) {
        self.record_hook_as(&facts, verb, body, keyed);
        if matches!(verb, "stop" | "sessionend") {
            self.mirror(&facts);
        }
        if verb == "sessionend" {
            self.end_of_session(facts.clone());
        }
        if scans_for_commits(verb) {
            self.scan_soon(facts);
        }
    }

    /// Look for new commits on its own thread, at most once per `SCAN_GAP` for a session
    /// (agy's status line, which is how an Antigravity session is seen, ticks often).
    pub fn scan_soon(self: &Arc<Self>, facts: SessionFacts) {
        if self.session_ledger(&facts).is_none() {
            return;
        }
        {
            let mut last = self.last_scan.lock().unwrap_or_else(|e| e.into_inner());
            let now = std::time::Instant::now();
            if last
                .get(&facts.session_id)
                .is_some_and(|t| now.duration_since(*t) < SCAN_GAP)
            {
                return;
            }
            last.insert(facts.session_id.clone(), now);
        }
        let me = self.clone();
        std::thread::spawn(move || {
            me.scan_commits(&facts);
            me.scan_files(&facts);
        });
    }

    /// Compare the session's branch head with the last one seen (kept across restarts in
    /// `heads.json`) and record what is new. With no head seen yet, this one is the start.
    pub fn scan_commits(&self, facts: &SessionFacts) {
        let dir = facts
            .worktree
            .clone()
            .unwrap_or_else(|| facts.project_path.clone());
        let Some(head) = git_out(&dir, &["rev-parse", "HEAD"]).map(|s| s.trim().to_string()) else {
            return;
        };
        let old = {
            let mut heads = self.heads.lock().unwrap_or_else(|e| e.into_inner());
            let old = heads.insert(facts.session_id.clone(), head.clone());
            if old.as_deref() != Some(head.as_str()) {
                self.save_heads(&heads);
            }
            old
        };
        let Some(old) = old.filter(|o| *o != head) else {
            return;
        };
        let range = format!("{old}..{head}");
        let max = format!("-n{COMMITS_PER_TURN}");
        let Some(out) = git_out(
            &dir,
            &[
                "log",
                "--format=%H%x09%s",
                "--name-only",
                "--relative",
                "--no-renames",
                &max,
                &range,
            ],
        ) else {
            return;
        };
        let mut commits = parse_commits_with_files(&out);
        commits.reverse();
        self.record_commits(facts, &commits);
    }

    /// The changed files in a session's folder now, path to content hash, or None when git
    /// could not be read. Paths are relative to the repository; Conduit's own are left out.
    fn changed_files(facts: &SessionFacts) -> Option<HashMap<String, String>> {
        use crate::memory_record::{
            parse_porcelain_z, FILES_PER_SCAN, FILE_HASH_MAX_BYTES, IGNORED_DIRS,
        };
        let dir = facts
            .worktree
            .clone()
            .unwrap_or_else(|| facts.project_path.clone());
        let top = git_out(&dir, &["rev-parse", "--show-toplevel"])?;
        let top = PathBuf::from(top.trim());
        let excludes: Vec<String> = IGNORED_DIRS
            .iter()
            .map(|d| format!(":(exclude){d}"))
            .collect();
        let mut args = vec![
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--",
            ".",
        ];
        args.extend(excludes.iter().map(String::as_str));
        let out = git_out(&top.to_string_lossy(), &args)?;
        let mut map = HashMap::new();
        for rel in parse_porcelain_z(&out).into_iter().take(FILES_PER_SCAN) {
            let path = top.join(&rel);
            let hash = match std::fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() && meta.len() <= FILE_HASH_MAX_BYTES => {
                    std::fs::read(&path)
                        .map(|b| crate::memory_store::sha256_hex(&b))
                        .unwrap_or_else(|_| "unreadable".into())
                }
                Ok(meta) => format!(
                    "{}:{:?}",
                    meta.len(),
                    meta.modified().ok().and_then(|t| t
                        .duration_since(std::time::UNIX_EPOCH)
                        .ok()
                        .map(|d| d.as_millis()))
                ),
                Err(_) => "gone".into(),
            };
            map.insert(rel, hash);
        }
        Some(map)
    }

    /// Whether a session's folder is looked at for edits (`memory_record::observes_worktree`),
    /// never for a shared session whose folder a private session also runs in.
    fn observes(facts: &SessionFacts) -> bool {
        crate::memory_record::observes_worktree(&facts.agent)
            && !(!facts.private && facts.private_shares_checkout)
    }

    /// Remember what the folder holds before the agent starts, so its first turn's edits
    /// count (memory stage 3). Called at spawn, on its own thread.
    pub fn scan_files_baseline(&self, facts: &SessionFacts) {
        if !Self::observes(facts) {
            return;
        }
        if let Some(map) = Self::changed_files(facts) {
            self.file_maps
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(facts.session_id.clone(), map);
        }
    }

    /// Record a `file.edited` for each file that changed in the session's folder since the
    /// last look (memory spec 6.7, for agents whose tool hooks Conduit has not measured).
    pub fn scan_files(&self, facts: &SessionFacts) {
        if !Self::observes(facts) {
            return;
        }
        let Some(now) = Self::changed_files(facts) else {
            return;
        };
        let before = self
            .file_maps
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(facts.session_id.clone(), now.clone());
        let Some(before) = before else {
            return; // the first look of this run is the baseline
        };
        let changed = crate::memory_record::changed_since(&before, &now);
        if changed.is_empty() {
            return;
        }
        let Some(l) = self.session_ledger(facts) else {
            return;
        };
        for rel in changed {
            let r = crate::memory_record::worktree_edit(facts, &rel, now_ms());
            self.append(&l, &r);
        }
    }

    /// Append one `commit.made` per commit not already in the ledger, oldest first.
    pub fn record_commits(&self, facts: &SessionFacts, commits: &[Commit]) {
        // A private session's commits would arrive through this session's view of the
        // shared folder: their subjects and file names must not reach the project ledger.
        if !facts.private && facts.private_shares_checkout {
            return;
        }
        let Some(l) = self.session_ledger(facts) else {
            return;
        };
        let _guard = self.commit_lock.lock().unwrap_or_else(|e| e.into_inner());
        for Commit { id, subject, files } in commits {
            if l.cites_commit(id) {
                continue;
            }
            let mut data = json!({});
            if facts.worktree.is_none() {
                data["sharedCheckout"] = json!(true);
            }
            let mut r = crate::memory_record::event_from_hook("stop", &json!({}), facts, now_ms())
                .expect("stop is an event");
            r.type_ = "commit.made".into();
            r.body = subject.clone();
            r.data = data;
            r.cites.push(Cite {
                commit_id: Some(id.clone()),
                ..Default::default()
            });
            // So a file's history finds the commits that changed it.
            r.cites.extend(files.iter().map(|f| Cite {
                file_path: Some(f.clone()),
                ..Default::default()
            }));
            r.links.push(("commit".into(), format!("commit:{id}")));
            self.append(&l, &r);
        }
    }

    /// A write through the docs tools: `vault.wrote` in the global ledger, with both texts
    /// kept when each is at most `BLOB_MAX_BYTES`.
    pub fn record_vault_write(
        &self,
        who: &str,
        tool: &str,
        rel_path: &str,
        before: Option<&[u8]>,
        after: &[u8],
    ) -> Option<String> {
        let l = self.ledger(&Scope::Global, false)?;
        let keep = |bytes: &[u8]| -> Option<String> {
            if bytes.len() <= BLOB_MAX_BYTES {
                l.put_blob(bytes).ok()
            } else {
                Some(crate::memory_store::sha256_hex(bytes))
            }
        };
        let before = before.and_then(keep);
        let after = keep(after)?;
        let r = NewRecord {
            kind: "event".into(),
            type_: "vault.wrote".into(),
            body: String::new(),
            data: json!({"tool": tool, "path": rel_path, "who": who, "before": before, "after": after}),
            privacy: Privacy::Shared,
            class: Class::Found,
            integrity: Integrity::System,
            origin: Origin {
                kind: "conduit".into(),
                ..Default::default()
            },
            recorded_at: now_ms(),
            valid_from: None,
            supersedes: None,
            retracts: None,
            cites: vec![Cite {
                file_path: Some(rel_path.to_string()),
                ..Default::default()
            }],
            links: Vec::new(),
        };
        self.append(&l, &r)
    }
}

/// The answer when an undo would replace text nobody has reviewed.
pub const CHANGED_AGAIN: &str = "This note has changed since. Open it to compare.";
/// The answer for undoing a write that made the note.
pub const NOTHING_EARLIER: &str =
    "This change made the note, so there is no earlier text to put back. Delete the note in Docs if you do not want it.";

/// One agent write, as the "What changed" screen lists it.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRow {
    pub seq: i64,
    pub id: String,
    pub at: i64,
    pub who: String,
    pub tool: String,
    pub path: String,
    pub before: Option<String>,
    pub after: String,
    /// `kept` or `undone` once a person settled it.
    pub settled: Option<String>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeTexts {
    pub before: Option<String>,
    pub after: Option<String>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScopeUsage {
    pub scope: String,
    pub bytes: u64,
}

fn dir_bytes(p: &std::path::Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(p) else {
        return 0;
    };
    rd.filter_map(Result::ok)
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => dir_bytes(&e.path()),
            Ok(m) => m.len(),
            Err(_) => 0,
        })
        .sum()
}

impl Memory {
    /// Every agent write recorded in the global ledger, newest first. No cap.
    pub fn changes(&self, after_seq: Option<i64>) -> Vec<ChangeRow> {
        let Some(l) = self.ledger(&Scope::Global, false) else {
            return Vec::new();
        };
        let all = crate::memory_store::Query {
            limit: usize::MAX,
            ..Default::default()
        };
        let mut settled: HashMap<String, String> = HashMap::new();
        for r in l.list(&crate::memory_store::Query {
            types: vec!["review.kept".into(), "review.undone".into()],
            ..all.clone()
        }) {
            let word = r.type_.trim_start_matches("review.").to_string();
            for (rel, to) in &r.links {
                if rel == "reviews" {
                    // Newest first: the first answer seen is the latest.
                    settled.entry(to.clone()).or_insert_with(|| word.clone());
                }
            }
        }
        let text = |r: &crate::memory_store::Record, k: &str| -> Option<String> {
            r.data.get(k).and_then(Value::as_str).map(str::to_string)
        };
        l.list(&crate::memory_store::Query {
            types: vec!["vault.wrote".into()],
            after_seq,
            ..all
        })
        .into_iter()
        .filter_map(|r| {
            Some(ChangeRow {
                seq: r.seq,
                at: r.recorded_at,
                who: text(&r, "who").unwrap_or_default(),
                tool: text(&r, "tool").unwrap_or_default(),
                path: text(&r, "path")?,
                before: text(&r, "before"),
                after: text(&r, "after")?,
                settled: settled.get(&r.id).cloned(),
                id: r.id,
            })
        })
        .collect()
    }

    fn change(&self, id: &str) -> Option<(Arc<Ledger>, ChangeRow)> {
        let l = self.ledger(&Scope::Global, false)?;
        let r = l.get(id).filter(|r| r.type_ == "vault.wrote")?;
        let row = self
            .changes(Some(r.seq - 1))
            .into_iter()
            .find(|c| c.id == id)?;
        Some((l, row))
    }

    /// The kept texts on either side of a change. None where a text was not kept (over
    /// `BLOB_MAX_BYTES`) or is not UTF-8.
    pub fn change_texts(&self, id: &str) -> ChangeTexts {
        let Some((l, row)) = self.change(id) else {
            return ChangeTexts {
                before: None,
                after: None,
            };
        };
        let read = |h: &str| l.blob(h).and_then(|b| String::from_utf8(b).ok());
        ChangeTexts {
            before: row.before.as_deref().and_then(read),
            after: read(&row.after),
        }
    }

    fn settle(&self, l: &Ledger, id: &str, word: &str) -> Result<(), String> {
        let r = NewRecord {
            kind: "event".into(),
            type_: format!("review.{word}"),
            body: String::new(),
            data: json!({}),
            privacy: Privacy::Shared,
            class: Class::Found,
            integrity: Integrity::Human,
            origin: Origin {
                kind: "person".into(),
                ..Default::default()
            },
            recorded_at: now_ms(),
            valid_from: None,
            supersedes: None,
            retracts: None,
            cites: Vec::new(),
            links: vec![("reviews".into(), id.to_string())],
        };
        l.append(&r).map(|_| ())
    }

    /// The person keeps an agent's write as it is.
    pub fn keep_change(&self, id: &str) -> Result<(), String> {
        let (l, _) = self
            .change(id)
            .ok_or_else(|| "That change is not in the record.".to_string())?;
        self.settle(&l, id, "kept")
    }

    /// Put the text from before an agent's write back, only while the note still holds
    /// exactly what that write left. Written through `vault_ops::write_note` with the stat
    /// just read, so a change in between is refused, never overwritten.
    pub fn undo_change(&self, id: &str, root: &std::path::Path) -> Result<(), String> {
        use crate::vault_ops::{read_note, write_note, Expect, NoteRead, WriteOutcome};
        let (l, row) = self
            .change(id)
            .ok_or_else(|| "That change is not in the record.".to_string())?;
        let Some(before_hash) = row.before.as_deref() else {
            return Err(NOTHING_EARLIER.into());
        };
        let (text, expect) = match read_note(root, &row.path) {
            Ok(NoteRead::Text {
                text,
                mtime_ms,
                size,
            }) => (text, Expect { mtime_ms, size }),
            Ok(_) => return Err("That note cannot be changed here.".into()),
            Err(_) => return Err("That note is no longer there.".into()),
        };
        if crate::memory_store::sha256_hex(text.as_bytes()) != row.after {
            return Err(CHANGED_AGAIN.into());
        }
        let before = l
            .blob(before_hash)
            .and_then(|b| String::from_utf8(b).ok())
            .ok_or_else(|| {
                "The earlier text was too large to keep, so it cannot be put back.".to_string()
            })?;
        match write_note(root, &row.path, &before, Some(&expect)).map_err(|e| e.message())? {
            WriteOutcome::Saved { .. } => self.settle(&l, id, "undone"),
            WriteOutcome::Conflict { .. } => Err(CHANGED_AGAIN.into()),
            WriteOutcome::Missing => Err("That note is no longer there.".into()),
        }
    }

    /// Bytes on disk per scope (ledger and blobs), and the private compartments together.
    pub fn usage(&self) -> Vec<ScopeUsage> {
        let mem = self.data_dir.join("memory");
        let mut out: Vec<ScopeUsage> = std::fs::read_dir(mem.join("scopes"))
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let scope = match name.split_once('-') {
                    None if name == "global" => "global".to_string(),
                    Some((kind, id)) => format!("{kind}:{id}"),
                    None => return None,
                };
                Some(ScopeUsage {
                    scope,
                    bytes: dir_bytes(&e.path()),
                })
            })
            .collect();
        let private = dir_bytes(&mem.join("private"));
        if private > 0 {
            out.push(ScopeUsage {
                scope: "private".into(),
                bytes: private,
            });
        }
        out.sort_by(|a, b| a.scope.cmp(&b.scope));
        out
    }
}

/// The app's one `Memory`, for code paths that hold no `AppHandle` (`retire_session`).
static INSTALLED: std::sync::OnceLock<Arc<Memory>> = std::sync::OnceLock::new();

/// Keep the app's `Memory` for `installed`, and hand it back for `.manage`.
pub fn install(memory: Arc<Memory>) -> Arc<Memory> {
    let _ = INSTALLED.set(memory.clone());
    memory
}

pub fn installed() -> Option<Arc<Memory>> {
    INSTALLED.get().cloned()
}

/// Whether a shared scope belongs to the person's active profile (or is global): what the
/// window may show of it (spec 6.6).
pub fn in_active_profile(store: &crate::store::Store, scope: &Scope) -> bool {
    let active = store
        .active_profile()
        .unwrap_or_else(|| crate::memory_scope::DEFAULT_PROFILE.to_string());
    let profile_of = |p: &crate::store::Project| {
        p.profile_id
            .clone()
            .unwrap_or_else(|| crate::memory_scope::DEFAULT_PROFILE.to_string())
    };
    match scope {
        Scope::Global => true,
        Scope::Profile(id) => *id == active,
        Scope::Project(id) => store
            .list()
            .iter()
            .find(|p| &p.id == id)
            .is_some_and(|p| profile_of(p) == active),
        Scope::Session(id) => store
            .list()
            .iter()
            .find(|p| p.sessions.iter().any(|s| &s.id == id))
            .is_some_and(|p| profile_of(p) == active),
        // A hired agent belongs to no profile (addendum, calls made): always the person's.
        Scope::Agent(_) => true,
    }
}

// ---- Tauri commands for the "What changed" screen. Each opens a ledger or reads a file,
// so each is `(async)` (off the UI thread).

type MemoryState<'a> = tauri::State<'a, Arc<Memory>>;

#[tauri::command(async)]
pub fn memory_changes(after_seq: Option<i64>, memory: MemoryState) -> Vec<ChangeRow> {
    memory.changes(after_seq)
}

#[tauri::command(async)]
pub fn memory_change_texts(id: String, memory: MemoryState) -> ChangeTexts {
    memory.change_texts(&id)
}

#[tauri::command(async)]
pub fn memory_change_keep(id: String, memory: MemoryState) -> Result<(), String> {
    memory.keep_change(&id)
}

#[tauri::command(async)]
pub fn memory_change_undo(
    id: String,
    memory: MemoryState,
    vault: tauri::State<Arc<crate::vault_watch::VaultState>>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    use tauri::Emitter;
    // The saved vault, not whatever folder Docs shows now.
    let root = memory
        .vault(&Scope::Global, false)
        .map(|v| v.root)
        .ok_or_else(|| "There is no vault open.".to_string())?;
    memory.undo_change(&id, &root)?;
    let diff = vault.refresh().unwrap_or_default();
    let _ = app.emit("vault-changed", diff);
    Ok(())
}

#[tauri::command(async)]
pub fn memory_usage(memory: MemoryState) -> Vec<ScopeUsage> {
    memory.usage()
}

type StoreState<'a> = tauri::State<'a, Arc<crate::store::Store>>;

fn scope_arg(scope: &str, store: &crate::store::Store) -> Result<Scope, String> {
    Scope::parse(scope)
        .filter(|s| in_active_profile(store, s))
        .ok_or_else(|| crate::memory_propose::SCOPE_OFF.to_string())
}

/// Open proposals in the active profile's scopes and global, newest first.
#[tauri::command(async)]
pub fn memory_proposals(
    memory: MemoryState,
    store: StoreState,
) -> Vec<crate::memory_propose::Proposal> {
    crate::memory_propose::open_proposals(&memory, &|s| in_active_profile(&store, s))
}

/// The texts on either side of one item of a proposal (a note or a correction).
#[tauri::command(async)]
pub fn memory_proposal_texts(
    scope: String,
    id: String,
    index: usize,
    memory: MemoryState,
    store: StoreState,
) -> ChangeTexts {
    let empty = ChangeTexts {
        before: None,
        after: None,
    };
    let Ok(scope) = scope_arg(&scope, &store) else {
        return empty;
    };
    let Some(l) = memory.ledger(&scope, false) else {
        return empty;
    };
    let Some(item) = l.get(&id).and_then(|r| r.data["items"].get(index).cloned()) else {
        return empty;
    };
    item_texts(&l, &item)
}

/// The texts on either side of a proposal item: a note's or a correction's before and after,
/// or a document's whole text as `after` (review I5: it must be read before it is accepted).
pub fn item_texts(l: &Ledger, item: &Value) -> ChangeTexts {
    let read = |k: &str| {
        item["data"][k]
            .as_str()
            .and_then(|h| l.blob(h))
            .and_then(|b| String::from_utf8(b).ok())
    };
    ChangeTexts {
        before: read("before"),
        after: read("after").or_else(|| read("hash")),
    }
}

/// One scope as Settings → Memory shows it.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScopeView {
    pub scope: String,
    pub label: String,
    pub on: bool,
    pub vault_path: Option<String>,
    pub write_pages: bool,
    pub created: bool,
    pub auto_accept: bool,
    /// Ended sessions are read into proposed statements (projects only).
    pub consolidate: bool,
    /// Documents dropped in the vault are read into proposed statements (memory stage 6).
    pub enrich: bool,
    /// Documents in the vault are read into memory at all.
    pub documents: bool,
    pub readers: crate::memory_settings::Readers,
    pub bytes: u64,
    /// Absolute: the folder that holds `_conduit/`.
    pub pages_folder: Option<String>,
    pub vault_folder: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderModel {
    pub model: String,
    /// (alias, name), in the order to show them.
    pub options: Vec<(String, String)>,
}

/// Which Claude model reads text into memory, and which may be chosen.
#[tauri::command(async)]
pub fn memory_reader_model(memory: MemoryState) -> ReaderModel {
    ReaderModel {
        model: memory.settings().reader_model(),
        options: crate::memory_settings::reader_models(),
    }
}

#[tauri::command(async)]
pub fn memory_set_reader_model(model: String, memory: MemoryState) -> Result<(), String> {
    if !crate::memory_settings::reader_models()
        .iter()
        .any(|(id, _)| *id == model)
    {
        return Err("Conduit does not know that model.".into());
    }
    memory
        .settings_file()
        .update(|s| s.reader_model = Some(model))
}

/// Every scope the person has: global, each profile, each project.
#[tauri::command(async)]
pub fn memory_settings(memory: MemoryState, store: StoreState) -> Vec<ScopeView> {
    let settings = memory.settings();
    let mut scopes: Vec<(Scope, String)> = vec![(Scope::Global, "Your notes (global)".into())];
    scopes.push((
        Scope::Profile(crate::memory_scope::DEFAULT_PROFILE.into()),
        "Default profile".into(),
    ));
    for p in store.list_profiles() {
        scopes.push((Scope::Profile(p.id.clone()), format!("Profile {}", p.name)));
    }
    for p in store.list() {
        scopes.push((Scope::Project(p.id.clone()), p.name.clone()));
    }
    scopes
        .into_iter()
        .map(|(scope, label)| {
            let stored = settings
                .scopes
                .get(&scope.key())
                .cloned()
                .unwrap_or_default();
            let v = crate::memory_vault::scope_vault(&memory.data_dir, &settings, &scope, false);
            let bytes = scope
                .dir_name()
                .map(|d| dir_bytes(&memory.data_dir.join("memory/scopes").join(d)))
                .unwrap_or(0);
            ScopeView {
                scope: scope.key(),
                label,
                on: settings.is_on(&scope),
                vault_path: stored.vault_path,
                write_pages: stored.write_pages,
                created: stored.created,
                auto_accept: stored.auto_accept,
                consolidate: stored.consolidate.unwrap_or(false),
                enrich: stored.enrich_since.is_some(),
                documents: settings.reads_documents(&scope),
                readers: stored.readers,
                bytes,
                pages_folder: v
                    .as_ref()
                    .map(|v| v.pages_root.to_string_lossy().into_owned()),
                vault_folder: v.as_ref().map(|v| v.root.to_string_lossy().into_owned()),
            }
        })
        .collect()
}

/// Change one scope's settings. The global scope's folder is also the Docs vault, so
/// changing it re-points Docs (and `docs.json`); its readers are Settings → Docs's project
/// switches too, so they are written there as well.
#[tauri::command(async)]
pub fn memory_set_scope(
    scope: String,
    patch: crate::memory_settings::ScopePatch,
    memory: MemoryState,
    vault: tauri::State<Arc<crate::vault_watch::VaultState>>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    use tauri::Emitter;
    let scope = Scope::parse(&scope)
        .filter(|s| s.dir_name().is_some() && !matches!(s, Scope::Session(_)))
        .ok_or("There is no such memory.")?;
    memory.set_scope(&scope, &patch)?;
    if scope == Scope::Global {
        if patch.vault_path.is_some() || patch.clear_vault_path {
            if let Some(v) = memory.vault(&Scope::Global, false) {
                vault.attach(&v.root.to_string_lossy())?;
                let _ = app.emit("vault-changed", crate::vault_index::Diff::default());
            }
        }
        if let Some(r) = &patch.readers {
            let mut access = vault.agent_access();
            access.all_projects = r.all_projects;
            access.project_ids = r.project_ids.clone();
            vault.set_agent_access(access)?;
        }
    }
    memory.after_change(scope);
    Ok(())
}

/// A scope key Docs may show, with `#pages` for its pages folder when that is not its vault.
/// Session scopes (and so every private compartment) are never shown this way.
pub fn showable(key: &str) -> Option<(Scope, bool)> {
    let (key, pages) = match key.strip_suffix("#pages") {
        Some(k) => (k, true),
        None => (key, false),
    };
    let scope = Scope::parse(key).filter(|s| !matches!(s, Scope::Session(_)))?;
    scope.dir_name()?;
    Some((scope, pages))
}

/// A folder Docs can show.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VaultChoice {
    pub key: String,
    pub label: String,
    pub path: String,
}

/// The memory folders of the active profile and global, for Docs' picker.
#[tauri::command(async)]
pub fn memory_vaults(memory: MemoryState, store: StoreState) -> Vec<VaultChoice> {
    let mut out = Vec::new();
    for v in memory_settings(memory.clone(), store.clone()) {
        let Some((scope, _)) = showable(&v.scope) else {
            continue;
        };
        if !v.on || !in_active_profile(&store, &scope) {
            continue;
        }
        if let Some(root) = &v.vault_folder {
            out.push(VaultChoice {
                key: v.scope.clone(),
                label: v.label.clone(),
                path: root.clone(),
            });
        }
        if let (Some(pages), Some(root)) = (&v.pages_folder, &v.vault_folder) {
            if pages != root {
                out.push(VaultChoice {
                    key: format!("{}#pages", v.scope),
                    label: format!("{} — Conduit's pages", v.label),
                    path: pages.clone(),
                });
            }
        }
    }
    out
}

/// Show a memory folder in Docs (None: the saved vault again).
#[tauri::command(async)]
pub fn vault_show_scope(
    scope: Option<String>,
    memory: MemoryState,
    store: StoreState,
    vault: tauri::State<Arc<crate::vault_watch::VaultState>>,
) -> Result<crate::vault::VaultStatus, String> {
    let Some(key) = scope else {
        return vault.show(None);
    };
    let (scope, pages) = showable(&key)
        .filter(|(s, _)| in_active_profile(&store, s))
        .ok_or("There is no such memory.")?;
    let v = memory
        .vault(&scope, false)
        .ok_or(crate::memory_propose::SCOPE_OFF)?;
    vault.show(Some(if pages { &v.pages_root } else { &v.root }))
}

/// Withdraw a record in a scope of the active profile.
#[tauri::command(async)]
pub fn memory_retract(
    scope: String,
    id: String,
    memory: MemoryState,
    store: StoreState,
) -> Result<(), String> {
    let scope = scope_arg(&scope, &store)?;
    memory.retract(&scope, &id)
}

/// A private session with records the person may promote by hand.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PrivateSessionRow {
    pub session_id: String,
    pub name: String,
    pub project: String,
    pub count: usize,
}

/// A record in a private session's compartment, as the window shows it.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PrivateRecordRow {
    pub id: String,
    pub kind: String,
    #[serde(rename = "type")]
    pub type_: String,
    pub body: String,
    pub at: i64,
    pub promoted: bool,
    /// A document's whole text, so the person reads it before promoting.
    pub text: Option<String>,
}

/// The sessions of the active profile with records in a private compartment.
#[tauri::command(async)]
pub fn memory_private_sessions(memory: MemoryState, store: StoreState) -> Vec<PrivateSessionRow> {
    let mut out = Vec::new();
    for p in store.list() {
        for s in &p.sessions {
            let scope = Scope::Session(s.id.clone());
            if !in_active_profile(&store, &scope) {
                continue;
            }
            if !memory
                .data_dir
                .join("memory/private")
                .join(format!("session-{}", s.id))
                .exists()
            {
                continue;
            }
            let count = crate::memory_propose::private_records(&memory, &s.id).len();
            if count > 0 {
                out.push(PrivateSessionRow {
                    session_id: s.id.clone(),
                    name: s.name.clone(),
                    project: p.name.clone(),
                    count,
                });
            }
        }
    }
    out
}

#[tauri::command(async)]
pub fn memory_private_records(
    session_id: String,
    memory: MemoryState,
    store: StoreState,
) -> Vec<PrivateRecordRow> {
    if !in_active_profile(&store, &Scope::Session(session_id.clone())) {
        return Vec::new();
    }
    let promoted: std::collections::HashSet<String> = memory
        .ledger(&Scope::Session(session_id.clone()), true)
        .map(|l| {
            l.list(&crate::memory_store::Query {
                types: vec!["promotion.accepted".into()],
                limit: usize::MAX,
                ..Default::default()
            })
            .into_iter()
            .flat_map(|r| r.links)
            .filter(|(rel, _)| rel == "settles")
            .map(|(_, to)| to)
            .collect()
        })
        .unwrap_or_default();
    let sealed = memory.ledger(&Scope::Session(session_id.clone()), true);
    crate::memory_propose::private_records(&memory, &session_id)
        .into_iter()
        .map(|r| PrivateRecordRow {
            text: (r.kind == "document")
                .then(|| r.data["hash"].as_str().map(str::to_string))
                .flatten()
                .and_then(|h| sealed.as_ref()?.blob(&h))
                .and_then(|b| String::from_utf8(b).ok()),
            promoted: promoted.contains(&r.id),
            id: r.id,
            kind: r.kind,
            type_: r.type_,
            body: r.body,
            at: r.recorded_at,
        })
        .collect()
}

/// The person promotes a private record, with the text they approved, into the session's
/// project, that project's profile, or global.
#[tauri::command(async)]
pub fn memory_promote_private(
    session_id: String,
    record_id: String,
    body: String,
    target: String,
    memory: MemoryState,
    store: StoreState,
) -> Result<String, String> {
    let facts = store
        .memory_facts(&session_id)
        .ok_or("There is no such private session.")?;
    let profile = store
        .list()
        .into_iter()
        .find(|p| p.id == facts.project_id)
        .and_then(|p| p.profile_id)
        .unwrap_or_else(|| crate::memory_scope::DEFAULT_PROFILE.to_string());
    let allowed = [
        Scope::Project(facts.project_id.clone()),
        Scope::Profile(profile),
        Scope::Global,
    ];
    // In words (`project`, `profile`, `global`), meaning this session's own, or a key.
    let target = match target.as_str() {
        "project" => allowed[0].clone(),
        "profile" => allowed[1].clone(),
        "global" => Scope::Global,
        key => Scope::parse(key).ok_or("There is no such place.")?,
    };
    crate::memory_propose::promote_by_hand(
        &memory,
        &session_id,
        &record_id,
        &body,
        &target,
        &allowed,
    )
}

/// Render a scope's pages now (Settings and Docs offer it).
#[tauri::command(async)]
pub fn memory_render(scope: String, memory: MemoryState, store: StoreState) -> Result<(), String> {
    let scope = scope_arg(&scope, &store)?;
    crate::memory_render::render(&memory, &scope);
    Ok(())
}

/// The person records a statement into a scope of the active profile, or global.
#[tauri::command(async)]
pub fn memory_record_person(
    scope: String,
    statement_type: String,
    body: String,
    memory: MemoryState,
    store: StoreState,
) -> Result<String, String> {
    let scope = scope_arg(&scope, &store)?;
    crate::memory_statement::record_person(&memory, &scope, &statement_type, &body)
}

/// A statement or document recorded lately, for What changed's "Applied" list.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecentRow {
    pub scope: String,
    pub id: String,
    #[serde(rename = "type")]
    pub type_: String,
    pub body: String,
    pub at: i64,
    pub who: String,
}

/// What "Recorded lately" lists: statements and filed documents. A document a person
/// dropped in a vault is theirs, not an agent's, and has its own Sources pages.
fn shown_in_recent(r: &Record) -> bool {
    r.kind == "statement" || (r.kind == "document" && r.type_ != "source")
}

/// Statements and documents of the last 7 days in the active profile's project and session
/// scopes and global, still in force, newest first (at most 100).
#[tauri::command(async)]
pub fn memory_recent(memory: MemoryState, store: StoreState) -> Vec<RecentRow> {
    let since = now_ms() - 7 * 86_400_000;
    let Ok(rd) = std::fs::read_dir(memory.data_dir.join("memory/scopes")) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for e in rd.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().into_owned();
        let scope = if name == "global" {
            Scope::Global
        } else {
            match name.split_once('-') {
                Some(("project", id)) => Scope::Project(id.into()),
                Some(("session", id)) => Scope::Session(id.into()),
                _ => continue,
            }
        };
        if !in_active_profile(&store, &scope) {
            continue;
        }
        let Some(l) = memory.ledger(&scope, false) else {
            continue;
        };
        for r in l.list(&crate::memory_store::Query {
            limit: 200,
            ..Default::default()
        }) {
            if r.recorded_at < since {
                break;
            }
            if !shown_in_recent(&r) || l.is_closed(&r.id) {
                continue;
            }
            let who = match (&r.origin.kind[..], r.origin.id.as_deref()) {
                ("person", _) => "you".to_string(),
                (_, Some(id)) => memory
                    .session_name(id)
                    .unwrap_or_else(|| "a session".into()),
                _ => "an agent".into(),
            };
            out.push(RecentRow {
                scope: scope.key(),
                id: r.id.clone(),
                type_: r.type_.clone(),
                body: r.body.clone(),
                at: r.recorded_at,
                who,
            });
        }
    }
    out.sort_by_key(|r| std::cmp::Reverse(r.at));
    out.truncate(100);
    out
}

/// A purge's class of reason; the ledger keeps the class, never the content.
pub const PURGE_REASONS: [&str; 4] = ["secret", "private", "wrong", "other"];

/// One hit of the person's search.
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PersonHit {
    pub scope: String,
    pub sealed: bool,
    pub id: String,
    pub kind: String,
    #[serde(rename = "type")]
    pub type_: String,
    pub title: String,
    pub at: i64,
    pub closed: bool,
}

/// The person searches what Conduit remembers, in the active profile's scopes and global,
/// private compartments included (Settings, Memory).
#[tauri::command(async)]
pub fn memory_search_person(
    query: String,
    memory: MemoryState,
    store: StoreState,
) -> Vec<PersonHit> {
    memory
        .person_search(&|s| in_active_profile(&store, s), &query, 50)
        .into_iter()
        .map(|h| PersonHit {
            scope: h.scope.key(),
            sealed: h.sealed,
            id: h.record.id.clone(),
            kind: h.record.kind.clone(),
            type_: h.record.type_.clone(),
            title: match h.page {
                Some(n) => format!(
                    "{}, page {n}",
                    crate::memory_render::decision_title(&h.record)
                ),
                None => crate::memory_render::decision_title(&h.record),
            },
            at: h.record.recorded_at,
            closed: h.closed,
        })
        .collect()
}

/// The person purges a record and every copy of it (`Memory::purge`); for a session's
/// record, optionally its transcript copy too.
#[tauri::command(async)]
pub fn memory_purge(
    scope: String,
    sealed: bool,
    id: String,
    reason: String,
    delete_mirror: bool,
    memory: MemoryState,
    store: StoreState,
) -> Result<usize, String> {
    if !PURGE_REASONS.contains(&reason.as_str()) {
        return Err("Choose why it goes.".into());
    }
    let scope = scope_arg(&scope, &store)?;
    let n = memory.purge(&scope, sealed, &id, &reason)?;
    if let (true, Scope::Session(sid)) = (delete_mirror, &scope) {
        memory.delete_mirror(sid);
    }
    Ok(n)
}

#[tauri::command(async)]
pub fn memory_proposal_accept(
    scope: String,
    id: String,
    // Decisions in force the person chose to replace (absent: keep both).
    replaces: Option<Vec<String>>,
    memory: MemoryState,
    store: StoreState,
    vault: tauri::State<Arc<crate::vault_watch::VaultState>>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    use tauri::Emitter;
    let scope = scope_arg(&scope, &store)?;
    crate::memory_propose::accept_replacing(&memory, &scope, &id, &replaces.unwrap_or_default())?;
    // An accepted note was written: the index and an open note follow at once.
    let diff = vault.refresh().unwrap_or_default();
    let _ = app.emit("vault-changed", diff);
    Ok(())
}

#[tauri::command(async)]
pub fn memory_proposal_reject(
    scope: String,
    id: String,
    memory: MemoryState,
    store: StoreState,
) -> Result<(), String> {
    let scope = scope_arg(&scope, &store)?;
    crate::memory_propose::reject(&memory, &scope, &id)
}

/// Hook verbs after which a session's branch head is compared with the last one seen: a
/// turn's end (success or failure), a session's end, and a session's start (which also
/// fires after a compaction and a clear).
pub fn scans_for_commits(verb: &str) -> bool {
    matches!(verb, "stop" | "stopfailure" | "sessionend" | "sessionstart")
}

/// The shortest time between two looks for one session's commits.
const SCAN_GAP: std::time::Duration = std::time::Duration::from_secs(5);

/// A git read in `dir`, through `git::command`. None on any failure.
fn git_out(dir: &str, args: &[&str]) -> Option<String> {
    let out = crate::git::command(dir)
        .args(crate::git::hardened_args(args))
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory_record::test_abs;
    use crate::memory_record::Commit;
    use crate::memory_store::Integrity;
    use serde_json::json;

    #[test]
    fn a_source_document_is_not_listed_as_recorded_lately() {
        let mut r = crate::memory_store::Record {
            seq: 1,
            id: "r".into(),
            kind: "document".into(),
            type_: "source".into(),
            body: "Report.pdf".into(),
            data: json!({}),
            privacy: Privacy::Shared,
            class: Class::Found,
            integrity: Integrity::External,
            origin: Origin {
                kind: "vault".into(),
                id: None,
                agent: None,
                parent_session: None,
            },
            recorded_at: 1,
            valid_from: None,
            supersedes: None,
            retracts: None,
            cites: vec![],
            links: vec![],
        };
        assert!(!shown_in_recent(&r));
        r.type_ = "document".into();
        assert!(shown_in_recent(&r));
    }

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("memory-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn facts(id: &str, private: bool) -> SessionFacts {
        SessionFacts {
            session_id: id.into(),
            project_id: "p1".into(),
            project_path: test_abs("/home/u/app"),
            worktree: None,
            agent: "claude".into(),
            private,
            parent_session: None,
            private_shares_checkout: false,
            isolated: false,
            transcript: None,
            conversation_id: None,
        }
    }

    fn edit(path: &str) -> serde_json::Value {
        json!({"tool_name": "Edit", "tool_input": {"file_path": path}})
    }

    fn all(l: &Ledger) -> Vec<Record> {
        l.list(&Query {
            limit: 1000,
            ..Default::default()
        })
    }

    fn statement_at(type_: &str, body: &str, at: i64) -> NewRecord {
        let mut r =
            crate::memory_record::event_from_hook("stop", &json!({}), &facts("s1", false), at)
                .unwrap();
        r.kind = "statement".into();
        r.type_ = type_.into();
        r.body = body.into();
        r
    }

    fn event_at(f: &SessionFacts, type_: &str, body: &str, at: i64) -> NewRecord {
        let mut r = crate::memory_record::event_from_hook("stop", &json!({}), f, at).unwrap();
        r.type_ = type_.into();
        r.body = body.into();
        r
    }

    const DAY: i64 = 86_400_000;
    const NOW: i64 = 1_766_000_000_000;

    #[test]
    fn a_closed_decision_is_not_in_the_brief() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        let old = l
            .append(&statement_at("decision", "Use tabs", NOW - 2 * DAY))
            .unwrap();
        let mut new = statement_at("decision", "Use spaces", NOW - DAY);
        new.supersedes = Some(old);
        l.append(&new).unwrap();
        let b = m.brief_for(&facts("s1", false), &["this session".into()], true, NOW);
        assert!(b.contains("Use spaces"), "{b}");
        assert!(!b.contains("Use tabs"), "{b}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_shared_sessions_brief_holds_nothing_sealed() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let secret = facts("s9", true);
        m.record_hook(&secret, "sessionstart", &json!({}));
        m.record_hook(
            &secret,
            "tooluse",
            &edit(&test_abs("/home/u/app/secret.rs")),
        );
        m.record_commits(
            &secret,
            &[Commit {
                id: "c0ffee".into(),
                subject: "SECRET-SUBJECT".into(),
                files: vec!["secret.rs".into()],
            }],
        );
        // The private session reads its own work.
        let own = m.brief_for(&secret, &["this session".into()], false, now_ms());
        assert!(own.contains("SECRET-SUBJECT"), "{own}");
        assert!(own.contains("secret.rs"), "{own}");
        m.record_hook(&secret, "sessionend", &json!({}));
        let b = m.brief_for(
            &facts("s1", false),
            &["this session".into()],
            true,
            now_ms(),
        );
        assert!(!b.contains("SECRET-SUBJECT"), "{b}");
        assert!(!b.contains("secret.rs"), "{b}");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Every project's ledger was opened at launch by the ingest loop and never closed: six
    /// descriptors each, past macOS's 256 for an app at about 40 projects, and then no
    /// session could start.
    #[test]
    fn visiting_many_scopes_keeps_few_ledgers_open_and_loses_nothing() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let scope = |i: usize| Scope::Project(format!("p{i}"));
        let held = m.ledger(&scope(0), false).unwrap();
        for i in 0..MAX_OPEN_LEDGERS * 3 {
            let l = m.ledger(&scope(i), false).unwrap();
            l.append(&statement_at("decision", &format!("choice {i}"), 1))
                .unwrap();
        }
        assert!(m.ledgers.lock().unwrap().len() <= MAX_OPEN_LEDGERS);
        // One in use is never closed under its holder, nor opened a second time.
        assert!(Arc::ptr_eq(&held, &m.ledger(&scope(0), false).unwrap()));
        // One that was closed opens again with what it held.
        let again = all(&m.ledger(&scope(1), false).unwrap());
        assert_eq!(again.len(), 1);
        assert_eq!(again[0].body, "choice 1");
        drop(held);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn open_ledgers_are_cut_back_on_request_and_at_a_session_end() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let f = facts("s1", false);
        let wal = d.join("memory/scopes/project-p1/ledger.db-wal");
        for i in 0..400 {
            m.record_hook(
                &f,
                "tooluse",
                &edit(&test_abs(&format!("/home/u/app/src/f{i}.rs"))),
            );
        }
        let size = || std::fs::metadata(&wal).map(|x| x.len()).unwrap_or(0);
        assert!(size() > 0, "the log holds the appends");
        m.checkpoint_all();
        assert_eq!(size(), 0, "checkpoint_all empties every open ledger's log");
        for i in 0..50 {
            m.record_hook(
                &f,
                "tooluse",
                &edit(&test_abs(&format!("/home/u/app/src/g{i}.rs"))),
            );
        }
        m.record_hook(&f, "sessionend", &json!({}));
        assert_eq!(size(), 0, "a session's end empties its ledger's log");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_turn_end_copies_the_transcript_into_the_sessions_own_folder_only_while_never_private() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let src = d.join("conv.jsonl");
        std::fs::write(&src, "{\"type\":\"user\"}\n").unwrap();
        let mut f = facts("s1", false);
        f.transcript = Some(src.to_string_lossy().into_owned());
        f.conversation_id = Some("conv".into());
        m.on_hook(f.clone(), "stop", &json!({}), true);
        let shared = d.join("memory/scopes/session-s1/transcript.jsonl");
        assert_eq!(
            std::fs::read(&shared).unwrap(),
            std::fs::read(&src).unwrap()
        );
        // A private session's copy is in its compartment.
        let mut p = facts("s2", true);
        p.transcript = f.transcript.clone();
        p.conversation_id = Some("conv".into());
        m.on_hook(p.clone(), "stop", &json!({}), true);
        assert!(d
            .join("memory/private/session-s2/transcript.jsonl")
            .exists());
        // Made shared later: never copied into a shared folder.
        p.private = false;
        m.on_hook(p, "stop", &json!({}), true);
        assert!(!d.join("memory/scopes/session-s2/transcript.jsonl").exists());
        assert!(m.ever_private("s2"));
        let _ = std::fs::remove_dir_all(&d);
    }

    struct FakeModel(String);
    impl crate::memory_extract::Model for FakeModel {
        fn complete(&self, _prompt: &str) -> Result<String, String> {
            Ok(self.0.clone())
        }
        fn name(&self) -> &str {
            "fake"
        }
    }

    fn with_mirror(m: &Memory, d: &std::path::Path, id: &str, private: bool) -> SessionFacts {
        let src = d.join(format!("{id}.jsonl"));
        std::fs::write(
            &src,
            "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"Use SQLite for the ledger\"}}\n",
        )
        .unwrap();
        let mut f = facts(id, private);
        f.transcript = Some(src.to_string_lossy().into_owned());
        f.conversation_id = Some(id.into());
        m.mirror(&f);
        f
    }

    /// Reading ended sessions is off until the person switches it on.
    fn read_ended_sessions(m: &Memory) {
        m.settings_file()
            .update(|s| {
                s.scopes.entry("project:p1".into()).or_default().consolidate = Some(true);
            })
            .unwrap();
    }

    const ANSWER: &str =
        r#"{"statements":[{"type":"decision","body":"The ledger uses SQLite.","lines":[1]}]}"#;

    #[test]
    fn consolidation_records_cited_statements_in_the_sessions_own_scope_once() {
        let d = tmp();
        let m = Memory::new(d.clone());
        read_ended_sessions(&m);
        let f = with_mirror(&m, &d, "s1", false);
        assert_eq!(m.consolidate(&f, &FakeModel(ANSWER.into())), 1);
        let l = m.ledger(&Scope::Session("s1".into()), false).unwrap();
        let got: Vec<Record> = all(&l)
            .into_iter()
            .filter(|r| r.kind == "statement")
            .collect();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].body, "The ledger uses SQLite.");
        assert_eq!(got[0].class, crate::memory_store::Class::Model);
        assert_eq!(got[0].integrity, Integrity::Agent);
        assert_eq!(got[0].data["extractor"], "fake");
        assert_eq!(got[0].cites[0].locator.as_deref(), Some("transcript:1"));
        // Nothing new since: nothing read again.
        assert_eq!(m.consolidate(&f, &FakeModel(ANSWER.into())), 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    struct Failing;
    impl crate::memory_extract::Model for Failing {
        fn complete(&self, _prompt: &str) -> Result<String, String> {
            Err("rate limited".into())
        }
        fn name(&self) -> &str {
            "failing"
        }
    }

    #[test]
    fn a_failed_reading_is_tried_again_at_the_next_end() {
        let d = tmp();
        let m = Memory::new(d.clone());
        read_ended_sessions(&m);
        let f = with_mirror(&m, &d, "s1", false);
        assert_eq!(m.consolidate(&f, &Failing), 0);
        assert_eq!(
            m.consolidate(&f, &FakeModel(ANSWER.into())),
            1,
            "the lines were not lost"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn nothing_is_copied_or_read_where_memory_is_switched_off() {
        let d = tmp();
        let m = Memory::new(d.clone());
        m.settings_file()
            .update(|s| {
                s.scopes.insert(
                    "project:p1".into(),
                    crate::memory_settings::ScopeSettings {
                        on: Some(false),
                        consolidate: Some(true),
                        ..Default::default()
                    },
                );
            })
            .unwrap();
        let f = with_mirror(&m, &d, "s1", false);
        assert!(
            !d.join("memory/scopes/session-s1/transcript.jsonl").exists(),
            "no copy"
        );
        assert_eq!(m.consolidate(&f, &FakeModel(ANSWER.into())), 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_private_or_once_private_session_is_never_consolidated() {
        let d = tmp();
        let m = Memory::new(d.clone());
        read_ended_sessions(&m);
        let p = with_mirror(&m, &d, "s2", true);
        assert_eq!(m.consolidate(&p, &FakeModel(ANSWER.into())), 0);
        let mut later = p.clone();
        later.private = false;
        assert_eq!(m.consolidate(&later, &FakeModel(ANSWER.into())), 0);
        // Switched off for the project: nothing either.
        let f = with_mirror(&m, &d, "s3", false);
        m.settings_file()
            .update(|s| {
                s.scopes.insert(
                    "project:p1".into(),
                    crate::memory_settings::ScopeSettings {
                        consolidate: Some(false),
                        ..Default::default()
                    },
                );
            })
            .unwrap();
        assert_eq!(m.consolidate(&f, &FakeModel(ANSWER.into())), 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn file_holds(path: &std::path::Path, needle: &str) -> bool {
        std::fs::read(path)
            .map(|b| b.windows(needle.len()).any(|w| w == needle.as_bytes()))
            .unwrap_or(false)
    }

    #[test]
    fn a_purge_reaches_every_copy_conduit_made() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let secret = "PLANTEDSECRET4242";
        let session = m.ledger(&Scope::Session("s1".into()), false).unwrap();
        let id = session
            .append(&statement_at(
                "fact",
                &format!("The deploy token is {secret}"),
                NOW,
            ))
            .unwrap();
        crate::memory_propose::bundle_on_end(&m, &facts("s1", false));
        let p = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        crate::memory_propose::accept_replacing(&m, &Scope::Project("p1".into()), &p.id, &[])
            .unwrap();
        // The person finds it in both scopes.
        let found = m.person_search(&|_| true, secret, 10);
        assert_eq!(
            found.len(),
            2,
            "the session's record and the project's copy"
        );
        let n = m
            .purge(&Scope::Session("s1".into()), false, &id, "secret")
            .unwrap();
        assert!(
            n >= 3,
            "the record, its proposal and its accepted copy: {n}"
        );
        assert!(m.person_search(&|_| true, secret, 10).is_empty());
        for dir in ["memory/scopes/session-s1", "memory/scopes/project-p1"] {
            for f in ["ledger.db", "ledger.db-wal", "index.db", "index.db-wal"] {
                assert!(!file_holds(&d.join(dir).join(f), secret), "{dir}/{f}");
            }
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn purging_a_document_takes_only_copies_of_its_own_text() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let doc = |scope: Scope, text: &str| {
            let l = m.ledger(&scope, false).unwrap();
            let hash = l.put_blob(text.as_bytes()).unwrap();
            let mut r = statement_at("document", "Plan", NOW);
            r.kind = "document".into();
            r.data = json!({ "name": "Plan", "hash": hash });
            l.append(&r).unwrap()
        };
        let bad = doc(Scope::Session("s1".into()), "the token is SECRET");
        let other = doc(Scope::Session("s2".into()), "a clean plan");
        let same_name_project = doc(Scope::Project("p1".into()), "another plan entirely");
        m.purge(&Scope::Session("s1".into()), false, &bad, "secret")
            .unwrap();
        assert!(m
            .ledger(&Scope::Session("s2".into()), false)
            .unwrap()
            .get(&other)
            .is_some());
        assert!(m
            .ledger(&Scope::Project("p1".into()), false)
            .unwrap()
            .get(&same_name_project)
            .is_some());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_purge_reaches_corrections_switched_off_scopes_and_agent_scopes() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let secret = "LEAKEDLINE9911";
        let project = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        let id = project
            .append(&statement_at(
                "decision",
                &format!("Deploy with {secret}"),
                NOW,
            ))
            .unwrap();
        // A ruling that quotes the changed line, and a correction holding the page text.
        let mut ruling = statement_at("ruling", "Deploy from CI", NOW);
        ruling.data = json!({ "diff": format!("- Deploy with {secret}\n+ Deploy from CI\n") });
        project.append(&ruling).unwrap();
        let page = project
            .put_blob(format!("- Deploy with {secret}\n").as_bytes())
            .unwrap();
        let mut corr = statement_at("correction.proposed", "", NOW);
        corr.kind = "event".into();
        corr.data = json!({ "kind": "correction", "items": [{ "kind": "correction", "type": "correction", "body": "_conduit/Decisions.md", "data": { "before": page, "after": page } }] });
        project.append(&corr).unwrap();
        // A copy in a scope that is switched off now.
        let other = m.ledger(&Scope::Project("p2".into()), false).unwrap();
        other
            .append(&statement_at(
                "decision",
                &format!("Deploy with {secret}"),
                NOW,
            ))
            .unwrap();
        drop(other);
        m.settings_file()
            .update(|s| {
                s.scopes.insert(
                    "project:p2".into(),
                    crate::memory_settings::ScopeSettings {
                        on: Some(false),
                        ..Default::default()
                    },
                );
            })
            .unwrap();
        m.purge(&Scope::Project("p1".into()), false, &id, "secret")
            .unwrap();
        for dir in ["memory/scopes/project-p1", "memory/scopes/project-p2"] {
            for f in ["ledger.db", "ledger.db-wal", "index.db", "index.db-wal"] {
                assert!(!file_holds(&d.join(dir).join(f), secret), "{dir}/{f}");
            }
        }
        // An agent's own memory is purged like any other.
        let agent = m.ledger(&Scope::Agent("a1".into()), false).unwrap();
        let fact = agent
            .append(&statement_at("fact", "AGENTSECRET77", NOW))
            .unwrap();
        m.purge(&Scope::Agent("a1".into()), false, &fact, "secret")
            .unwrap();
        assert!(!file_holds(
            &d.join("memory/scopes/agent-a1/ledger.db"),
            "AGENTSECRET77"
        ));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_person_may_delete_a_sessions_transcript_copy() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let f = with_mirror(&m, &d, "s1", false);
        let copy = m.mirror_path(&f).unwrap();
        assert!(copy.exists());
        m.delete_mirror("s1");
        assert!(!copy.exists());
        // The next turn end does not copy it back.
        m.mirror(&f);
        assert!(!copy.exists(), "a deleted copy stays deleted");
        assert!(Memory::new(d.clone()).mirror_path(&f).is_some());
        let again = Memory::new(d.clone());
        again.mirror(&f);
        assert!(!copy.exists(), "also after a restart");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn hired_agents_move_to_the_ledger_once_and_their_old_store_is_left_alone() {
        let d = tmp();
        std::fs::create_dir_all(d.join("agents")).unwrap();
        let db = crate::memory_import::tests::store(
            &d.join("agents"),
            &[(
                "a1",
                "c1",
                "assert",
                "Ana",
                "Ana moved to Lisbon",
                None,
                "ai",
            )],
        );
        let before = std::fs::read(&db).unwrap();
        let m = Memory::new(d.clone());
        m.import_hired_agents_once();
        assert_eq!(m.settings().hired_agents.as_deref(), Some("ledger"));
        m.import_hired_agents_once();
        let n = m
            .ledger(&Scope::Agent("a1".into()), false)
            .unwrap()
            .list(&Query {
                limit: 10,
                ..Default::default()
            })
            .len();
        assert_eq!(n, 1, "once");
        assert_eq!(std::fs::read(&db).unwrap(), before);
        assert!(
            std::fs::read_dir(d.join("memory/tmp"))
                .map(|r| r.count())
                .unwrap_or(0)
                == 0,
            "the copy is removed"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn one_stop_writes_one_session_end() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let f = facts("s1", false);
        let ended = |m: &Memory| {
            all(&m.ledger(&Scope::Project("p1".into()), false).unwrap())
                .iter()
                .filter(|r| r.type_ == "session.ended")
                .count()
        };
        m.record_hook(&f, "sessionstart", &json!({}));
        m.session_stopped(f.clone());
        // The agent's own SessionEnd hook arrives as it is killed.
        m.record_hook(&f, "sessionend", &json!({}));
        assert_eq!(ended(&m), 1);
        // Started again: its next end is written.
        m.record_hook(&f, "sessionstart", &json!({}));
        m.record_hook(&f, "sessionend", &json!({}));
        assert_eq!(ended(&m), 2);
        // A session that resumes work without a start hook still ends again.
        m.record_hook(&f, "prompt", &json!({}));
        m.record_hook(&f, "sessionend", &json!({}));
        assert_eq!(ended(&m), 3);
        // An agent with no lifecycle hooks (Antigravity): stopped, started, stopped again.
        // The start is a cold spawn, which Conduit itself reports.
        m.session_spawned(&f.session_id);
        m.session_stopped(f.clone());
        assert_eq!(ended(&m), 4);
        m.session_spawned(&f.session_id);
        m.session_stopped(f.clone());
        assert_eq!(ended(&m), 5);
        m.session_stopped(f.clone());
        assert_eq!(
            ended(&m),
            5,
            "a second stop with no start between is the same end"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    fn caller(id: &str) -> crate::memory_access::Caller {
        crate::memory_access::Caller {
            place: crate::memory_scope::Place {
                session_id: Some(id.into()),
                project_id: Some("p1".into()),
                profile_id: None,
            },
            ..Default::default()
        }
    }

    #[test]
    fn search_reads_only_what_the_caller_may_read_and_ranks_closed_last() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let project = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        let old = project
            .append(&statement_at(
                "decision",
                "Store the ledger in Postgres",
                NOW - DAY,
            ))
            .unwrap();
        let mut new = statement_at("decision", "Store the ledger in SQLite", NOW);
        new.supersedes = Some(old.clone());
        let new_id = project.append(&new).unwrap();
        m.ledger(&Scope::Project("p2".into()), false)
            .unwrap()
            .append(&statement_at(
                "decision",
                "Store the ledger OTHERPROJECT",
                NOW,
            ))
            .unwrap();
        m.ledger(&Scope::Session("s9".into()), true)
            .unwrap()
            .append(&statement_at("fact", "ledger SEALEDCANARY", NOW))
            .unwrap();
        let hits = m.search(&caller("s1"), "ledger", None, 10);
        let ids: Vec<&str> = hits.iter().map(|h| h.record.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![new_id.as_str(), old.as_str()],
            "closed ranks last"
        );
        assert!(hits[1].closed);
        // Another project's and a sealed compartment's words find nothing.
        assert!(m.search(&caller("s1"), "OTHERPROJECT", None, 10).is_empty());
        assert!(m.search(&caller("s1"), "SEALEDCANARY", None, 10).is_empty());
        // A scope it may not read answers as an empty one.
        assert!(m
            .search(
                &caller("s1"),
                "ledger",
                Some(&Scope::Project("p2".into())),
                10
            )
            .is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn search_holds_isolation_and_the_private_group() {
        let d = tmp();
        let m = Memory::new(d.clone());
        m.ledger(&Scope::Project("p1".into()), false)
            .unwrap()
            .append(&statement_at("fact", "WORD shared project", NOW))
            .unwrap();
        m.ledger(&Scope::Session("iso".into()), false)
            .unwrap()
            .append(&statement_at("fact", "WORD own record", NOW))
            .unwrap();
        m.ledger(&Scope::Session("w1".into()), true)
            .unwrap()
            .append(&statement_at("fact", "WORD worker result", NOW))
            .unwrap();
        let mut iso = caller("iso");
        iso.isolated = true;
        let found: Vec<String> = m
            .search(&iso, "WORD", None, 10)
            .into_iter()
            .map(|h| h.record.body)
            .collect();
        assert_eq!(found, vec!["WORD own record".to_string()]);
        let mut conductor = caller("c");
        conductor.private = true;
        conductor.children = vec![crate::memory_access::Child {
            id: "w1".into(),
            sealed: true,
        }];
        assert!(m
            .search(&conductor, "worker", None, 10)
            .iter()
            .any(|h| h.record.body == "WORD worker result"));
        // A sibling (no children) does not.
        assert!(m.search(&caller("w2"), "worker", None, 10).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_isolated_sessions_brief_holds_only_its_own_records() {
        for private in [false, true] {
            let d = tmp();
            let m = Memory::new(d.clone());
            let mut f = facts("s1", private);
            f.isolated = true;
            let project = m.ledger(&Scope::Project("p1".into()), false).unwrap();
            project
                .append(&statement_at("decision", "SHARED-DECISION", NOW - DAY))
                .unwrap();
            project
                .append(&event_at(
                    &facts("s2", false),
                    "commit.made",
                    "SHARED-COMMIT",
                    NOW - DAY,
                ))
                .unwrap();
            let own = m.ledger(&Scope::Session("s1".into()), private).unwrap();
            own.append(&statement_at("decision", "MY-DECISION", NOW - DAY))
                .unwrap();
            let b = m.brief_for(&f, &["this session".into()], true, NOW);
            assert!(b.contains("MY-DECISION"), "{b}");
            assert!(!b.contains("SHARED-DECISION"), "{b}");
            assert!(!b.contains("SHARED-COMMIT"), "{b}");
            let _ = std::fs::remove_dir_all(&d);
        }
    }

    #[test]
    fn the_brief_lists_only_the_ruling_that_replaced_a_decision() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let s = Scope::Project("p1".into());
        let f = facts("s1", false);
        let l = m.ledger(&s, false).unwrap();
        let mut dec = event_at(&f, "decision", "Ship Friday", NOW - DAY);
        dec.kind = "statement".into();
        l.append(&dec).unwrap();
        crate::memory_render::render_at(&m, &s, NOW);
        let v = m.vault(&s, false).unwrap();
        let p = v.pages_root.join("_conduit/Decisions.md");
        let text = std::fs::read_to_string(&p).unwrap();
        let edited: String = text
            .lines()
            .map(|l| {
                if l.contains("Ship Friday") {
                    "- Ship Monday"
                } else {
                    l
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&p, edited).unwrap();
        crate::memory_render::render_at(&m, &s, NOW);
        let prop = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        crate::memory_propose::accept(&m, &s, &prop.id).unwrap();
        let b = m.brief_for(&f, &["this session".into()], true, NOW);
        assert!(b.contains("Ship Monday"), "{b}");
        assert!(!b.contains("Ship Friday"), "{b}");
        assert!(!b.contains("Correction to"), "{b}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_brief_counts_from_the_last_time_this_session_ended() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let f = facts("s1", false);
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        l.append(&event_at(
            &f,
            "commit.made",
            "before the end",
            NOW - 3 * DAY,
        ))
        .unwrap();
        l.append(&event_at(&f, "session.ended", "", NOW - 2 * DAY))
            .unwrap();
        l.append(&event_at(
            &facts("s2", false),
            "session.ended",
            "",
            NOW - DAY / 2,
        ))
        .unwrap();
        l.append(&event_at(
            &facts("s2", false),
            "commit.made",
            "after the end",
            NOW - DAY,
        ))
        .unwrap();
        let b = m.brief_for(&f, &["this session".into()], true, NOW);
        assert!(b.contains("after the end"), "{b}");
        assert!(!b.contains("before the end"), "{b}");
        assert!(b.contains("## Since this session last ran ("), "{b}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_shared_sessions_edit_lands_in_its_project_ledger() {
        let d = tmp();
        let m = Memory::new(d.clone());
        m.record_hook(
            &facts("s1", false),
            "tooluse",
            &edit(&test_abs("/home/u/app/src/a.rs")),
        );
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        let recs = all(&l);
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].type_, "file.edited");
        assert_eq!(recs[0].cites[0].file_path.as_deref(), Some("src/a.rs"));
        assert!(d.join("memory/scopes/project-p1/ledger.db").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_private_sessions_edit_lands_only_in_its_sealed_ledger() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let f = facts("s9", true);
        m.record_hook(
            &f,
            "tooluse",
            &edit(&test_abs("/home/u/app/src/secret-plan.rs")),
        );
        m.record_hook(&f, "stop", &json!({}));
        let project = all(&m.ledger(&Scope::Project("p1".into()), false).unwrap());
        assert_eq!(project.len(), 1);
        assert_eq!(project[0].type_, "private.worked");
        assert!(project[0].body.is_empty());
        assert!(project[0].cites.is_empty() && project[0].links.is_empty());
        assert_eq!(project[0].origin.id, None);
        let text = serde_json::to_string(&project).unwrap();
        for part in ["secret", "plan", "src/", "s9"] {
            assert!(!text.contains(part), "{part} in {text}");
        }
        let sealed = all(&m.ledger(&Scope::Session("s9".into()), true).unwrap());
        assert_eq!(sealed.len(), 2);
        assert!(sealed.iter().all(|r| r.privacy == Privacy::Sealed));
        assert!(d.join("memory/private/session-s9/ledger.db").exists());
        assert!(!d.join("memory/scopes/session-s9").exists());
        // The end closes the start with a superseding record that carries both times.
        m.record_hook(&f, "sessionend", &json!({}));
        let project = all(&m.ledger(&Scope::Project("p1".into()), false).unwrap());
        assert_eq!(project.len(), 2);
        assert_eq!(
            project[0].supersedes.as_deref(),
            Some(project[1].id.as_str())
        );
        assert!(project[0].data.get("end").is_some() && project[0].data.get("start").is_some());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_vault_attached_after_memory_json_exists_is_recorded() {
        // Review C1: memory.json is written at first launch with no vault; the person
        // attaches one later. The global scope follows docs.json, so writes are recorded.
        let d = tmp();
        let m = Memory::new(d.clone());
        assert!(d.join("memory.json").exists());
        m.record_vault_write("chat: R", "vault_write", "a.md", Some(b"old"), b"new");
        assert!(m.changes(None).is_empty());
        // Docs attaches a vault (vault_attach calls this), then grants a project.
        m.set_global_vault("/v", false);
        m.set_global_readers(&crate::docs_access::AgentAccess {
            project_ids: vec!["p1".into()],
            ..Default::default()
        });
        m.record_vault_write("chat: R", "vault_write", "a.md", Some(b"old"), b"new");
        assert_eq!(m.changes(None).len(), 1);
        assert!(m.settings().project_may_read(&Scope::Global, "p1"));
        // Switching the project off reaches memory at once (review I5).
        m.set_global_readers(&Default::default());
        assert!(!m.settings().project_may_read(&Scope::Global, "p1"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_unkeyed_post_is_recorded_as_the_agents_claim() {
        // Review I4: a post that did not prove the session's hook key is not Conduit's own
        // observation; it ranks as an agent's word.
        let d = tmp();
        let m = Memory::new(d.clone());
        let f = facts("s1", false);
        m.record_hook_as(&f, "tooluse", &edit(&test_abs("/home/u/app/a.rs")), false);
        m.record_hook_as(&f, "tooluse", &edit(&test_abs("/home/u/app/b.rs")), true);
        let recs = all(&m.ledger(&Scope::Project("p1".into()), false).unwrap());
        assert_eq!(recs[1].integrity, Integrity::Agent);
        assert_eq!(recs[1].data["unproved"], true);
        assert_eq!(recs[0].integrity, Integrity::System);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn attaching_the_docs_vault_points_the_global_scope_at_it() {
        let d = tmp();
        // A docs.json from before memory.json existed is adopted at the first start.
        std::fs::write(d.join("docs.json"), r#"{"vaultPath":"/old"}"#).unwrap();
        let m = Memory::new(d.clone());
        let v = m.vault(&Scope::Global, false).unwrap();
        assert_eq!(v.root, std::path::Path::new("/old"));
        m.set_global_vault("/notes", true);
        let v = m.vault(&Scope::Global, false).unwrap();
        assert_eq!(v.root, std::path::Path::new("/notes"));
        assert_eq!(v.kind, crate::memory_vault::VaultKind::Created);
        // A person who switched global memory off keeps it off.
        m.settings_file()
            .update(|s| s.scopes.get_mut("global").unwrap().on = Some(false))
            .unwrap();
        m.set_global_vault("/other", false);
        assert!(!m.settings().is_on(&Scope::Global));
        // A project's own vault is made in the data folder, 0700.
        let p = m.vault(&Scope::Project("p1".into()), false).unwrap();
        assert!(p.root.is_dir() && p.root.starts_with(&d));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn retract_closes_a_record() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let id =
            crate::memory_statement::record_person(&m, &Scope::Project("p1".into()), "fact", "x")
                .unwrap();
        m.retract(&Scope::Project("p1".into()), &id).unwrap();
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        assert!(l.is_closed(&id));
        assert!(
            m.retract(&Scope::Project("p1".into()), &id).is_err(),
            "only once"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_sealed_or_other_profile_scope_cannot_be_shown() {
        assert!(showable("session:s1").is_none());
        assert!(showable("nonsense").is_none());
        assert_eq!(
            showable("project:p1"),
            Some((Scope::Project("p1".into()), false))
        );
        assert_eq!(showable("global#pages"), Some((Scope::Global, true)));
    }

    #[test]
    fn a_proposed_documents_text_can_be_read_before_it_is_accepted() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let session = m.ledger(&Scope::Session("s1".into()), false).unwrap();
        let hash = session.put_blob(b"# Design\nthe whole text").unwrap();
        let mut doc = crate::memory_statement::document(
            &crate::memory_access::Caller {
                kind: crate::memory_access::CallerKind::Session,
                place: crate::memory_scope::Place {
                    session_id: Some("s1".into()),
                    project_id: Some("p1".into()),
                    profile_id: None,
                },
                private: false,
                phone: false,
                peeked_private: false,
                ..Default::default()
            },
            "Design",
            &hash,
            20,
            1,
        )
        .unwrap();
        doc.origin.id = Some("s1".into());
        session.append(&doc).unwrap();
        crate::memory_propose::bundle_on_end(&m, &facts("s1", false));
        let p = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        let texts = item_texts(&l, &p.items[0]);
        assert_eq!(texts.after.as_deref(), Some("# Design\nthe whole text"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_scope_switched_off_records_nothing() {
        let d = tmp();
        let m = Memory::new(d.clone());
        m.settings_file()
            .update(|s| {
                s.scopes.insert(
                    "project:p1".into(),
                    crate::memory_settings::ScopeSettings {
                        on: Some(false),
                        ..Default::default()
                    },
                );
            })
            .unwrap();
        m.record_hook(
            &facts("s1", false),
            "tooluse",
            &edit(&test_abs("/home/u/app/src/a.rs")),
        );
        assert!(m.ledger(&Scope::Project("p1".into()), false).is_none());
        assert!(!d.join("memory/scopes/project-p1").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_commit_seen_by_two_sessions_is_recorded_once() {
        let d = tmp();
        let m = Memory::new(d.clone());
        let c = vec![Commit {
            id: "a".repeat(40),
            subject: "first".into(),
            files: vec!["src/a.rs".into()],
        }];
        m.record_commits(&facts("s1", false), &c);
        m.record_commits(&facts("s2", false), &c);
        let recs = all(&m.ledger(&Scope::Project("p1".into()), false).unwrap());
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].type_, "commit.made");
        assert_eq!(recs[0].body, "first");
        assert_eq!(
            recs[0].cites[0].commit_id.as_deref(),
            Some("a".repeat(40).as_str())
        );
        assert_eq!(recs[0].cites[1].file_path.as_deref(), Some("src/a.rs"));
        assert_eq!(recs[0].data["sharedCheckout"], true);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_shared_session_records_no_commit_from_a_checkout_a_private_session_shares() {
        // Review C2: a private session and a shared one in the same folder. The shared
        // session's scan would see the private session's commits; it records none.
        let d = tmp();
        let m = Memory::new(d.clone());
        let mut f = facts("s1", false);
        f.private_shares_checkout = true;
        m.record_commits(
            &f,
            &[Commit {
                id: "c".repeat(40),
                subject: "secret plan".into(),
                files: vec!["src/plan.rs".into()],
            }],
        );
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        assert!(all(&l).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_vault_write_keeps_both_texts_in_the_global_ledger() {
        let d = tmp();
        let m = Memory::new(d.clone());
        m.turn_global_on_for_test();
        m.record_vault_write("chat: R", "vault_write", "Notes/a.md", Some(b"old"), b"new");
        let l = m.ledger(&Scope::Global, false).unwrap();
        let recs = all(&l);
        assert_eq!(recs[0].type_, "vault.wrote");
        assert_eq!(recs[0].data["path"], "Notes/a.md");
        let before = recs[0].data["before"].as_str().unwrap();
        assert_eq!(l.blob(before).as_deref(), Some(&b"old"[..]));
        let after = recs[0].data["after"].as_str().unwrap();
        assert_eq!(l.blob(after).as_deref(), Some(&b"new"[..]));
        let _ = std::fs::remove_dir_all(&d);
    }

    fn with_global(d: &std::path::Path) -> Memory {
        let m = Memory::new(d.to_path_buf());
        m.turn_global_on_for_test();
        m
    }

    #[test]
    fn undo_puts_the_old_text_back_and_records_it() {
        let d = tmp();
        let vault = d.join("vault");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::write(vault.join("a.md"), "new").unwrap();
        let m = with_global(&d);
        m.record_vault_write("chat: R", "vault_write", "a.md", Some(b"old"), b"new");
        let row = m.changes(None).remove(0);
        assert_eq!(row.path, "a.md");
        assert_eq!(row.settled, None);
        m.undo_change(&row.id, &vault).unwrap();
        assert_eq!(std::fs::read_to_string(vault.join("a.md")).unwrap(), "old");
        assert_eq!(m.changes(None)[0].settled.as_deref(), Some("undone"));
        // A second undo finds the note no longer holds what the write left.
        assert!(m.undo_change(&row.id, &vault).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn undo_refuses_when_the_note_changed_again_and_leaves_it_untouched() {
        let d = tmp();
        let vault = d.join("vault");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::write(vault.join("a.md"), "someone else's").unwrap();
        let m = with_global(&d);
        m.record_vault_write("chat: R", "vault_write", "a.md", Some(b"old"), b"new");
        let row = m.changes(None).remove(0);
        assert_eq!(
            m.undo_change(&row.id, &vault),
            Err(CHANGED_AGAIN.to_string())
        );
        assert_eq!(
            std::fs::read_to_string(vault.join("a.md")).unwrap(),
            "someone else's"
        );
        assert_eq!(m.changes(None)[0].settled, None);
        // A created note has nothing earlier to put back.
        std::fs::write(vault.join("b.md"), "made").unwrap();
        m.record_vault_write("chat: R", "vault_create", "b.md", None, b"made");
        let made = m.changes(None).remove(0);
        assert_eq!(
            m.undo_change(&made.id, &vault),
            Err(NOTHING_EARLIER.to_string())
        );
        assert!(vault.join("b.md").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn keep_settles_a_row() {
        let d = tmp();
        let m = with_global(&d);
        m.record_vault_write("chat: R", "vault_append", "a.md", Some(b"x"), b"xy");
        let row = m.changes(None).remove(0);
        m.keep_change(&row.id).unwrap();
        let rows = m.changes(None);
        assert_eq!(rows.len(), 1, "only vault.wrote rows are listed");
        assert_eq!(rows[0].settled.as_deref(), Some("kept"));
        let texts = m.change_texts(&row.id);
        assert_eq!(texts.before.as_deref(), Some("x"));
        assert_eq!(texts.after.as_deref(), Some("xy"));
        assert!(m.usage().iter().any(|u| u.scope == "global" && u.bytes > 0));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn every_turn_and_session_boundary_looks_for_commits() {
        // Review I2: a turn that fails, a session that ends, and a session start (which also
        // fires after a compaction) all look; none resets what was seen before.
        for v in ["stop", "stopfailure", "sessionend", "sessionstart"] {
            assert!(scans_for_commits(v), "{v}");
        }
        for v in ["tooluse", "prompt", "notification"] {
            assert!(!scans_for_commits(v), "{v}");
        }
    }

    // The tests that use these three fork git and run on unix only.
    #[cfg_attr(not(unix), allow(dead_code))]
    fn repo_with_git(d: &std::path::Path) -> (PathBuf, impl Fn(&[&str])) {
        let repo = d.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let r = repo.clone();
        let git = move |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
                .args(args)
                .current_dir(&r)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap()
                .status
                .success());
        };
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "start"]);
        (repo, git)
    }

    #[cfg_attr(not(unix), allow(dead_code))]
    fn edits(m: &Memory) -> Vec<String> {
        all(&m.ledger(&Scope::Project("p1".into()), false).unwrap())
            .into_iter()
            .filter(|r| r.type_ == "file.edited")
            .filter_map(|r| r.cites.first().and_then(|c| c.file_path.clone()))
            .collect()
    }

    #[cfg(unix)]
    #[test]
    fn a_codex_sessions_edit_is_recorded_at_the_next_turn_end() {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let (repo, _git) = repo_with_git(&d);
        std::fs::write(repo.join("before.txt"), "already dirty").unwrap();
        let mut f = facts("s1", false);
        f.agent = "codex".into();
        f.worktree = Some(repo.to_string_lossy().into_owned());
        let m = Memory::new(d.join("data"));
        m.scan_files_baseline(&f);
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::write(repo.join("src/new.rs"), "fn main() {}").unwrap();
        std::fs::write(repo.join("AGENTS.md"), "conduit's").unwrap();
        m.scan_files(&f);
        assert_eq!(edits(&m), vec!["src/new.rs"]);
        m.scan_files(&f);
        assert_eq!(edits(&m).len(), 1, "no change, no new record");
        std::fs::write(repo.join("src/new.rs"), "fn main() { 1; }").unwrap();
        m.scan_files(&f);
        assert_eq!(edits(&m).len(), 2, "a second edit of the same file counts");
        // Claude's edits come from its hooks, never from here.
        let mut c = facts("s2", false);
        c.worktree = f.worktree.clone();
        m.scan_files_baseline(&c);
        std::fs::write(repo.join("src/other.rs"), "x").unwrap();
        m.scan_files(&c);
        assert_eq!(edits(&m).len(), 2);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn a_shared_session_beside_a_private_one_records_no_worktree_edits() {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let (repo, _git) = repo_with_git(&d);
        let mut f = facts("s1", false);
        f.agent = "codex".into();
        f.project_path = repo.to_string_lossy().into_owned();
        f.private_shares_checkout = true;
        let m = Memory::new(d.join("data"));
        m.scan_files_baseline(&f);
        std::fs::write(repo.join("secret-plan.rs"), "x").unwrap();
        m.scan_files(&f);
        assert!(edits(&m).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn the_last_head_seen_survives_a_restart() {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let repo = d.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
                .args(args)
                .current_dir(&repo)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap()
                .status
                .success());
        };
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "start"]);
        let mut f = facts("s1", false);
        f.project_path = repo.to_string_lossy().into_owned();
        Memory::new(d.join("data")).scan_commits(&f);
        git(&[
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "made while Conduit was closed",
        ]);
        let m = Memory::new(d.join("data"));
        m.scan_commits(&f);
        let recs = all(&m.ledger(&Scope::Project("p1".into()), false).unwrap());
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].body, "made while Conduit was closed");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_decision_recorded_in_a_session_is_proposed_approved_and_rendered() {
        // Stage 2 done-when (spec 7): recorded in one session, proposed at its end,
        // approved, on the project's Decisions.md; an edit there is a correction.
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let caller = crate::memory_access::Caller {
            kind: crate::memory_access::CallerKind::Session,
            place: crate::memory_scope::Place {
                session_id: Some("s1".into()),
                project_id: Some("p1".into()),
                profile_id: None,
            },
            private: false,
            phone: false,
            peeked_private: false,
            ..Default::default()
        };
        let f = facts("s1", false);
        let rec = crate::memory_statement::statement(
            &caller,
            Some(&f),
            "decision",
            "Store memory in SQLite",
            &[],
            &[],
            1,
        )
        .unwrap();
        crate::memory_statement::file(&m, &caller, rec, None).unwrap();
        m.session_stopped(f);
        let p = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        let scope = Scope::Project("p1".into());
        crate::memory_propose::accept(&m, &scope, &p.id).unwrap();
        crate::memory_render::render(&m, &scope);
        let v = m.vault(&scope, false).unwrap();
        let page = v.pages_root.join("_conduit/Decisions.md");
        let text = std::fs::read_to_string(&page).unwrap();
        assert!(text.contains("Store memory in SQLite"), "{text}");
        std::fs::write(&page, format!("{text}\n- Use Postgres instead\n")).unwrap();
        let r = crate::memory_render::render(&m, &scope);
        assert_eq!(r.corrections, 1);
        assert!(std::fs::read_to_string(&page)
            .unwrap()
            .contains("Use Postgres instead"));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Forks git; one at a time (the fork/descriptor race `tests/cli_jobs.rs` documents).
    #[cfg_attr(not(unix), allow(dead_code))]
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn two_commits_in_a_turn_are_two_commit_records() {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = tmp();
        let repo = d.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            let ok = std::process::Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
                .args(args)
                .current_dir(&repo)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok, "git {args:?}");
        };
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "start"]);
        let m = Memory::new(d.join("data"));
        let mut f = facts("s1", false);
        f.project_path = repo.to_string_lossy().into_owned();
        m.scan_commits(&f);
        std::fs::write(repo.join("a.txt"), "1").unwrap();
        git(&["add", "a.txt"]);
        git(&["commit", "-q", "-m", "first change"]);
        git(&["commit", "-q", "--allow-empty", "-m", "second change"]);
        m.scan_commits(&f);
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        let recs = all(&l);
        let on_a = l.list(&Query {
            file_path: Some("a.txt".into()),
            limit: 10,
            ..Default::default()
        });
        assert_eq!(on_a.len(), 1);
        assert_eq!(on_a[0].body, "first change");
        let subjects: Vec<_> = recs.iter().map(|r| r.body.as_str()).collect();
        assert_eq!(subjects, vec!["second change", "first change"]);
        assert!(recs.iter().all(|r| r.type_ == "commit.made"));
        // A second look with nothing new adds nothing.
        m.scan_commits(&f);
        assert_eq!(
            all(&m.ledger(&Scope::Project("p1".into()), false).unwrap()).len(),
            2
        );
        let _ = std::fs::remove_dir_all(&d);
    }
}
