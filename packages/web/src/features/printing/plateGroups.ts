import type { PlateChoice, PrinterPlates } from './queries.ts';

export type PlateTab = 'need' | 'products' | 'parts' | 'all';
export type PlateSort = 'visit' | 'longest' | 'quickest' | 'covers' | 'name';
type Need = PrinterPlates['needs'][number];

/** The print time the farm counts with for a plate: from its finished prints, else the slicer's. */
export function choicePrintS(
  choice: Partial<Pick<PlateChoice, 'durationS' | 'historyS'>>,
): number | null {
  return choice.historyS ?? choice.durationS ?? null;
}

/** The print dialog's filters; an empty id takes everything. */
export interface Filters {
  customerId: string;
  productId: string;
  spool: boolean;
}

export interface PlateGroup {
  key: string;
  /** Null for the plates of no product, and for an order, which `need` names. */
  title: string | null;
  need: Need | null;
  /** The service plates, which yield nothing and come after the plates that are needed. */
  service: boolean;
  choices: PlateChoice[];
}

export interface PlateHit {
  choice: PlateChoice;
  /** What matched when the plate's name did not. */
  why: { kind: 'part' | 'product' | 'file'; text: string } | null;
}

export function applyFilters(choices: readonly PlateChoice[], filters: Filters): PlateChoice[] {
  return choices.filter(
    (choice) =>
      (filters.customerId === '' || choice.customerIds.includes(filters.customerId)) &&
      (filters.productId === '' ||
        choice.products.some((product) => product.id === filters.productId)) &&
      (!filters.spool || choice.spoolFits !== false),
  );
}

/** How much of what an order lacks one print of the plate gives. */
function covers(choice: PlateChoice, need: Need | null): number {
  return choice.parts.reduce((sum, part) => {
    const lacking = need?.parts.find((entry) => entry.partId === part.partId)?.remaining;
    return sum + Math.min(part.count, lacking ?? (need === null ? part.count : 0));
  }, 0);
}

export function sortChoices(
  choices: readonly PlateChoice[],
  sort: PlateSort,
  need: Need | null = null,
): PlateChoice[] {
  const duration = (choice: PlateChoice) => choicePrintS(choice) ?? 0;
  const orders: Record<PlateSort, (a: PlateChoice, b: PlateChoice) => number> = {
    visit: (a, b) =>
      (a.fit?.waitS ?? Number.POSITIVE_INFINITY) - (b.fit?.waitS ?? Number.POSITIVE_INFINITY) ||
      duration(b) - duration(a),
    longest: (a, b) => duration(b) - duration(a),
    quickest: (a, b) => duration(a) - duration(b),
    covers: (a, b) => covers(b, need) - covers(a, need),
    name: (a, b) => a.plateName.localeCompare(b.plateName),
  };
  return [...choices].sort(orders[sort]);
}

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);

/**
 * The groups of a tab; "all" is one group without a heading. Service plates (plain printing 9.3) give
 * no part, so every other tab lists them last, in a group of their own.
 */
export function groupPlates(
  tab: PlateTab,
  all: readonly PlateChoice[],
  needs: readonly Need[],
  filters: Filters,
): PlateGroup[] {
  if (tab === 'all')
    return [{ key: 'all', title: '', need: null, service: false, choices: [...all] }];
  const choices = all.filter((choice) => !choice.service);
  const service = all.filter((choice) => choice.service);
  const serviceGroup: PlateGroup[] =
    service.length === 0
      ? []
      : [{ key: 'service', title: null, need: null, service: true, choices: service }];
  return [...neededGroups(tab, choices, needs, filters), ...serviceGroup];
}

function neededGroups(
  tab: Exclude<PlateTab, 'all'>,
  choices: readonly PlateChoice[],
  needs: readonly Need[],
  filters: Filters,
): PlateGroup[] {
  if (tab === 'need') {
    return needs
      .filter(
        (need) =>
          (filters.customerId === '' || need.customerId === filters.customerId) &&
          !(filters.spool && need.spoolRefused),
      )
      .map((need) => ({
        key: need.orderId,
        title: null,
        need,
        service: false,
        choices: choices.filter((choice) =>
          choice.parts.some((part) => need.parts.some((entry) => entry.partId === part.partId)),
        ),
      }));
  }
  const entries = (choice: PlateChoice) =>
    tab === 'products'
      ? choice.products
      : choice.parts.map((part) => ({ id: part.partId, name: part.name }));
  const seen = new Map(choices.flatMap(entries).map((entry) => [entry.id, entry]));
  const groups = [...seen.values()].sort(byName).map((entry) => ({
    key: entry.id,
    title: entry.name as string | null,
    need: null,
    service: false,
    choices: choices.filter((choice) => entries(choice).some((own) => own.id === entry.id)),
  }));
  const rest = choices.filter((choice) => entries(choice).length === 0);
  return rest.length === 0
    ? groups
    : [...groups, { key: 'none', title: null, need: null, service: false, choices: rest }];
}

const has = (text: string, needle: string) => text.toLocaleLowerCase().includes(needle);

/** The plates a search finds: by name, part, product or file name, and why when not by name. */
export function searchPlates(choices: readonly PlateChoice[], search: string): PlateHit[] {
  const needle = search.trim().toLocaleLowerCase();
  return choices.flatMap((choice): PlateHit[] => {
    if (has(choice.plateName, needle)) return [{ choice, why: null }];
    const part = choice.parts.find(({ name }) => has(name, needle));
    if (part !== undefined) return [{ choice, why: { kind: 'part', text: part.name } }];
    const product = choice.products.find(({ name }) => has(name, needle));
    if (product !== undefined) return [{ choice, why: { kind: 'product', text: product.name } }];
    if (choice.fileName !== null && has(choice.fileName, needle)) {
      return [{ choice, why: { kind: 'file', text: choice.fileName } }];
    }
    return [];
  });
}
