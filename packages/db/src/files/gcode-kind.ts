import type { FileKind } from './kind.ts';

/** Why a file is not gcode the manager takes (M2b spec 2.1). */
export type GcodeRefusal = 'binary_gcode' | 'three_mf' | 'not_gcode';

const BINARY_GCODE = [0x47, 0x43, 0x44, 0x45]; // "GCDE", PrusaSlicer's binary gcode
const ZIP = [0x50, 0x4b, 0x03, 0x04]; // a 3MF is a zip
const BOM = [0xef, 0xbb, 0xbf];

function startsWith(head: Uint8Array, signature: number[]): boolean {
  return signature.every((byte, index) => head[index] === byte);
}

/**
 * A first line gcode can start with: a comment, a G, M or T command, or a Klipper command word
 * such as `START_PRINT BED=60`.
 */
const GCODE_LINE = /^(;|[GMT]\d|[A-Z][A-Z0-9_]*(\s|$))/;

/**
 * Why the first bytes of a file are not gcode, or null when they are: binary gcode and 3MF by their
 * signatures, then text whose first non-blank line (after a UTF-8 BOM) starts like gcode and has
 * no NUL byte in the head.
 */
export function gcodeRefusal(head: Uint8Array): GcodeRefusal | null {
  if (startsWith(head, BINARY_GCODE)) return 'binary_gcode';
  if (startsWith(head, ZIP)) return 'three_mf';
  if (head.includes(0)) return 'not_gcode';
  const text = new TextDecoder('utf-8', { fatal: false }).decode(
    startsWith(head, BOM) ? head.subarray(BOM.length) : head,
  );
  const first = text.split(/\r?\n/).find((line) => line.trim() !== '');
  return first !== undefined && GCODE_LINE.test(first.trimStart()) ? null : 'not_gcode';
}

/** The media type of a stored gcode file. */
export const GCODE_MEDIA_TYPE = 'text/x-gcode';

/**
 * A sliced gcode file: the original of a plate version, its marked copy and every upload (M2b spec
 * 2.1). Up to 512 MiB; callers pass the farm's `gcodeMaxMiB` to `FileStore.put` as `maxBytes`.
 */
export const GCODE_KIND: FileKind = {
  name: 'gcode',
  maxBytes: 512 * 1024 * 1024,
  headBytes: 4096,
  detect: (head) => (gcodeRefusal(head) === null ? GCODE_MEDIA_TYPE : null),
  defaultBackend: 'disk',
};
