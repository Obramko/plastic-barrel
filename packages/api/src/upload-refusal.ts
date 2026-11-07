import type { FastifyReply } from 'fastify';

/**
 * A request that is not an upload we can read. Shaped like a Fastify error (`FST_` code, status 400)
 * so the app's error handler answers it with `invalid_request`, and reads the rest of the body.
 */
export class UploadRejected extends Error {
  readonly statusCode = 400;
  readonly code = 'FST_UPLOAD_REJECTED';
}

/**
 * How long the rest of a refused upload may take to arrive before the connection is dropped. A proxy
 * has the refusal long before this, and a stop waits for the reading to end (`STOP_REQUESTS_MS`).
 */
export const REFUSED_UPLOAD_READ_MS = 10_000;

/**
 * Runs before every error answer, since any of them can come while a body is still arriving. Its
 * bytes are read and dropped, and the connection stays open for them. A proxy that passes the body
 * on as it arrives (`proxy_request_buffering off`) answers 502 when a write fails before it has read
 * the refusal, so the connection must not close under it, even though such a proxy asks for that
 * with `Connection: close`: only `keep-alive` in the answer stops Node closing after it. A request
 * with no body, or one that has arrived whole, is left alone, as is an injected one: it has no
 * `complete` and no socket to drop.
 */
export function readRestOfUpload(reply: FastifyReply): void {
  const { raw } = reply.request;
  if (raw.complete !== false) return;
  reply.header('Connection', 'keep-alive');
  const giveUp = setTimeout(() => raw.socket.destroy(), REFUSED_UPLOAD_READ_MS);
  giveUp.unref();
  raw.once('close', () => clearTimeout(giveUp));
  raw.resume();
}
