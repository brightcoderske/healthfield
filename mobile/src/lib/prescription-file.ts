import * as DocumentPicker from "expo-document-picker";
import { File as StoredFile } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";

export type Picked = { name: string; preview: string | null; file: Blob };
export type Pick = { picked: Picked } | { problem: string } | null;
const MAX_BYTES = 10 * 1024 * 1024;

function accept(uri: string, name: string, preview: boolean, webFile?: Blob): Pick {
  const file: Blob = Platform.OS === "web" && webFile ? webFile : new StoredFile(uri);
  if (!file.size) return { problem: "That file is empty or could not be read. Please choose another." };
  if (file.size > MAX_BYTES) return { problem: "That file is larger than 10 MB. Please choose a smaller one." };
  return { picked: { name, preview: preview ? uri : null, file } };
}
function fromImage(result: ImagePicker.ImagePickerResult | null): Pick {
  const asset = result && !result.canceled ? result.assets[0] : null;
  return asset ? accept(asset.uri, "Photo of your prescription", true, asset.file) : null;
}
// Saving at slightly lower quality also turns an iPhone's HEIC photo into the JPEG the pharmacy accepts.
const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.8, exif: false };
const failed: Pick = { problem: "That could not be opened. Please try again." };

export async function takePhoto(): Promise<Pick> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { problem: "Allow the camera for this app in your phone's settings, or choose a photo instead." };
    return fromImage(await ImagePicker.launchCameraAsync(options));
  } catch { return failed; }
}
export async function choosePhoto(): Promise<Pick> {
  try { return fromImage(await ImagePicker.launchImageLibraryAsync(options)); } catch { return failed; }
}
export async function choosePdf(): Promise<Pick> {
  try {
    const result = await DocumentPicker.getDocumentAsync({ type: "application/pdf", copyToCacheDirectory: true });
    const asset = result.canceled ? null : result.assets[0];
    return asset ? accept(asset.uri, asset.name, false, asset.file) : null;
  } catch { return failed; }
}
/** Android may close the app behind the camera to free memory; this gets the photo back after. */
export async function recoverPhoto(): Promise<Pick> {
  if (Platform.OS !== "android") return null;
  try {
    const result = await ImagePicker.getPendingResultAsync();
    return result && "canceled" in result ? fromImage(result) : null;
  } catch { return null; }
}
