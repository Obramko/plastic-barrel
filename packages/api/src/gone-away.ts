import type { FastifyReply } from 'fastify';

/** Aborts when the client goes away before the answer was sent, so slow work for it can stop. */
export function goneAway(reply: FastifyReply): AbortSignal {
  const gone = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) gone.abort();
  });
  return gone.signal;
}
