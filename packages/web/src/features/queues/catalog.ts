import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import {
  namedColoursQuery,
  type Order,
  ordersQuery,
  type Plate,
  partsQuery,
  platesQuery,
  productsQuery,
} from '../production/queries.ts';

/** A plate as a queue shows it: its name, profile, print time and what one print gives. */
export interface PlateFacts {
  id: string;
  name: string;
  profileId: string;
  profileName: string;
  archived: boolean;
  /** The time the farm counts with, seconds; null when unknown. */
  printS: number | null;
  /** Whether that time comes from the version's finished prints. */
  fromHistory: boolean;
  yields: Record<string, number>;
  thumbnailUrl: string | null;
}

/** The newest version that can print: it has its file, a print time and a bed temperature. */
export function printableVersion(plate: Plate): Plate['versions'][number] | null {
  return (
    [...plate.versions]
      .filter((v) => v.hasFile && v.durationS !== null && v.bedTempC !== null)
      .sort((a, b) => b.number - a.number)[0] ?? null
  );
}

/** What the queue screens name rows by: plates, parts and orders. */
export function useQueueCatalog() {
  const api = useApi();
  const plates = useQuery(platesQuery(api));
  const parts = useQuery(partsQuery(api));
  const orders = useQuery(ordersQuery(api));
  const products = useQuery(productsQuery(api));
  const profiles = useQuery(profilesQuery(api));
  const named = useQuery(namedColoursQuery(api));
  const namedName = new Map((named.data ?? []).map((colour) => [colour.id, colour.name]));
  const profileName = new Map((profiles.data ?? []).map((profile) => [profile.id, profile.name]));
  const facts = new Map<string, PlateFacts>(
    (plates.data ?? []).map((plate) => {
      const version = printableVersion(plate);
      return [
        plate.id,
        {
          id: plate.id,
          name: plate.name,
          profileId: plate.printerProfileId,
          profileName: profileName.get(plate.printerProfileId) ?? '',
          archived: plate.archived,
          printS: version === null ? null : (version.historyS ?? version.durationS),
          fromHistory: version?.historyS != null,
          yields: version?.yields ?? {},
          thumbnailUrl: version?.thumbnailUrl ?? null,
        },
      ];
    }),
  );
  const partName = new Map((parts.data ?? []).map((part) => [part.id, part.name]));
  const order = new Map<string, Order>((orders.data ?? []).map((o) => [o.id, o]));
  return {
    loading: plates.isPending || parts.isPending,
    plate: (id: string) => facts.get(id),
    plates: plates.data ?? [],
    parts: parts.data ?? [],
    partName: (id: string) => partName.get(id) ?? '',
    productName: (id: string) =>
      (products.data ?? []).find((product) => product.id === id)?.name ?? '',
    roleName: (partId: string, roleId: string) =>
      (parts.data ?? [])
        .find((part) => part.id === partId)
        ?.roles.find((role) => role.id === roleId)?.name ?? '',
    namedName: (id: string) => namedName.get(id) ?? '?',
    order: (id: string | null) => (id === null ? undefined : order.get(id)),
    orders: orders.data ?? [],
  };
}

export type QueueCatalog = ReturnType<typeof useQueueCatalog>;
