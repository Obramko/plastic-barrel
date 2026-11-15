/** The manifest of a farm archive, as the page reads it from the file before sending it. */
export interface ArchiveManifest extends Record<string, unknown> {
  format: 'plastic-barrel-backup';
  createdAt: string;
  appVersion: string;
  /** Whether the archive carries the encryption key of its farm. */
  hasKey: boolean;
}

const BLOCK = 512;
/** More than any manifest needs; the rest of the archive stays unread. */
const HEAD_BYTES = 64 * 1024;

function text(bytes: Uint8Array, start: number, length: number): string {
  const field = bytes.subarray(start, start + length);
  const end = field.indexOf(0);
  return new TextDecoder().decode(end === -1 ? field : field.subarray(0, end));
}

/**
 * Reads `manifest.json`, the first entry of a farm archive (backup and restore design, section 2),
 * from the start of the file. Null when the file is not a farm archive. The server checks the
 * manifest again; this only lets the page say what the file is before anything is sent.
 */
export async function readArchiveManifest(file: Blob): Promise<ArchiveManifest | null> {
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (head.length < BLOCK || !text(head, 257, 6).startsWith('ustar')) return null;
  if (text(head, 0, 100) !== 'manifest.json') return null;
  const size = Number.parseInt(text(head, 124, 12).trim() || '0', 8);
  if (!Number.isFinite(size) || size <= 0 || BLOCK + size > head.length) return null;
  let value: unknown;
  try {
    value = JSON.parse(text(head, BLOCK, size));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const manifest = value as Record<string, unknown>;
  if (
    manifest.format !== 'plastic-barrel-backup' ||
    typeof manifest.createdAt !== 'string' ||
    typeof manifest.appVersion !== 'string'
  ) {
    return null;
  }
  return {
    ...manifest,
    format: 'plastic-barrel-backup',
    createdAt: manifest.createdAt,
    appVersion: manifest.appVersion,
    hasKey: typeof manifest.secretKey === 'string',
  };
}
