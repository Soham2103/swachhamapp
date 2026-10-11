import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulatorModule from 'expo-image-manipulator';

/**
 * A DOCUMENT PHOTO, ALWAYS AS A JPG.
 *
 * Taken with the camera or chosen from the phone, then re-encoded as a JPG
 * (whatever it was — PNG, HEIC, WebP) and scaled so its longest side is at
 * most 1600 px: sharp enough to read a certificate, small enough to upload.
 * The server checks the bytes are a JPG before it stores anything.
 */

const MAX_SIDE = 1600;
const QUALITY = 0.75;

export interface DocumentPhoto {
  /** Local file of the converted JPG, for the preview. */
  uri: string;
  /** The JPG as base64, for the upload. */
  base64: string;
}

/** Re-encodes an image as a JPG, scaled down if it is larger than MAX_SIDE. */
async function toJpeg(uri: string, width?: number, height?: number): Promise<DocumentPhoto> {
  const w = width || 0;
  const h = height || 0;
  const resize = w >= h
    ? (w > MAX_SIDE ? { width: MAX_SIDE } : null)
    : (h > MAX_SIDE ? { height: MAX_SIDE } : null);

  const mod: any = ImageManipulatorModule;
  // The current API (SDK 52+): manipulate -> render -> save.
  if (mod.ImageManipulator?.manipulate) {
    const context = mod.ImageManipulator.manipulate(uri);
    if (resize) context.resize(resize);
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ format: mod.SaveFormat.JPEG, compress: QUALITY, base64: true });
    if (!saved?.base64) throw new Error('The photo could not be converted to JPG.');
    return { uri: saved.uri, base64: saved.base64 };
  }
  // Older API, kept as a fallback.
  const saved = await mod.manipulateAsync(uri, resize ? [{ resize }] : [], {
    compress: QUALITY,
    format: mod.SaveFormat.JPEG,
    base64: true,
  });
  if (!saved?.base64) throw new Error('The photo could not be converted to JPG.');
  return { uri: saved.uri, base64: saved.base64 };
}

/**
 * Asks for the camera permission when needed, opens the camera or the
 * photo picker, and returns the picked image as a JPG. Null when the user
 * cancels.
 */
export async function pickDocumentPhoto(source: 'camera' | 'library'): Promise<DocumentPhoto | null> {
  if (source === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      throw new Error('Camera permission is needed to take a photo. Allow it in the phone settings.');
    }
  }
  // THE GALLERY NEEDS NO PERMISSION. launchImageLibraryAsync opens Android's
  // photo picker, which returns only the image the user chooses. The app
  // declares no media permission (Google Play's photo policy), so asking
  // for one here would always be refused and block a path that works.

  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'],
    quality: 1,
    allowsEditing: false,
    base64: false,
  };
  const result = source === 'camera'
    ? await ImagePicker.launchCameraAsync(options)
    : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets?.length) return null;

  const asset = result.assets[0];
  return toJpeg(asset.uri, asset.width, asset.height);
}
