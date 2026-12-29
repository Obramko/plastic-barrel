import { type SlicerSettings, splitSettingsList } from './slicer-settings.ts';

/**
 * The entries of a 3MF the farm reads, as text (plate version project design, "Checking that it
 * belongs"); null for an entry the archive lacks. The meshes are never among them.
 */
export interface ProjectEntries {
  /** `3D/3dmodel.model`: the build and the application that wrote the file. */
  model: string | null;
  /** `Metadata/model_settings.config`: objects, parts and plates. */
  modelSettings: string | null;
  /** `Metadata/project_settings.config`: the global settings as JSON. */
  projectSettings: string | null;
  /** `Metadata/layer_config_ranges.xml`: settings changed for ranges of layers. */
  layerRanges: string | null;
  /** Whether `Metadata/Slic3r_PE.config` is there: a PrusaSlicer project. */
  prusaConfig: boolean;
}

/** Why a 3MF is not a project: no model at all, or a sliced file packed without its models. */
export type ProjectRefusal = 'not_3mf' | 'sliced_file';

/** A key changed on an object, a part or a range of layers, with its value. */
export interface ProjectSetting {
  key: string;
  value: string;
}

export interface ProjectLayerRange {
  minZ: number;
  maxZ: number;
  settings: ProjectSetting[];
}

export interface ProjectObject {
  /** The object's id in the archive, as plates name it. */
  id: string;
  name: string;
  settings: ProjectSetting[];
  parts: Array<{ name: string; settings: ProjectSetting[] }>;
  layerRanges: ProjectLayerRange[];
}

/** A plate of the project: its number from 1 and the object of each instance on it. */
export interface ProjectPlate {
  index: number;
  objectIds: string[];
}

export interface SlicerName {
  name: string | null;
  version: string | null;
}

/** What a 3MF is, as far as the farm reads it. */
export type ProjectReading =
  | {
      kind: 'project';
      slicer: SlicerName;
      /** The global settings: a value or, for a setting per filament or extruder, a list. */
      settings: Record<string, string | string[]> | null;
      objects: ProjectObject[];
      plates: ProjectPlate[];
    }
  | { kind: 'unchecked'; slicer: SlicerName }
  | { kind: 'refused'; reason: ProjectRefusal };

/** Which plate of a project a version's file was sliced from. */
export type PlateMatch = { kind: 'matched'; plate: number } | { kind: 'none' } | { kind: 'pick' };

/** A global setting whose value in the project is not the value in the version's file. */
export interface SettingDifference {
  key: string;
  project: string;
  file: string;
}

/** An object of a plate with what was changed on it, its parts and its layer ranges. */
export interface ObjectSettings {
  name: string;
  copies: number;
  settings: ProjectSetting[];
  parts: Array<{ name: string; settings: ProjectSetting[] }>;
  layerRanges: ProjectLayerRange[];
}

/**
 * Metadata of objects and parts that are no settings. `extruder` is a setting, but it sits on every
 * object; the version's slots already say which filament prints what.
 */
const BOOKKEEPING = new Set([
  'name',
  'extruder',
  'matrix',
  'source_file',
  'source_object_id',
  'source_volume_id',
  'source_offset_x',
  'source_offset_y',
  'source_offset_z',
  'source_in_inches',
  'source_in_meters',
]);

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attributes: Record<string, string>;
  /** Where the text after the tag starts. */
  end: number;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

/**
 * The tags of flat XML in order. The entries the farm reads are machine-written markup without
 * CDATA, so a scan of tags and their attributes is enough; comments are skipped.
 */
function* tags(xml: string): Generator<Tag> {
  const text = xml.replace(/<!--[\s\S]*?-->/g, (comment) => ' '.repeat(comment.length));
  const pattern =
    /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  for (const match of text.matchAll(pattern)) {
    const attributes: Record<string, string> = {};
    for (const attribute of (match[3] ?? '').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attributes[attribute[1] as string] = decode(attribute[2] ?? attribute[3] ?? '');
    }
    yield {
      name: match[2] as string,
      closing: match[1] === '/',
      selfClosing: match[4] === '/',
      attributes,
      end: (match.index ?? 0) + match[0].length,
    };
  }
}

/** "BambuStudio-2.4.1" or "PrusaSlicer-2.9.0+linux" as a name and a version. */
function slicerOf(model: string): SlicerName {
  const match = /<metadata\s+name="Application"\s*>([^<]*)<\/metadata>/i.exec(model);
  const application = decode(match?.[1] ?? '').trim();
  if (application === '') return { name: null, version: null };
  const parts = /^(.*?)[-\s]+v?(\d[^\s]*)$/.exec(application);
  return parts === null
    ? { name: application, version: null }
    : { name: parts[1] ?? null, version: parts[2] ?? null };
}

/** The object of each build item, in order: one item per instance. */
function buildItems(model: string): string[] {
  const items: string[] = [];
  let inBuild = false;
  for (const tag of tags(model)) {
    if (tag.name === 'build') {
      if (tag.closing || tag.selfClosing) inBuild = false;
      else inBuild = true;
    } else if (inBuild && tag.name === 'item' && !tag.closing) {
      const id = tag.attributes.objectid;
      if (id !== undefined) items.push(id);
    }
  }
  return items;
}

function parseSettings(text: string | null): Record<string, string | string[]> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const settings: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') settings[key] = value;
      else if (Array.isArray(value)) settings[key] = value.map((item) => String(item));
    }
    return settings;
  } catch {
    return null;
  }
}

/**
 * Objects and plates of `model_settings.config`: each object with its metadata and parts, each
 * plate with the object of each of its instances.
 */
function readModelSettings(xml: string): {
  objects: Array<{ id: string; metadata: ProjectSetting[]; parts: ProjectSetting[][] }>;
  plates: ProjectPlate[];
} {
  const objects: Array<{ id: string; metadata: ProjectSetting[]; parts: ProjectSetting[][] }> = [];
  const plates: ProjectPlate[] = [];
  let object: (typeof objects)[number] | null = null;
  let part: ProjectSetting[] | null = null;
  let plate: { index: number | null; objectIds: string[] } | null = null;
  let instance: string | null | undefined;
  for (const tag of tags(xml)) {
    if (tag.name === 'object') {
      if (tag.closing) object = null;
      else {
        object = { id: tag.attributes.id ?? '', metadata: [], parts: [] };
        objects.push(object);
        if (tag.selfClosing) object = null;
      }
    } else if (tag.name === 'part' && object !== null) {
      if (tag.closing) part = null;
      else {
        part = [];
        object.parts.push(part);
        if (tag.selfClosing) part = null;
      }
    } else if (tag.name === 'plate') {
      if (tag.closing || tag.selfClosing) {
        if (plate !== null)
          plates.push({ index: plate.index ?? plates.length + 1, objectIds: plate.objectIds });
        plate = null;
      } else plate = { index: null, objectIds: [] };
    } else if (tag.name === 'model_instance' && plate !== null) {
      if (tag.closing) {
        if (instance !== undefined && instance !== null) plate.objectIds.push(instance);
        instance = undefined;
      } else instance = null;
    } else if (tag.name === 'metadata' && !tag.closing) {
      const key = tag.attributes.key;
      const value = tag.attributes.value ?? '';
      if (key === undefined) continue;
      if (plate !== null) {
        if (instance !== undefined) {
          if (key === 'object_id') instance = value;
        } else if (key === 'plater_id') {
          const index = Number.parseInt(value, 10);
          if (Number.isFinite(index)) plate.index = index;
        }
      } else if (part !== null) part.push({ key, value });
      else if (object !== null) object.metadata.push({ key, value });
    }
  }
  return { objects, plates };
}

/** The ranges of `layer_config_ranges.xml` by the object's place in the build, from 1. */
function readLayerRanges(
  xml: string,
): Map<number, Array<{ minZ: number; maxZ: number; options: ProjectSetting[] }>> {
  const ranges = new Map<
    number,
    Array<{ minZ: number; maxZ: number; options: ProjectSetting[] }>
  >();
  let objectIndex: number | null = null;
  let range: { minZ: number; maxZ: number; options: ProjectSetting[] } | null = null;
  for (const tag of tags(xml)) {
    if (tag.name === 'object') {
      objectIndex = tag.closing ? null : Number.parseInt(tag.attributes.id ?? '', 10);
    } else if (tag.name === 'range' && objectIndex !== null) {
      if (tag.closing) range = null;
      else {
        range = {
          minZ: Number(tag.attributes.min_z ?? 0),
          maxZ: Number(tag.attributes.max_z ?? 0),
          options: [],
        };
        const list = ranges.get(objectIndex) ?? [];
        list.push(range);
        ranges.set(objectIndex, list);
      }
    } else if (tag.name === 'option' && !tag.closing && range !== null) {
      const key = tag.attributes.opt_key;
      if (key === undefined) continue;
      const after = xml.slice(tag.end);
      const value = tag.selfClosing ? '' : decode(after.slice(0, Math.max(0, after.indexOf('<'))));
      range.options.push({ key, value: value.trim() });
    }
  }
  return ranges;
}

/**
 * What a 3MF is and what the farm reads from it: the slicer, the global settings, every object with
 * the keys changed on it, its parts and layer ranges, and every plate with its instances. A 3MF
 * without a model is no 3MF; one whose build is empty is a sliced file packed without its models; a
 * PrusaSlicer project is not read yet.
 */
export function readSlicerProject(entries: ProjectEntries): ProjectReading {
  if (entries.model === null) return { kind: 'refused', reason: 'not_3mf' };
  const slicer = slicerOf(entries.model);
  if (entries.prusaConfig) return { kind: 'unchecked', slicer };
  const items = buildItems(entries.model);
  if (items.length === 0) return { kind: 'refused', reason: 'sliced_file' };

  const settings = parseSettings(entries.projectSettings);
  const isSetting = (key: string) =>
    !BOOKKEEPING.has(key) && (settings === null || Object.hasOwn(settings, key));
  const keep = (list: ProjectSetting[]) => list.filter((entry) => isSetting(entry.key));

  const order = [...new Set(items)];
  const ranges = entries.layerRanges === null ? new Map() : readLayerRanges(entries.layerRanges);
  const read =
    entries.modelSettings === null
      ? { objects: [], plates: [] }
      : readModelSettings(entries.modelSettings);
  const objects = read.objects.map((object): ProjectObject => {
    const place = order.indexOf(object.id) + 1;
    return {
      id: object.id,
      name: object.metadata.find((entry) => entry.key === 'name')?.value ?? '',
      settings: keep(object.metadata),
      parts: object.parts.map((part) => ({
        name: part.find((entry) => entry.key === 'name')?.value ?? '',
        settings: keep(part),
      })),
      layerRanges: (place === 0 ? [] : (ranges.get(place) ?? [])).map(
        (range: { minZ: number; maxZ: number; options: ProjectSetting[] }) => ({
          minZ: range.minZ,
          maxZ: range.maxZ,
          settings: keep(range.options),
        }),
      ),
    };
  });
  return { kind: 'project', slicer, settings, objects, plates: read.plates };
}

/**
 * An object's name as both a project and a gcode give it: without OrcaSlicer's `_id_N_copy_M`, in
 * lower case, with every run of characters other than letters and digits one `_`, so it does not
 * matter how the slicer rewrote spaces for the printer.
 */
export function objectNameKey(name: string): string {
  return name
    .replace(/_id_\d+_copy_\d+$/i, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * The same without a trailing copy number (`handle_1`). Both sides lose the same number, so "Bolt 1"
 * and "Bolt 2" count as two copies of one name everywhere.
 */
export function projectObjectKey(name: string): string {
  return objectNameKey(name).replace(/_\d+$/, '');
}

/** Objects of a gcode that are no model: a wipe or prime tower. */
export const SLICER_TOWER = /^(wipe|prime|purge)_tower/;

function counts(keys: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const key of keys) map.set(key, (map.get(key) ?? 0) + 1);
  return map;
}

function sameCounts(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, count] of a) if (b.get(key) !== count) return false;
  return true;
}

/**
 * The plate of the project a version's file was sliced from: the one whose objects and copies are
 * the version's objects. A gcode without object names fits a one-plate project and asks for a pick
 * when there are more.
 */
export function matchProjectPlate(
  project: Extract<ProjectReading, { kind: 'project' }>,
  objectNames: readonly string[],
): PlateMatch {
  const keys = objectNames.map(projectObjectKey).filter((key) => !SLICER_TOWER.test(key));
  if (keys.length === 0) {
    if (project.plates.length === 1)
      return { kind: 'matched', plate: project.plates[0]?.index ?? 1 };
    return project.plates.length === 0 ? { kind: 'none' } : { kind: 'pick' };
  }
  const wanted = counts(keys);
  const names = new Map(
    project.objects.map((object) => [object.id, projectObjectKey(object.name)]),
  );
  for (const plate of project.plates) {
    const onPlate = counts(plate.objectIds.map((id) => names.get(id) ?? `#${id}`));
    if (sameCounts(onPlate, wanted)) return { kind: 'matched', plate: plate.index };
  }
  return { kind: 'none' };
}

/** A value of a gcode settings block with its C-style escapes read: `\n` is a newline. */
function readEscapes(value: string): string {
  return value.replace(/\\(.)/g, (_, char: string) =>
    char === 'n' ? '\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char,
  );
}

function sameItems(project: string[], file: string[]): boolean {
  return (
    project.length === file.length && project.every((item, i) => item === 'nil' || item === file[i])
  );
}

/** Whether the project's value is the file's, however the slicer wrote a list into the gcode. */
function sameValue(project: string | string[], file: string): boolean {
  if (typeof project === 'string') return project === file || project === readEscapes(file);
  if (project.length === 0) return file.trim() === '';
  return (
    // OrcaSlicer before 2.5 does not quote an item that holds `;`, such as a group of keys.
    project.join(';') === file ||
    sameItems(project, file.split(',')) ||
    sameItems(project, file.split(';')) ||
    sameItems(project, splitSettingsList(file))
  );
}

/**
 * The global settings whose value in the project differs from the version's file, over the keys
 * both have. A value the version keeps cut is not compared; a `nil` in a project list means "not
 * overridden" and equals anything.
 */
export function projectSettingsDifferences(
  project: Record<string, string | string[]> | null,
  file: SlicerSettings | null,
): SettingDifference[] {
  if (project === null || file === null) return [];
  const cut = new Set(file.cut);
  const differences: SettingDifference[] = [];
  for (const key of Object.keys(project).sort()) {
    const value = project[key];
    const theirs = file.values[key];
    if (value === undefined || theirs === undefined || cut.has(key)) continue;
    if (sameValue(value, theirs)) continue;
    const text = typeof value === 'string' ? value : value.join(theirs.includes(';') ? ';' : ',');
    differences.push({ key, project: text, file: theirs });
  }
  return differences;
}

/**
 * The objects of one plate, or of the whole project when no plate is known, that have something
 * changed on them: their own keys, their parts' keys and their layer ranges. Separate copies with
 * the same changes are one object here.
 */
export function objectSettingsOf(
  project: Extract<ProjectReading, { kind: 'project' }>,
  plateIndex: number | null,
): ObjectSettings[] {
  const plates =
    plateIndex === null
      ? project.plates
      : project.plates.filter((plate) => plate.index === plateIndex);
  const copies = counts(plates.flatMap((plate) => plate.objectIds));
  const objects =
    plateIndex === null
      ? project.objects
      : project.objects.filter((object) => copies.has(object.id));
  const changed = objects
    .map((object) => ({
      name: object.name,
      copies: copies.get(object.id) ?? 0,
      settings: object.settings,
      parts: object.parts.filter((part) => part.settings.length > 0),
      layerRanges: object.layerRanges.filter((range) => range.settings.length > 0),
    }))
    .filter(
      (object) =>
        object.settings.length > 0 || object.parts.length > 0 || object.layerRanges.length > 0,
    );
  const alike = new Map<string, ObjectSettings>();
  for (const { copies: more, ...object } of changed) {
    const key = JSON.stringify(object);
    alike.set(key, { ...object, copies: (alike.get(key)?.copies ?? 0) + more });
  }
  return [...alike.values()];
}
