import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

type Ok<P extends keyof paths, M extends 'get' | 'post'> = paths[P][M] extends {
  responses: { 200: { content: { 'application/json': infer T } } };
}
  ? T
  : never;

/** A part with its colours, as `GET /api/parts` lists it. The API calls a colour of a part a role. */
export type Part = Ok<'/api/parts', 'get'>[number];
export type PartColour = Part['roles'][number];
export type Product = Ok<'/api/products', 'get'>[number];
export type BomLine = Product['lines'][number];
export type Margin = BomLine['margin'];
export type Customer = Ok<'/api/customers', 'get'>[number];
export type StockRow = Ok<'/api/stock', 'get'>[number];
export type StockLot = Ok<'/api/stock/lots', 'get'>[number];
export type Plate = Ok<'/api/plates', 'get'>[number];
export type NamedColour = Ok<'/api/named-colours', 'get'>[number];
export type FilamentProfile = Ok<'/api/filament-profiles', 'get'>[number];
export type SpoolmanFilaments = Ok<'/api/spoolman/filaments', 'get'>;
export type SpoolmanFilament = SpoolmanFilaments['filaments'][number];
export type FilamentDensity = Ok<'/api/spoolman/filament-density', 'get'>['filaments'][number];
export type SpoolList = Ok<'/api/spools', 'get'>;
export type SpoolRow = SpoolList['linked']['spools'][number];
export type Order = Ok<'/api/orders', 'get'>[number];
export type Batch = Order['batches'][number];
export type OrderState = Order['state'];
export type Queue = Ok<'/api/queues', 'get'>[number];
export type StockMovement = Ok<'/api/stock/movements', 'get'>[number];
export type RulePreview = Ok<'/api/colour-rules/preview', 'post'>;
/** A colour rule as an order sends it: one per colour of a part. */
export type ColourRule = NonNullable<
  paths['/api/orders']['post']['requestBody']
>['content']['application/json']['parts'][number]['rules'][number];
export type RuleMode = ColourRule['mode'];

export const PARTS_KEY = ['parts'] as const;
export const PRODUCTS_KEY = ['products'] as const;
export const CUSTOMERS_KEY = ['customers'] as const;
export const STOCK_KEY = ['stock'] as const;
export const PLATES_KEY = ['plates'] as const;
export const NAMED_COLOURS_KEY = ['named-colours'] as const;
export const FILAMENT_PROFILES_KEY = ['filament-profiles'] as const;
export const SPOOLMAN_FILAMENTS_KEY = ['spoolman-filaments'] as const;
export const FILAMENT_DENSITY_KEY = ['filament-density'] as const;
export const SPOOLS_KEY = ['spools'] as const;
export const ORDERS_KEY = ['orders'] as const;
export const QUEUES_KEY = ['queues'] as const;

async function read<T>(
  request: string,
  call: Promise<{ data?: T; response: Response }>,
): Promise<T> {
  const { data, response } = await call;
  if (data === undefined) throw new ApiError(request, response.status);
  return data;
}

/** Every part, archived ones too; the screens filter. */
export function partsQuery(api: Api) {
  return queryOptions({
    queryKey: PARTS_KEY,
    queryFn: () => read('GET /api/parts', api.GET('/api/parts')),
  });
}

export function productsQuery(api: Api) {
  return queryOptions({
    queryKey: PRODUCTS_KEY,
    queryFn: () => read('GET /api/products', api.GET('/api/products')),
  });
}

export function customersQuery(api: Api) {
  return queryOptions({
    queryKey: CUSTOMERS_KEY,
    queryFn: () => read('GET /api/customers', api.GET('/api/customers')),
  });
}

/** Free and held parts per part (`GET /api/stock`). */
export function stockQuery(api: Api) {
  return queryOptions({
    queryKey: STOCK_KEY,
    queryFn: () => read('GET /api/stock', api.GET('/api/stock')),
  });
}

/** The lots of one part; under the stock key, so a stock change refreshes them too. */
export function stockLotsQuery(api: Api, partId: string) {
  return queryOptions({
    queryKey: [...STOCK_KEY, 'lots', partId],
    queryFn: () =>
      read('GET /api/stock/lots', api.GET('/api/stock/lots', { params: { query: { partId } } })),
  });
}

/** Every lot with parts in it, under the stock key. */
export function allLotsQuery(api: Api) {
  return queryOptions({
    queryKey: [...STOCK_KEY, 'lots'],
    queryFn: () => read('GET /api/stock/lots', api.GET('/api/stock/lots')),
  });
}

/** The newest movements of one part, under the stock key. */
export function stockMovementsQuery(api: Api, partId: string) {
  return queryOptions({
    queryKey: [...STOCK_KEY, 'movements', partId],
    queryFn: () =>
      read(
        'GET /api/stock/movements',
        api.GET('/api/stock/movements', { params: { query: { partId, limit: 200 } } }),
      ),
  });
}

/** Every order with its batches; the screens filter by state. */
export function ordersQuery(api: Api) {
  return queryOptions({
    queryKey: ORDERS_KEY,
    queryFn: () => read('GET /api/orders', api.GET('/api/orders')),
  });
}

/** One order, under the orders key, so an order change refreshes it too. */
export function orderQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...ORDERS_KEY, id],
    queryFn: () =>
      read('GET /api/orders/{id}', api.GET('/api/orders/{id}', { params: { path: { id } } })),
  });
}

/** The order's own colour distance and other settings it holds. */
export function orderSettingsQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...ORDERS_KEY, id, 'settings'],
    queryFn: () =>
      read(
        'GET /api/orders/{id}/settings',
        api.GET('/api/orders/{id}/settings', { params: { path: { id } } }),
      ),
  });
}

export function queuesQuery(api: Api) {
  return queryOptions({
    queryKey: QUEUES_KEY,
    queryFn: () => read('GET /api/queues', api.GET('/api/queues')),
  });
}

export function platesQuery(api: Api) {
  return queryOptions({
    queryKey: PLATES_KEY,
    queryFn: () => read('GET /api/plates', api.GET('/api/plates')),
  });
}

export function namedColoursQuery(api: Api) {
  return queryOptions({
    queryKey: NAMED_COLOURS_KEY,
    queryFn: () => read('GET /api/named-colours', api.GET('/api/named-colours')),
  });
}

export function filamentProfilesQuery(api: Api) {
  return queryOptions({
    queryKey: FILAMENT_PROFILES_KEY,
    queryFn: () => read('GET /api/filament-profiles', api.GET('/api/filament-profiles')),
  });
}

export interface FilamentSearch {
  search?: string;
  material?: string;
  /** A named colour id, or `none` for filaments without one. */
  colour?: string;
  /** Leaves out the filaments already linked to this filament profile. */
  notLinkedTo?: string;
}

/** The farm's Spoolman filaments, searched and filtered on the server. */
export function spoolmanFilamentsQuery(api: Api, search: FilamentSearch = {}) {
  const query = Object.fromEntries(
    Object.entries(search).filter(([, value]) => value !== undefined && value !== ''),
  );
  return queryOptions({
    queryKey: [...SPOOLMAN_FILAMENTS_KEY, query],
    queryFn: () =>
      read(
        'GET /api/spoolman/filaments',
        api.GET('/api/spoolman/filaments', { params: { query } }),
      ),
  });
}

/** Each Spoolman filament with its density in Spoolman and the one its used-up spools give. */
export function filamentDensityQuery(api: Api) {
  return queryOptions({
    queryKey: FILAMENT_DENSITY_KEY,
    queryFn: () =>
      read('GET /api/spoolman/filament-density', api.GET('/api/spoolman/filament-density')),
  });
}

export interface SpoolSearch {
  /** The filament profile the spool is for; its links put spools first. */
  profileId?: string;
  search?: string;
  /** A material, or empty for every material; left out, it is the profile's. */
  material?: string;
  maker?: string;
  /** A named colour's name. */
  colour?: string;
  state?: 'all' | 'new' | 'started';
  /** A filament id whose unused spools come first ("Spool replaced"). */
  firstOf?: string;
  /** Spools per group. */
  limit?: number;
}

/** The farm's spools for the spool picker, searched, filtered and grouped on the server. */
export function spoolsQuery(api: Api, search: SpoolSearch) {
  const query = Object.fromEntries(
    Object.entries(search).filter(([, value]) => value !== undefined),
  ) as SpoolSearch;
  return queryOptions({
    queryKey: [...SPOOLS_KEY, query],
    queryFn: () => read('GET /api/spools', api.GET('/api/spools', { params: { query } })),
  });
}

/** Refreshes what a catalog change may have touched. */
export function useRefreshCatalog() {
  const queryClient = useQueryClient();
  return (...keys: (readonly string[])[]) => {
    for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
  };
}
