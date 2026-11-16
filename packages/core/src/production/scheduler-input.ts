import type {
  PartDemand,
  PlateRole,
  RoleRule,
  SchedulerOrder,
  SchedulerPlate,
  SpareSpool,
} from '../scheduler/model.ts';
import { resolveRule } from './colour-rules.ts';
import type { Order, Part } from './model.ts';
import { type OrderBook, remaining } from './order-book.ts';
import { type Plate, type PlateVersion, printableVersion, unmappedRoles } from './plates.ts';
import type { SpoolmanFilament, SpoolmanStockSpool } from './spoolman.ts';

/** What the catalog holds for the scheduler at one moment (M2a spec section 7). */
export interface CatalogSnapshot {
  plates: Array<{ plate: Plate; versions: PlateVersion[] }>;
  parts: Part[];
  /** Each filament profile's printer profile, material and linked filaments, by profile id. */
  profiles: Map<string, { material: string; filamentIds: string[] }>;
  book: OrderBook;
}

const ANY: Omit<RoleRule, 'roleId'> = { materials: null, accepts: null, mixing: true };

/** A plate as the scheduler sees it, or null when it gives the scheduler nothing. */
function plateFor(
  plate: Plate,
  versions: PlateVersion[],
  parts: Part[],
  profiles: CatalogSnapshot['profiles'],
): SchedulerPlate | null {
  // A service plate yields no part, so no order needs it, and only a person starts it (9.4).
  if (plate.archived || plate.service) return null;
  const version = printableVersion(versions);
  if (version === null || version.durationS === null || version.bedTempC === null) return null;
  // A part that gained a colour after the version was made leaves it without a slot (R19).
  if (unmappedRoles(version, parts).length > 0) return null;
  return {
    id: plate.id,
    versionId: version.id,
    name: plate.name,
    profileId: plate.printerProfileId,
    requiredTags: plate.requiredTags,
    durationS: version.durationS,
    historyS: version.historyS ?? null,
    filamentG: version.slots.reduce((sum, slot) => sum + slot.grams, 0),
    bedTempC: version.bedTempC,
    yields: version.yields,
    slots: version.slots.map((slot) => {
      const profile = profiles.get(slot.filamentProfileId);
      const links = profile?.filamentIds ?? [];
      return {
        slot: slot.slot,
        compatibleFilamentIds: links.length === 0 ? null : links,
        material: profile?.material ?? '',
        filamentG: slot.grams,
        feed: slot.feed,
      };
    }),
    hassle: plate.hassle,
    roles: version.roles.map((entry) => ({ ...entry })),
  };
}

/** How many of a part one kit of the order takes: its BOM quantity, 1 for an order of one part. */
function perKitOf(book: OrderBook, order: Pick<Order, 'target'>, partId: string): number {
  if (order.target.kind === 'part') return 1;
  const line = (book.bom[order.target.productId] ?? []).find((l) => l.partId === partId);
  return line?.quantity ?? 1;
}

/**
 * The catalog half of the scheduler's input (M2a spec section 7): printable plates (not archived,
 * the newest version with a file, every colour mapped) and the demand of active orders, oldest
 * first, with each colour's rule resolved into Spoolman filament ids. `filaments` is the farm's
 * Spoolman list, null when unknown; `running` the parts running prints will deliver per batch.
 */
export function buildCatalogInput(
  snapshot: CatalogSnapshot,
  filaments: SpoolmanFilament[] | null,
  running: Map<string, Record<string, number>>,
): { plates: SchedulerPlate[]; orders: SchedulerOrder[] } {
  const plates = snapshot.plates.flatMap(({ plate, versions }) => {
    const built = plateFor(plate, versions, snapshot.parts, snapshot.profiles);
    return built === null ? [] : [built];
  });
  const { book } = snapshot;
  const orders = [...book.orders]
    .filter((order) => order.state === 'active')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .flatMap((order): SchedulerOrder[] => {
      const world = { ...book.world(order.id), filaments };
      const counts = new Map<string, number>();
      for (const batch of book.batches) {
        if (batch.orderId !== order.id || batch.state !== 'open') continue;
        for (const part of batch.parts) {
          counts.set(
            part.partId,
            (counts.get(part.partId) ?? 0) + remaining(book, running, batch.id, part.partId),
          );
        }
      }
      const demand: PartDemand[] = [...counts]
        .filter(([, count]) => count > 0)
        .map(([partId, count]) => {
          const part = snapshot.parts.find((candidate) => candidate.id === partId);
          const rules = order.parts.find((candidate) => candidate.partId === partId)?.rules ?? [];
          return {
            partId,
            count,
            perKit: perKitOf(book, order, partId),
            roles: (part?.roles ?? []).map((role) => {
              const rule = rules.find((candidate) => candidate.roleId === role.id) ?? null;
              if (rule === null) return { roleId: role.id, ...ANY };
              return {
                roleId: role.id,
                materials: rule.materials,
                accepts: resolveRule(rule, world),
                mixing: rule.mixing,
              };
            }),
          };
        });
      if (demand.length === 0) return [];
      return [
        {
          id: order.id,
          name: order.name,
          queueId: order.queueId,
          priority: order.priority,
          deadline: order.deadline,
          // Orders have no standing flag and no level of their own for the runout limit yet.
          standing: false,
          runoutIdleMaxS: null,
          demand,
        },
      ];
    });
  return { plates, orders };
}

/**
 * What a plate version tells the scheduler about a run that prints it (M2b spec 11): its plate,
 * its print times, its grams and which slot prints which colour of each part.
 */
export interface RunVersion {
  plateId: string;
  durationS: number | null;
  historyS: number | null;
  /** The sum of the slots' grams. */
  filamentG: number;
  roles: PlateRole[];
}

/**
 * Every plate version of the catalog by version id, archived plates and older versions included:
 * a run may print any of them.
 */
export function runVersionsOf(snapshot: Pick<CatalogSnapshot, 'plates'>): Map<string, RunVersion> {
  const versions = new Map<string, RunVersion>();
  for (const { plate, versions: list } of snapshot.plates) {
    for (const version of list) {
      versions.set(version.id, {
        plateId: plate.id,
        durationS: version.durationS,
        historyS: version.historyS ?? null,
        filamentG: version.slots.reduce((sum, slot) => sum + slot.grams, 0),
        roles: version.roles.map((entry) => ({ ...entry })),
      });
    }
  }
  return versions;
}

/**
 * Spools on hand for a runout (plan R3): every spool of the farm's Spoolman that no printer has
 * active, with its filament's material; none while the list is unknown.
 */
export function spareSpoolsOf(
  spools: SpoolmanStockSpool[] | null,
  activeSpoolIds: Set<string>,
  filaments: SpoolmanFilament[] | null,
): SpareSpool[] {
  if (spools === null) return [];
  const material = new Map((filaments ?? []).map((filament) => [filament.id, filament.material]));
  return spools
    .filter((spool) => !activeSpoolIds.has(spool.id))
    .map((spool) => ({
      id: spool.id,
      filamentId: spool.filamentId,
      material: material.get(spool.filamentId) ?? '',
      remainingG: spool.remainingG,
    }));
}
