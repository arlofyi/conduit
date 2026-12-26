import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { VaultAsset } from "../types";
import { AudioPlayer } from "./AudioPlayer";
import { OpenInApp } from "./OpenInApp";

/** Bytes Rust read, as a Blob URL (revoked when the view goes). */
export function useAssetUrl(path: string): { url: string | null; blob: Blob | null; error: boolean } {
  const [url, setUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    setUrl(null);
    setError(false);
    invoke<VaultAsset>("vault_asset", { path })
      .then((a) => {
        if (!live) return;
        const bin = atob(a.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const data = new Blob([bytes], { type: a.mime });
        made = URL.createObjectURL(data);
        setBlob(data);
        setUrl(made);
      })
      .catch(() => live && setError(true));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);
  return { url, blob, error };
}

/** Audio and video, played from the file's bytes. Over the size cap, or a format the
 *  system cannot play, says so and offers the default app. */
export function MediaView({ path, kind, start }: { path: string; kind: "audio" | "video"; start: number | null }) {
  const { url, blob, error } = useAssetUrl(path);
  const [unplayable, setUnplayable] = useState(false);
  if (error || unplayable) {
    return (
      <div className="docs-notice">
        <p>{error ? "This file is too large to play here." : "This file cannot be played here."}</p>
        <OpenInApp path={path} />
      </div>
    );
  }
  if (!url || !blob) return <p className="docs-notice">Opening…</p>;
  return kind === "audio" ? (
    <AudioPlayer key={url} path={path} url={url} blob={blob} start={start} onUnplayable={() => setUnplayable(true)} />
  ) : (
    <video className="docs-media" src={url} controls onError={() => setUnplayable(true)} />
  );
}
