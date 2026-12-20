//! Documents a person drops in a vault become records (memory stage 6, design D2 and 6.9):
//! one `document` of type `source` per file content, its pages indexed for search, and
//! `source.moved` / `source.gone` events as it moves, leaves and comes back. Only the
//! vault's own folders are walked: never `_conduit/`, a dot folder, another scope's vault
//! nested inside it, Conduit's data folder or a private session's worktree.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::memory::Memory;
use crate::memory_scope::Scope;
use crate::memory_text::{Extracted, IngestKind};

/// A file must be unchanged this long before it is read (an editor or a sync may still be
/// writing it).
pub const SETTLE_SECS: i64 = 10;
/// New files read per pass; the rest wait for the next one.
pub const INGEST_FILES_PER_PASS: usize = 50;
/// Above this a file is recorded by name and hash only.
pub const INGEST_FILE_MAX: u64 = 25 * 1024 * 1024;
/// How often the background pass runs.
pub const INGEST_EVERY_SECS: u64 = 300;
/// A page's excerpt on the source page and in search answers.
pub const EXCERPT_CHARS: usize = 200;
/// Documents read by the model per pass, at most.
pub const ENRICH_PER_PASS: usize = 3;

pub const STATE_FILE: &str = "ingest-state.json";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct DocState {
    id: String,
    paths: Vec<String>,
    gone: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct FileSeen {
    size: u64,
    mtime_ms: f64,
    hash: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct State {
    /// File hash → its document and where it is.
    docs: BTreeMap<String, DocState>,
    /// Hashes whose document was purged: never read in again while the file stays.
    purged: BTreeSet<String>,
    /// Path → what it held when last hashed, so an unchanged file is not hashed again.
    files: BTreeMap<String, FileSeen>,
    /// Documents already read into proposed statements.
    enriched: BTreeSet<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub added: usize,
    pub moved: usize,
    pub gone: usize,
    pub superseded: usize,
}

impl Report {
    fn changed(&self) -> bool {
        self.added + self.moved + self.gone + self.superseded > 0
    }
}

pub type Extract<'a> = &'a (dyn Fn(&Path, IngestKind) -> Extracted + Sync);

/// A vault-relative path that is never read in: `_conduit` at any depth, or a dot segment.
pub fn skipped(rel: &str) -> bool {
    rel.split('/')
        .any(|seg| seg == "_conduit" || seg.starts_with('.'))
}

/// Whether a scope's vault may be walked. A root inside Conduit's data folder only when it
/// is a scope's own vault Conduit made under `memory/scopes/`; never a private compartment.
pub fn walkable(root: &Path, data_dir: &Path, created: bool) -> bool {
    let (Ok(root), Ok(data)) = (root.canonicalize(), data_dir.canonicalize()) else {
        return false;
    };
    if root.starts_with(&data) {
        return created && root.starts_with(data.join("memory").join("scopes"));
    }
    true
}

/// One pass over a scope's vault. `exclude` holds folders never to read (other scopes'
/// vaults inside this one, private worktrees); Conduit's data folder is always left out.
pub fn pass(
    memory: &Arc<Memory>,
    scope: &Scope,
    exclude: &[PathBuf],
    extract: Extract,
    now_ms: i64,
) -> Report {
    pass_with(
        memory,
        scope,
        exclude,
        extract,
        now_ms,
        INGEST_FILES_PER_PASS,
    )
}

fn pass_with(
    memory: &Arc<Memory>,
    scope: &Scope,
    exclude: &[PathBuf],
    extract: Extract,
    now_ms: i64,
    limit: usize,
) -> Report {
    use crate::memory_store::{Class, Integrity, NewRecord, Origin, Privacy};
    let mut report = Report::default();
    if matches!(scope, Scope::Session(_) | Scope::Agent(_)) {
        return report;
    }
    let Some(v) = memory.vault(scope, false) else {
        return report;
    };
    let created = v.kind == crate::memory_vault::VaultKind::Created;
    let data_dir = memory.data_dir().to_path_buf();
    if !walkable(&v.root, &data_dir, created) {
        return report;
    }
    let Some(ledger) = memory.ledger(scope, false) else {
        return report;
    };
    let Ok(root) = v.root.canonicalize() else {
        return report;
    };
    // Folders never read: the caller's, and Conduit's data folder when this vault holds it.
    let mut never: Vec<PathBuf> = exclude
        .iter()
        .filter_map(|p| p.canonicalize().ok())
        .collect();
    if let Ok(data) = data_dir.canonicalize() {
        if !root.starts_with(&data) {
            never.push(data);
        }
    }
    let state_file = v.state_dir.join(STATE_FILE);
    let mut state: State = std::fs::read(&state_file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let before = state.clone();

    // What is in the vault now: file hash -> paths.
    let ignore = crate::vault::read_obsidian_settings(&root).user_ignore_filters;
    let (stats, _) = crate::vault_index::walk(&root, &ignore);
    let mut current: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut kinds: BTreeMap<String, (IngestKind, u64)> = BTreeMap::new();
    let mut files: BTreeMap<String, FileSeen> = BTreeMap::new();
    for st in stats {
        let rel = st.path.clone();
        let name = rel.rsplit('/').next().unwrap_or(&rel);
        let Some(kind) = crate::memory_text::ingest_kind(name) else {
            continue;
        };
        if !st.downloaded || skipped(&rel) {
            continue;
        }
        let abs = root.join(&rel);
        match abs.canonicalize() {
            Ok(c) if !never.iter().any(|n| c.starts_with(n)) => {}
            _ => continue,
        }
        let seen = state.files.get(&rel);
        if now_ms - (st.mtime_ms as i64) < SETTLE_SECS * 1000 {
            // Still being written: it keeps whatever it held last time.
            if let Some(f) = seen {
                current.entry(f.hash.clone()).or_default().push(rel.clone());
                files.insert(rel, f.clone());
            }
            continue;
        }
        let hash = match seen {
            Some(f) if f.size == st.size && f.mtime_ms == st.mtime_ms => f.hash.clone(),
            _ => match hash_file(&abs) {
                Some(h) => h,
                None => continue,
            },
        };
        files.insert(
            rel.clone(),
            FileSeen {
                size: st.size,
                mtime_ms: st.mtime_ms,
                hash: hash.clone(),
            },
        );
        kinds.insert(hash.clone(), (kind, st.size));
        current.entry(hash).or_default().push(rel);
    }
    for paths in current.values_mut() {
        paths.sort();
        paths.dedup();
    }
    state.files = files;

    // A document the person purged is never read in again while its file stays.
    let purged: Vec<String> = state
        .docs
        .iter()
        .filter(|(_, d)| ledger.is_purged(&d.id))
        .map(|(h, _)| h.clone())
        .collect();
    for h in purged {
        state.docs.remove(&h);
        state.purged.insert(h);
    }
    let was_at: BTreeMap<String, String> = state
        .docs
        .iter()
        .filter(|(_, d)| !d.gone)
        .flat_map(|(h, d)| d.paths.iter().map(move |p| (p.clone(), h.clone())))
        .collect();
    let origin = || Origin {
        kind: "vault".into(),
        id: None,
        agent: None,
        parent_session: None,
    };
    let event = |type_: &str, name: &str, doc: &str, paths: &[String]| NewRecord {
        kind: "event".into(),
        type_: type_.into(),
        body: name.into(),
        data: serde_json::json!({ "paths": paths }),
        privacy: Privacy::Shared,
        class: Class::Found,
        integrity: Integrity::System,
        origin: origin(),
        recorded_at: now_ms,
        valid_from: None,
        supersedes: None,
        retracts: None,
        cites: Vec::new(),
        links: vec![("source".into(), doc.into())],
    };

    // New contents.
    let mut taken = 0;
    for (hash, paths) in &current {
        if state.docs.contains_key(hash) || state.purged.contains(hash) {
            continue;
        }
        if taken >= limit {
            break;
        }
        taken += 1;
        let rel = &paths[0];
        let name = rel.rsplit('/').next().unwrap_or(rel).to_string();
        let (kind, size) = kinds.get(hash).copied().unwrap_or((IngestKind::Pdf, 0));
        // The same path held other bytes before: this replaces that document.
        let replaces = paths
            .iter()
            .filter_map(|p| was_at.get(p))
            .find(|h| !current.contains_key(*h))
            .cloned();
        let got = if size <= INGEST_FILE_MAX {
            extract(&root.join(rel), kind)
        } else {
            Extracted {
                pages: Vec::new(),
                note: Some("too large to read".into()),
            }
        };
        let mut data = serde_json::json!({
            "name": name,
            "hash": hash,
            "bytes": size,
            "paths": paths,
            "pages": got.pages.iter().enumerate().map(|(i, p)| serde_json::json!({
                "n": i + 1,
                "excerpt": excerpt(p),
            })).collect::<Vec<_>>(),
        });
        if let Some(note) = &got.note {
            data["note"] = serde_json::json!(note);
        }
        let text = serde_json::to_vec(&got.pages).unwrap_or_default();
        let kept = !got.pages.is_empty() && text.len() <= crate::memory::BLOB_MAX_BYTES;
        if kept {
            match ledger.put_blob(&text) {
                Ok(h) => data["text"] = serde_json::json!(h),
                Err(_) => continue,
            }
        } else if !got.pages.is_empty() {
            data["note"] = serde_json::json!("too long to keep its text");
        }
        let rec = NewRecord {
            kind: "document".into(),
            type_: "source".into(),
            body: name,
            data,
            privacy: Privacy::Shared,
            class: Class::Found,
            integrity: Integrity::External,
            origin: origin(),
            recorded_at: now_ms,
            valid_from: None,
            supersedes: replaces
                .as_ref()
                .and_then(|h| state.docs.get(h))
                .map(|d| d.id.clone()),
            retracts: None,
            cites: Vec::new(),
            links: Vec::new(),
        };
        let Ok(id) = ledger.append(&rec) else {
            continue;
        };
        if kept {
            let _ = ledger.index_pages(&id, &got.pages);
        }
        report.added += 1;
        if let Some(old) = replaces.and_then(|h| state.docs.get_mut(&h)) {
            old.gone = true;
            old.paths.clear();
            report.superseded += 1;
        }
        state.docs.insert(
            hash.clone(),
            DocState {
                id,
                paths: paths.clone(),
                gone: false,
            },
        );
    }

    // Known contents that moved, left or came back.
    let name_of = |id: &str| ledger.get(id).map(|r| r.body).unwrap_or_default();
    for (hash, doc) in state.docs.iter_mut() {
        match current.get(hash) {
            Some(paths)
                if (doc.gone || &doc.paths != paths)
                    && ledger
                        .append(&event("source.moved", &name_of(&doc.id), &doc.id, paths))
                        .is_ok() =>
            {
                doc.gone = false;
                doc.paths = paths.clone();
                report.moved += 1;
            }
            None if !doc.gone
                && ledger
                    .append(&event(
                        "source.gone",
                        &name_of(&doc.id),
                        &doc.id,
                        &doc.paths,
                    ))
                    .is_ok() =>
            {
                doc.gone = true;
                doc.paths.clear();
                report.gone += 1;
            }
            _ => {}
        }
    }

    if state != before {
        if let Ok(bytes) = serde_json::to_vec(&state) {
            let _ = std::fs::create_dir_all(&v.state_dir);
            let _ = crate::machines::write_private(&state_file, &bytes, 0o600);
        }
    }
    if report.changed() {
        memory.after_change(scope.clone());
    }
    report
}

/// Read new documents into proposed statements, when the person switched it on for this
/// scope: only documents read in since then, at most `ENRICH_PER_PASS`, each once. Every
/// statement cites its pages and the document (`source_id`); the proposal carries the
/// document, so purging it takes the proposal too, and waits for the person (an extracted
/// item is never accepted by itself). Answers how many documents were read.
pub fn enrich(
    memory: &Arc<Memory>,
    scope: &Scope,
    model: &dyn crate::memory_extract::Model,
) -> usize {
    use crate::memory_extract::{chunks_from_start, document_lines, parse, prompt_document};
    use crate::memory_store::{Cite, Class, Integrity, NewRecord, Origin, Privacy};
    let Some(since) = memory
        .settings()
        .scopes
        .get(&scope.key())
        .and_then(|s| s.enrich_since)
    else {
        return 0;
    };
    let (Some(v), Some(ledger)) = (memory.vault(scope, false), memory.ledger(scope, false)) else {
        return 0;
    };
    let state_file = v.state_dir.join(STATE_FILE);
    let mut state: State = std::fs::read(&state_file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let waiting: Vec<String> = state
        .docs
        .values()
        .filter(|d| !d.gone && !state.enriched.contains(&d.id))
        .map(|d| d.id.clone())
        .collect();
    let mut read = 0;
    for id in waiting {
        if read >= ENRICH_PER_PASS {
            break;
        }
        let Some(doc) = ledger.get(&id) else {
            continue;
        };
        if doc.recorded_at < since {
            continue;
        }
        let lines = document_lines(&ledger.pages_of(&doc));
        let mut items = Vec::new();
        let mut answered = true;
        for chunk in chunks_from_start(&lines) {
            let Ok(answer) = model.complete(&prompt_document(&chunk)) else {
                answered = false;
                break;
            };
            for e in parse(&answer, &chunk) {
                let mut data = serde_json::json!({ "extractor": model.name() });
                if let Some(s) = &e.subject {
                    data["subject"] = serde_json::json!(s);
                }
                let mut pages = e.lines.clone();
                pages.sort();
                pages.dedup();
                items.push(NewRecord {
                    kind: "statement".into(),
                    type_: e.type_,
                    body: e.body,
                    data,
                    privacy: Privacy::Shared,
                    class: Class::Model,
                    integrity: Integrity::External,
                    origin: Origin {
                        kind: "vault".into(),
                        id: None,
                        agent: None,
                        parent_session: None,
                    },
                    recorded_at: doc.recorded_at,
                    valid_from: None,
                    supersedes: None,
                    retracts: None,
                    cites: pages
                        .into_iter()
                        .map(|n| Cite {
                            source_id: Some(id.clone()),
                            locator: Some(format!("page:{n}")),
                            ..Default::default()
                        })
                        .collect(),
                    links: Vec::new(),
                });
            }
        }
        read += 1;
        if !answered {
            // Tried again at the next pass; it still counts against this one.
            continue;
        }
        if !items.is_empty() {
            let _ = crate::memory_propose::propose(
                memory,
                scope,
                "vault",
                "statements",
                items,
                &[(ledger.clone(), id.clone())],
            );
        }
        state.enriched.insert(id);
    }
    if read > 0 {
        if let Ok(bytes) = serde_json::to_vec(&state) {
            let _ = crate::machines::write_private(&state_file, &bytes, 0o600);
        }
        memory.after_change(scope.clone());
    }
    read
}

/// For each scope, the folders it never reads: every OTHER scope's vault that sits inside
/// its own (an enclosing or unrelated one is not in the walk anyway; the same folder is
/// shared) and every private session's worktree. Pure.
pub fn excludes(roots: &[(Scope, PathBuf)], private: &[PathBuf]) -> Vec<(Scope, Vec<PathBuf>)> {
    roots
        .iter()
        .map(|(scope, root)| {
            let mut never: Vec<PathBuf> = roots
                .iter()
                .filter(|(s, r)| s != scope && r != root && r.starts_with(root))
                .map(|(_, r)| r.clone())
                .collect();
            never.extend(private.iter().cloned());
            never.sort();
            never.dedup();
            (scope.clone(), never)
        })
        .collect()
}

/// The background pass (started from `setup`, never under test): every scope `gather`
/// names (global, profiles, projects), at start and every `INGEST_EVERY_SECS`. `gather`
/// also returns the private sessions' worktrees, read afresh each time.
pub fn start_loop(
    memory: Arc<Memory>,
    gather: impl Fn() -> (Vec<Scope>, Vec<PathBuf>) + Send + 'static,
) {
    if cfg!(test) {
        return;
    }
    std::thread::spawn(move || loop {
        let (scopes, private) = gather();
        let roots: Vec<(Scope, PathBuf)> = scopes
            .into_iter()
            .filter_map(|s| memory.vault(&s, false).map(|v| (s, v.root)))
            .collect();
        for (scope, never) in excludes(&roots, &private) {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            pass(
                &memory,
                &scope,
                &never,
                &crate::memory_text::extract_in_child,
                now,
            );
            let model = crate::memory_extract::ClaudeHaiku {
                scratch: memory
                    .data_dir()
                    .join("memory")
                    .join("tmp")
                    .join(uuid::Uuid::new_v4().simple().to_string()),
                config_dir: None,
            };
            enrich(&memory, &scope, &model);
            let _ = std::fs::remove_dir_all(&model.scratch);
        }
        std::thread::sleep(std::time::Duration::from_secs(INGEST_EVERY_SECS));
    });
}

/// A page's start, on one line, without anything that looks like a secret.
fn excerpt(page: &str) -> String {
    let one: String = page.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = one.chars().take(EXCERPT_CHARS).collect();
    crate::memory_import::safe_excerpt(&cut)
}

/// SHA-256 of a file, read in pieces.
fn hash_file(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory_text::{extract, tests::pdf};
    use std::time::{Duration, SystemTime};

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("ingest-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn local(p: &Path, k: IngestKind) -> Extracted {
        extract(k, &std::fs::read(p).unwrap())
    }

    /// Write a file and age it past the settle time.
    fn put(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
        age(path);
    }

    fn age(path: &Path) {
        let f = std::fs::File::options().write(true).open(path).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(60))
            .unwrap();
    }

    fn now() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    }

    fn setup() -> (PathBuf, Arc<Memory>, Scope, PathBuf) {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let scope = Scope::Project("p1".into());
        let root = m.vault(&scope, false).unwrap().root;
        (d, m, scope, root)
    }

    fn sources(m: &Memory, scope: &Scope) -> Vec<crate::memory_store::Record> {
        m.ledger(scope, false)
            .unwrap()
            .list(&crate::memory_store::Query {
                types: vec!["source".into(), "source.moved".into(), "source.gone".into()],
                limit: usize::MAX,
                ..Default::default()
            })
    }

    #[test]
    fn a_dropped_pdf_becomes_one_document_with_its_pages_and_nothing_else_is_read() {
        let (d, m, scope, root) = setup();
        let ex = root.join("other-scope");
        put(
            &root.join("Report.pdf"),
            &pdf(&["intro words", "the PAGETWOWORD"]),
        );
        put(&root.join("note.md"), b"# a note");
        put(&root.join("_conduit/x.pdf"), &pdf(&["pagesword"]));
        put(&root.join("deep/_conduit/z.pdf"), &pdf(&["pagesword"]));
        put(&root.join(".hidden/y.pdf"), &pdf(&["pagesword"]));
        put(&ex.join("w.pdf"), &pdf(&["pagesword"]));
        let r = pass(&m, &scope, std::slice::from_ref(&ex), &local, now());
        assert_eq!(r.added, 1, "{r:?}");
        let docs = sources(&m, &scope);
        assert_eq!(docs.len(), 1);
        let doc = &docs[0];
        assert_eq!(
            (doc.kind.as_str(), doc.body.as_str()),
            ("document", "Report.pdf")
        );
        assert_eq!(doc.data["pages"].as_array().unwrap().len(), 2);
        let l = m.ledger(&scope, false).unwrap();
        let hits = l.search_pages("PAGETWOWORD", 5);
        assert_eq!((hits[0].0.id.clone(), hits[0].2), (doc.id.clone(), Some(2)));
        assert!(l.search_pages("pagesword", 5).is_empty());
        // A second pass finds nothing new and appends nothing.
        assert!(!pass(&m, &scope, &[ex], &local, now()).changed());
        assert_eq!(sources(&m, &scope).len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_file_still_being_written_waits() {
        let (d, m, scope, root) = setup();
        let p = root.join("Fresh.pdf");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(&p, pdf(&["fresh"])).unwrap();
        assert_eq!(pass(&m, &scope, &[], &local, now()).added, 0);
        age(&p);
        assert_eq!(pass(&m, &scope, &[], &local, now()).added, 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_move_a_removal_and_a_return_are_recorded_against_the_same_document() {
        let (d, m, scope, root) = setup();
        put(&root.join("a/Plan.pdf"), &pdf(&["plan"]));
        pass(&m, &scope, &[], &local, now());
        std::fs::create_dir_all(root.join("b")).unwrap();
        std::fs::rename(root.join("a/Plan.pdf"), root.join("b/Plan.pdf")).unwrap();
        assert_eq!(pass(&m, &scope, &[], &local, now()).moved, 1);
        std::fs::remove_file(root.join("b/Plan.pdf")).unwrap();
        assert_eq!(pass(&m, &scope, &[], &local, now()).gone, 1);
        put(&root.join("c/Plan.pdf"), &pdf(&["plan"]));
        let back = pass(&m, &scope, &[], &local, now());
        assert_eq!((back.added, back.moved), (0, 1), "{back:?}");
        let all = sources(&m, &scope);
        let doc = all.iter().find(|r| r.type_ == "source").unwrap();
        let types: Vec<&str> = all.iter().rev().map(|r| r.type_.as_str()).collect();
        assert_eq!(
            types,
            vec!["source", "source.moved", "source.gone", "source.moved"]
        );
        for e in all.iter().filter(|r| r.type_ != "source") {
            assert_eq!(e.links, vec![("source".to_string(), doc.id.clone())]);
        }
        assert_eq!(all[0].data["paths"], serde_json::json!(["c/Plan.pdf"]));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_edit_is_a_new_document_that_replaces_the_old() {
        let (d, m, scope, root) = setup();
        put(&root.join("Budget.pdf"), &pdf(&["first budget"]));
        pass(&m, &scope, &[], &local, now());
        put(&root.join("Budget.pdf"), &pdf(&["second budget"]));
        let r = pass(&m, &scope, &[], &local, now());
        assert_eq!((r.added, r.superseded, r.gone), (1, 1, 0), "{r:?}");
        let docs: Vec<_> = sources(&m, &scope)
            .into_iter()
            .filter(|r| r.type_ == "source")
            .collect();
        assert_eq!(docs[0].supersedes.as_deref(), Some(docs[1].id.as_str()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_purged_document_is_not_read_in_again_while_the_file_stays() {
        let (d, m, scope, root) = setup();
        put(&root.join("Secret.pdf"), &pdf(&["SECRETWORD"]));
        pass(&m, &scope, &[], &local, now());
        let id = sources(&m, &scope)[0].id.clone();
        m.ledger(&scope, false)
            .unwrap()
            .purge(&id, "person", "secret")
            .unwrap();
        assert!(!pass(&m, &scope, &[], &local, now()).changed());
        assert!(sources(&m, &scope).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn only_so_many_new_files_are_read_in_one_pass() {
        let (d, m, scope, root) = setup();
        for i in 0..(INGEST_FILES_PER_PASS + 2) {
            put(
                &root.join(format!("f{i}.pdf")),
                &pdf(&[&format!("file number {i}")]),
            );
        }
        assert_eq!(
            pass(&m, &scope, &[], &local, now()).added,
            INGEST_FILES_PER_PASS
        );
        assert_eq!(pass(&m, &scope, &[], &local, now()).added, 2);
        let _ = std::fs::remove_dir_all(&d);
    }

    struct Fake(&'static str, std::sync::atomic::AtomicUsize);
    impl crate::memory_extract::Model for Fake {
        fn complete(&self, _: &str) -> Result<String, String> {
            self.1.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(self.0.into())
        }
        fn name(&self) -> &str {
            "fake"
        }
    }

    #[test]
    fn a_dropped_document_is_read_into_a_waiting_proposal_only_once_switched_on() {
        let (d, m, scope, root) = setup();
        put(&root.join("Old.pdf"), &pdf(&["old policy"]));
        pass(&m, &scope, &[], &local, now());
        let model = Fake(
            r#"{"statements":[{"type":"fact","body":"The budget is set per quarter.","lines":[2]}]}"#,
            Default::default(),
        );
        assert_eq!(enrich(&m, &scope, &model), 0, "off by default");
        m.set_scope(
            &scope,
            &crate::memory_settings::ScopePatch {
                enrich: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            enrich(&m, &scope, &model),
            0,
            "a document from before the switch is not read"
        );
        for i in 0..(ENRICH_PER_PASS + 1) {
            put(
                &root.join(format!("New{i}.pdf")),
                &pdf(&["intro", &format!("budget {i}")]),
            );
        }
        pass(&m, &scope, &[], &local, now() + 1);
        assert_eq!(enrich(&m, &scope, &model), ENRICH_PER_PASS);
        assert_eq!(enrich(&m, &scope, &model), 1);
        assert_eq!(enrich(&m, &scope, &model), 0, "each document is read once");
        let l = m.ledger(&scope, false).unwrap();
        let props = l.list(&crate::memory_store::Query {
            types: vec!["promotion.proposed".into()],
            limit: usize::MAX,
            ..Default::default()
        });
        assert_eq!(props.len(), ENRICH_PER_PASS + 1);
        let p = &props[0];
        let doc = &p.links[0];
        assert_eq!(doc.0, "carries");
        let item = &p.data["items"][0];
        assert_eq!(item["cites"][0]["locator"], "page:2");
        assert_eq!(item["cites"][0]["sourceId"], serde_json::json!(doc.1));
        assert_eq!(item["data"]["extractor"], "fake");
        assert_eq!(item["integrity"], "external");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn each_scope_leaves_out_the_vaults_of_the_others_and_private_worktrees() {
        let roots = vec![
            (Scope::Global, PathBuf::from("/v")),
            (Scope::Project("p1".into()), PathBuf::from("/v/proj")),
            (Scope::Project("p2".into()), PathBuf::from("/v")),
        ];
        let private = vec![PathBuf::from("/v/proj/.wt/s9")];
        let out = excludes(&roots, &private);
        assert_eq!(out.len(), 3);
        assert_eq!(
            out[0].1,
            vec![PathBuf::from("/v/proj"), PathBuf::from("/v/proj/.wt/s9")]
        );
        // A scope never leaves out its own root, even when another scope shares it.
        assert_eq!(out[1].1, vec![PathBuf::from("/v/proj/.wt/s9")]);
        assert_eq!(
            out[2].1,
            vec![PathBuf::from("/v/proj"), PathBuf::from("/v/proj/.wt/s9")]
        );
    }

    #[test]
    fn a_vault_inside_conduits_data_is_walked_only_when_it_is_a_scopes_own() {
        let d = tmp();
        let own = d.join("memory/scopes/project-p1/vault");
        let private = d.join("memory/private/session-s1/vault");
        let outside = tmp();
        for p in [&own, &private] {
            std::fs::create_dir_all(p).unwrap();
        }
        assert!(walkable(&own, &d, true));
        assert!(!walkable(&own, &d, false));
        assert!(!walkable(&private, &d, true));
        assert!(!walkable(&d, &d, true));
        assert!(walkable(&outside, &d, false));
        assert!(skipped("a/_conduit/b.pdf") && skipped(".obsidian/x.pdf") && !skipped("a/b.pdf"));
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn conduits_data_folder_inside_an_attached_vault_is_never_read() {
        let outer = tmp();
        let d = outer.join("conduit-data");
        std::fs::create_dir_all(&d).unwrap();
        let m = Arc::new(Memory::new(d.clone()));
        m.set_global_vault(&outer.to_string_lossy(), false);
        put(
            &d.join("memory/private/session-s1/vault/Sealed.pdf"),
            &pdf(&["SEALEDWORD"]),
        );
        put(&outer.join("Open.pdf"), &pdf(&["openword"]));
        assert_eq!(pass(&m, &Scope::Global, &[], &local, now()).added, 1);
        assert!(m
            .ledger(&Scope::Global, false)
            .unwrap()
            .search_pages("SEALEDWORD", 5)
            .is_empty());
        let _ = std::fs::remove_dir_all(&outer);
    }
}
