import type { FileKind } from './kind.ts';

const ZIP = [0x50, 0x4b, 0x03, 0x04];

/** The media type of a stored slicer project. */
export const PROJECT_MEDIA_TYPE = 'model/3mf';

/**
 * A slicer project 3MF of a plate version (plate version project design, "Storage and data"): a zip
 * by its signature; whether it is a 3MF is read from its entries once stored. Up to 256 MiB; callers
 * pass the farm's `projectMaxMiB` to `FileStore.put` as `maxBytes`. A 3MF is compressed already, so
 * it is stored plain.
 */
export const PROJECT_KIND: FileKind = {
  name: 'project',
  maxBytes: 256 * 1024 * 1024,
  headBytes: ZIP.length,
  detect: (head) => (ZIP.every((byte, i) => head[i] === byte) ? PROJECT_MEDIA_TYPE : null),
  defaultBackend: 'disk',
};
