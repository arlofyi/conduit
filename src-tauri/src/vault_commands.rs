//! The Docs view's Tauri commands. Every one is `(async)`: they stat, read and sometimes
//! walk a whole vault, and a sync command would do that on the UI thread, which also
//! carries every keystroke to every terminal.
//!
//! A vault file is always named by its vault-RELATIVE path. Only `vault_attach` and
//! `vault_create` take an absolute one, because they are what chooses the vault.

use crate::vault::{registered_vaults, ObsidianSettings, RegisteredVault, VaultStatus};
use crate::vault_index::{Diff, VaultIndex};
use crate::vault_ops::{self, NoteRead, SearchHit};
use crate::vault_watch::VaultState;
use base64::Engine;
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

type Vault<'a> = State<'a, Arc<VaultState>>;

/// After Conduit's own change: bring the index up to date now and tell the view, so it
/// never waits a poll to see what it just did.
fn changed(app: &AppHandle, vault: &VaultState) {
    let diff = vault.refresh().unwrap_or_default();
    let _ = app.emit("vault-changed", diff);
}

#[tauri::command(async)]
pub fn vault_status(vault: Vault, memory: State<Arc<crate::memory::Memory>>) -> VaultStatus {
    let status = vault.status();
    // `status` can adopt a registered vault for a person who had none: memory follows.
    if let VaultStatus::Attached { path, .. } = &status {
        memory.adopt_global_vault(path);
    }
    status
}

#[tauri::command(async)]
pub fn vault_registered() -> Vec<RegisteredVault> {
    registered_vaults()
}

#[tauri::command(async)]
pub fn vault_attach(
    path: String,
    vault: Vault,
    memory: State<Arc<crate::memory::Memory>>,
    app: AppHandle,
) -> Result<VaultStatus, String> {
    let status = vault.attach(&path)?;
    if let VaultStatus::Attached { path, .. } = &status {
        memory.set_global_vault(path, false);
    }
    let _ = app.emit("vault-changed", Diff::default());
    Ok(status)
}

#[tauri::command(async)]
pub fn vault_create(
    path: String,
    vault: Vault,
    memory: State<Arc<crate::memory::Memory>>,
    app: AppHandle,
) -> Result<VaultStatus, String> {
    let status = vault.create(&path)?;
    if let VaultStatus::Attached { path, .. } = &status {
        memory.set_global_vault(path, true);
    }
    let _ = app.emit("vault-changed", Diff::default());
    Ok(status)
}

#[tauri::command(async)]
pub fn vault_index(vault: Vault) -> VaultIndex {
    vault.index().as_ref().clone()
}

#[tauri::command(async)]
pub fn vault_settings(vault: Vault) -> ObsidianSettings {
    vault.settings()
}

/// Which agents may use the vault (Settings → Docs → Agents).
#[tauri::command(async)]
pub fn vault_agent_access(vault: Vault) -> crate::docs_access::AgentAccess {
    vault.agent_access()
}

#[tauri::command(async)]
pub fn vault_set_agent_access(
    access: crate::docs_access::AgentAccess,
    vault: Vault,
    memory: State<Arc<crate::memory::Memory>>,
) -> Result<(), String> {
    let hired = access.hired_agents;
    memory.set_global_readers(&access);
    vault.set_agent_access(access)?;
    // The hired agents' engine reads what it may do from its endpoint file.
    crate::docs_mcp::publish_endpoint(&crate::store::data_dir(), hired);
    Ok(())
}

/// What agents wrote in this vault, newest first (Settings → Docs → Agents).
#[tauri::command(async)]
pub fn vault_agent_log(
    vault: Vault,
    journal: State<Arc<crate::docs_journal::Journal>>,
) -> Vec<crate::docs_journal::Entry> {
    let _ = vault.root_or_load();
    match vault.saved_root() {
        Ok(root) => journal.list(&root),
        Err(_) => Vec::new(),
    }
}

/// Put back the text a note had before one agent write. The text there now is kept in
/// turn, so a restore can itself be undone.
#[tauri::command(async)]
pub fn vault_agent_restore(
    id: String,
    vault: Vault,
    journal: State<Arc<crate::docs_journal::Journal>>,
    app: AppHandle,
) -> Result<String, String> {
    let path = crate::docs_journal::restore(&vault.saved_root()?, &journal, &id)?;
    changed(&app, &vault);
    Ok(path)
}

#[tauri::command(async)]
pub fn vault_set_visible(visible: bool, vault: Vault) {
    vault.set_visible(visible);
}

#[tauri::command(async)]
pub fn vault_refresh(vault: Vault) {
    vault.wake();
}

#[tauri::command(async)]
pub fn vault_read(path: String, vault: Vault) -> Result<NoteRead, String> {
    vault_ops::read_note(&vault.root()?, &path).map_err(|e| e.message())
}

#[tauri::command(async)]
pub fn vault_create_note(
    folder: Option<String>,
    active_note: Option<String>,
    // An empty canvas instead of an empty note.
    canvas: Option<bool>,
    vault: Vault,
    app: AppHandle,
) -> Result<String, String> {
    let root = vault.root()?;
    let create = if canvas == Some(true) {
        vault_ops::create_canvas
    } else {
        vault_ops::create_note
    };
    let created = create(
        &root,
        folder.as_deref(),
        &vault.settings(),
        active_note.as_deref(),
    )
    .map_err(|e| e.message())?;
    changed(&app, &vault);
    Ok(created)
}

#[tauri::command(async)]
pub fn vault_create_folder(path: String, vault: Vault, app: AppHandle) -> Result<(), String> {
    vault_ops::create_folder(&vault.root()?, &path).map_err(|e| e.message())?;
    changed(&app, &vault);
    Ok(())
}

/// Rename or move a note or folder. With `updateLinks`, the links that pointed at it are
/// rewritten to follow; the report says how many, and which notes were left alone
/// because they changed underneath.
#[tauri::command(async)]
pub fn vault_rename(
    from: String,
    to: String,
    update_links: Option<bool>,
    vault: Vault,
    app: AppHandle,
) -> Result<crate::vault_links::RenameReport, String> {
    let root = vault.root()?;
    // The index from BEFORE the move is what says which links pointed at the note.
    vault.refresh();
    let before = vault.index();
    vault_ops::rename(&root, &from, &to).map_err(|e| e.message())?;
    let mut report = crate::vault_links::RenameReport::default();
    if update_links.unwrap_or(false) {
        vault.refresh();
        let after = vault.index();
        let files: Vec<String> = after
            .notes
            .iter()
            .map(|n| n.path.clone())
            .chain(after.files.iter().map(|f| f.path.clone()))
            .collect();
        report = crate::vault_links::update_links(&root, &before, &files, &from, &to);
    }
    changed(&app, &vault);
    Ok(report)
}

#[tauri::command(async)]
pub fn vault_trash(path: String, vault: Vault, app: AppHandle) -> Result<String, String> {
    let to = vault_ops::trash(&vault.root()?, &path).map_err(|e| e.message())?;
    changed(&app, &vault);
    Ok(to)
}

#[tauri::command(async)]
pub fn vault_search(query: String, vault: Vault) -> Result<Vec<SearchHit>, String> {
    let root = vault.root()?;
    let index = vault.index();
    let notes: Vec<String> = index
        .notes
        .iter()
        .filter(|n| n.downloaded)
        .map(|n| n.path.clone())
        .collect();
    Ok(vault_ops::search(&root, &notes, &query))
}

/// Save a note. `expectMtimeMs` + `expectSize` are the stat the text was read at; leave
/// both out only for the user's own "keep mine".
#[tauri::command(async)]
pub fn vault_write(
    path: String,
    content: String,
    expect_mtime_ms: Option<f64>,
    expect_size: Option<u64>,
    vault: Vault,
    app: AppHandle,
) -> Result<vault_ops::WriteOutcome, String> {
    let expect = match (expect_mtime_ms, expect_size) {
        (Some(mtime_ms), Some(size)) => Some(vault_ops::Expect { mtime_ms, size }),
        (None, None) => None,
        _ => return Err("A save needs both halves of the stat it was read at.".into()),
    };
    let outcome = vault_ops::write_note(&vault.root()?, &path, &content, expect.as_ref())
        .map_err(|e| e.message())?;
    if matches!(outcome, vault_ops::WriteOutcome::Saved { .. }) {
        changed(&app, &vault);
    }
    Ok(outcome)
}

#[tauri::command(async)]
pub fn vault_create_named(
    name: String,
    active_note: Option<String>,
    vault: Vault,
    app: AppHandle,
) -> Result<String, String> {
    let created = vault_ops::create_named_note(
        &vault.root()?,
        &name,
        &vault.settings(),
        active_note.as_deref(),
    )
    .map_err(|e| e.message())?;
    changed(&app, &vault);
    Ok(created)
}

/// Save a pasted image beside the vault's other attachments. `stamp` is the paste time
/// as 14 digits (the view has the local clock; Rust checks the shape).
#[tauri::command(async)]
pub fn vault_save_attachment(
    for_note: String,
    ext: String,
    base64: String,
    stamp: String,
    vault: Vault,
    app: AppHandle,
) -> Result<String, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.as_bytes())
        .map_err(|_| "That image could not be read.".to_string())?;
    let saved = vault_ops::save_attachment(
        &vault.root()?,
        &vault.settings(),
        &for_note,
        &ext,
        &bytes,
        &stamp,
    )
    .map_err(|e| e.message())?;
    changed(&app, &vault);
    Ok(saved)
}

#[derive(Serialize)]
pub struct VaultAsset {
    base64: String,
    mime: &'static str,
}

#[tauri::command(async)]
pub fn vault_asset(path: String, vault: Vault) -> Result<VaultAsset, String> {
    let (bytes, mime) = vault_ops::asset(&vault.root()?, &path).map_err(|e| e.message())?;
    Ok(VaultAsset {
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        mime,
    })
}

#[tauri::command(async)]
pub fn vault_download(path: String, vault: Vault) -> Result<(), String> {
    vault_ops::request_download(&vault.root()?, &path)
}

/// The absolute path of a vault entry, for "Reveal in file manager" and "Open in
/// Obsidian". Validated like every other path; the view never builds one itself.
#[tauri::command(async)]
pub fn vault_absolute_path(path: String, vault: Vault) -> Result<String, String> {
    crate::vault_paths::resolve_existing(&vault.root()?, &path)
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| e.message())
}

/// `obsidian://open?path=<percent-encoded absolute path>`. Built here, from a path this
/// module validated, so the view never hands the OS a URI of its own making.
fn obsidian_uri(abs_path: &str) -> String {
    let mut out = String::from("obsidian://open?path=");
    for b in abs_path.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Hand one URI to the OS, as a single argument and never through a shell.
fn open_uri(uri: &str) -> Result<(), String> {
    use std::process::Command;
    #[cfg(windows)]
    let res = {
        use crate::NoWindow;
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", uri])
            .no_window()
            .status()
    };
    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg(uri).status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = Command::new("xdg-open").arg(uri).status();
    match res {
        Ok(s) if s.success() => Ok(()),
        Ok(_) => Err("Nothing on this computer could open that.".into()),
        Err(e) => Err(format!("Could not open it: {e}")),
    }
}

/// Whether a vault file may be handed to the system's default app: the kinds Docs knows
/// (`file_kinds.json`, shared with the window) except notes, which open in Obsidian. Never a
/// script, a launcher or a web page: agents write into this folder.
pub fn opens_in_system_app(path: &str) -> bool {
    static KINDS: std::sync::OnceLock<std::collections::HashMap<String, Vec<String>>> =
        std::sync::OnceLock::new();
    let kinds = KINDS
        .get_or_init(|| serde_json::from_str(include_str!("file_kinds.json")).unwrap_or_default());
    let name = path.rsplit('/').next().unwrap_or(path);
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    if stem.is_empty() {
        return false;
    }
    let ext = ext.to_ascii_lowercase();
    kinds
        .iter()
        .any(|(kind, exts)| kind != "note" && exts.contains(&ext))
}

/// Make a note with this text, never replacing one (the sidecar note beside a file). Never
/// inside Conduit's generated pages.
#[tauri::command(async)]
pub fn vault_create_note_with(
    path: String,
    text: String,
    vault: Vault,
    app: AppHandle,
) -> Result<String, String> {
    let first = path.trim_start_matches('/').split('/').next().unwrap_or("");
    if first
        .trim_end_matches(['.', ' '])
        .eq_ignore_ascii_case(crate::memory_vault::PAGES_DIR)
    {
        return Err("Conduit writes the pages under _conduit itself.".into());
    }
    let made =
        vault_ops::create_note_with(&vault.root()?, &path, &text).map_err(|e| e.message())?;
    changed(&app, &vault);
    Ok(made)
}

/// Open a vault file in the system's default app (Word, Excel, a PDF reader, a player).
#[tauri::command(async)]
pub fn vault_open_in_system_app(path: String, vault: Vault) -> Result<(), String> {
    let abs = system_app_target(&vault.root()?, &path)?;
    open_uri(&abs.to_string_lossy())
}

/// The file to hand to the system app: an allowed kind by its name AND by the name of what
/// it leads to, so a link called `x.pdf` cannot hand the system a script.
fn system_app_target(root: &std::path::Path, path: &str) -> Result<std::path::PathBuf, String> {
    const REFUSED: &str =
        "Conduit does not open that kind of file. Open it from your file manager.";
    if !opens_in_system_app(path) {
        return Err(REFUSED.into());
    }
    let abs = crate::vault_paths::resolve_existing(root, path).map_err(|e| e.message())?;
    let real = std::fs::canonicalize(&abs).map_err(|_| "That file is not there.".to_string())?;
    if !real.is_file() {
        return Err("That is not a file.".into());
    }
    let real_name = real
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !opens_in_system_app(&real_name) {
        return Err(REFUSED.into());
    }
    Ok(real)
}

/// Open a vault entry (or, with an empty path, the vault itself) in Obsidian.
#[tauri::command(async)]
pub fn vault_open_in_obsidian(path: String, vault: Vault) -> Result<(), String> {
    let abs =
        crate::vault_paths::resolve_existing(&vault.root()?, &path).map_err(|e| e.message())?;
    open_uri(&obsidian_uri(&abs.to_string_lossy()))
        .map_err(|_| "Obsidian did not open. Is it installed on this computer?".to_string())
}

/// Open the OS page where the user lets Conduit read their folders. macOS only.
#[tauri::command(async)]
pub fn vault_open_privacy_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        open_uri("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders")
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("This computer has no such settings page.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_link_named_like_a_pdf_to_a_script_is_not_opened() {
        let root = std::env::temp_dir().join(format!("conduit-sysapp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("tools")).unwrap();
        std::fs::write(root.join("tools/setup.command"), "#!/bin/sh\n").unwrap();
        std::fs::write(root.join("Real.pdf"), "%PDF").unwrap();
        std::os::unix::fs::symlink(root.join("tools/setup.command"), root.join("Invoice.pdf"))
            .unwrap();
        assert!(system_app_target(&root, "Invoice.pdf").is_err());
        assert!(system_app_target(&root, "Real.pdf").is_ok());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn obsidian_uri_encodes_everything_that_is_not_plainly_safe() {
        assert_eq!(
            obsidian_uri("/Users/me/My Vault/A & B #1?.md"),
            "obsidian://open?path=%2FUsers%2Fme%2FMy%20Vault%2FA%20%26%20B%20%231%3F.md"
        );
        assert_eq!(
            obsidian_uri("C:\\v\\é.md"),
            "obsidian://open?path=C%3A%5Cv%5C%C3%A9.md"
        );
        assert_eq!(obsidian_uri("a-b_c.d~e"), "obsidian://open?path=a-b_c.d~e");
    }

    #[test]
    fn only_known_kinds_and_office_files_open_in_the_system_app() {
        for p in [
            "d.pdf",
            "w.DOCX",
            "deck.pptx",
            "v.mp4",
            "t.csv",
            "b.canvas",
            "p.png",
        ] {
            assert!(opens_in_system_app(p), "{p}");
        }
        for p in [
            "run.sh",
            "x.desktop",
            "page.html",
            "a.command",
            "tool.jar",
            "Makefile",
            "a.md",
            "x.app",
        ] {
            assert!(!opens_in_system_app(p), "{p}");
        }
    }
}
