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
