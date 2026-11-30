import createClient, { type Client } from 'openapi-fetch';
import type { paths } from './schema.d.ts';

export type { components, paths } from './schema.d.ts';

export interface ClientOptions {
  /** An API token (`pb_…`); sent as a bearer header. */
  token?: string;
  fetch?: typeof fetch;
}

/** A typed client for the plastic-barrel REST API, generated from its OpenAPI document. */
export function createPlasticBarrelClient(
  baseUrl: string,
  options: ClientOptions = {},
): Client<paths> {
  return createClient<paths>({
    baseUrl,
    headers: options.token === undefined ? {} : { authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}

/** A path of the API that answers GET. */
export type GetPath = {
  [P in keyof paths]: paths[P] extends { get: { responses: unknown } } ? P : never;
}[keyof paths];

type GetOf<P extends GetPath> = paths[P] extends { get: infer G } ? G : never;
type PathParams<P extends GetPath> = GetOf<P> extends { parameters: { path: infer A } } ? A : never;
type QueryParams<P extends GetPath> =
  GetOf<P> extends { parameters: { query?: infer Q } } ? Q : never;
type JsonOf<P extends GetPath> =
  GetOf<P> extends { responses: { 200: { content: { 'application/json': infer T } } } }
    ? T
    : unknown;

/** One read of `readMany`: a GET path with its path parameters and query, as `client.GET` takes them. */
export type Read<P extends GetPath = GetPath> = { path: P } & ([PathParams<P>] extends [never]
  ? { params?: undefined }
  : { params: PathParams<P> }) &
  ([QueryParams<P>] extends [never | undefined]
    ? { query?: undefined }
    : { query?: QueryParams<P> });

/** What one read answered: its JSON as `data` on success, else its error body as `error`. */
export interface ReadAnswer<T> {
  status: number;
  data: T | undefined;
  error: unknown;
}

/** How many reads one `POST /api/reads` may hold; `readMany` splits longer lists. */
const MAX_READS = 20;

/**
 * Reads several GET answers of the API in one request (`POST /api/reads`), each under the name it
 * was asked by and typed as its GET. A read that fails has its status and error body; a request
 * that fails as a whole (no access, no server) throws.
 */
export async function readMany<
  const R extends Record<
    string,
    { path: GetPath; params?: Record<string, unknown>; query?: Record<string, unknown> }
  >,
>(
  client: Client<paths>,
  reads: R & { [K in keyof R]: Read<R[K]['path']> },
): Promise<{ [K in keyof R]: ReadAnswer<JsonOf<R[K]['path']>> }> {
  const names = Object.keys(reads);
  const urls = Object.values(reads as R).map(urlOf);
  const answers: { status: number; body?: unknown }[] = [];
  for (let at = 0; at < urls.length; at += MAX_READS) {
    const { data, response } = await client.POST('/api/reads', {
      body: { reads: urls.slice(at, at + MAX_READS) },
    });
    if (data === undefined)
      throw new Error(`Could not read ${names.join(', ')}: ${response.status}`);
    answers.push(...data.results);
  }
  return Object.fromEntries(
    names.map((name, i) => {
      const { status, body } = answers[i] ?? { status: 0 };
      const ok = status >= 200 && status < 300;
      return [name, { status, data: ok ? body : undefined, error: ok ? undefined : body }];
    }),
  ) as never;
}

/** The path of a read with its parameters filled in and its query, as `client.GET` would send it. */
function urlOf(read: { path: string; params?: object; query?: object }): string {
  const params = (read.params ?? {}) as Record<string, unknown>;
  const path = read.path.replaceAll(/\{([^}]+)\}/g, (_, name: string) =>
    encodeURIComponent(String(params[name])),
  );
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(read.query ?? {})) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one !== undefined && one !== null) query.append(key, String(one));
    }
  }
  const text = query.toString();
  return text === '' ? path : `${path}?${text}`;
}
