import { colourWithEffect, effectName, type Language, type Spool } from '@plastic-barrel/core';
import type { ColourRepository, EffectRepository } from '@plastic-barrel/db';

/**
 * The farm's name for the colour of each Spoolman filament linked to a named colour, with its effect
 * after it, by filament id: "Orange · Glow".
 */
export async function colourNamesOf(
  colours: Pick<ColourRepository, 'listNamed' | 'namedFilaments'>,
  effects: Pick<EffectRepository, 'list'>,
  language: Language,
): Promise<Map<string, string>> {
  const names = new Map((await colours.listNamed()).map((colour) => [colour.id, colour.name]));
  const effectOf = new Map<string, string>();
  for (const effect of await effects.list()) {
    for (const id of effect.filamentIds) effectOf.set(id, effectName(effect, language));
  }
  const out = new Map<string, string>();
  for (const [colourId, filamentIds] of await colours.namedFilaments()) {
    const name = names.get(colourId);
    if (name === undefined || name === '') continue;
    for (const filamentId of filamentIds) {
      out.set(filamentId, colourWithEffect(name, effectOf.get(filamentId) ?? null));
    }
  }
  return out;
}

/**
 * A loaded spool's colour in words, or null when the farm has no name for it. A Spoolman spool
 * carries only the colour code, so its name comes from its filament's named colour; a hand-entered
 * filament holds the words a person typed. Never the colour code.
 */
export function spoolColourName(
  spool: Pick<Spool, 'source' | 'filamentId' | 'colour'>,
  names: ReadonlyMap<string, string>,
): string | null {
  if (spool.source === 'manual') return spool.colour.trim() === '' ? null : spool.colour.trim();
  return spool.filamentId === null ? null : (names.get(spool.filamentId) ?? null);
}
