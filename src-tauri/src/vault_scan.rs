//! What one note says: its links, tags, headings, frontmatter aliases and every frontmatter
//! property (with the links stored as property values).
//!
//! A line scanner, not a markdown parser. It skips frontmatter, fenced code, inline code
//! and HTML comments, then reads what is left. `src/docs/syntax.ts` implements the same
//! rules for the screen, and both are tested against `vault_syntax_cases.json`, so the
//! index and the editor cannot disagree about what is a link.

use serde::{Deserialize, Serialize};

/// One link as written. `line` is 0-based. A same-note link has an empty `target`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub raw: String,
    pub target: String,
    pub heading: Option<String>,
    pub block: Option<String>,
    pub alias: Option<String>,
    pub embed: bool,
    pub line: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub line: u32,
}

/// The most properties a note keeps in the index, and the most bytes they take as JSON.
/// Past either, the longest values are dropped first.
pub const MAX_PROPERTIES: usize = 64;
pub const MAX_PROPERTY_BYTES: usize = 16 * 1024;

#[derive(Default, Debug, PartialEq)]
pub struct Scan {
    /// Every frontmatter key, its YAML value as JSON (capped, see `MAX_PROPERTIES`).
    pub properties: std::collections::BTreeMap<String, serde_json::Value>,
    /// A property whose value (or a list item of it) is exactly one wikilink: (name, link).
    pub property_links: Vec<(String, Link)>,
    pub aliases: Vec<String>,
    /// Without `#`, de-duplicated, first seen first (frontmatter before body).
    pub tags: Vec<String>,
    pub links: Vec<Link>,
    pub headings: Vec<Heading>,
}

fn push_unique(list: &mut Vec<String>, item: String) {
    if !item.is_empty() && !list.contains(&item) {
        list.push(item);
    }
}

/// The line index of the closing `---`, when line 0 opens a frontmatter block.
fn frontmatter_end(lines: &[&str]) -> Option<usize> {
    if lines.first().map(|l| l.trim_end()) != Some("---") {
        return None;
    }
    lines
        .iter()
        .enumerate()
        .skip(1)
        .find(|(_, l)| matches!(l.trim_end(), "---" | "..."))
        .map(|(i, _)| i)
}

fn yaml_strings(v: &serde_yaml::Value) -> Vec<String> {
    match v {
        serde_yaml::Value::String(s) => vec![s.clone()],
        serde_yaml::Value::Number(n) => vec![n.to_string()],
        serde_yaml::Value::Bool(b) => vec![b.to_string()],
        serde_yaml::Value::Sequence(items) => items.iter().flat_map(yaml_strings).collect(),
        _ => Vec::new(),
    }
}

/// `value` when it is exactly one wikilink (`[[T]]`, `[[T|label]]`, `[[T#h]]`), read by the
/// same scanner as the body so the two cannot disagree.
fn one_wikilink(value: &str) -> Option<Link> {
    let v = value.trim();
    if !v.starts_with("[[") || !v.ends_with("]]") {
        return None;
    }
    let mut found = scan(v).links;
    if found.len() != 1 || found[0].raw != v || found[0].embed {
        return None;
    }
    let mut link = found.remove(0);
    link.line = 0;
    Some(link)
}

/// Give each property link the frontmatter line that holds it, so a rename rewrites it in
/// place like a body link. The same link written twice takes successive lines.
fn place_property_links(frontmatter: &[&str], links: &mut [(String, Link)]) {
    let mut from: std::collections::HashMap<String, usize> = Default::default();
    for (_, link) in links.iter_mut() {
        let start = *from.get(&link.raw).unwrap_or(&1);
        if let Some(n) = (start..frontmatter.len()).find(|&n| frontmatter[n].contains(&link.raw)) {
            link.line = n as u32;
            from.insert(link.raw.clone(), n + 1);
        }
    }
}

/// Keep every property, then drop the longest values until both caps hold.
fn read_properties(map: &serde_yaml::Mapping, out: &mut Scan) {
    let mut props: Vec<(String, serde_json::Value, usize)> = Vec::new();
    for (key, value) in map {
        let Some(key) = key.as_str() else { continue };
        let Ok(json) = serde_json::to_value(value) else {
            continue;
        };
        let size = key.len() + serde_json::to_string(&json).map(|s| s.len()).unwrap_or(0);
        props.push((key.to_string(), json, size));
    }
    // Longest last, so dropping from the end drops the longest first.
    props.sort_by_key(|p| p.2);
    while props.len() > MAX_PROPERTIES
        || props.iter().map(|p| p.2 + 4).sum::<usize>() + 2 > MAX_PROPERTY_BYTES
    {
        props.pop();
    }
    for (key, json, _) in props {
        let items: Vec<&serde_json::Value> = match &json {
            serde_json::Value::Array(a) => a.iter().collect(),
            v => vec![v],
        };
        for item in items {
            if let Some(link) = item.as_str().and_then(one_wikilink) {
                out.property_links.push((key.clone(), link));
            }
        }
        out.properties.insert(key, json);
    }
}

fn read_frontmatter(yaml: &str, out: &mut Scan) {
    let Ok(serde_yaml::Value::Mapping(map)) = serde_yaml::from_str::<serde_yaml::Value>(yaml)
    else {
        return;
    };
    read_properties(&map, out);
    for (key, value) in &map {
        let Some(key) = key.as_str() else { continue };
        match key {
            "tags" | "tag" => {
                for s in yaml_strings(value) {
                    for part in s.split(|c: char| c == ',' || c.is_whitespace()) {
                        push_unique(&mut out.tags, part.trim_start_matches('#').to_string());
                    }
                }
            }
            "aliases" | "alias" => {
                let scalar = !matches!(value, serde_yaml::Value::Sequence(_));
                for s in yaml_strings(value) {
                    if scalar {
                        for part in s.split(',') {
                            push_unique(&mut out.aliases, part.trim().to_string());
                        }
                    } else {
                        push_unique(&mut out.aliases, s.trim().to_string());
                    }
                }
            }
            _ => {}
        }
    }
}

/// A code-fence line: its marker character, the run length, and whether anything follows.
fn fence_marker(line: &str) -> Option<(char, usize, bool)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let ch = rest.chars().next()?;
    if ch != '`' && ch != '~' {
        return None;
    }
    let run = rest.chars().take_while(|c| *c == ch).count();
    if run < 3 {
        return None;
    }
    let after = &rest[run..];
    // "```code```" on one line is inline code, not a fence.
    if ch == '`' && after.contains('`') {
        return None;
    }
    Some((ch, run, after.trim().is_empty()))
}

fn starts_with_at(chars: &[char], at: usize, pat: &str) -> bool {
    pat.chars()
        .enumerate()
        .all(|(i, p)| chars.get(at + i) == Some(&p))
}

fn blank(chars: &mut [char], from: usize, to: usize) {
    for c in chars.iter_mut().take(to).skip(from) {
        *c = ' ';
    }
}

/// Replace HTML comments and inline code with spaces, keeping every index where it was.
fn mask(line: &str, in_comment: &mut bool) -> Vec<char> {
    let mut chars: Vec<char> = line.chars().collect();
    let len = chars.len();
    let mut i = 0;
    while i < len {
        if *in_comment {
            if starts_with_at(&chars, i, "-->") {
                blank(&mut chars, i, i + 3);
                *in_comment = false;
                i += 3;
            } else {
                chars[i] = ' ';
                i += 1;
            }
        } else if starts_with_at(&chars, i, "<!--") {
            blank(&mut chars, i, i + 4);
            *in_comment = true;
            i += 4;
        } else {
            i += 1;
        }
    }
    let mut i = 0;
    while i < len {
        if chars[i] != '`' {
            i += 1;
            continue;
        }
        let mut run = 0;
        while i + run < len && chars[i + run] == '`' {
            run += 1;
        }
        // The closing run is the next run of exactly the same length.
        let mut j = i + run;
        let mut close = None;
        while j < len {
            if chars[j] != '`' {
                j += 1;
                continue;
            }
            let mut r = 0;
            while j + r < len && chars[j + r] == '`' {
                r += 1;
            }
            if r == run {
                close = Some(j);
                break;
            }
            j += r;
        }
        match close {
            Some(j) => {
                blank(&mut chars, i, j + run);
                i = j + run;
            }
            None => i += run,
        }
    }
    chars
}

fn heading_of(masked: &[char], original: &[char], line: u32) -> Option<Heading> {
    let indent = masked.iter().take_while(|c| **c == ' ').count();
    if indent > 3 {
        return None;
    }
    let level = masked[indent..].iter().take_while(|c| **c == '#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let after = indent + level;
    if after < masked.len() && masked[after] != ' ' && masked[after] != '\t' {
        return None;
    }
    let mut text: String = original[after.min(original.len())..].iter().collect();
    text = text.trim().to_string();
    // A closing run of hashes ("## Title ##") is not part of the title.
    let stripped = text.trim_end_matches('#');
    if stripped.len() != text.len() && (stripped.is_empty() || stripped.ends_with([' ', '\t'])) {
        text = stripped.trim_end().to_string();
    }
    Some(Heading {
        level: level as u8,
        text,
        line,
    })
}

/// Split `target#heading` / `target#^block`.
fn split_fragment(s: &str) -> (String, Option<String>, Option<String>) {
    match s.split_once('#') {
        None => (s.trim().to_string(), None, None),
        Some((target, frag)) => {
            let frag = frag.trim();
            let target = target.trim().to_string();
            if let Some(block) = frag.strip_prefix('^') {
                (
                    target,
                    None,
                    Some(block.to_string()).filter(|b| !b.is_empty()),
                )
            } else {
                (
                    target,
                    Some(frag.to_string()).filter(|h| !h.is_empty()),
                    None,
                )
            }
        }
    }
}

fn has_scheme(dest: &str) -> bool {
    let Some((scheme, _)) = dest.split_once(':') else {
        return false;
    };
    let mut chars = scheme.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
}

/// Percent-decode, or return the text as written when any escape is not valid.
fn percent_decode(s: &str) -> String {
    if !s.contains('%') {
        return s.to_string();
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes
                .get(i + 1..i + 3)
                .and_then(|h| std::str::from_utf8(h).ok());
            match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                Some(b) => {
                    out.push(b);
                    i += 3;
                }
                None => return s.to_string(),
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

struct Found {
    start: usize,
    link: Link,
}

fn slice(chars: &[char], from: usize, to: usize) -> String {
    chars[from..to].iter().collect()
}

/// Find `[[wikilinks]]`, blanking each one found so later passes do not re-read it.
fn wikilinks(masked: &mut [char], original: &[char], line: u32, out: &mut Vec<Found>) {
    let len = masked.len();
    let mut i = 0;
    while i + 1 < len {
        if !(masked[i] == '[' && masked[i + 1] == '[') {
            i += 1;
            continue;
        }
        let mut j = i + 2;
        let mut end = None;
        while j < len {
            match masked[j] {
                '[' => break,
                ']' => {
                    if j + 1 < len && masked[j + 1] == ']' {
                        end = Some(j);
                    }
                    break;
                }
                _ => j += 1,
            }
        }
        let Some(end) = end else {
            i += 1;
            continue;
        };
        let inner = slice(masked, i + 2, end);
        let (left, alias) = match inner.split_once('|') {
            Some((l, a)) => (l, Some(a.trim().to_string()).filter(|a| !a.is_empty())),
            None => (inner.as_str(), None),
        };
        let (target, heading, block) = split_fragment(left);
        if target.is_empty() && heading.is_none() && block.is_none() {
            i += 1;
            continue;
        }
        let embed = i > 0 && masked[i - 1] == '!';
        let start = if embed { i - 1 } else { i };
        out.push(Found {
            start,
            link: Link {
                raw: slice(original, start, end + 2),
                target,
                heading,
                block,
                alias,
                embed,
                line,
            },
        });
        blank(masked, start, end + 2);
        i = end + 2;
    }
}

/// Find `[text](dest)` links. Every one is blanked, vault link or not, so a URL's
/// `#fragment` is never read as a tag.
fn markdown_links(masked: &mut [char], original: &[char], line: u32, out: &mut Vec<Found>) {
    let len = masked.len();
    let mut i = 0;
    while i < len {
        if masked[i] != '[' {
            i += 1;
            continue;
        }
        // The label: up to the next `]`, with no `[` inside.
        let mut k = i + 1;
        let mut label_end = None;
        while k < len {
            match masked[k] {
                '[' => break,
                ']' => {
                    label_end = Some(k);
                    break;
                }
                _ => k += 1,
            }
        }
        let Some(k) = label_end else {
            i += 1;
            continue;
        };
        if k + 1 >= len || masked[k + 1] != '(' {
            i += 1;
            continue;
        }
        let open = k + 1;
        let mut p = open + 1;
        while p < len && masked[p] == ' ' {
            p += 1;
        }
        let mut close = None;
        if p < len && masked[p] == '<' {
            if let Some(gt) = (p..len).find(|x| masked[*x] == '>') {
                close = (gt..len).find(|x| masked[*x] == ')');
            }
        } else {
            let mut depth = 0usize;
            for (x, c) in masked.iter().enumerate().skip(open + 1) {
                match c {
                    '(' => depth += 1,
                    ')' if depth == 0 => {
                        close = Some(x);
                        break;
                    }
                    ')' => depth -= 1,
                    _ => {}
                }
            }
        }
        let Some(close) = close else {
            i += 1;
            continue;
        };
        let embed = i > 0 && masked[i - 1] == '!';
        let start = if embed { i - 1 } else { i };
        let dest_raw = slice(masked, open + 1, close);
        let dest_raw = dest_raw.trim();
        let dest = if let Some(rest) = dest_raw.strip_prefix('<') {
            rest.split('>').next().unwrap_or("").to_string()
        } else {
            let cut = [dest_raw.find(" \""), dest_raw.find(" '")]
                .into_iter()
                .flatten()
                .min()
                .unwrap_or(dest_raw.len());
            dest_raw[..cut].trim().to_string()
        };
        if !dest.is_empty() && !has_scheme(&dest) {
            let (target, heading, block) = split_fragment(&percent_decode(&dest));
            if !(target.is_empty() && heading.is_none() && block.is_none()) {
                let label = slice(original, i + 1, k).trim().to_string();
                out.push(Found {
                    start,
                    link: Link {
                        raw: slice(original, start, close + 1),
                        target,
                        heading,
                        block,
                        alias: Some(label).filter(|l| !l.is_empty()),
                        embed,
                        line,
                    },
                });
            }
        }
        blank(masked, start, close + 1);
        i = close + 1;
    }
}

fn is_tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '/')
}

/// `#tag` at the start of the line or after whitespace, with at least one letter.
fn tags(masked: &[char], out: &mut Vec<String>) {
    let len = masked.len();
    let mut i = 0;
    while i < len {
        if masked[i] == '#' && (i == 0 || masked[i - 1].is_whitespace()) {
            let mut j = i + 1;
            while j < len && is_tag_char(masked[j]) {
                j += 1;
            }
            let body = slice(masked, i + 1, j);
            if body.chars().any(|c| c.is_alphabetic() || c == '_') {
                push_unique(out, body);
            }
            i = j.max(i + 1);
        } else {
            i += 1;
        }
    }
}

/// The links written on ONE line, each with the byte range of its `raw` in that line.
/// For rewriting a link in place: the caller already knows the line holds links (the
/// index said so), so no fence, frontmatter or multi-line comment state is carried in.
pub fn line_links(line: &str) -> Vec<(usize, usize, Link)> {
    let original: Vec<char> = line.chars().collect();
    let mut masked = mask(line, &mut false);
    let mut found = Vec::new();
    wikilinks(&mut masked, &original, 0, &mut found);
    markdown_links(&mut masked, &original, 0, &mut found);
    found.sort_by_key(|f| f.start);
    // Character index -> byte offset, with one past the end.
    let mut offsets: Vec<usize> = line.char_indices().map(|(b, _)| b).collect();
    offsets.push(line.len());
    found
        .into_iter()
        .map(|f| {
            let end = f.start + f.link.raw.chars().count();
            (
                offsets[f.start],
                offsets[end.min(offsets.len() - 1)],
                f.link,
            )
        })
        .collect()
}

/// Read one note's text.
pub fn scan(text: &str) -> Scan {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let lines: Vec<&str> = text
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut out = Scan::default();
    let mut first = 0;
    if let Some(end) = frontmatter_end(&lines) {
        read_frontmatter(&lines[1..end].join("\n"), &mut out);
        place_property_links(&lines[..end], &mut out.property_links);
        first = end + 1;
    }
    let mut fence: Option<(char, usize)> = None;
    let mut in_comment = false;
    for (n, line) in lines.iter().enumerate().skip(first) {
        if !in_comment {
            if let Some((ch, run, bare)) = fence_marker(line) {
                match fence {
                    None => fence = Some((ch, run)),
                    Some((open, open_run)) if ch == open && run >= open_run && bare => fence = None,
                    Some(_) => {}
                }
                continue;
            }
            if fence.is_some() {
                continue;
            }
        }
        let line_no = n as u32;
        let original: Vec<char> = line.chars().collect();
        let mut masked = mask(line, &mut in_comment);
        if let Some(h) = heading_of(&masked, &original, line_no) {
            out.headings.push(h);
        }
        let mut found = Vec::new();
        wikilinks(&mut masked, &original, line_no, &mut found);
        markdown_links(&mut masked, &original, line_no, &mut found);
        found.sort_by_key(|f| f.start);
        out.links.extend(found.into_iter().map(|f| f.link));
        tags(&masked, &mut out.tags);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> serde_json::Value {
        serde_json::from_str(include_str!("vault_syntax_cases.json")).unwrap()
    }

    #[test]
    fn scanner_matches_the_shared_fixture() {
        let cases = cases();
        let scan_cases = cases["scan"].as_array().unwrap();
        assert!(scan_cases.len() >= 30);
        for c in scan_cases {
            let name = c["name"].as_str().unwrap();
            let got = scan(c["text"].as_str().unwrap());
            let want_links: Vec<Link> = serde_json::from_value(c["links"].clone()).unwrap();
            assert_eq!(got.links, want_links, "links: {name}");
            let want_tags: Vec<String> = serde_json::from_value(c["tags"].clone()).unwrap();
            assert_eq!(got.tags, want_tags, "tags: {name}");
            if let Some(h) = c.get("headings") {
                let want: Vec<Heading> = serde_json::from_value(h.clone()).unwrap();
                assert_eq!(got.headings, want, "headings: {name}");
            }
            if let Some(a) = c.get("aliases") {
                let want: Vec<String> = serde_json::from_value(a.clone()).unwrap();
                assert_eq!(got.aliases, want, "aliases: {name}");
            }
        }
    }

    #[test]
    fn properties_match_the_shared_fixture() {
        let cases = cases();
        let prop_cases = cases["properties"].as_array().unwrap();
        assert!(prop_cases.len() >= 8);
        for c in prop_cases {
            let name = c["name"].as_str().unwrap();
            let got = scan(c["text"].as_str().unwrap());
            let want: serde_json::Map<String, serde_json::Value> =
                serde_json::from_value(c["properties"].clone()).unwrap();
            assert_eq!(
                got.properties
                    .clone()
                    .into_iter()
                    .collect::<serde_json::Map<_, _>>(),
                want,
                "properties: {name}"
            );
            let want_links = c["propertyLinks"].as_array().unwrap();
            assert_eq!(got.property_links.len(), want_links.len(), "links: {name}");
            for ((prop, link), w) in got.property_links.iter().zip(want_links) {
                assert_eq!(prop, w["property"].as_str().unwrap(), "{name}");
                assert_eq!(link.target, w["target"].as_str().unwrap(), "{name}");
                assert_eq!(link.heading.as_deref(), w["heading"].as_str(), "{name}");
                assert_eq!(link.alias.as_deref(), w["alias"].as_str(), "{name}");
                assert!(!link.embed);
            }
        }
    }

    #[test]
    fn properties_are_capped_longest_values_first() {
        let mut text = String::from("---\n");
        for i in 0..70 {
            text.push_str(&format!("k{i}: v\n"));
        }
        text.push_str(&format!("big: {}\n---\n", "x".repeat(20_000)));
        let s = scan(&text);
        assert_eq!(s.properties.len(), MAX_PROPERTIES);
        assert!(!s.properties.contains_key("big"));
        assert!(serde_json::to_string(&s.properties).unwrap().len() <= MAX_PROPERTY_BYTES);
    }

    #[test]
    fn scan_never_panics_on_odd_input() {
        let long = "[".repeat(10_000);
        let ticks = "`".repeat(5_000);
        for s in [
            "[[",
            "[[]]",
            "![[",
            "](",
            "[a](",
            "[a](<",
            "---\n",
            "---\n: :\n---\n",
            "---\n- a\n- b\n---\n",
            "#",
            "\u{feff}# T",
            "<!--",
            "```",
            "%zz[a](%E0%A4%A.md)",
            long.as_str(),
            ticks.as_str(),
        ] {
            let _ = scan(s);
        }
    }

    #[test]
    fn a_bom_does_not_hide_frontmatter_or_a_heading() {
        let s = scan("\u{feff}---\ntags: [a]\n---\n# T");
        assert_eq!(s.tags, vec!["a".to_string()]);
        assert_eq!(s.headings.len(), 1);
        let s = scan("\u{feff}# T");
        assert_eq!(s.headings[0].text, "T");
    }

    #[test]
    fn frontmatter_scalars_that_are_not_strings_are_kept_as_text() {
        let s = scan("---\ntags: [2024, true, a]\naliases: 7\n---\n");
        assert_eq!(s.tags, vec!["2024", "true", "a"]);
        assert_eq!(s.aliases, vec!["7"]);
    }

    #[test]
    fn invalid_percent_escapes_are_left_as_written() {
        let s = scan("[a](100%zz.md) [b](caf%C3%A9.md)");
        assert_eq!(s.links[0].target, "100%zz.md");
        assert_eq!(s.links[1].target, "café.md");
    }
}
