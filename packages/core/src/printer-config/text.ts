/**
 * Klipper config text a person writes for the farm's file (F213 design 7.3): parsed the way Klipper
 * reads its config, and checked for what the farm refuses.
 */

/** The longest own Klipper text the farm takes, in characters. */
export const KLIPPER_TEXT_MAX = 20_000;

/** One option of a section; a multi-line value has its continuation lines joined by newlines. */
export interface KlipperOption {
  /** Lowercase, as Klipper keys it. */
  name: string;
  value: string;
  multiline: boolean;
}

export interface KlipperSection {
  name: string;
  options: KlipperOption[];
}

/** Why the farm refuses a text: text outside a section, a line that is no option, or a forbidden part. */
export type KlipperTextReason =
  | 'outside_section'
  | 'not_an_option'
  | 'include'
  | 'save_config'
  | 'farm_macro';

/** The first refused line, counted from 1. */
export interface KlipperTextProblem {
  reason: KlipperTextReason;
  line: number;
}

export type ParsedKlipperConfig =
  | { ok: true; sections: KlipperSection[] }
  | ({ ok: false } & KlipperTextProblem);

const SECTION = /^\[([^\]]+)\]\s*(?:[#;].*)?$/;
const OPTION = /^([^\s:=[#;][^:=]*?)\s*[:=]\s?(.*)$/;
/** The farm's own macros: `gcode_macro _PB_RUNOUT`, `delayed_gcode _PB_RUNOUT_WATCH` and the like. */
const FARM_SECTION = /^\S+\s+_pb_/i;

/** Klipper drops a comment after a value when a space comes before its `#` or `;`. */
function stripComment(value: string): string {
  return value.replace(/\s[#;].*$/, '').trim();
}

/**
 * Parses Klipper config text, or names its first refused line. `farmMacros` lets the farm's own
 * file, with its `_PB_` macros, be read.
 */
export function parseKlipperConfig(
  text: string,
  options: { farmMacros?: boolean } = {},
): ParsedKlipperConfig {
  const sections: KlipperSection[] = [];
  let section: KlipperSection | null = null;
  let option: KlipperOption | null = null;
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    const fail = (reason: KlipperTextReason) => ({ ok: false as const, reason, line });
    if (raw.startsWith('#*#')) return fail('save_config');
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    if (/^\s/.test(raw) && option !== null) {
      // A continuation line: Klipper joins it to the value, its own spaces stripped.
      if (!trimmed.startsWith('#') && !trimmed.startsWith(';')) {
        option.value = `${option.value}\n${stripComment(trimmed)}`;
        option.multiline = true;
      }
      continue;
    }
    if (trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const header = SECTION.exec(raw);
    if (header !== null) {
      const name = (header[1] ?? '').trim();
      if (/^include(\s|$)/i.test(name)) return fail('include');
      if (options.farmMacros !== true && FARM_SECTION.test(name)) return fail('farm_macro');
      section = { name, options: [] };
      sections.push(section);
      option = null;
      continue;
    }
    const pair = OPTION.exec(raw);
    if (pair === null) {
      return fail(section === null && !raw.startsWith('[') ? 'outside_section' : 'not_an_option');
    }
    if (section === null) return fail('outside_section');
    option = {
      name: (pair[1] ?? '').trim().toLowerCase(),
      value: stripComment((pair[2] ?? '').trim()),
      multiline: false,
    };
    section.options.push(option);
  }
  return { ok: true, sections };
}

/** Why the farm refuses a text, or null when it takes it. */
export function klipperConfigProblem(text: string): KlipperTextProblem | null {
  const parsed = parseKlipperConfig(text);
  return parsed.ok ? null : { reason: parsed.reason, line: parsed.line };
}
