//! Keys for the in-app tool servers' addresses.
//!
//! The fleet server (`fleet_mcp.rs`) and the root-chat server (`root_mcp.rs`) used to take
//! the caller's word for who it was: the address carried a session or chat id and nothing
//! else. An id is not a secret -- the phone bridge lists every session id, and `state.json`
//! holds them all -- so anything that could reach loopback could act as any Conductor.
//!
//! Each address now also carries `&key=HMAC-SHA256(install secret, "<scope>:<id>")`, the
//! scheme `machines_mcp.rs` already uses. Derived, not stored: a still-running agent keeps
//! a valid address across a Conduit restart. The scope is part of the message, so a key
//! made for a Conductor is not a key for a root chat of the same id.
//!
//! What this does and does not stop. It stops another user of this computer, a sandboxed
//! app, and any client that only has the port. It does not stop a process running as this
//! user that goes and reads the secret file: nothing short of an OS sandbox does, and such
//! a process can already drive tmux directly.

use std::sync::OnceLock;

use crate::machines::{hmac_sha256, same_key};

/// The install secret's file name inside the data directory.
const SECRET_FILE: &str = "mcp-secret";

/// Scope of a fleet address (`?conductor=<session id>`).
pub const FLEET: &str = "fleet";
/// Scope of a root-chat address (`?rootchat=<chat id>`).
pub const ROOT_CHAT: &str = "rootchat";
/// Scope of a project Lead's addresses (`?lead=<project id>`).
pub const LEAD: &str = "lead";

/// Scopes of the docs server's addresses (`docs_mcp.rs`): a coding session
/// (`?session=`), a root chat (`?chat=`) and the hired agents' engine (`?engine=`).
pub const DOCS: &str = "docs";
pub const DOCS_CHAT: &str = "docs-chat";
pub const DOCS_ENGINE: &str = "docs-engine";

/// Scope of a session's hook key (`/hook?session=<id>&key=…`, `CONDUIT_HOOK_KEY`).
pub const HOOK: &str = "hook";

/// Scope of the key Conduit's own screen watcher posts with. Admitted like a session's
/// key, but it is no proof that the SESSION has one: a session started by an older build
/// has no `CONDUIT_HOOK_KEY`, and its own posts must keep working beside the watcher's.
pub const HOOK_INTERNAL: &str = "hook-internal";

/// Whether `supplied` is `id`'s key under `scope`. No `Origin` rule: the caller has its own.
pub fn matches(scope: &str, id: &str, supplied: Option<&str>) -> bool {
    !id.is_empty() && supplied.is_some_and(|k| same_key(k, &key(scope, id)))
}

/// Whether `s` has the shape of a key `key` makes: 64 lowercase hex digits.
pub fn looks_like_key(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn secret() -> &'static str {
    static SECRET: OnceLock<String> = OnceLock::new();
    SECRET.get_or_init(|| {
        // Unit tests must not write the real data directory.
        if cfg!(test) {
            return "conduit-test-secret-conduit-test-secret".to_string();
        }
        crate::machines::load_secret(&crate::store::data_dir().join(SECRET_FILE))
    })
}

fn key_with(secret: &str, scope: &str, id: &str) -> String {
    let mac = hmac_sha256(secret.as_bytes(), format!("{scope}:{id}").as_bytes());
    mac.iter().map(|b| format!("{b:02x}")).collect()
}

/// The key that goes in the address of `id`'s server of kind `scope`.
pub fn key(scope: &str, id: &str) -> String {
    key_with(secret(), scope, id)
}

/// Every reason a request is turned away before its body is read. `Origin` FIRST, so a
/// web page cannot use the route to test keys; then the id and its key. The status code
/// to answer with on refusal.
pub fn admit(has_origin: bool, scope: &str, id: &str, supplied: Option<&str>) -> Result<(), u16> {
    if has_origin {
        return Err(403);
    }
    let Some(supplied) = supplied else {
        return Err(401);
    };
    if id.is_empty() || !same_key(supplied, &key(scope, id)) {
        return Err(401);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hook_key_is_the_sessions_own_and_no_other_scope() {
        let k = key(HOOK, "s1");
        assert!(matches(HOOK, "s1", Some(&k)));
        assert!(!matches(HOOK, "s2", Some(&k)));
        assert!(!matches(HOOK_INTERNAL, "s1", Some(&k)));
        assert!(!matches("fleet", "s1", Some(&k)));
        assert!(!matches(HOOK, "s1", Some("")));
        assert!(!matches(HOOK, "s1", None));
        assert!(!matches(HOOK, "", Some(&key(HOOK, ""))));
    }

    #[test]
    fn a_key_is_bound_to_its_id_and_its_scope() {
        let k = key(FLEET, "s1");
        assert_eq!(k.len(), 64);
        assert_eq!(k, key(FLEET, "s1"), "derived, so stable");
        assert_ne!(k, key(FLEET, "s2"));
        assert_ne!(k, key(ROOT_CHAT, "s1"), "a Conductor's key is not a chat's");
        assert_ne!(k, key_with("another install", FLEET, "s1"));
    }

    #[test]
    fn a_request_is_admitted_only_with_the_right_key_and_no_origin() {
        let k = key(FLEET, "s1");
        assert_eq!(admit(false, FLEET, "s1", Some(&k)), Ok(()));
        // A browser page is refused before the key is looked at, right key or not.
        assert_eq!(admit(true, FLEET, "s1", Some(&k)), Err(403));
        assert_eq!(admit(true, FLEET, "s1", None), Err(403));
        assert_eq!(admit(false, FLEET, "s1", None), Err(401));
        assert_eq!(admit(false, FLEET, "s1", Some("")), Err(401));
        assert_eq!(admit(false, FLEET, "s2", Some(&k)), Err(401));
        assert_eq!(admit(false, ROOT_CHAT, "s1", Some(&k)), Err(401));
        // No id is nobody, even with the key an empty id would get.
        assert_eq!(admit(false, FLEET, "", Some(&key(FLEET, ""))), Err(401));
    }

    #[test]
    fn a_leads_key_is_not_a_conductors() {
        assert_ne!(key(LEAD, "p1"), key(FLEET, "p1"));
        assert_ne!(key(LEAD, "p1"), key(ROOT_CHAT, "p1"));
        assert_eq!(admit(false, LEAD, "p1", Some(&key(FLEET, "p1"))), Err(401));
    }
}
