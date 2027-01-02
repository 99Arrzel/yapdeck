import { MAX_IMAGE_CHARS, MAX_IMAGES, type Upload } from '../shared';

const maxSide = 1920;
const maxBytes = Math.floor(MAX_IMAGE_CHARS / MAX_IMAGES / 4) * 3;
const mimeType = 'image/jpeg';

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve((reader.result as string).slice(`data:${mimeType};base64,`.length));
    reader.readAsDataURL(blob);
  });
}

async function jpeg(source: Blob): Promise<Upload> {
  const image = new Image();
  const canvas = document.createElement('canvas');
  const url = URL.createObjectURL(source);
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not process this image.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    // Encode only pixels, never the original filename or metadata.
    for (const quality of [0.83, 0.62, 0.4]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mimeType, quality));
      if (blob?.type === mimeType && blob.size <= maxBytes) {
        return { mimeType, data: await base64(blob) };
      }
    }
    throw new Error('Image exceeds the attachment limit.');
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

export async function prepareImages(sources: Blob[], limit: number) {
  const images: Upload[] = [];
  let failed = false;
  let i = 0;
  for (; i < sources.length && images.length < limit; i++) {
    try { images.push(await jpeg(sources[i])); } catch { failed = true; }
  }
  return { images, failed, overflow: i < sources.length };
}
