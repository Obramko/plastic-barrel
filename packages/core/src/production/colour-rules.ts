import { deltaE2000 } from './colour.ts';
import { type EffectMarks, ORDINARY } from './effects.ts';
import { materialKey } from './filament-maps.ts';
import type { SpoolmanFilament } from './spoolman.ts';

/** How a colour rule names what it accepts (M2a spec 2.6). */
export type ColourMode = 'any' | 'named' | 'hex' | 'filament';

/**
 * The colour rule of one role of a part in an order (spec 2.6). `materials` null means "Any
 * material", else a non-empty list (plan R31); the `filament` mode stores null and takes the chosen
 * filaments' own materials. `values` are named colour ids, `#rrggbb` values or Spoolman filament ids
 * by mode, and none for `any`. `effects` null means any effect, else a list of one or more effect ids
 * or `ordinary`; the `filament` mode stores null.
 */
export interface ColourRule {
  roleId: string;
  materials: string[] | null;
  mode: ColourMode;
  values: string[];
  effects: string[] | null;
}

/** True when `materials` is null, `material` is unknown (null), or it is in the list (R31). */
export function materialAccepted(materials: string[] | null, material: string | null): boolean {
  if (materials === null || material === null) return true;
  const key = materialKey(material);
  return materials.some((candidate) => materialKey(candidate) === key);
}

/**
 * What a rule is judged against: the named colours' filaments, the farm's Spoolman filaments (null
 * when the farm has no Spoolman or never reached it), the colour distance of a `hex` rule and the
 * effects people gave filaments.
 */
export interface ColourWorld {
  namedFilaments: Map<string, string[]>;
  filaments: SpoolmanFilament[] | null;
  deltaE: number;
  effects: EffectMarks;
}

/** The filament of one role of a lot (spec 2.8). */
export type LotFilament =
  /** One id, or several when the colour mixed during the print. */
  | { kind: 'filaments'; filamentIds: string[] }
  /** Entered by hand by colour only. */
  | { kind: 'named'; namedColourId: string }
  | { kind: 'unknown' };

/** Whether a filament the farm's list knows is of a material the rule takes; unknown ones pass. */
function materialFits(
  rule: ColourRule,
  filamentOf: (filamentId: string) => SpoolmanFilament | undefined,
  filamentId: string,
): boolean {
  const known = filamentOf(filamentId);
  return known === undefined || materialAccepted(rule.materials, known.material);
}

/**
 * Whether a filament has an effect the rule takes; one nobody marked is ordinary. The marks are the
 * farm's own, so this needs no filament list.
 */
function effectFits(rule: ColourRule, world: ColourWorld, filamentId: string): boolean {
  if (rule.effects === null || rule.mode === 'filament') return true;
  return rule.effects.includes(world.effects.get(filamentId) ?? ORDINARY);
}

/** The filaments within the rule's distance of a hex value; never one of several colours (R21). */
function nearHex(hex: string, world: ColourWorld): string[] {
  if (world.filaments === null) return [];
  return world.filaments
    .filter(
      (filament) =>
        filament.multiColourHexes === null &&
        filament.colourHex !== null &&
        deltaE2000(hex, filament.colourHex) <= world.deltaE,
    )
    .map((filament) => filament.id);
}

/**
 * The filament ids a rule accepts, one group per value (spec 2.6); null for `any` with any effect and
 * for a role without a rule (R5), whose materials the engine checks on the spool and the slot (R31).
 * `any` with effects gives one group of the listed filaments that fit. Every group leaves out
 * filaments of other effects and, with a known filament list, of other materials; a `hex` value
 * without the list resolves to an empty group.
 */
export function resolveRule(rule: ColourRule | null, world: ColourWorld): string[][] | null {
  if (rule === null || (rule.mode === 'any' && rule.effects === null)) return null;
  const byId =
    world.filaments === null ? null : new Map(world.filaments.map((f) => [f.id, f] as const));
  const filamentOf = (id: string) => byId?.get(id);
  const keep = (ids: string[]) =>
    ids.filter((id) => materialFits(rule, filamentOf, id) && effectFits(rule, world, id));
  switch (rule.mode) {
    case 'any':
      return [keep((world.filaments ?? []).map((filament) => filament.id))];
    case 'named':
      return rule.values.map((value) => keep(world.namedFilaments.get(value) ?? []));
    case 'hex':
      return rule.values.map((value) => keep(nearHex(value, world)));
    default:
      return rule.values.map((value) => [value]);
  }
}

/**
 * Whether a lot of a part may serve a role under its rule (spec 2.8, plan R5 and R6). The rule's
 * materials come first, for the filaments the farm's list knows, then its effects. A lot of several
 * filaments, as a spool change leaves, needs every filament accepted; a lot by named colour matches
 * `any` and `named`; a lot of unknown filament only `any`. Neither of these two matches a rule that
 * asks for effects. A role without a rule accepts every lot.
 */
export function lotMatches(
  rule: ColourRule | null,
  lot: LotFilament,
  world: ColourWorld,
  namedOf: (filamentId: string) => string | null,
): boolean {
  if (rule === null) return true;
  if (lot.kind === 'filaments') {
    // Looked up without an index of the whole list: a lot has a filament or two, and a forecast asks
    // this thousands of times.
    const filamentOf = (id: string) => world.filaments?.find((filament) => filament.id === id);
    const fits = (id: string) => materialFits(rule, filamentOf, id) && effectFits(rule, world, id);
    if (!lot.filamentIds.every(fits)) return false;
  } else if (rule.effects !== null && rule.mode !== 'filament') {
    return false;
  }
  if (rule.mode === 'any') return true;
  if (lot.kind === 'unknown') return false;
  if (lot.kind === 'named') return rule.mode === 'named' && rule.values.includes(lot.namedColourId);
  const accepted = (id: string): boolean => {
    switch (rule.mode) {
      case 'named': {
        const colour = namedOf(id);
        return colour !== null && rule.values.includes(colour);
      }
      case 'hex':
        return (resolveRule(rule, world) ?? []).some((group) => group.includes(id));
      default:
        return rule.values.includes(id);
    }
  };
  return lot.filamentIds.length > 0 && lot.filamentIds.every(accepted);
}
