import { cutLines, type FactContext, lasting, line, moment, weight } from './common.ts';

export interface CatalogInput {
  /** `GET /api/plates`, without archived ones. */
  plates: readonly {
    name: string;
    versions: readonly {
      id: string;
      durationS: number | null;
      historyS: number | null;
      yields: Readonly<Record<string, number>>;
      slots: readonly { filamentProfileId: string; grams: number }[];
    }[];
    currentVersionId: string | null;
    lastPrintedAt: string | null;
  }[];
  parts: readonly { id: string; name: string }[];
  products: readonly { name: string; lines: readonly { partId: string; quantity: number }[] }[];
  /** `GET /api/filament-profiles`. */
  profiles: readonly { id: string; name: string; material: string }[];
}

/** Products, and what every plate prints, how long and of what. */
export function catalogText(input: CatalogInput, ctx: FactContext): string {
  const parts = new Map(input.parts.map((part) => [part.id, part.name]));
  const profiles = new Map(input.profiles.map((profile) => [profile.id, profile]));
  const part = (id: string) => parts.get(id) ?? 'a part';
  const printable = new Set<string>();
  const plates = input.plates.map((plate) => {
    const version =
      plate.versions.find((one) => one.id === plate.currentVersionId) ?? plate.versions[0];
    if (version === undefined) return `- plate "${line(plate.name, 120)}": no file yet`;
    for (const id of Object.keys(version.yields)) printable.add(id);
    const yields = Object.entries(version.yields).map(([id, count]) => `${count} × ${part(id)}`);
    const seconds = version.historyS ?? version.durationS;
    const slots = version.slots.map((slot) => {
      const profile = profiles.get(slot.filamentProfileId);
      return `${weight(slot.grams)} of ${profile === undefined ? 'filament' : `${profile.material} (${line(profile.name, 80)})`}`;
    });
    return `- plate "${line(plate.name, 120)}": ${[
      `prints ${yields.length === 0 ? 'no known part' : yields.join(', ')}`,
      `takes ${seconds === null ? 'an unknown time' : lasting(seconds * 1000)}`,
      ...slots,
      plate.lastPrintedAt === null
        ? 'never printed'
        : `last printed ${moment(plate.lastPrintedAt, ctx)}`,
    ].join('; ')}`;
  });
  const products = input.products.map(
    (product) =>
      `- product "${line(product.name, 120)}": ${product.lines.map((one) => `${one.quantity} × ${part(one.partId)}`).join(', ')}`,
  );
  const without = input.parts.filter((one) => !printable.has(one.id)).map((one) => one.name);
  return cutLines(
    [
      `${input.products.length} products, ${input.parts.length} parts, ${input.plates.length} plates.`,
      ...(without.length === 0 ? [] : [line(`Parts no plate prints: ${without.join(', ')}`, 1000)]),
    ],
    [...products, ...plates],
    ctx.search,
  );
}
