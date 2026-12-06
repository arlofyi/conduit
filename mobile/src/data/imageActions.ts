/**
 * What the image viewer does with a picture already in this phone's cache.
 * - Share: the system sheet. On iOS it holds "Save Image" (to Photos; Info.plist's
 *   NSPhotoLibraryAddUsageDescription is what makes that row work) and "Save to Files".
 * - Save (Android): into a folder through the Storage Access Framework, the last one
 *   remembered (Pictures, say). No photo-library permission is asked for on either OS.
 * Native modules: never imported under jest.
 */
import * as Sharing from "expo-sharing";
import { Alert, Platform } from "react-native";
import { saveToFolder } from "./saveFolder";
import { diag } from "./diagnostics";

export async function shareImage(uri: string, name: string, mime: string): Promise<void> {
  try {
    if (!(await Sharing.isAvailableAsync())) {
      Alert.alert("Sharing isn't available on this phone.");
      return;
    }
    await Sharing.shareAsync(uri, { mimeType: mime, dialogTitle: name, UTI: mime === "image/png" ? "public.png" : undefined });
  } catch (e) {
    diag.error("files", "image.shareFailed", e);
    Alert.alert("Couldn't share", e instanceof Error ? e.message : String(e));
  }
}

export async function saveImage(uri: string, name: string, mime: string, chooseNew = false): Promise<void> {
  if (Platform.OS !== "android") return shareImage(uri, name, mime);
  const r = await saveToFolder(uri, name, mime, chooseNew);
  if (r.ok) {
    Alert.alert("Saved", `Saved ${name} to ${r.folder}.`);
    return;
  }
  if (r.cancelled) return;
  diag.error("files", "image.saveFailed", undefined, r.error);
  Alert.alert("Couldn't save", r.error, [
    { text: "Cancel", style: "cancel" },
    { text: "Share…", onPress: () => void shareImage(uri, name, mime) },
    { text: "Choose folder", onPress: () => void saveImage(uri, name, mime, true) },
  ]);
}
