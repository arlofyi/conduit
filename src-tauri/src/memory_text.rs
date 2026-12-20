//! Text out of a document a person dropped in a vault (memory stage 6): PDF page by page,
//! Word paragraphs, a spreadsheet sheet by sheet. The parsers are pure; they run in a CHILD
//! process (`extract_in_child`: this binary with `--extract-text`), capped in memory and
//! time, so a hostile or broken file costs that child and never the app.

use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// What is read in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IngestKind {
    Pdf,
    Docx,
    Sheet,
}

/// The kind a file name is read as, or None (stage 6 reads documents only; notes, text and
/// CSV are the vault tools' to search).
pub fn ingest_kind(name: &str) -> Option<IngestKind> {
    let lower = name.to_lowercase();
    // An Office lock file (`~$Report.docx`) is not a document.
    if lower.ends_with(".icloud") || lower.starts_with("~$") {
        return None;
    }
    match lower.rsplit_once('.')?.1 {
        "pdf" => Some(IngestKind::Pdf),
        "docx" => Some(IngestKind::Docx),
        "xlsx" | "xls" | "ods" => Some(IngestKind::Sheet),
        _ => None,
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Extracted {
    pub pages: Vec<String>,
    /// Why there is no text, when there is none.
    pub note: Option<String>,
}

/// Bytes a zip archive may inflate to in all, and entries it may hold.
pub const ZIP_INFLATED_MAX: u64 = 100 * 1024 * 1024;
pub const ZIP_ENTRIES_MAX: usize = 10_000;
/// The child's address space, where the system lets Conduit cap it.
#[cfg(unix)]
pub const CHILD_MEMORY_MAX: u64 = 1024 * 1024 * 1024;
/// The child's time, and its answer's size.
pub const CHILD_SECS: u64 = 30;
pub const CHILD_OUTPUT_MAX: usize = 8 * 1024 * 1024;

pub const NO_TEXT: &str = "no text layer";
/// The reader failed: it timed out, ran out of memory, crashed or could not start.
pub const COULD_NOT_READ: &str = "could not be read";

fn none(note: &str) -> Extracted {
    Extracted {
        pages: Vec::new(),
        note: Some(note.to_string()),
    }
}

/// Extract text. Pure; meant to run in the child.
pub fn extract(kind: IngestKind, bytes: &[u8]) -> Extracted {
    let out = match kind {
        IngestKind::Pdf => pdf_pages(bytes),
        IngestKind::Docx => docx_text(bytes).map(|t| vec![t]),
        IngestKind::Sheet => sheet_pages(bytes),
    };
    match out {
        Some(pages) if pages.iter().any(|p| !p.trim().is_empty()) => {
            Extracted { pages, note: None }
        }
        _ => none(NO_TEXT),
    }
}

fn pdf_pages(bytes: &[u8]) -> Option<Vec<String>> {
    pdf_extract::extract_text_from_mem_by_pages(bytes).ok()
}

/// Every entry of a zip archive checked before anything is read: count, and the bytes
/// actually inflated (headers can lie), through `take`.
fn zip_entry(bytes: &[u8], name: &str) -> Option<Vec<u8>> {
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).ok()?;
    if z.len() > ZIP_ENTRIES_MAX {
        return None;
    }
    let f = z.by_name(name).ok()?;
    let mut out = Vec::new();
    f.take(ZIP_INFLATED_MAX + 1).read_to_end(&mut out).ok()?;
    (out.len() as u64 <= ZIP_INFLATED_MAX).then_some(out)
}

fn docx_text(bytes: &[u8]) -> Option<String> {
    use quick_xml::events::Event;
    let xml = zip_entry(bytes, "word/document.xml")?;
    let mut r = quick_xml::Reader::from_reader(xml.as_slice());
    let mut buf = Vec::new();
    let mut out = String::new();
    let mut in_text = false;
    loop {
        match r.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.local_name().into_inner() == "t" => in_text = true,
            Ok(Event::End(e)) if e.local_name().into_inner() == "t" => in_text = false,
            Ok(Event::End(e)) if e.local_name().into_inner() == "p" => out.push('\n'),
            Ok(Event::Empty(e)) if e.local_name().into_inner() == "tab" => out.push('\t'),
            Ok(Event::Empty(e)) if e.local_name().into_inner() == "br" => out.push('\n'),
            Ok(Event::Text(t)) if in_text => {
                out.push_str(t.as_ref());
            }
            // `&amp;` and friends arrive as their own event (stage 6 review I14).
            Ok(Event::GeneralRef(r)) if in_text => {
                let name: &str = r.as_ref();
                let ch = match name {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ => r.resolve_char_ref().ok().flatten(),
                };
                if let Some(c) = ch {
                    out.push(c);
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
        buf.clear();
    }
    Some(out)
}

fn sheet_pages(bytes: &[u8]) -> Option<Vec<String>> {
    use calamine::{open_workbook_auto_from_rs, Reader};
    // calamine opens the archive itself: check what it would inflate first.
    if bytes.starts_with(b"PK") {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).ok()?;
        if z.len() > ZIP_ENTRIES_MAX {
            return None;
        }
        let mut total = 0u64;
        for i in 0..z.len() {
            let f = z.by_index(i).ok()?;
            let n = std::io::copy(&mut f.take(ZIP_INFLATED_MAX + 1), &mut std::io::sink()).ok()?;
            total += n;
            if total > ZIP_INFLATED_MAX {
                return None;
            }
        }
    }
    let mut wb = open_workbook_auto_from_rs(std::io::Cursor::new(bytes.to_vec())).ok()?;
    let mut pages = Vec::new();
    for name in wb.sheet_names().to_vec() {
        let Ok(range) = wb.worksheet_range(&name) else {
            continue;
        };
        let mut page = format!("{name}\n");
        for row in range.rows() {
            let cells: Vec<String> = row.iter().map(|c| c.to_string()).collect();
            page.push_str(&cells.join("\t"));
            page.push('\n');
        }
        pages.push(page);
    }
    Some(pages)
}

/// The child's entry: `<exe> --extract-text <path> <kind>`. Prints the JSON answer. Called
/// from `main.rs` before anything of the app starts.
pub fn child_entry() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--extract-text") {
        return None;
    }
    let (Some(path), Some(kind)) = (args.get(2), args.get(3)) else {
        return Some(2);
    };
    let Ok(kind) = serde_json::from_value::<IngestKind>(serde_json::json!(kind)) else {
        return Some(2);
    };
    // Its own clock: a child whose app quit mid-read still ends.
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(CHILD_SECS + 5));
        std::process::exit(3);
    });
    let Ok(bytes) = std::fs::read(path) else {
        return Some(1);
    };
    let out = extract(kind, &bytes);
    print!("{}", serde_json::to_string(&out).unwrap_or_default());
    Some(0)
}

/// Extract in a child process: 1 GiB of address space (unix), `CHILD_SECS`, `CHILD_OUTPUT_MAX`
/// of answer. A child that fails says `COULD_NOT_READ`.
pub fn extract_in_child(path: &Path, kind: IngestKind) -> Extracted {
    match std::env::current_exe() {
        Ok(exe) => run_child(&exe, path, kind, CHILD_SECS),
        Err(_) => none(COULD_NOT_READ),
    }
}

/// Run `program --extract-text <path> <kind>` under the caps, in its own process group (on
/// unix), killed whole after `secs`.
fn run_child(program: &Path, path: &Path, kind: IngestKind, secs: u64) -> Extracted {
    use std::process::{Command, Stdio};
    let exe = program;
    let kind_word = serde_json::to_value(kind)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();
    let mut cmd = Command::new(exe);
    cmd.arg("--extract-text")
        .arg(path)
        .arg(kind_word)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        // SAFETY: only async-signal-safe calls between fork and exec.
        unsafe {
            cmd.pre_exec(|| {
                let lim = libc::rlimit {
                    rlim_cur: CHILD_MEMORY_MAX as libc::rlim_t,
                    rlim_max: CHILD_MEMORY_MAX as libc::rlim_t,
                };
                // Where the system refuses the cap (macOS may), the clock still holds.
                libc::setrlimit(libc::RLIMIT_AS, &lim);
                crate::jobs::close_inherited_fds();
                Ok(())
            });
        }
    }
    let Ok(mut child) = cmd.spawn() else {
        crate::diag::warn_once(
            "memory-extract-child",
            "memory",
            "the text reader did not start",
        );
        return none(COULD_NOT_READ);
    };
    let mut stdout = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(out) = stdout.as_mut() {
            let _ = out.take(CHILD_OUTPUT_MAX as u64 + 1).read_to_end(&mut buf);
        }
        buf
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(secs);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            _ => {
                #[cfg(unix)]
                // SAFETY: a plain signal to the group this child leads.
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
                let _ = child.kill();
                let _ = child.wait();
                crate::diag::warn_once(
                    "memory-extract-time",
                    "memory",
                    "a document took too long to read",
                );
                return none(COULD_NOT_READ);
            }
        }
    }
    let out = reader.join().unwrap_or_default();
    if out.len() > CHILD_OUTPUT_MAX {
        return none(COULD_NOT_READ);
    }
    serde_json::from_slice(&out).unwrap_or_else(|_| none(COULD_NOT_READ))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    /// A PDF with one page per text, in Helvetica.
    pub(crate) fn pdf(texts: &[&str]) -> Vec<u8> {
        use lopdf::content::{Content, Operation};
        use lopdf::{dictionary, Document, Object, Stream};
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        let mut kids = Vec::new();
        for t in texts {
            let content = Content {
                operations: vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec!["F1".into(), 12.into()]),
                    Operation::new("Td", vec![72.into(), 720.into()]),
                    Operation::new("Tj", vec![Object::string_literal(*t)]),
                    Operation::new("ET", vec![]),
                ],
            };
            let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
            let page_id = doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => content_id,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            });
            kids.push(page_id.into());
        }
        let count = kids.len() as i64;
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => kids, "Count" => count, "Resources" => resources_id,
            }),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (name, bytes) in files {
                z.start_file(*name, opts).unwrap();
                z.write_all(bytes).unwrap();
            }
            z.finish().unwrap();
        }
        buf.into_inner()
    }

    #[test]
    fn a_pdf_gives_one_text_per_page() {
        let out = extract(
            IngestKind::Pdf,
            &pdf(&["Quarterly plan alpha", "Budget beta page"]),
        );
        assert_eq!(out.pages.len(), 2, "{out:?}");
        assert!(out.pages[0].contains("alpha"), "{out:?}");
        assert!(out.pages[1].contains("beta"), "{out:?}");
    }

    #[test]
    fn a_word_file_gives_its_paragraphs() {
        let xml = br#"<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>First para</w:t></w:r></w:p><w:p><w:r><w:t>Second para</w:t></w:r></w:p></w:body></w:document>"#;
        let out = extract(IngestKind::Docx, &zip_of(&[("word/document.xml", xml)]));
        assert_eq!(out.pages, vec!["First para\nSecond para\n".to_string()]);
    }

    #[test]
    fn broken_and_bombed_files_give_no_text_and_no_panic() {
        assert_eq!(
            extract(IngestKind::Pdf, b"%PDF-1.5 garbage")
                .note
                .as_deref(),
            Some(NO_TEXT)
        );
        assert_eq!(
            extract(IngestKind::Sheet, b"not a sheet").note.as_deref(),
            Some(NO_TEXT)
        );
        // 120 MB of zeros, which deflate to almost nothing: over the inflated cap.
        let bomb = vec![0u8; 120 * 1024 * 1024];
        let z = zip_of(&[("word/document.xml", &bomb)]);
        assert!(z.len() < 1024 * 1024, "the archive is small");
        assert_eq!(extract(IngestKind::Docx, &z).note.as_deref(), Some(NO_TEXT));
    }

    #[test]
    fn every_platform_gets_the_document_readers() {
        let toml = include_str!("../Cargo.toml");
        let target = toml.find("[target.").unwrap();
        for dep in ["pdf-extract", "calamine", "zip =", "quick-xml"] {
            let at = toml.find(&format!("\n{dep}")).unwrap_or(usize::MAX);
            assert!(
                at < target,
                "{dep} must be under [dependencies], not a target section"
            );
        }
    }

    #[test]
    fn word_text_keeps_entities_tabs_and_breaks() {
        let xml = br#"<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>R&amp;D &lt;1&gt;</w:t><w:tab/><w:t>12</w:t><w:br/><w:t>next</w:t></w:r></w:p></w:body></w:document>"#;
        let out = extract(IngestKind::Docx, &zip_of(&[("word/document.xml", xml)]));
        assert_eq!(out.pages, vec!["R&D <1>\t12\nnext\n".to_string()]);
    }

    #[test]
    fn a_spreadsheet_gives_one_page_per_sheet() {
        let ct = br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#;
        let rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
        let wb = br#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
        let wbrels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;
        let sheet = br#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Rent</t></is></c><c r="B1"><v>1200</v></c></row></sheetData></worksheet>"#;
        let x = zip_of(&[
            ("[Content_Types].xml", ct),
            ("_rels/.rels", rels),
            ("xl/workbook.xml", wb),
            ("xl/_rels/workbook.xml.rels", wbrels),
            ("xl/worksheets/sheet1.xml", sheet),
        ]);
        let out = extract(IngestKind::Sheet, &x);
        assert_eq!(
            out.pages,
            vec!["Budget\nRent\t1200\n".to_string()],
            "{out:?}"
        );
    }

    #[test]
    fn a_child_that_cannot_read_says_so_and_one_that_answers_is_believed() {
        // The stand-in children are shell scripts.
        if cfg!(not(unix)) {
            return;
        }
        let dir = std::env::temp_dir().join(format!("child-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let slow = dir.join("slow.sh");
        std::fs::write(&slow, "#!/bin/sh\nsleep 5\n").unwrap();
        let good = dir.join("good.sh");
        std::fs::write(
            &good,
            "#!/bin/sh\nprintf '{\"pages\":[\"hi\"],\"note\":null}'\n",
        )
        .unwrap();
        #[cfg(unix)]
        for f in [&slow, &good] {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(f, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let p = dir.join("x.pdf");
        let t = std::time::Instant::now();
        let out = run_child(&slow, &p, IngestKind::Pdf, 1);
        assert_eq!(out.note.as_deref(), Some(COULD_NOT_READ));
        assert!(t.elapsed() < std::time::Duration::from_secs(4));
        assert_eq!(
            run_child(&good, &p, IngestKind::Pdf, 5).pages,
            vec!["hi".to_string()]
        );
        let missing = run_child(&dir.join("none"), &p, IngestKind::Pdf, 5);
        assert_eq!(missing.note.as_deref(), Some(COULD_NOT_READ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_documents_are_ingested() {
        assert_eq!(ingest_kind("~$Report.docx"), None, "an Office lock file");
        assert_eq!(ingest_kind("Plan.PDF"), Some(IngestKind::Pdf));
        assert_eq!(ingest_kind("a.docx"), Some(IngestKind::Docx));
        assert_eq!(ingest_kind("b.ods"), Some(IngestKind::Sheet));
        for n in ["note.md", "x.txt", "y.csv", "Plan.pdf.icloud", "noext"] {
            assert_eq!(ingest_kind(n), None, "{n}");
        }
    }
}
