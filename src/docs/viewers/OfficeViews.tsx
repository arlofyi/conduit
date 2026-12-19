import { useEffect, useRef, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { tellCouldNot } from "../../tell";
import type { VaultAsset } from "../types";
import { docxHtml, sheetRows } from "./office";
import { OpenInApp } from "./OpenInApp";

/** The most a Word or Excel file is read here (decision 9). */
export const OFFICE_MAX_BYTES = 10 * 1024 * 1024;

function useFileBlob(path: string): { blob: Blob | null; error: string | null } {
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setBlob(null);
    setError(null);
    invoke<VaultAsset>("vault_asset", { path })
      .then((a) => {
        if (!live) return;
        const bin = atob(a.base64);
        if (bin.length > OFFICE_MAX_BYTES) return setError("This file is too large to show here.");
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        setBlob(new Blob([bytes], { type: a.mime }));
      })
      .catch(() => live && setError("This file is too large to show here."));
    return () => {
      live = false;
    };
  }, [path]);
  return { blob, error };
}

function Failure({ path, text }: { path: string; text: string }) {
  return (
    <div className="docs-notice">
      <p>{text}</p>
      <OpenInApp path={path} />
    </div>
  );
}

/** A link in a viewed document never navigates the window (decision 11). */
function interceptLinks(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href");
  if (href && /^https?:\/\//i.test(href)) invoke("open_external", { url: href }).catch((err) => tellCouldNot("open that link", err));
}

/** A Word file, read-only: rendered by docx-preview into a detached element, then through
 *  the app's sanitizer (remote images parked, nothing scripted). */
export function DocxView({ path }: { path: string }) {
  const { blob, error } = useFileBlob(path);
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!blob) return;
    let live = true;
    setHtml(null);
    setFailed(false);
    void import("docx-preview")
      .then(async ({ renderAsync }) => {
        const body = document.createElement("div");
        const styles = document.createElement("div");
        await renderAsync(blob, body, styles, {
          inWrapper: false,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          experimental: false,
        });
        if (live) setHtml(docxHtml(body.innerHTML, styles.textContent ?? ""));
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [blob]);
  if (error) return <Failure path={path} text={error} />;
  if (failed) return <Failure path={path} text="This Word file could not be read." />;
  return (
    <div className="docs-office">
      <div className="docs-pdf-head">
        <span className="docs-change-meta">Word document, read-only</span>
        <OpenInApp path={path} />
      </div>
      {html === null ? (
        <p className="docs-notice">Opening…</p>
      ) : (
        <div className="docs-office-body docs-reading" onClick={interceptLinks} dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  );
}

/** An Excel file, read-only: one tab per sheet, each a table of its cells as text. */
export function XlsxView({ path }: { path: string }) {
  const { blob, error } = useFileBlob(path);
  const [sheets, setSheets] = useState<string[] | null>(null);
  const [sheet, setSheet] = useState(0);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [failed, setFailed] = useState(false);
  const lib = useRef<typeof import("read-excel-file") | null>(null);

  useEffect(() => {
    if (!blob) return;
    let live = true;
    setSheets(null);
    setFailed(false);
    void import("read-excel-file")
      .then(async (m) => {
        lib.current = m;
        const names = await m.readSheetNames(blob);
        if (live) {
          setSheets(names);
          setSheet(0);
        }
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [blob]);

  useEffect(() => {
    if (!blob || !sheets || !lib.current) return;
    let live = true;
    setRows(null);
    void lib.current
      .default(blob, { sheet: sheet + 1 })
      .then((r) => live && setRows(sheetRows(r as unknown[][])))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [blob, sheets, sheet]);

  if (error) return <Failure path={path} text={error} />;
  if (failed) return <Failure path={path} text="This Excel file could not be read." />;
  return (
    <div className="docs-office">
      <div className="docs-pdf-head">
        {(sheets ?? []).map((name, i) => (
          <button key={name} className={`docs-btn${i === sheet ? " primary" : ""}`} onClick={() => setSheet(i)}>
            {name}
          </button>
        ))}
        <OpenInApp path={path} />
      </div>
      {rows === null ? (
        <p className="docs-notice">Opening…</p>
      ) : (
        <div className="docs-csv">
          <table className="docs-csv-grid">
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className="docs-xlsx-cell">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
