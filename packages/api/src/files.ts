import { Readable } from 'node:stream';
import { Busboy, type BusboyHeaders, type BusboyInstance } from '@fastify/busboy';
import {
  type ByteRange,
  type Delivery,
  type FileKind,
  FileStorageError,
  type FileStore,
  type StoredFile,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fail } from './errors.ts';

/** What the bytes of a stored file allow: they never change, so a browser keeps them for a year. */
const CACHE_CONTROL = 'private, max-age=31536000, immutable';

const STATUS: Record<FileStorageError['code'], number> = {
  file_too_large: 413,
  file_type_not_allowed: 415,
  storage_full: 507,
  file_missing: 410,
};

/**
 * Lets routes take the request body as a stream: for each of `mediaTypes` and for multipart forms
 * the body is the request itself, unread, so `receiveUpload` can hand it to the file store without
 * holding the file in memory. Fastify applies no body limit to such a body; the kind's size limit
 * does the work while the bytes arrive.
 */
export function registerUploadParsers(
  app: FastifyInstance,
  mediaTypes: readonly string[],
  options: { multipart?: boolean } = {},
): void {
  const types =
    options.multipart === false ? [...mediaTypes] : [...mediaTypes, 'multipart/form-data'];
  app.addContentTypeParser(types, (_request, payload, done) => done(null, payload));
}

/**
 * A request that is not an upload we can read. Shaped like a Fastify error (`FST_` code, status 400)
 * so the app's error handler answers it with `invalid_request`.
 */
class UploadRejected extends Error {
  readonly statusCode = 400;
  readonly code = 'FST_UPLOAD_REJECTED';
}

/**
 * Stores what a request uploads and returns the stored file. The body is either the raw bytes of the
 * file (its `Content-Length`, when sent, lets a file over the limit or a full disk be refused before
 * a byte is read) or a multipart form, whose first file part is the file; other fields and later
 * files are ignored, and a form with more than 20 parts before its file is refused. The route must
 * have been given the body as a stream by `registerUploadParsers`. Failures of the storage are
 * thrown as `FileStorageError`; answer them with `sendFileError`.
 */
export function receiveUpload(
  request: FastifyRequest,
  files: FileStore,
  kind: FileKind,
  options: { maxBytes?: number } = {},
): Promise<StoredFile> {
  const body = request.body;
  if (!(body instanceof Readable)) {
    throw new Error('The route does not take its body as a stream: call registerUploadParsers');
  }
  const contentType = request.headers['content-type'] ?? '';
  if (/^multipart\/form-data\b/i.test(contentType)) {
    return receiveForm(request, body, files, kind, options);
  }
  const length = Number(request.headers['content-length']);
  const maxBytes = options.maxBytes ?? kind.maxBytes;
  if (Number.isSafeInteger(length) && length > maxBytes) {
    // The declared size is enough to refuse; reading the bytes first would only waste them.
    return Promise.reject(
      new FileStorageError('file_too_large', `The file is larger than ${maxBytes} bytes`, {
        limitBytes: maxBytes,
      }),
    );
  }
  return files.put(body, kind, {
    ...options,
    ...(Number.isSafeInteger(length) && length >= 0 ? { expectedBytes: length } : {}),
  });
}

/** Hands the first file part of a multipart form to the store while the form is still arriving. */
function receiveForm(
  request: FastifyRequest,
  body: Readable,
  files: FileStore,
  kind: FileKind,
  options: { maxBytes?: number },
): Promise<StoredFile> {
  return new Promise((resolve, reject) => {
    let busboy: BusboyInstance;
    try {
      // An upload is one file and a few fields; a form that is more is refused, not read on.
      busboy = new Busboy({
        headers: request.headers as BusboyHeaders,
        limits: { files: 1, parts: 20, fieldSize: 64 * 1024 },
      });
    } catch (error) {
      reject(new UploadRejected(error instanceof Error ? error.message : 'Invalid form'));
      return;
    }
    let received: Readable | null = null;
    // Fields are not read: a listener makes busboy hand them over, none makes it skip them.
    // With `files: 1` busboy skips any later file itself.
    busboy.on('file', (_name, stream) => {
      received = stream;
      files.put(stream, kind, options).then(resolve, (error: unknown) => {
        // Keep reading so the rest of the form does not stall behind the refused file.
        stream.resume();
        reject(error);
      });
    });
    busboy.on('partsLimit', () => {
      if (received === null) reject(new UploadRejected('The form has too many parts'));
    });
    busboy.on('finish', () => {
      if (received === null) reject(new UploadRejected('The form has no file'));
    });
    busboy.on('error', (error: Error) => reject(new UploadRejected(error.message)));
    // A request that breaks off ends neither busboy nor the file; fail the file so the store lets go.
    body.on('error', (error) => {
      if (received === null) reject(error);
      else received.destroy(error);
    });
    body.pipe(busboy);
  });
}

/** A stored upload with the name the form gave the file and the form's other fields. */
export interface ReceivedFile {
  file: StoredFile;
  /** The file name of a form's file part; null for a raw body. */
  name: string | null;
  /** The form's text fields, read whole; empty for a raw body. */
  fields: Record<string, string>;
}

/**
 * Stores what a request uploads like `receiveUpload`, and also gives the form's file name and its
 * text fields, wherever they stand in the form: the answer comes once the whole form is read.
 */
export function receiveNamedUpload(
  request: FastifyRequest,
  files: FileStore,
  kind: FileKind,
  options: { maxBytes?: number } = {},
): Promise<ReceivedFile> {
  const body = request.body;
  const contentType = request.headers['content-type'] ?? '';
  if (!(body instanceof Readable) || !/^multipart\/form-data\b/i.test(contentType)) {
    return receiveUpload(request, files, kind, options).then((file) => ({
      file,
      name: null,
      fields: {},
    }));
  }
  return new Promise((resolve, reject) => {
    let busboy: BusboyInstance;
    try {
      busboy = new Busboy({
        headers: request.headers as BusboyHeaders,
        limits: { files: 1, parts: 20, fieldSize: 64 * 1024 },
      });
    } catch (error) {
      reject(new UploadRejected(error instanceof Error ? error.message : 'Invalid form'));
      return;
    }
    const fields: Record<string, string> = {};
    let received: Readable | null = null;
    let stored: Promise<StoredFile> | null = null;
    let name: string | null = null;
    busboy.on('field', (field: string, value: string) => {
      fields[field] = value;
    });
    busboy.on('file', (_field: string, stream: Readable, filename: string) => {
      received = stream;
      name = filename === '' ? null : filename;
      stored = files.put(stream, kind, options);
      // A refused file is answered at once; the rest of the form is read and dropped.
      stored.catch((error: unknown) => {
        stream.resume();
        reject(error);
      });
    });
    busboy.on('partsLimit', () => {
      if (received === null) reject(new UploadRejected('The form has too many parts'));
    });
    busboy.on('finish', () => {
      if (stored === null) {
        reject(new UploadRejected('The form has no file'));
        return;
      }
      stored.then((file) => resolve({ file, name, fields }), reject);
    });
    busboy.on('error', (error: Error) => reject(new UploadRejected(error.message)));
    // A request that breaks off ends neither busboy nor the file: fail both, and the answer.
    body.on('error', (error) => {
      (received as Readable | null)?.destroy(error);
      reject(error);
    });
    body.pipe(busboy);
  });
}

/** How long the rest of a refused upload may take to arrive before the connection is dropped. */
export const REFUSED_UPLOAD_READ_MS = 30_000;

/**
 * Call before answering a refused upload whose body may still be arriving. Its bytes are read and
 * dropped, and the connection stays open for them. A proxy that passes the body on as it arrives
 * (`proxy_request_buffering off`) answers 502 when a write fails before it has read the refusal, so
 * the connection must not close under it, even though such a proxy asks for that with
 * `Connection: close`: only `keep-alive` in the answer stops Node closing after it.
 */
export function readRestOfUpload(reply: FastifyReply): void {
  const { raw } = reply.request;
  if (raw.complete) return;
  reply.header('Connection', 'keep-alive');
  const giveUp = setTimeout(() => raw.socket.destroy(), REFUSED_UPLOAD_READ_MS);
  giveUp.unref();
  raw.once('close', () => clearTimeout(giveUp));
  raw.resume();
}

/** Answers a failure of the file storage with its status and an error body. */
export function sendFileError(reply: FastifyReply, error: FileStorageError): FastifyReply {
  if (error.code !== 'file_missing') readRestOfUpload(reply);
  return reply.code(STATUS[error.code]).send(fail(error.code, error.message));
}

/** The span a `Range` header asks for, `'whole'` when it is absent or not one we follow, else null. */
function parseRange(header: string | undefined, size: number): ByteRange | 'whole' | null {
  const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return 'whole';
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return 'whole';
  if (first === '') {
    // The last `last` bytes.
    const count = Number(last);
    return count === 0 || size === 0 ? null : { start: Math.max(size - count, 0), end: size - 1 };
  }
  const start = Number(first);
  if (last !== '' && Number(last) < start) return 'whole';
  if (start >= size) return null;
  return { start, end: last === '' ? size - 1 : Math.min(Number(last), size - 1) };
}

/** Whether an `If-None-Match` header names `etag` (or everything). */
function hasEtag(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  return header
    .split(',')
    .map((item) => item.trim().replace(/^W\//, ''))
    .some((item) => item === '*' || item === etag);
}

/** The name as an RFC 5987 value: percent-encoded, with the characters `encodeURIComponent` keeps. */
function encodeName(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Sends a stored file from a route that has already checked the caller's right to it. The hash is
 * the `ETag`, so a client that has the file gets 304. Depending on the backend either the front
 * proxy sends the bytes (`X-Accel-Redirect`, including ranges) or this server does, honouring a
 * single `Range`. `downloadName` becomes the file name a browser offers.
 */
export async function sendStored(
  request: FastifyRequest,
  reply: FastifyReply,
  files: FileStore,
  file: StoredFile,
  options: { downloadName?: string } = {},
): Promise<FastifyReply> {
  const etag = `"${file.sha256}"`;
  // Set only on an answer that carries the file, never on an error: a 410 must not be cached.
  const describe = (): FastifyReply => {
    reply
      .header('ETag', etag)
      .header('Cache-Control', CACHE_CONTROL)
      .header('Content-Type', file.mediaType)
      .header('Accept-Ranges', 'bytes');
    if (options.downloadName !== undefined) {
      const name = encodeName(options.downloadName);
      reply.header('Content-Disposition', `inline; filename*=UTF-8''${name}`);
    }
    return reply;
  };

  if (hasEtag(request.headers['if-none-match'], etag)) {
    return reply.code(304).header('ETag', etag).header('Cache-Control', CACHE_CONTROL).send();
  }
  let delivery: Delivery;
  try {
    delivery = await files.delivery(file);
  } catch (error) {
    if (error instanceof FileStorageError) return sendFileError(reply, error);
    throw error;
  }
  if (delivery.kind === 'accel') {
    return describe().header('X-Accel-Redirect', delivery.path).send();
  }

  const range = parseRange(request.headers.range, file.sizeBytes);
  if (range === null) {
    return reply.code(416).header('Content-Range', `bytes */${file.sizeBytes}`).send();
  }
  const span = range === 'whole' ? undefined : range;
  // A HEAD request only needs the headers, so no file is opened for it. Fastify drops the body of
  // a HEAD answer but only keeps `Content-Length` when it is sent a stream, so it gets an empty one.
  let stream: Readable;
  if (request.method === 'HEAD') {
    stream = Readable.from([]);
  } else {
    try {
      stream = await files.open(file, span);
    } catch (error) {
      if (error instanceof FileStorageError) return sendFileError(reply, error);
      throw error;
    }
  }
  describe();
  if (span !== undefined) {
    reply.code(206).header('Content-Range', `bytes ${span.start}-${span.end}/${file.sizeBytes}`);
  }
  reply.header('Content-Length', span === undefined ? file.sizeBytes : span.end - span.start + 1);
  return reply.send(stream);
}
