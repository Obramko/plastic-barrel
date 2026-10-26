import { detectImageType, IMAGE_MEDIA_TYPES } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import { fail } from './errors.ts';

const LIMIT = 5 * 1024 * 1024;

/**
 * A picture upload: the raw bytes of a PNG, JPEG or WebP file as the body, with its media type. The
 * schema only documents the body; `readImage` checks the bytes themselves, whatever the declared type.
 */
export const ImageBody = {
  limit: LIMIT,
  limitText: '5 MB',
  schema: {
    content: Object.fromEntries(
      IMAGE_MEDIA_TYPES.map((type) => [
        type,
        { schema: { description: `The picture as ${type} bytes.` } },
      ]),
    ),
  },
  invalid: fail('invalid_image', 'The file is not a PNG, JPEG or WebP picture'),
};

/** Lets routes take a picture as their body. */
export function registerImageParser(app: FastifyInstance): void {
  app.addContentTypeParser(
    [...IMAGE_MEDIA_TYPES],
    { parseAs: 'buffer', bodyLimit: LIMIT },
    (_request, body, done) => done(null, body),
  );
}

/** The uploaded bytes when they are a picture the manager serves, else null. */
export function readImage(body: unknown): Buffer | null {
  return Buffer.isBuffer(body) && detectImageType(body) !== null ? body : null;
}
