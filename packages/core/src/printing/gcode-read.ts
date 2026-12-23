/** How a filament slot reaches the nozzle (M2b spec 2.2). */
export type SlotFeed = 'tool' | 'pause' | 'unit';

import { MAX_SETTING_LENGTH, type SlicerSettings } from './slicer-settings.ts';

/** What the manager reads from a gcode file before any printer sees it (M2b spec 2.2). */
export interface GcodeAnalysis {
  /** 'prusa' for the PrusaSlicer family (OrcaSlicer, PrusaSlicer, SuperSlicer, Bambu Studio). */
  slicer: { family: 'prusa' | 'unknown'; name: string | null; version: string | null };
  printTimeS: number | null;
  printer: {
    settingsId: string | null;
    model: string | null;
    variant: string | null;
    nozzleDiametersMm: number[];
  };
  slots: Array<{
    slot: number;
    profileName: string | null;
    material: string | null;
    grams: number | null;
    firstLayerBedC: number | null;
    /** The nozzle temperature after the first layer; null when the file does not say. */
    nozzleC: number | null;
    /**
     * The density the slicer counted the grams with, g/cm³; null when the file does not say. Readings
     * stored before the farm took it lack it.
     */
    density?: number | null;
    feed: SlotFeed;
  }>;
  /**
   * One entry per change at a pause, in file order: `share` from the last M73 before it (R3),
   * `position` the share of the file before it, as Klipper counts `virtual_sdcard.progress`.
   */
  pauseChanges: Array<{ toSlot: number | null; share: number | null; position: number | null }>;
  objects: Array<{ name: string; outline: Array<[number, number]> | null }>;
  idexMode: 'copy' | 'mirror' | null;
  /** The largest PNG or JPG thumbnail. */
  thumbnail: {
    width: number;
    height: number;
    mediaType: 'image/png' | 'image/jpeg';
    bytes: Uint8Array;
  } | null;
  /** The size and format of every thumbnail block the file carries, in file order, pictures unread. */
  thumbnailSizes: Array<{ width: number; height: number; format: string }>;
  /**
   * The keys of the slicer's settings block, and only those; null when the file has no block or comes
   * from a slicer outside the PrusaSlicer family (plate version slicer settings design).
   */
  settings: SlicerSettings | null;
}

/** Slicers that write their settings as the PrusaSlicer family does. */
const FAMILY = new Set(['OrcaSlicer', 'PrusaSlicer', 'SuperSlicer', 'BambuStudio', 'Bambu Studio']);

/** The most distinct settings keys kept, so a file full of `; a = b` comments stays bounded. */
const MAX_KEYS = 5000;
/** The most thumbnail sizes a file lists; a slicer writes a handful. */
const MAX_THUMBNAIL_SIZES = 16;
/** How many occurrences of one bare command are remembered, in case it is the change command. */
const MAX_COMMAND_LINES = 1000;
const MAX_COMMANDS = 200;
/** How many commands since the last tool change wait to learn the slot it changes to. */
const MAX_AWAITING = 100;

interface Change {
  /** The position in the file, so changes of two commands keep their order. */
  order: number;
  share: number | null;
  toSlot: number | null;
  /** How much of the file came before and with its line, in characters. */
  read: number;
}

/** Splits a list value on `,` or `;`, keeping quoted items whole. */
function listOf(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [];
  const items: string[] = [];
  let current = '';
  let quoted = false;
  for (const char of value) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === ',' || char === ';')) {
      items.push(current.trim());
      current = '';
    } else current += char;
  }
  items.push(current.trim());
  return items;
}

function numberOrNull(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** `1d 2h 14m 5s`, any part missing, in seconds; null when nothing reads. */
function duration(text: string): number | null {
  const parts = [...text.matchAll(/(\d+)\s*([dhms])/g)];
  if (parts.length === 0) return null;
  const unit = { d: 86400, h: 3600, m: 60, s: 1 } as const;
  return parts.reduce((sum, [, n, u]) => sum + Number(n) * unit[u as keyof typeof unit], 0);
}

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A value after `NAME=`, quoted with ' or " or bare up to the next space. */
function parameter(line: string, name: string): string | null {
  const match = line.match(new RegExp(`\\b${name}=(?:'([^']*)'|"([^"]*)"|(\\S+))`, 'i'));
  if (match === null) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function outlineOf(line: string): Array<[number, number]> | null {
  const start = line.search(/\bPOLYGON=/i);
  if (start < 0) return null;
  const points = [
    ...line.slice(start).matchAll(/\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/g),
  ];
  return points.length === 0 ? null : points.map(([, x, y]) => [Number(x), Number(y)]);
}

/** OrcaSlicer's and Bambu Studio's first-layer bed temperature key for each plate type. */
const PLATE_BED_KEYS: Record<string, string> = {
  'cool plate': 'cool_plate_temp_initial_layer',
  'engineering plate': 'eng_plate_temp_initial_layer',
  'high temp plate': 'hot_plate_temp_initial_layer',
  'textured pei plate': 'textured_plate_temp_initial_layer',
  'cool plate (supertack)': 'supertack_plate_temp_initial_layer',
  'textured cool plate': 'textured_cool_plate_temp_initial_layer',
};

/**
 * The first-layer bed temperatures per slot: the plate type's own key where the slicer names the
 * plate (`curr_bed_type`), else PrusaSlicer's `first_layer_bed_temperature`, else the hot plate's.
 */
function bedTemperatures(settings: ReadonlyMap<string, string>): string | undefined {
  const plate = settings.get('curr_bed_type')?.trim().toLowerCase();
  const plateKey = plate === undefined ? undefined : PLATE_BED_KEYS[plate];
  return (
    (plateKey === undefined ? undefined : settings.get(plateKey)) ??
    settings.get('first_layer_bed_temperature') ??
    settings.get('hot_plate_temp_initial_layer')
  );
}

/** The settings value of a change command when it is one command, by its first word. */
function singleCommand(value: string | undefined): string | null {
  if (value === undefined) return null;
  const lines = value
    .split(/\\n|\n/)
    .map((line) => line.replace(/;.*/, '').trim())
    .filter((line) => line !== '');
  return lines.length === 1 ? (lines[0]?.split(/\s+/)[0]?.toUpperCase() ?? null) : null;
}

/**
 * The lines that open and close the settings block: OrcaSlicer and Bambu Studio write
 * `CONFIG_BLOCK_START` and `_END`, PrusaSlicer and SuperSlicer `<name>_config = begin` and `= end`.
 */
function blockMarker(body: string): 'begin' | 'end' | null {
  if (body === 'CONFIG_BLOCK_START') return 'begin';
  if (body === 'CONFIG_BLOCK_END') return 'end';
  const match = body.match(/^\w+_config = (begin|end)$/);
  return match === null ? null : (match[1] as 'begin' | 'end');
}

/**
 * Reads a gcode file line by line (R2): the `; key = value` settings of the PrusaSlicer family,
 * wherever they are in the file (the last value of a key wins), the keys of the settings block apart
 * from the statistics outside it, and from the body the objects, M73 progress, pause
 * changes, the IDEX mode and the thumbnails. It keeps only the thumbnail being read and the largest
 * one so far, so memory does not grow with the file.
 */
export function createGcodeReader(): { line(text: string): void; finish(): GcodeAnalysis } {
  const settings = new Map<string, string>();
  /** The keys between the block markers, cut to `MAX_SETTING_LENGTH`. */
  const block = new Map<string, string>();
  const cut = new Set<string>();
  let inBlock = false;
  let slicerName: string | null = null;
  let slicerVersion: string | null = null;
  let bambuTime: number | null = null;
  const objects: GcodeAnalysis['objects'] = [];
  let idexMode: GcodeAnalysis['idexMode'] = null;
  let share: number | null = null;
  /** Shares at each occurrence of a bare command, by its first word, for the change command. */
  const commands = new Map<string, Change[]>();
  /** Commands since the last `T<n>`: the next tool change tells which slot a change went to. */
  let awaiting: Change[] = [];
  let order = 0;
  /** Characters read so far; a file is ASCII but for a few comments, so bytes are near enough. */
  let read = 0;
  let thumb: {
    width: number;
    height: number;
    mediaType: 'image/png' | 'image/jpeg';
    chunks: string[];
  } | null = null;
  let skippingThumb = false;
  let best: GcodeAnalysis['thumbnail'] = null;
  const thumbnailSizes: GcodeAnalysis['thumbnailSizes'] = [];

  function comment(text: string): void {
    const body = text.replace(/^;\s?/, '');
    if (thumb !== null || skippingThumb) {
      if (/^thumbnail(_\w+)? end/.test(body)) {
        if (
          thumb !== null &&
          (best === null || thumb.width * thumb.height > best.width * best.height)
        ) {
          try {
            best = {
              width: thumb.width,
              height: thumb.height,
              mediaType: thumb.mediaType,
              bytes: decodeBase64(thumb.chunks.join('')),
            };
          } catch {
            // A thumbnail that does not decode is left out.
          }
        }
        thumb = null;
        skippingThumb = false;
      } else if (thumb !== null) thumb.chunks.push(body.trim());
      return;
    }
    const begin = body.match(/^thumbnail(?:_(\w+))? begin (\d+)x(\d+)/);
    if (begin !== null) {
      const format = (begin[1] ?? 'PNG').toUpperCase();
      const listed = { width: Number(begin[2]), height: Number(begin[3]), format };
      if (
        thumbnailSizes.length < MAX_THUMBNAIL_SIZES &&
        !thumbnailSizes.some((size) => JSON.stringify(size) === JSON.stringify(listed))
      ) {
        thumbnailSizes.push(listed);
      }
      if (format === 'PNG' || format === 'JPG') {
        thumb = {
          width: Number(begin[2]),
          height: Number(begin[3]),
          mediaType: format === 'PNG' ? 'image/png' : 'image/jpeg',
          chunks: [],
        };
      } else skippingThumb = true;
      return;
    }
    if (slicerName === null) {
      const generated =
        body.match(/^generated by (\S+) (\S+)/) ?? body.match(/^(BambuStudio) (\S+)\s*$/);
      if (generated !== null) {
        slicerName = generated[1] ?? null;
        slicerVersion = generated[2]?.replace(/\+.*$/, '') ?? null;
        return;
      }
    }
    if (body.startsWith('model printing time:')) {
      const total = body.match(/total estimated time:\s*([^;]+)/);
      if (total?.[1] !== undefined) bambuTime = duration(total[1]);
      return;
    }
    const marker = blockMarker(body);
    if (marker !== null) {
      inBlock = marker === 'begin';
      return;
    }
    const equals = body.indexOf(' = ');
    if (equals > 0) setting(body.slice(0, equals).trim(), body.slice(equals + 3).trim());
    else if (body.endsWith(' =')) setting(body.slice(0, -2).trim(), '');
  }

  function setting(key: string, value: string): void {
    if (settings.size < MAX_KEYS || settings.has(key)) settings.set(key, value);
    if (!inBlock || (block.size >= MAX_KEYS && !block.has(key))) return;
    if (value.length > MAX_SETTING_LENGTH) {
      block.set(key, value.slice(0, MAX_SETTING_LENGTH));
      cut.add(key);
    } else {
      block.set(key, value);
      cut.delete(key);
    }
  }

  function command(text: string): void {
    const code = text.replace(/;.*/, '').trim();
    if (code === '') return;
    const first = code.split(/\s/, 1)[0]?.toUpperCase() ?? '';
    if (first === 'M73') {
      const percent = code.match(/\bP(\d+(?:\.\d+)?)/i);
      if (percent?.[1] !== undefined) share = Number(percent[1]) / 100;
      return;
    }
    if (/^T\d+$/.test(first)) {
      const slot = Number(first.slice(1));
      for (const change of awaiting) change.toSlot = slot;
      awaiting = [];
      return;
    }
    if (first === 'EXCLUDE_OBJECT_DEFINE') {
      const name = parameter(code, 'NAME');
      if (name !== null) objects.push({ name, outline: outlineOf(code) });
      return;
    }
    // The copy and mirror presets of the slicer switch the mode with a macro before START_PRINT
    // (IDEX spec 5.1).
    if (first === 'IDEX_COPY' || first === 'IDEX_MIRROR') {
      idexMode = first === 'IDEX_COPY' ? 'copy' : 'mirror';
      return;
    }
    if (first === 'SET_DUAL_CARRIAGE') {
      const mode = parameter(code, 'MODE')?.toLowerCase();
      if (mode === 'copy' || mode === 'mirror') idexMode = mode;
      return;
    }
    if (!/^(M\d+|[A-Z_][A-Z0-9_]*)$/.test(first)) return;
    let seen = commands.get(first);
    if (seen === undefined) {
      if (commands.size >= MAX_COMMANDS && first !== 'M600') return;
      seen = [];
      commands.set(first, seen);
    }
    if (seen.length < MAX_COMMAND_LINES) {
      const change: Change = { order: order++, share, toSlot: null, read };
      seen.push(change);
      awaiting.push(change);
      if (awaiting.length > MAX_AWAITING) awaiting.shift();
    }
  }

  return {
    line(text) {
      read += text.length + 1;
      const line = text.trimStart();
      const first = line[0];
      // Moves are most of a file and say nothing the reader keeps.
      if (first === undefined || first === 'G' || first === 'g') return;
      if (first === ';') comment(line.trimEnd());
      else command(line);
    },
    finish() {
      const known = slicerName !== null && FAMILY.has(slicerName);
      const family =
        known || settings.has('printer_settings_id') || settings.has('filament_settings_id')
          ? 'prusa'
          : 'unknown';
      const changeCommand = singleCommand(settings.get('change_filament_gcode'));
      const pauseChanges = [
        ...new Set(['M600', ...(changeCommand === null ? [] : [changeCommand])]),
      ]
        .flatMap((name) => commands.get(name) ?? [])
        .sort((a, b) => a.order - b.order)
        .map(({ toSlot, share, read: before }) => ({
          toSlot,
          share,
          position: read === 0 ? null : before / read,
        }));
      const base: GcodeAnalysis = {
        slicer: { family, name: slicerName, version: slicerVersion },
        printTimeS: null,
        printer: { settingsId: null, model: null, variant: null, nozzleDiametersMm: [] },
        slots: [],
        pauseChanges: [],
        objects,
        idexMode,
        thumbnail: best,
        thumbnailSizes,
        settings: null,
      };
      if (family === 'unknown') return base;

      const nozzles = listOf(settings.get('nozzle_diameter'))
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      const profiles = listOf(settings.get('filament_settings_id'));
      const materials = listOf(settings.get('filament_type'));
      const grams = listOf(settings.get('filament used [g]'));
      const beds = listOf(bedTemperatures(settings));
      // OrcaSlicer and Bambu Studio name it nozzle_temperature, the PrusaSlicer family temperature.
      const nozzleTemps = listOf(settings.get('nozzle_temperature') ?? settings.get('temperature'));
      const densities = listOf(settings.get('filament_density')).map(Number);
      const count = Math.max(profiles.length, materials.length);
      // One slot, or several nozzles without one extruder shared by the filaments: a tool each.
      const semm = settings.get('single_extruder_multi_material') === '1';
      const manual = settings.get('manual_filament_change') === '1';
      const feed: SlotFeed = count > 1 && semm ? (manual ? 'pause' : 'unit') : 'tool';
      const time = settings.get('estimated printing time (normal mode)');
      return {
        ...base,
        printTimeS: (time === undefined ? null : duration(time)) ?? bambuTime,
        printer: {
          settingsId: settings.get('printer_settings_id') || null,
          model: settings.get('printer_model') || null,
          variant: settings.get('printer_variant') || null,
          nozzleDiametersMm: nozzles,
        },
        slots: Array.from({ length: count }, (_, slot) => ({
          slot,
          profileName: profiles[slot] || null,
          material: materials[slot] || null,
          grams: numberOrNull(grams[slot]),
          firstLayerBedC: numberOrNull(beds[slot] ?? (beds.length === 1 ? beds[0] : undefined)),
          nozzleC: numberOrNull(
            nozzleTemps[slot] ?? (nozzleTemps.length === 1 ? nozzleTemps[0] : undefined),
          ),
          density: (densities[slot] ?? 0) > 0 ? (densities[slot] ?? null) : null,
          feed,
        })),
        pauseChanges,
        settings:
          block.size === 0
            ? null
            : {
                slicer: { name: slicerName, version: slicerVersion },
                values: Object.fromEntries(block),
                cut: [...cut],
              },
      };
    },
  };
}
