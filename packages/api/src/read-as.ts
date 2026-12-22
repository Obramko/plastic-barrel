import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from './auth/plugin.ts';
import { READ_HEADER } from './routes/reads.ts';

/** Names the reader of a request the server makes to itself; from outside it names nobody. */
const READER_HEADER = 'x-pb-reader';

/** Reads a GET route of this server as a person who has no session here, such as one in a chat. */
export type ReadAs = (person: Principal, url: string) => Promise<{ status: number; body: unknown }>;

declare module 'fastify' {
  interface FastifyInstance {
    readAs: ReadAs;
  }
}

/**
 * The readers of the reads that run now. Each read has an id of its own that exists only while it
 * runs, so the header of a request from outside finds nobody and the request signs in as usual.
 */
export class Readers {
  readonly #running = new Map<string, Principal>();

  /** The person the read runs as, or null for every other request. */
  of(request: FastifyRequest): Principal | null {
    const id = request.headers[READER_HEADER];
    return typeof id === 'string' ? (this.#running.get(id) ?? null) : null;
  }

  /** How many reads run now. */
  get size(): number {
    return this.#running.size;
  }

  /**
   * Reads through `app`: the route's permission, scope and answer are those the person would get.
   * Only a GET that answers with JSON is read, as in `POST /api/reads`.
   */
  through(app: FastifyInstance): ReadAs {
    return async (person, url) => {
      const id = randomUUID();
      this.#running.set(id, person);
      try {
        const headers = { [READ_HEADER]: '1', [READER_HEADER]: id };
        const answer = await app.inject({ method: 'GET', url, headers });
        const json = String(answer.headers['content-type'] ?? '').includes('application/json');
        return { status: answer.statusCode, body: json ? answer.json() : null };
      } finally {
        this.#running.delete(id);
      }
    };
  }
}
