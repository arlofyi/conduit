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
pub fn vault_status(vault: Vault) -> VaultStatus {
    vault.status()
}

#[tauri::command(async)]
pub fn vault_registered() -> Vec<RegisteredVault> {
    registered_vaults()
}

#[tauri::command(async)]
pub fn vault_attach(path: String, vault: Vault, app: AppHandle) -> Result<VaultStatus, String> {
    let status = vault.attach(&path)?;
    let _ = app.emit("vault-changed", Diff::default());
    Ok(status)
}

#[tauri::command(async)]
pub fn vault_create(path: String, vault: Vault, app: AppHandle) -> Result<VaultStatus, String> {
    let status = vault.create(&path)?;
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
    vault: Vault,
    app: AppHandle,
) -> Result<String, String> {
    let root = vault.root()?;
    let created = vault_ops::create_note(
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

#[tauri::command(async)]
pub fn vault_rename(from: String, to: String, vault: Vault, app: AppHandle) -> Result<(), String> {
    vault_ops::rename(&vault.root()?, &from, &to).map_err(|e| e.message())?;
    changed(&app, &vault);
    Ok(())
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
