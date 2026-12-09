//! The approved skills of a full-access plugin, written as a generated Claude plugin
//! under `<dataDir>/plugin-agent/<id>/`. Only the bytes that were hashed at approval
//! are written, never a re-read of the plugin folder. Skill text is never logged.

use crate::plugins::{is_valid_id, PluginManifest};
use std::path::{Path, PathBuf};

fn base_dir() -> PathBuf {
    crate::store::data_dir().join("plugin-agent")
}

fn snapshot_dir_in(base: &Path, id: &str) -> PathBuf {
    base.join(id)
}

/// `<dataDir>/plugin-agent/<id>/`. (First reader arrives with the session spawn wiring.)
#[allow(dead_code)]
pub fn snapshot_dir(id: &str) -> PathBuf {
    snapshot_dir_in(&base_dir(), id)
}

/// Write the snapshot of `skills` into a fresh sibling directory, then swap it in.
/// With no skills the snapshot directory is removed.
pub fn write_snapshot(
    id: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<(), String> {
    write_snapshot_in(&base_dir(), id, m, skills)
}

pub fn remove_snapshot(id: &str) {
    remove_snapshot_in(&base_dir(), id);
}

fn remove_snapshot_in(base: &Path, id: &str) {
    if is_valid_id(id) {
        let _ = std::fs::remove_dir_all(snapshot_dir_in(base, id));
    }
}

fn write_snapshot_in(
    base: &Path,
    id: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<(), String> {
    if !is_valid_id(id) {
        return Err("invalid plugin id".into());
    }
    if skills.is_empty() {
        remove_snapshot_in(base, id);
        return Ok(());
    }
    std::fs::create_dir_all(base).map_err(|e| e.to_string())?;
    let target = snapshot_dir_in(base, id);
    let fresh = base.join(format!(".{id}.new-{}", uuid::Uuid::new_v4()));
    let build = || -> Result<(), String> {
        std::fs::create_dir_all(fresh.join(".claude-plugin")).map_err(|e| e.to_string())?;
        let meta = serde_json::json!({
            "name": format!("conduit-plugin-{id}"),
            "version": m.version,
            "description": m.description,
        });
        std::fs::write(
            fresh.join(".claude-plugin").join("plugin.json"),
            serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        for (name, bytes) in skills {
            let d = fresh.join("skills").join(name);
            std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
            std::fs::write(d.join("SKILL.md"), bytes).map_err(|e| e.to_string())?;
        }
        Ok(())
    };
    if let Err(e) = build() {
        let _ = std::fs::remove_dir_all(&fresh);
        return Err(e);
    }
    let _ = std::fs::remove_dir_all(&target);
    std::fs::rename(&fresh, &target).map_err(|e| {
        let _ = std::fs::remove_dir_all(&fresh);
        e.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> PluginManifest {
        crate::plugins::parse_manifest(
            r#"{"id":"hello","name":"H","version":"1.2.3","description":"d","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}"#,
        )
        .unwrap()
    }

    fn base() -> PathBuf {
        std::env::temp_dir().join(format!("conduit-plugin-agent-{}", uuid::Uuid::new_v4()))
    }

    fn files(dir: &Path) -> Vec<String> {
        fn walk(d: &Path, root: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, root, out);
                } else {
                    out.push(
                        p.strip_prefix(root)
                            .unwrap()
                            .to_string_lossy()
                            .replace('\\', "/"),
                    );
                }
            }
        }
        let mut v = Vec::new();
        walk(dir, dir, &mut v);
        v.sort();
        v
    }

    #[test]
    fn snapshot_holds_exactly_the_approved_skills() {
        let b = base();
        let skills = vec![
            ("a".to_string(), b"AA".to_vec()),
            ("b".to_string(), b"BB".to_vec()),
        ];
        write_snapshot_in(&b, "hello", &manifest(), &skills).unwrap();
        let d = snapshot_dir_in(&b, "hello");
        let meta: serde_json::Value =
            serde_json::from_slice(&std::fs::read(d.join(".claude-plugin/plugin.json")).unwrap())
                .unwrap();
        assert_eq!(meta["name"], "conduit-plugin-hello");
        assert_eq!(meta["version"], "1.2.3");
        assert_eq!(std::fs::read(d.join("skills/a/SKILL.md")).unwrap(), b"AA");
        assert_eq!(std::fs::read(d.join("skills/b/SKILL.md")).unwrap(), b"BB");
        assert_eq!(
            files(&d),
            vec![
                ".claude-plugin/plugin.json",
                "skills/a/SKILL.md",
                "skills/b/SKILL.md"
            ]
        );
        // no leftover sibling staging directory
        assert_eq!(std::fs::read_dir(&b).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn a_new_snapshot_replaces_the_old_one_whole() {
        let b = base();
        let a = ("a".to_string(), b"A".to_vec());
        let bb = ("b".to_string(), b"B".to_vec());
        write_snapshot_in(&b, "hello", &manifest(), &[a.clone(), bb]).unwrap();
        write_snapshot_in(&b, "hello", &manifest(), &[a]).unwrap();
        let d = snapshot_dir_in(&b, "hello");
        assert!(d.join("skills/a").exists());
        assert!(!d.join("skills/b").exists());
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn no_skills_removes_the_snapshot() {
        let b = base();
        write_snapshot_in(&b, "hello", &manifest(), &[("a".into(), b"A".to_vec())]).unwrap();
        write_snapshot_in(&b, "hello", &manifest(), &[]).unwrap();
        assert!(!snapshot_dir_in(&b, "hello").exists());
        let _ = std::fs::remove_dir_all(&b);
    }
}
