/**
 * Pure readers for Orca Slicer's printer files (`resources/profiles`). Orca writes every value as a
 * string, lists as arrays or as one separated string, and lets presets inherit from each other; the
 * functions here turn that into our own types. They never fetch anything.
 */
import {
  type BedGeometry,
  type BedPoint,
  checkThumbnailList,
  type PrinterTechnology,
} from '@plastic-barrel/core';

/** A parsed Orca JSON file. */
export type OrcaJson = Record<string, unknown>;

export interface VendorEntry {
  name: string;
  /** Relative to the vendor's folder. */
  subPath: string;
}

/** A vendor's index file, `<Vendor>.json`. */
export interface VendorIndex {
  name: string;
  version: string | null;
  models: VendorEntry[];
  presets: VendorEntry[];
}

/** A `machine_model` file: the printer as a product. It has no bed; the presets do. */
export interface OrcaModel {
  name: string;
  technology: PrinterTechnology;
  variants: string[];
  modelId: string | null;
}

/** A `machine` preset with its whole `inherits` chain applied. */
export interface OrcaPreset {
  name: string;
  /** The `printer_model` it belongs to, exactly as the model file names it. */
  model: string | null;
  variant: string | null;
  nozzleDiameters: number[];
  nozzleType: string | null;
  gcodeFlavor: string | null;
  settingId: string | null;
  bed: BedGeometry;
  /**
   * The `thumbnails` list in the form the manager stores, such as `380x380/COLPIC,210x210/COLPIC`;
   * null when the preset has none or the list holds something the manager cannot use.
   */
  thumbnails: string | null;
  /** Names from the preset up to the root of its chain, the preset first. */
  chain: string[];
}

/** Orca's own values when nothing in a chain sets them (`PrintConfig.cpp`). */
export const ORCA_DEFAULT_AREA: BedPoint[] = [
  [0, 0],
  [200, 0],
  [200, 200],
  [0, 200],
];
export const ORCA_DEFAULT_HEIGHT = 100;

/** A file that is not what it should be; the import skips what depends on it. */
export class OrcaFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrcaFormatError';
  }
}

export function parseJson(bytes: Uint8Array, path: string): OrcaJson {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new OrcaFormatError(`${path} is not valid JSON`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new OrcaFormatError(`${path} is not a JSON object`);
  }
  return value as OrcaJson;
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

/** An array of strings, or one string separated by commas or semicolons, as a list. */
function list(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value.flatMap((item) => (typeof item === 'string' || typeof item === 'number' ? [item] : []))
    : typeof value === 'string'
      ? value.split(/[,;]/)
      : [];
  return items.map((item) => String(item).trim()).filter((item) => item !== '');
}

function entries(value: unknown): VendorEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const name = text((item as OrcaJson).name);
    const subPath = text((item as OrcaJson).sub_path);
    return name === null || subPath === null ? [] : [{ name, subPath }];
  });
}

export function parseVendorIndex(json: OrcaJson): VendorIndex {
  return {
    name: text(json.name) ?? '',
    version: text(json.version),
    models: entries(json.machine_model_list),
    presets: entries(json.machine_list),
  };
}

export function parseModel(json: OrcaJson, path: string): OrcaModel {
  const name = text(json.name);
  if (name === null) throw new OrcaFormatError(`${path} has no name`);
  return {
    name,
    technology: text(json.machine_tech)?.toUpperCase() === 'FGF' ? 'fgf' : 'fff',
    variants: list(json.nozzle_diameter),
    modelId: text(json.model_id),
  };
}

const NUMBER = String.raw`-?\d+(?:\.\d+)?(?:e[+-]?\d+)?`;
const POINT = new RegExp(`^(${NUMBER})\\s*x\\s*(${NUMBER})$`, 'i');

/**
 * Bed points written as `["0x0", "220x0", …]` or as one string `"0x0,220x0,…"`. Throws for a point it
 * cannot read, since a wrong bed is worse than none.
 */
export function parsePoints(value: unknown, field: string): BedPoint[] {
  return list(value).map((point) => {
    const match = POINT.exec(point);
    if (match === null) throw new OrcaFormatError(`${field} has an unreadable point "${point}"`);
    return [Number(match[1]), Number(match[2])];
  });
}

function number(value: unknown): number | null {
  const raw = text(Array.isArray(value) ? value[0] : value);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Applies a preset's `inherits` chain: each parent's keys first, the child's over them, key by key.
 * `load` returns a preset of the same vendor by name, or null when there is none. Throws for a missing
 * parent or a cycle; the caller skips that preset only.
 */
export async function resolveChain(
  name: string,
  load: (name: string) => Promise<OrcaJson | null>,
): Promise<{ values: OrcaJson; chain: string[] }> {
  const chain: string[] = [];
  const layers: OrcaJson[] = [];
  let next: string | null = name;
  while (next !== null) {
    if (chain.includes(next)) {
      throw new OrcaFormatError(`${name} inherits in a cycle at "${next}"`);
    }
    const own = await load(next);
    if (own === null) {
      throw new OrcaFormatError(
        next === name ? `There is no preset "${name}"` : `${name} inherits a missing "${next}"`,
      );
    }
    chain.push(next);
    layers.unshift(own);
    next = text(own.inherits);
  }
  return { values: Object.assign({}, ...layers) as OrcaJson, chain };
}

/** A resolved preset in our terms, with Orca's defaults for what the chain never set. */
export function presetFrom(values: OrcaJson, chain: string[]): OrcaPreset {
  const area = parsePoints(values.printable_area, 'printable_area');
  if (area.length > 0 && area.length < 3) {
    throw new OrcaFormatError(`${chain[0]} has a printable_area of fewer than 3 points`);
  }
  const exclude = parsePoints(values.bed_exclude_area, 'bed_exclude_area');
  const height = number(values.printable_height);
  const nozzleTypes = list(values.nozzle_type);
  return {
    name: text(values.name) ?? chain[0] ?? '',
    model: text(values.printer_model),
    variant: text(values.printer_variant),
    nozzleDiameters: list(values.nozzle_diameter)
      .map(Number)
      .filter((diameter) => Number.isFinite(diameter) && diameter > 0),
    nozzleType: nozzleTypes[0] ?? null,
    gcodeFlavor: text(values.gcode_flavor),
    settingId: text(values.setting_id),
    bed: {
      polygon: area.length === 0 ? ORCA_DEFAULT_AREA : area,
      // Orca writes "0x0" for no excluded area.
      exclude: exclude.length < 3 ? [] : exclude,
      maxHeight: height !== null && height > 0 ? height : ORCA_DEFAULT_HEIGHT,
    },
    thumbnails: thumbnailList(values.thumbnails),
    chain,
  };
}

/**
 * Orca's `thumbnails` as a list written with commas: a JSON array or an older preset's one string.
 * Null when it is empty or any item is not a size the settings accept.
 */
function thumbnailList(value: unknown): string | null {
  const items = list(value);
  if (items.length === 0) return null;
  const joined = items.join(',');
  return checkThumbnailList(joined) ? joined : null;
}

/** Whether two beds are the same, so a profile only keeps a bed of its own when it differs. */
export function sameBed(a: BedGeometry, b: BedGeometry): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The variant whose bed stands for the model's: 0.4 mm when it has one, else the first. */
export function defaultVariant(variants: string[]): string | null {
  return variants.find((variant) => Number(variant) === 0.4) ?? variants[0] ?? null;
}
