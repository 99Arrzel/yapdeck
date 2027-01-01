import { MAX_IMAGE_CHARS, MAX_IMAGES, type Prompt } from '../shared';

const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const base64 = /^[a-zA-Z0-9+/]+={0,2}$/;

export function parsePrompt(value: unknown): Prompt | undefined {
  if (!value || typeof value !== 'object') return;
  const { id: request, text, images = [], dictated = false } = value as Prompt;
  if (typeof request !== 'string' || !id.test(request) || typeof text !== 'string' || text.length > 32_768 ||
      typeof dictated !== 'boolean' || !Array.isArray(images) || images.length > MAX_IMAGES ||
      (!text.trim() && !images.length) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) return;
  let total = 0;
  for (const image of images) {
    if (!image || typeof image.data !== 'string') return;
    const { data, mimeType } = image;
    total += data.length;
    if (total > MAX_IMAGE_CHARS || data.length < 32 || data.length % 4 || !base64.test(data)) return;
    const header = Buffer.from(data.slice(0, 32), 'base64');
    if (mimeType === 'image/png') {
      if (header.readBigUInt64BE() !== 0x89504e470d0a1a0an || header.readUInt32BE(8) !== 13 ||
          header.toString('ascii', 12, 16) !== 'IHDR') return;
    } else if (mimeType !== 'image/jpeg' || header[0] !== 0xff || header[1] !== 0xd8 || header[2] !== 0xff) return;
  }
  return { id: request.toLowerCase(), text: text.trim(), dictated, images: images.length ? images : undefined };
}
