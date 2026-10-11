import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';

/**
 * A PDF ATTACHMENT, picked from the phone and read for upload.
 *
 * Checked here before anything is sent — it must really be a PDF (its bytes
 * start "%PDF", whatever the file is called) and at most 10 MB — so a wrong or
 * oversized file is refused at once instead of after a long upload. The
 * server checks the same again.
 */

export const MAX_PDF_BYTES = 10 * 1024 * 1024;

export interface PickedPdf {
  uri: string;
  name: string;
  size: number;
  base64: string;
}

export async function pickPdf(): Promise<PickedPdf | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: 'application/pdf',
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];

  const size = asset.size ?? (await FileSystem.getInfoAsync(asset.uri) as any)?.size ?? 0;
  if (size > MAX_PDF_BYTES) {
    throw new Error(`That PDF is ${(size / 1024 / 1024).toFixed(1)} MB. The limit is 10 MB — please attach a smaller file.`);
  }
  const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
  // "%PDF" in base64 is "JVBERi".
  if (!base64.startsWith('JVBERi')) throw new Error('That file is not a PDF.');
  return { uri: asset.uri, name: asset.name || 'document.pdf', size, base64 };
}
