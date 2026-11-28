import type { KlipperSection } from './text.ts';

/** An option of the farm's file that Klipper runs with another value (F213 design 7.6). */
export interface OverriddenOption {
  section: string;
  option: string;
}

/** Klipper's merged raw config (`configfile.config`): sections, then options, then their text. */
export type MergedKlipperConfig = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** A value with its spaces dropped, so `nozzle_mcu: PB5` and `nozzle_mcu:PB5` match. */
function plain(value: string): string {
  return value.replace(/\s+/g, '');
}

function same(wanted: string, loaded: unknown): boolean {
  if (typeof loaded !== 'string' && typeof loaded !== 'number') return false;
  const text = String(loaded);
  if (plain(wanted) === plain(text)) return true;
  const a = Number(wanted);
  const b = Number(text);
  return wanted.trim() !== '' && text.trim() !== '' && Number.isFinite(a) && a === b;
}

/**
 * The single-line options of `sections` that Klipper's merged config does not hold with the same
 * text or the same number: a section later in `printer.cfg` overrides them. Multi-line values, such
 * as a macro's G-code, are not compared.
 */
export function overriddenOptions(
  sections: readonly KlipperSection[],
  merged: MergedKlipperConfig,
): OverriddenOption[] {
  const byName = new Map(
    Object.entries(merged).map(([name, options]) => [name.trim().toLowerCase(), options]),
  );
  const result: OverriddenOption[] = [];
  for (const section of sections) {
    const loaded = byName.get(section.name.trim().toLowerCase());
    for (const option of section.options) {
      if (option.multiline) continue;
      if (loaded === undefined || !same(option.value, loaded[option.name])) {
        result.push({ section: section.name, option: option.name });
      }
    }
  }
  return result;
}
