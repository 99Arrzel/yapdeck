import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { MAX_IMAGE_CHARS, MAX_IMAGES, type Upload } from '../shared';

const maxSide = 1920;
const maxChars = Math.floor(MAX_IMAGE_CHARS / MAX_IMAGES);
const options = { mediaTypes: ['images'], exif: false } satisfies ImagePicker.ImagePickerOptions;

export async function pickImages(source: 'camera' | 'library', limit: number): Promise<string[]> {
  if (source === 'camera' && Platform.OS !== 'web') {
    const { granted } = await ImagePicker.requestCameraPermissionsAsync();
    if (!granted) throw new Error('Camera access was denied.');
  }
  try {
    // On web the picker must open directly from the button press, before any await.
    const result = source === 'camera'
      ? await ImagePicker.launchCameraAsync({ ...options, cameraType: ImagePicker.CameraType.back })
      : await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: true, selectionLimit: limit,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current });
    return result.assets?.map(asset => asset.uri) ?? [];
  } catch {
    throw new Error(source === 'camera' ? 'Could not open the camera.' : 'Could not open the photo library.');
  }
}

export async function pasteImage(): Promise<string[]> {
  const image = await Clipboard.getImageAsync({ format: 'png' }).catch(() => {
    throw new Error('Could not read the clipboard. Check clipboard access or choose a photo from your library.');
  });
  if (!image) throw new Error('No image was pasted. Copy an image or choose one from your library.');
  return [image.data];
}

function removeTemporary(uri: string) {
  if (Platform.OS === 'web') {
    if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  } else if (uri.startsWith(Paths.cache.uri.replace(/\/?$/, '/'))) {
    // The picker/manipulator return app cache files, not the original photos.
    try { new File(uri).delete(); } catch { /* The OS can still evict the cached file. */ }
  }
}

async function jpeg(uri: string): Promise<Upload> {
  const context = ImageManipulator.manipulate(uri, { maxWidth: maxSide, maxHeight: maxSide });
  try {
    const image = await context.renderAsync();
    try {
      // Encode pixels into a new file so location, filenames and camera metadata are never sent.
      for (const compress of [0.83, 0.62, 0.4]) {
        const { base64, uri: saved } = await image.saveAsync({ base64: true, format: SaveFormat.JPEG, compress });
        removeTemporary(saved);
        if (base64 && base64.length <= maxChars) return { mimeType: 'image/jpeg', data: base64 };
      }
      throw new Error('Image exceeds the attachment limit.');
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

export async function prepareImages(uris: string[], limit: number) {
  const images: Upload[] = [];
  let failed = false;
  let i = 0;
  try {
    for (; i < uris.length && images.length < limit; i++) {
      try { images.push(await jpeg(uris[i])); } catch { failed = true; }
    }
  } finally {
    for (const uri of uris) removeTemporary(uri);
  }
  return { images, failed, overflow: i < uris.length };
}
