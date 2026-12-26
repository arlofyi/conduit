import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { VaultAsset } from "../types";
import { OpenInApp } from "./OpenInApp";

/** The most a Word or Excel file is read here (decision 9). */
export const OFFICE_MAX_BYTES = 10 * 1024 * 1024;

/** A file's bytes, read by Rust, up to the most a viewer opens. */
export function useFileBytes(path: string): { bytes: Uint8Array<ArrayBuffer> | null; error: string | null } {
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setBytes(null);
    setError(null);
    invoke<VaultAsset>("vault_asset", { path })
      .then((a) => {
        if (!live) return;
        const bin = atob(a.base64);
        if (bin.length > OFFICE_MAX_BYTES) return setError("This file is too large to show here.");
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        setBytes(out);
      })
      .catch(() => live && setError("This file is too large to show here."));
    return () => {
      live = false;
    };
  }, [path]);
  return { bytes, error };
}

export function Failure({ path, text }: { path: string; text: string }) {
  return (
    <div className="docs-notice">
      <p>{text}</p>
      <OpenInApp path={path} />
    </div>
  );
}
