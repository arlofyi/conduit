/** Raster types the phone will render inline. Same allowlist as desktop's
 * SessionChat: anything else (SVG, HTML, a type with parameters) is refused. */
const RASTER = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** A `data:` URI for an inline image, or null when it must show as a pill. */
export function imageDataUri(mediaType: string, data: string | null): string | null {
  if (!data || !RASTER.has(mediaType)) return null;
  return `data:${mediaType};base64,${data}`;
}

/** The parts of a `data:image/...;base64,` URL: its type, its payload and a file extension.
 * null for anything else. */
export function parsePictureDataUrl(dataUrl: string): { mime: string; base64: string; ext: string } | null {
  const m = /^data:(image\/[a-z.+-]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const ext = m[1] === "image/jpeg" ? "jpg" : m[1] === "image/svg+xml" ? "svg" : m[1].split("/")[1];
  return { mime: m[1], base64: m[2], ext };
}

/** The file name the viewer shows (and saves under) for a picture sent in a chat. */
export function chatPictureName(mediaType: string): string {
  const ext = mediaType === "image/jpeg" ? "jpg" : mediaType.split("/")[1] || "png";
  return `chat-picture.${ext}`;
}
