//! Keeping links true when a note moves.
//!
//! A rename in Docs moves the file and then rewrites the links that pointed at it, in
//! every note, each in its own style. A link that still resolves after the move (through
//! an alias, or by a name that is still unique) is left exactly as it was written.

use crate::fsops::mtime_ms_of;
use crate::vault_index::{Resolver, VaultIndex};
use crate::vault_ops::{write_note, Expect, WriteOutcome};
use crate::vault_paths::name_of;
use crate::vault_scan::{line_links, Link};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

/// One link to rewrite: the link as the index read it, and what it should now name.
pub struct Rewrite<'a> {
    pub link: &'a Link,
    pub new_target: String,
}

fn is_wikilink(link: &Link) -> bool {
    link.raw.trim_start_matches('!').starts_with("[[")
}

/// A markdown link destination: the characters that would end or confuse it are escaped.
fn encode_destination(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        match c {
            ' ' => out.push_str("%20"),
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            '#' => out.push_str("%23"),
            '%' => out.push_str("%25"),
            c => out.push(c),
        }
    }
    out
}

/// The link, written again in its own style, pointing at `new_target`.
pub fn link_text(link: &Link, new_target: &str) -> String {
    let bang = if link.embed { "!" } else { "" };
    let fragment = match (&link.heading, &link.block) {
        (Some(h), _) => format!("#{h}"),
        (None, Some(b)) => format!("#^{b}"),
        (None, None) => String::new(),
    };
    if is_wikilink(link) {
        let alias = link
            .alias
            .as_ref()
            .map(|a| format!("|{a}"))
            .unwrap_or_default();
        format!("{bang}[[{new_target}{fragment}{alias}]]")
    } else {
        format!(
            "{bang}[{}]({}{fragment})",
            link.alias.as_deref().unwrap_or(""),
            encode_destination(new_target)
        )
    }
}

fn without_md(path: &str) -> &str {
    if path.len() > 3 && path.to_ascii_lowercase().ends_with(".md") {
        &path[..path.len() - 3]
    } else {
        path
    }
}

/// How a wikilink names `new_path`: the bare name when no other file shares it (ignoring
/// case), else the vault path. A note drops `.md`; any other file keeps its extension.
pub fn shortest_target(new_path: &str, files: &[String]) -> String {
    let name = name_of(new_path).to_lowercase();
    let sharing = files
        .iter()
        .filter(|f| name_of(f).to_lowercase() == name)
        .count();
    if sharing <= 1 {
        without_md(name_of(new_path)).to_string()
    } else {
        without_md(new_path).to_string()
    }
}

/// Rewrite the given links in `text`; everything else, line endings included, is kept
/// byte for byte. Returns the new text and how many links changed.
pub fn rewrite_text(text: &str, rewrites: &[Rewrite]) -> (String, usize) {
    if rewrites.is_empty() {
        return (text.to_string(), 0);
    }
    let mut by_line: HashMap<u32, Vec<&Rewrite>> = HashMap::new();
    for r in rewrites {
        by_line.entry(r.link.line).or_default().push(r);
    }
    let mut changed = 0;
    let mut out = String::with_capacity(text.len() + 64);
    for (n, line) in text.split('\n').enumerate() {
        if n > 0 {
            out.push('\n');
        }
        let Some(wanted) = by_line.get(&(n as u32)) else {
            out.push_str(line);
            continue;
        };
        // The scanner counts lines after a BOM is stripped; the BOM itself stays put.
        let (bom, body) = match line.strip_prefix('\u{feff}') {
            Some(rest) if n == 0 => ("\u{feff}", rest),
            _ => ("", line),
        };
        let spans = line_links(body);
        let mut used = vec![false; spans.len()];
        let mut edits: Vec<(usize, usize, String)> = Vec::new();
        for r in wanted {
            // The same raw text may appear twice on a line: take them in order.
            if let Some(i) = spans
                .iter()
                .enumerate()
                .position(|(i, (_, _, l))| !used[i] && l.raw == r.link.raw)
            {
                used[i] = true;
                edits.push((spans[i].0, spans[i].1, link_text(r.link, &r.new_target)));
            }
        }
        edits.sort_by_key(|e| e.0);
        let mut rewritten = String::with_capacity(body.len() + 16);
        let mut at = 0;
        for (from, to, text) in &edits {
            rewritten.push_str(&body[at..*from]);
            rewritten.push_str(text);
            at = *to;
            changed += 1;
        }
        rewritten.push_str(&body[at..]);
        out.push_str(bom);
        out.push_str(&rewritten);
    }
    (out, changed)
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenameReport {
    /// Links rewritten.
    pub links: usize,
    /// Notes those links were in.
    pub notes: usize,
    /// Notes that changed on disk before they could be rewritten, and were left alone.
    pub skipped: Vec<String>,
}

/// After `from` was moved to `to` (a note, an attachment, or a folder): rewrite the links
/// that pointed at it. `before` is the index from before the move; `after_files` is every
/// file in the vault now.
///
/// A link is rewritten only if it resolved to something that moved AND no longer resolves
/// there as written. Each note is saved only if it is still the file the index read; one
/// that another app touched in the meantime is reported, never overwritten.
pub fn update_links(
    root: &Path,
    before: &VaultIndex,
    after_files: &[String],
    from: &str,
    to: &str,
) -> RenameReport {
    let under = format!("{from}/");
    let moved = |path: &str| -> Option<String> {
        if path == from {
            Some(to.to_string())
        } else {
            path.strip_prefix(&under).map(|rest| format!("{to}/{rest}"))
        }
    };
    let aliases: HashMap<String, Vec<String>> = before
        .notes
        .iter()
        .filter(|n| !n.aliases.is_empty())
        .map(|n| {
            (
                moved(&n.path).unwrap_or_else(|| n.path.clone()),
                n.aliases.clone(),
            )
        })
        .collect();
    let resolver = Resolver::new(after_files, &aliases);
    let mut report = RenameReport::default();
    for note in &before.notes {
        let now_at = moved(&note.path).unwrap_or_else(|| note.path.clone());
        let rewrites: Vec<Rewrite> = note
            .links
            .iter()
            .filter(|l| !l.link.target.is_empty())
            .filter_map(|l| {
                let new_path = moved(l.resolved.as_deref()?)?;
                if resolver.resolve(&l.link.target, &now_at).as_deref() == Some(new_path.as_str()) {
                    return None;
                }
                let new_target = if is_wikilink(&l.link) {
                    shortest_target(&new_path, after_files)
                } else {
                    new_path
                };
                Some(Rewrite {
                    link: &l.link,
                    new_target,
                })
            })
            .collect();
        if rewrites.is_empty() {
            continue;
        }
        let file = root.join(&now_at);
        // The note must still be the one the index read; then it is saved against the
        // stat taken here, so a change between this read and the write is also refused.
        let unchanged = fs::metadata(&file)
            .ok()
            .filter(|m| m.len() == note.size && (mtime_ms_of(m) - note.mtime_ms).abs() < 1.0);
        let text = unchanged
            .as_ref()
            .and_then(|_| fs::read(&file).ok())
            .and_then(|b| String::from_utf8(b).ok());
        let (Some(meta), Some(text)) = (unchanged, text) else {
            report.skipped.push(now_at);
            continue;
        };
        let (rewritten, count) = rewrite_text(&text, &rewrites);
        if count == 0 {
            continue;
        }
        let expect = Expect {
            mtime_ms: mtime_ms_of(&meta),
            size: meta.len(),
        };
        match write_note(root, &now_at, &rewritten, Some(&expect)) {
            Ok(WriteOutcome::Saved { .. }) => {
                report.links += count;
                report.notes += 1;
            }
            _ => report.skipped.push(now_at),
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault_index::{build, walk};
    use crate::vault_paths::temp_vault;
    use crate::vault_scan::scan;
    use std::collections::HashSet;
    use std::fs;

    fn link(raw: &str) -> Link {
        scan(raw).links.into_iter().next().expect("one link")
    }

    #[test]
    fn a_rename_rewrites_a_link_stored_as_a_property() {
        let root = temp_vault("proplinks");
        put(&root, "Old.md", "x");
        put(&root, "a.md", "---\nrelated: \"[[Old]]\"\n---\nbody");
        let before = index(&root);
        fs::rename(root.join("Old.md"), root.join("New name.md")).unwrap();
        let after: Vec<String> = vec!["New name.md".into(), "a.md".into()];
        let report = update_links(&root, &before, &after, "Old.md", "New name.md");
        assert_eq!(report.links, 1);
        assert_eq!(
            fs::read_to_string(root.join("a.md")).unwrap(),
            "---\nrelated: \"[[New name]]\"\n---\nbody"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn link_text_keeps_each_links_own_style() {
        for (raw, target, want) in [
            ("[[Old]]", "New", "[[New]]"),
            ("[[Old|the plan]]", "New", "[[New|the plan]]"),
            ("[[Old#Q1]]", "New", "[[New#Q1]]"),
            ("[[Old#Q1|x]]", "dir/New", "[[dir/New#Q1|x]]"),
            ("[[Old#^blk]]", "New", "[[New#^blk]]"),
            ("![[Old]]", "New", "![[New]]"),
            ("![[old.png|300]]", "img/new.png", "![[img/new.png|300]]"),
            ("[t](Old.md)", "dir/New.md", "[t](dir/New.md)"),
            (
                "[t](Old.md#Top)",
                "My Note (2).md",
                "[t](My%20Note%20%282%29.md#Top)",
            ),
            ("![alt](old.png)", "img/n#1.png", "![alt](img/n%231.png)"),
        ] {
            assert_eq!(link_text(&link(raw), target), want, "{raw}");
        }
    }

    #[test]
    fn shortest_target_is_the_name_when_it_is_unique() {
        let files: Vec<String> = [
            "a/New.md",
            "b/Other.md",
            "b/new.md",
            "img/p.png",
            "x/p.png",
            "img/q.png",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(shortest_target("b/Other.md", &files), "Other");
        // Two notes called New (ignoring case): the path is the only unambiguous form.
        assert_eq!(shortest_target("a/New.md", &files), "a/New");
        assert_eq!(shortest_target("img/q.png", &files), "q.png");
        assert_eq!(shortest_target("img/p.png", &files), "img/p.png");
    }

    #[test]
    fn rewrite_text_changes_only_the_links_it_was_given() {
        let text = "\u{feff}see `[[Old]]` then [[Old]] and [[Old|a]]\r\nkeep [[Other]]\r\n[[Old]]";
        let links = scan(text).links;
        assert_eq!(links.len(), 4);
        let rewrites: Vec<Rewrite> = links
            .iter()
            .filter(|l| l.target == "Old")
            .map(|l| Rewrite {
                link: l,
                new_target: "New".into(),
            })
            .collect();
        let (out, n) = rewrite_text(text, &rewrites);
        assert_eq!(n, 3);
        assert_eq!(
            out,
            "\u{feff}see `[[Old]]` then [[New]] and [[New|a]]\r\nkeep [[Other]]\r\n[[New]]"
        );
        // Nothing to do: the text comes back byte for byte.
        assert_eq!(rewrite_text(text, &[]), (text.to_string(), 0));
    }

    fn put(root: &Path, rel: &str, body: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    fn index(root: &Path) -> VaultIndex {
        let (stats, folders) = walk(root, &[]);
        build(root, &stats, folders, None, &HashSet::new())
    }

    fn files_of(i: &VaultIndex) -> Vec<String> {
        i.notes
            .iter()
            .map(|n| n.path.clone())
            .chain(i.files.iter().map(|f| f.path.clone()))
            .collect()
    }

    fn read(root: &Path, rel: &str) -> String {
        fs::read_to_string(root.join(rel)).unwrap()
    }

    #[test]
    fn a_rename_is_followed_by_every_style_of_link() {
        let root = temp_vault("links");
        put(&root, "Old.md", "---\naliases: [The Alias]\n---\nbody");
        put(
            &root,
            "a.md",
            "[[Old]] [[Old|x]] [[Old#H]] ![[Old]] [t](Old.md) [[The Alias]] [[Else]]",
        );
        put(&root, "sub/b.md", "[[old]]\n");
        put(&root, "Else.md", "no links");
        let before = index(&root);
        fs::rename(root.join("Old.md"), root.join("New name.md")).unwrap();
        let after = files_of(&index(&root));

        let report = update_links(&root, &before, &after, "Old.md", "New name.md");
        assert_eq!(report.links, 6);
        assert_eq!(report.notes, 2);
        assert!(report.skipped.is_empty());
        assert_eq!(
            read(&root, "a.md"),
            // The alias link still resolves, so it is left as written.
            "[[New name]] [[New name|x]] [[New name#H]] ![[New name]] [t](New%20name.md) [[The Alias]] [[Else]]"
        );
        assert_eq!(read(&root, "sub/b.md"), "[[New name]]\n");
        assert_eq!(read(&root, "Else.md"), "no links");
        // And now they all resolve.
        let again = index(&root);
        let a = again.notes.iter().find(|n| n.path == "a.md").unwrap();
        assert!(a.links.iter().all(|l| l.resolved.is_some()));
    }

    #[test]
    fn a_move_that_keeps_the_name_changes_nothing_that_still_resolves() {
        let root = temp_vault("links-move");
        put(&root, "Note.md", "x");
        put(&root, "a.md", "[[Note]] and [p](Note.md)");
        fs::create_dir_all(root.join("dir")).unwrap();
        let before = index(&root);
        fs::rename(root.join("Note.md"), root.join("dir/Note.md")).unwrap();
        let after = files_of(&index(&root));
        let report = update_links(&root, &before, &after, "Note.md", "dir/Note.md");
        // Both still find it by name, so both are left exactly as written.
        assert_eq!(report, RenameReport::default());
        assert_eq!(read(&root, "a.md"), "[[Note]] and [p](Note.md)");

        // A second note of the same name makes the bare name ambiguous: a later move of
        // the first one is then written out as a path.
        put(&root, "other/Note.md", "y");
        put(&root, "c.md", "[[dir/Note]] and [p](dir/Note.md)");
        fs::create_dir_all(root.join("deep")).unwrap();
        let before = index(&root);
        fs::rename(root.join("dir/Note.md"), root.join("deep/Note.md")).unwrap();
        let after = files_of(&index(&root));
        let report = update_links(&root, &before, &after, "dir/Note.md", "deep/Note.md");
        assert_eq!(report.links, 2);
        assert_eq!(read(&root, "c.md"), "[[deep/Note]] and [p](deep/Note.md)");
    }

    #[test]
    fn a_folder_rename_follows_the_notes_under_it() {
        let root = temp_vault("links-folder");
        put(&root, "old/One.md", "[[old/Two]]");
        put(&root, "old/Two.md", "t");
        put(&root, "a.md", "[[old/One]] [[Two]]");
        let before = index(&root);
        fs::rename(root.join("old"), root.join("new")).unwrap();
        let after = files_of(&index(&root));
        let report = update_links(&root, &before, &after, "old", "new");
        assert_eq!(read(&root, "a.md"), "[[One]] [[Two]]");
        // A note inside the moved folder is rewritten where it now lives.
        assert_eq!(read(&root, "new/One.md"), "[[Two]]");
        assert_eq!(report.notes, 2);
    }

    #[test]
    fn a_note_that_changed_underneath_is_skipped_not_overwritten() {
        let root = temp_vault("links-skip");
        put(&root, "Old.md", "x");
        put(&root, "a.md", "[[Old]]");
        put(&root, "b.md", "[[Old]]");
        let before = index(&root);
        fs::rename(root.join("Old.md"), root.join("New.md")).unwrap();
        // Another app saves a.md after the index was built.
        put(
            &root,
            "a.md",
            "[[Old]] and words the user just typed in Obsidian",
        );
        let after = files_of(&index(&root));
        let report = update_links(&root, &before, &after, "Old.md", "New.md");
        assert_eq!(report.skipped, vec!["a.md".to_string()]);
        assert_eq!(report.notes, 1);
        assert_eq!(
            read(&root, "a.md"),
            "[[Old]] and words the user just typed in Obsidian"
        );
        assert_eq!(read(&root, "b.md"), "[[New]]");
    }
}
