/**
 * Write a picture held as a `data:image/...;base64,` URL (one a document page posted, or a
 * chat image) into this phone's cache, where the image viewer, Save and Share can read it.
 * Native file module: never imported under jest (the parsing is logic/image.ts).
 */
import { Directory, File, Paths } from "expo-file-system";
import { parsePictureDataUrl } from "../logic/image";

let shot = 0;

export function cachePicture(dataUrl: string): { uri: string; mime: string } {
  const pic = parsePictureDataUrl(dataUrl);
  if (!pic) throw new Error("not a picture");
  const dir = new Directory(Paths.cache, "conduit-view");
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, `picture-${Date.now()}-${++shot}.${pic.ext}`);
  file.create({ overwrite: true });
  file.write(pic.base64, { encoding: "base64" });
  return { uri: file.uri, mime: pic.mime };
}
