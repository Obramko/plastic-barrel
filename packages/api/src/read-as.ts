import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from './auth/plugin.ts';
import { READ_HEADER } from './routes/reads.ts';

/** Names the person of a request the server makes to itself; from outside it names nobody. */
const READER_HEADER = 'x-pb-reader';

/** Reads a GET route of this server as a person who has no session here, such as one in a chat. */
export type ReadAs = (person: Principal, url: string) => Promise<{ status: number; body: unknown }>;

/**
 * Reads each address once and gives every later caller the same body, for one person and one question:
 * what an answer is made of overlaps. Nobody may change a body they get.
 */
export function readingOnce(readAs: ReadAs): ReadAs {
  const read = new Map<string, ReturnType<ReadAs>>();
  return (person, url) => {
    const known = read.get(url) ?? readAs(person, url);
    read.set(url, known);
    return known;
  };
}

/** Runs a route of this server that changes the farm, as such a person: with their permissions. */
export type ActAs = (
  person: Principal,
  request: { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; body?: object },
) => Promise<{ status: number; body: unknown }>;

declare module 'fastify' {
  interface FastifyInstance {
    readAs: ReadAs;
    actAs: ActAs;
  }
}

/**
 * The people of the requests the server makes to itself now. Each has an id of its own that exists only
 * while it runs, so the header of a request from outside finds nobody and signs in as usual.
 */
export class Readers {
  readonly #running = new Map<string, Principal>();

  /** The person the request runs as, or null for every other one. */
  of(request: FastifyRequest): Principal | null {
    const id = request.headers[READER_HEADER];
    return typeof id === 'string' ? (this.#running.get(id) ?? null) : null;
  }

  /** How many of them run now. */
  get size(): number {
    return this.#running.size;
  }

  /**
   * Reads through `app`: the route's permission, scope and answer are those the person would get.
   * Only a GET that answers with JSON is read, as in `POST /api/reads`.
   */
  through(app: FastifyInstance): ReadAs {
    return (person, url) => this.#run(app, person, { method: 'GET', url });
  }

  /** Acts through `app`, so that the route refuses and logs as it does for the app's button. */
  acting(app: FastifyInstance): ActAs {
    return (person, { method, url, body }) =>
      this.#run(app, person, { method, url, ...(body === undefined ? {} : { payload: body }) });
  }

  async #run(
    app: FastifyInstance,
    person: Principal,
    request: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; payload?: object },
  ): Promise<{ status: number; body: unknown }> {
    const id = randomUUID();
    this.#running.set(id, person);
    try {
      const headers = {
        ...(request.method === 'GET' ? { [READ_HEADER]: '1' } : {}),
        [READER_HEADER]: id,
      };
      const answer = await app.inject({ ...request, headers });
      const json = String(answer.headers['content-type'] ?? '').includes('application/json');
      return { status: answer.statusCode, body: json ? answer.json() : null };
    } finally {
      this.#running.delete(id);
    }
  }
}
