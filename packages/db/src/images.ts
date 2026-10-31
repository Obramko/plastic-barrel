import type { FileKind } from './files/index.ts';

export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

function startsWith(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  return prefix.every((byte, index) => bytes[offset + index] === byte);
}

const ASCII = (text: string) => [...text].map((char) => char.charCodeAt(0));

/**
 * What kind of picture the bytes are, read from their signature, or null when they are none of the
 * kinds the manager serves. A declared content type is never trusted on its own.
 */
export function detectImageType(bytes: Uint8Array): ImageMediaType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ASCII('RIFF')) && startsWith(bytes, ASCII('WEBP'), 8)) return 'image/webp';
  return null;
}

/**
 * The kind of file the pictures of models and printers are (file storage design, section 10): a PNG,
 * JPEG or WebP picture up to 5 MiB, read from its signature. Stored on the disk by default.
 */
export const IMAGE_KIND: FileKind = {
  name: 'image',
  maxBytes: 5 * 1024 * 1024,
  // The longest signature, WebP's `RIFF`, four size bytes and `WEBP`.
  headBytes: 12,
  detect: detectImageType,
  defaultBackend: 'disk',
};
