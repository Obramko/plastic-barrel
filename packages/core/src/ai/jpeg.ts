const MARKER = 0xff;
const START = 0xd8;
const END = 0xd9;
const SCAN = 0xda;
const APP0 = 0xe0;
const APP14 = 0xee;
const APP15 = 0xef;
const COMMENT = 0xfe;

/** The two notes a decoder needs for the colours: plain JFIF, without a thumbnail, and Adobe's. */
const JFIF_LENGTH = 16;
const ADOBE_LENGTH = 14;

const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;

/** Whether a segment only describes the picture, so it may hold a place, a name or a thumbnail. */
function isNote(marker: number, length: number): boolean {
  if (marker === APP0) return length !== JFIF_LENGTH;
  if (marker === APP14) return length !== ADOBE_LENGTH;
  return (marker > APP0 && marker <= APP15) || marker === COMMENT;
}

/**
 * The JPEG without what describes it: where and when it was taken, comments, thumbnails and whatever
 * follows the picture. The picture's own data stays byte for byte. Null when it is no JPEG.
 */
export function withoutJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes[0] !== MARKER || bytes[1] !== START) return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  let hasScan = false;
  while (at < bytes.length) {
    if (bytes[at] !== MARKER) return null;
    const marker = bytes[at + 1];
    if (marker === MARKER) {
      // Any number of these may stand before a marker.
      at += 1;
      continue;
    }
    if (marker === undefined || marker === END) break;
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    let end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    if (marker === SCAN) {
      hasScan = true;
      while (end < bytes.length) {
        const next = bytes[end + 1];
        if (bytes[end] === MARKER && next !== undefined && next !== 0 && !isRestart(next)) break;
        end += 1;
      }
    }
    if (!isNote(marker, length)) kept.push(bytes.subarray(at, end));
    at = end;
  }
  if (!hasScan) return null;
  kept.push(Uint8Array.of(MARKER, END));
  const picture = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of kept) {
    picture.set(part, offset);
    offset += part.length;
  }
  return picture;
}
