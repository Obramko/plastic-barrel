import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from './api.ts';

export type CatalogVendors =
  paths['/api/catalog/{source}/vendors']['get']['responses'][200]['content']['application/json'];
export type CatalogModels =
  paths['/api/catalog/{source}/vendors/{vendor}/models']['get']['responses'][200]['content']['application/json'];
export type CatalogModel = CatalogModels['models'][number];
export type CatalogRelease = CatalogVendors['release'];
export type ImportPreview =
  paths['/api/catalog/{source}/import/preview']['post']['responses'][200]['content']['application/json'];
export type ImportResult =
  paths['/api/catalog/{source}/import']['post']['responses'][200]['content']['application/json'];
/** Why a printer database stopped answering: its rate limit, a refused token, or no answer. */
export type CatalogStop = NonNullable<ImportResult['stopped']>;

export const CATALOG_KEY = ['catalog'] as const;

/** How to create the classic GitHub token with no scopes that Farm settings take (spec 4.12.5). */
export const GITHUB_TOKEN_HELP =
  'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-personal-access-token-classic';

/** A failed catalog request, with the server's reason when it was a source refusing. */
export class CatalogError extends ApiError {
  readonly stop: CatalogStop | null;

  constructor(request: string, status: number, body: unknown) {
    const code = (body as { code?: unknown } | undefined)?.code;
    super(request, status, typeof code === 'string' ? code : null);
    this.name = 'CatalogError';
    this.stop =
      code === 'catalog_rate_limited' ||
      code === 'catalog_token_rejected' ||
      code === 'catalog_unavailable'
        ? (body as CatalogStop)
        : null;
  }
}

export function catalogVendorsQuery(api: Api, source: string) {
  return queryOptions({
    queryKey: [...CATALOG_KEY, source, 'vendors'] as const,
    queryFn: async () => {
      const { data, error, response } = await api.GET('/api/catalog/{source}/vendors', {
        params: { path: { source } },
      });
      if (data === undefined) throw new CatalogError('GET vendors', response.status, error);
      return data;
    },
    staleTime: 10 * 60 * 1000,
  });
}

export function catalogModelsQuery(api: Api, source: string, vendor: string) {
  return queryOptions({
    queryKey: [...CATALOG_KEY, source, 'models', vendor] as const,
    queryFn: async () => {
      const { data, error, response } = await api.GET(
        '/api/catalog/{source}/vendors/{vendor}/models',
        { params: { path: { source, vendor } } },
      );
      if (data === undefined) throw new CatalogError('GET models', response.status, error);
      return data;
    },
    staleTime: 10 * 60 * 1000,
  });
}

/** A model's picture as the source has it, through the server. */
export function catalogImageUrl(source: string, key: string): string {
  return `/api/catalog/${encodeURIComponent(source)}/image?key=${encodeURIComponent(key)}`;
}
