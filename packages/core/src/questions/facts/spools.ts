import { cutLines, type FactContext, line, weight } from './common.ts';

export interface SpoolsInput {
  /** From `GET /api/spools`. */
  spoolman: string;
  /** How many spools the farm has; the list may hold fewer. */
  total: number;
  spools: readonly {
    filament: {
      id: string;
      name: string;
      vendor: string | null;
      material: string;
      colourHex: string | null;
      namedColour: string | null;
      /** What it has besides its colour, such as matte. */
      effect: { name: string } | null;
    };
    remainingG: number | null;
    /** Grams left as Spoolman has them, where the farm corrects them; null or left out otherwise. */
    spoolmanG?: number | null;
    state: string;
    printer: { name: string } | null;
  }[];
}

type Spool = SpoolsInput['spools'][number];

function grouped(spools: readonly Spool[], key: (spool: Spool) => string): Map<string, Spool[]> {
  const groups = new Map<string, Spool[]>();
  for (const spool of spools) groups.set(key(spool), [...(groups.get(key(spool)) ?? []), spool]);
  return groups;
}

/** "4 spools, 3.4 kg (3400 g)", with the spools whose weight nobody knows told apart. */
function amount(spools: readonly Spool[]): string {
  const known = spools.filter((spool) => spool.remainingG !== null);
  const grams = known.reduce((sum, spool) => sum + (spool.remainingG ?? 0), 0);
  const unknown = spools.length - known.length;
  const count = `${spools.length} ${spools.length === 1 ? 'spool' : 'spools'}`;
  if (known.length === 0) return `${count}, weight unknown`;
  return `${count}, ${weight(grams)}${unknown === 0 ? '' : `, weight unknown for ${unknown}`}`;
}

/** What Spoolman counts on the same spools, where the farm's grams differ; '' otherwise. */
function counted(spools: readonly Spool[]): string {
  const known = spools.filter((spool) => spool.remainingG !== null);
  const total = (of: (spool: Spool) => number | null) =>
    Math.round(known.reduce((sum, spool) => sum + (of(spool) ?? 0), 0));
  const left = total((spool) => spool.remainingG);
  const spoolman = total((spool) => spool.spoolmanG ?? spool.remainingG);
  return spoolman === left ? '' : ` (Spoolman counts ${weight(spoolman)})`;
}

const byName = (a: [string, Spool[]], b: [string, Spool[]]) => a[0].localeCompare(b[0]);

/** What filament the farm has: totals by material, colour and effect, then every filament. */
export function spoolsText(input: SpoolsInput, ctx: FactContext): string {
  if (input.spoolman === 'unconfigured') {
    return 'The farm has no Spoolman connected, so nobody knows which spools it has in stock.';
  }
  const colour = ({ filament }: Spool) =>
    filament.namedColour ?? (filament.colourHex === null ? 'no colour name' : filament.colourHex);
  const { spools } = input;
  const head = [
    ...(input.spoolman === 'available'
      ? []
      : ['Spoolman does not answer now: this is the last list the farm read.']),
    ...(spools.length < input.total
      ? [`Only ${spools.length} of the farm's ${input.total} spools are counted here.`]
      : []),
    `In stock: ${amount(spools)}.`,
    ...[...grouped(spools, (s) => s.filament.material)]
      .sort(byName)
      .map(([material, group]) => `Total ${material}: ${amount(group)}`),
  ];
  const totals = [...grouped(spools, (s) => `${s.filament.material}, ${colour(s)}`)]
    .sort(byName)
    .map(([name, group]) => `Total ${name}: ${amount(group)}`);
  const effect = ({ filament }: Spool) =>
    filament.effect === null ? '' : `, ${line(filament.effect.name, 80)}`;
  const withEffect = [
    ...grouped(
      spools.filter((s) => s.filament.effect !== null),
      (s) => `${s.filament.material}, ${colour(s)}${effect(s)}`,
    ),
  ]
    .sort(byName)
    .map(([name, group]) => `Total ${name}: ${amount(group)}`);
  const filaments = [...grouped(spools, (s) => s.filament.id).values()]
    .map((group): [string, Spool[]] => {
      const first = group[0] as Spool;
      const { vendor, name, material } = first.filament;
      const full = [vendor, name].filter((part) => part !== null).join(' ');
      return [`${material}, ${colour(first)}${effect(first)}, "${line(full, 100)}"`, group];
    })
    .sort(byName)
    .map(([name, group]) => {
      const started = group.filter((spool) => spool.state === 'started').length;
      const on = group.flatMap((spool) => (spool.printer === null ? [] : [spool.printer.name]));
      return `- ${name}: ${amount(group)}${counted(group)}, ${started} started${on.length === 0 ? '' : `, in ${on.join(', ')}`}`;
    });
  return cutLines(head, [...totals, ...withEffect, ...filaments], ctx.search);
}
