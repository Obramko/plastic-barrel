/**
 * The settings a slicer of the PrusaSlicer family wrote into a file, as it wrote them: every key of its
 * settings block with the value as text (plate version slicer settings design, "Reading"). Where the map
 * came from does not matter to what reads it, so a slicer project can give one too.
 */
export interface SlicerSettings {
  slicer: { name: string | null; version: string | null };
  values: Record<string, string>;
  /** Keys whose value was longer than `MAX_SETTING_LENGTH` and is cut to it. */
  cut: string[];
}

/** A profile the file was sliced with and the slicer's own profile it inherits from, if any. */
export interface SettingsProfile {
  name: string | null;
  base: string | null;
}

/** What `describeSlicerSettings` reads from a settings map. */
export interface SettingsDescription {
  profiles: { print: SettingsProfile; filaments: SettingsProfile[]; printer: SettingsProfile };
  /**
   * The keys the person changed against the base profiles, in the same groups. `ungrouped` holds them
   * instead when the file does not say which profile each key belongs to; the groups are empty then.
   */
  changedFromBase: {
    print: string[];
    filaments: string[][];
    printer: string[];
    ungrouped: string[];
  };
}

/** The longest value kept, in characters; a longer one is cut to it. */
export const MAX_SETTING_LENGTH = 64 * 1024;

/**
 * Splits a list value of the PrusaSlicer family on `;`. An item that holds `;`, spaces or quotes is
 * quoted C-style (`"a;b"`, `\"`, `\\`), as the slicers write `filament_settings_id` and the groups of
 * `different_settings_to_system`.
 */
export function splitSettingsList(value: string): string[] {
  if (value.trim() === '') return [];
  const items: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i] as string;
    if (quoted && char === '\\' && i + 1 < value.length) {
      const next = value[++i] as string;
      current += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next;
    } else if (char === '"') quoted = !quoted;
    else if (!quoted && char === ';') {
      items.push(current.trim());
      current = '';
    } else current += char;
  }
  items.push(current.trim());
  return items;
}

/** One item per group: the first is the print, the last the printer, the ones between the slots. */
function groups(items: string[]): {
  print: string;
  filaments: string[];
  printer: string;
} {
  if (items.length === 0) return { print: '', filaments: [], printer: '' };
  if (items.length === 1) return { print: items[0] ?? '', filaments: [], printer: '' };
  return { print: items[0] ?? '', filaments: items.slice(1, -1), printer: items.at(-1) ?? '' };
}

function keysOf(group: string): string[] {
  return group
    .split(';')
    .map((key) => key.trim())
    .filter((key) => key !== '');
}

/**
 * The profiles a file was sliced with, each with its base profile (`inherits_group`), and the keys
 * changed against those (`different_settings_to_system`), as the slicer wrote them.
 *
 * The filament slots are the profiles of `filament_settings_id`, or the middle groups of
 * `inherits_group` in a file that names no filament profiles. `different_settings_to_system` is read
 * as groups only when it has one group per profile. OrcaSlicer before 2.5 writes it into the gcode
 * without quoting a group of several keys, so the boundaries between the groups are lost; its keys
 * are then kept as one list without groups. With at most one key in every group, both ways of
 * writing give the same text, and the groups are right.
 */
export function describeSlicerSettings(settings: SlicerSettings): SettingsDescription {
  const { values } = settings;
  const filamentNames = splitSettingsList(values.filament_settings_id ?? '');
  const inherits = groups(splitSettingsList(values.inherits_group ?? ''));
  const slots = filamentNames.length > 0 ? filamentNames.length : inherits.filaments.length;
  const changedItems = splitSettingsList(values.different_settings_to_system ?? '');
  const grouped = changedItems.length === 0 || changedItems.length === slots + 2;
  const changed = groups(grouped ? changedItems : []);
  const named = (value: string | undefined) => (value === undefined || value === '' ? null : value);
  return {
    profiles: {
      print: { name: named(values.print_settings_id), base: named(inherits.print) },
      filaments: Array.from({ length: slots }, (_, slot) => ({
        name: named(filamentNames[slot]),
        base: named(inherits.filaments[slot]),
      })),
      printer: { name: named(values.printer_settings_id), base: named(inherits.printer) },
    },
    changedFromBase: {
      print: keysOf(changed.print),
      filaments: Array.from({ length: slots }, (_, slot) => keysOf(changed.filaments[slot] ?? '')),
      printer: keysOf(changed.printer),
      ungrouped: grouped ? [] : [...new Set(changedItems.flatMap(keysOf))],
    },
  };
}
