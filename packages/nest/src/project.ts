/**
 * Projects of Bambu Studio and OrcaSlicer: read the parts of a plate, and write a project with the same parts laid out
 * on new plates.
 *
 * The scheme of the plates and the turn of a copy follow `bambu3mf.py` of platenest by Valeriy V. Pushkar. Changed:
 * meshes are not written anew. The source's objects are copied as they are, with painting, modifiers and settings, and
 * a plate only adds instances of them.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { boundsOf, turn } from './outline.ts';
import type { Bed, Mesh, Placement, Point } from './types.ts';
import { elements, encode, triples } from './xml.ts';

const MODEL = '3D/3dmodel.model';
const MODEL_LINKS = '3D/_rels/3dmodel.model.rels';
const OBJECTS = 'Metadata/model_settings.config';
const SETTINGS = 'Metadata/project_settings.config';
const PAUSES = 'Metadata/custom_gcode_per_layer.xml';
/** What objects have outside the model, by their place in it. */
const LINES = ['Metadata/layer_heights_profile.txt', 'Metadata/brim_ear_points.txt'];
const RANGES = ['Metadata/layer_config_ranges.xml', 'Metadata/cut_information.xml'];
/** Presets the project carries with it; they belong to its settings. */
const PRESETS = /^Metadata\/(print_setting|process_settings|filament_settings|machine_settings)_\d+\.config$/;
/** What was drawn or sliced for the old plates. */
const STALE =
  /^Metadata\/((plate|top|pick)_.*|bbl_thumbnail\.png|slice_info\.config|filament_sequence\.json|_rels\/.*)$|^Auxiliaries\/\.thumbnails\//;
/** From one plate to the next, in beds. */
const STRIDE = 1.2;
const LINK = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';

/** Settings that describe the part and not the printer. All of them can be set on an object. */
const PART_SETTINGS = [
  ...['wall_loops', 'alternate_extra_wall', 'extra_perimeters_on_overhangs', 'only_one_wall_top'],
  ...['only_one_wall_first_layer', 'ensure_vertical_shell_thickness', 'detect_thin_wall', 'fuzzy_skin'],
  ...['fuzzy_skin_thickness', 'fuzzy_skin_point_distance', 'fuzzy_skin_first_layer', 'fuzzy_skin_mode'],
  ...['top_shell_layers', 'top_shell_thickness', 'top_surface_pattern', 'top_surface_density', 'ironing_type'],
  ...['bottom_shell_layers', 'bottom_shell_thickness', 'bottom_surface_pattern', 'bottom_surface_density'],
  ...['sparse_infill_density', 'sparse_infill_pattern', 'internal_solid_infill_pattern', 'fill_multiline'],
  ...['infill_direction', 'solid_infill_direction', 'sparse_infill_rotate_template', 'solid_infill_rotate_template'],
  ...['align_infill_direction_to_model', 'extra_solid_infills', 'minimum_sparse_infill_area', 'infill_combination'],
  ...['enable_support', 'support_type', 'support_style', 'support_threshold_angle', 'support_threshold_overlap'],
  ...['support_on_build_plate_only', 'support_critical_regions_only', 'support_remove_small_overhang'],
  ...['enforce_support_layers', 'support_top_z_distance', 'support_bottom_z_distance', 'support_object_xy_distance'],
  ...['support_interface_top_layers', 'support_interface_bottom_layers', 'support_interface_pattern'],
  ...['support_interface_spacing', 'support_bottom_interface_spacing', 'support_base_pattern', 'support_expansion'],
  ...['support_base_pattern_spacing', 'support_angle', 'bridge_no_support', 'max_bridge_length'],
  ...['tree_support_branch_angle', 'tree_support_branch_distance', 'tree_support_branch_diameter'],
  ...['tree_support_tip_diameter', 'tree_support_wall_count', 'raft_layers', 'raft_expansion'],
  ...['raft_contact_distance', 'raft_first_layer_density', 'raft_first_layer_expansion'],
  ...['brim_type', 'brim_width', 'brim_object_gap', 'brim_ears_max_angle', 'brim_ears_detection_length'],
];

export type Settings = Readonly<Record<string, unknown>>;

/** `not_3mf`: no slicer project. `damaged`: one that contradicts itself. */
export type ProjectFault = 'not_3mf' | 'too_large' | 'damaged' | 'no_plates';

export class ProjectError extends Error {
  readonly code: ProjectFault;

  constructor(code: ProjectFault, message: string) {
    super(message);
    this.code = code;
  }
}

/** One kind of part on a plate, however many copies of it there are. */
export interface ProjectPart {
  name: string;
  copies: number;
  /** Turned, tilted and scaled as on the plate, around the object's own zero. Without modifiers. */
  mesh: Mesh;
  /** The filaments it may print with, from 1. All of them when it is painted in colours. */
  filaments: number[];
  /** What is set on the object itself. */
  settings: Readonly<Record<string, string>>;
  /** The object in the project, and how it is turned there: rows are the images of X, Y, Z and the place. */
  object: string;
  transform: readonly number[];
}

export interface ProjectPlate {
  /** As the person called it; may be empty. */
  name: string;
  /** From 1. */
  number: number;
  parts: ProjectPart[];
}

export interface Project {
  settings: Settings;
  plates: ProjectPlate[];
  files: Readonly<Record<string, Uint8Array>>;
}

export interface FilledBed {
  name: string;
  /** `item` is an index into the parts. */
  placements: readonly Placement[];
}

const damaged = (message: string) => new ProjectError('damaged', message);

function unpack(file: Uint8Array, limit: number): Record<string, Uint8Array> {
  let total = 0;
  try {
    return unzipSync(file, {
      filter: ({ name, originalSize }) => {
        if (STALE.test(name)) return false;
        total += originalSize;
        if (total > limit) throw new ProjectError('too_large', `the project is over ${limit} bytes unpacked`);
        return !name.endsWith('/');
      },
    });
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    throw new ProjectError('not_3mf', `the file cannot be unpacked: ${(error as Error).message}`);
  }
}

const textOf = (files: Project['files'], name: string) => (files[name] ? strFromU8(files[name]) : '');

function parseSettings(files: Project['files']): Settings {
  try {
    const settings: unknown = JSON.parse(textOf(files, SETTINGS));
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) return settings as Settings;
  } catch {}
  throw damaged('the settings of the project cannot be read');
}

/** The `<metadata key value>` of an element, without those of the parts inside it. */
function metadataOf(inner: string, child: string): Record<string, string> {
  const own = [...elements(inner, child)].reduce((text, { outer }) => text.replace(outer, () => ''), inner);
  const found: Record<string, string> = {};
  for (const { attributes } of elements(own, 'metadata')) found[attributes.key ?? ''] = attributes.value ?? '';
  return found;
}

const metadata = (values: Record<string, string | number>) =>
  Object.entries(values).map(([key, value]) => `<metadata key="${key}" value="${encode(String(value))}"/>`).join('');

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function transformOf(text: string | undefined): number[] {
  const values = text === undefined ? IDENTITY : text.trim().split(/\s+/).map(Number);
  if (values.length !== 12 || !values.every(Number.isFinite)) throw damaged(`"${text}" is not a transform`);
  return values;
}

const apply = (m: readonly number[], [x, y, z]: readonly [number, number, number]): [number, number, number] => [
  x * m[0]! + y * m[3]! + z * m[6]! + m[9]!,
  x * m[1]! + y * m[4]! + z * m[7]! + m[10]!,
  x * m[2]! + y * m[5]! + z * m[8]! + m[11]!,
];

/** First `a`, then `b`. */
function then(a: readonly number[], b: readonly number[]): number[] {
  const turned = [...b.slice(0, 9), 0, 0, 0];
  return [0, 3, 6, 9].flatMap((row) => apply(row === 9 ? b : turned, [a[row]!, a[row + 1]!, a[row + 2]!]));
}

/** The same for two transforms that differ by a turn around Z and the place only. */
function tiltOf(m: readonly number[]): string {
  const rows = [0, 3, 6].map((i) => m.slice(i, i + 3) as [number, number, number]);
  const sizes = rows.flatMap((a, i) => rows.slice(i).map((b) => a[0] * b[0] + a[1] * b[1]));
  const sides = [[0, 1], [0, 2], [1, 2]].map(([i, j]) => rows[i!]![0] * rows[j!]![1] - rows[i!]![1] * rows[j!]![0]);
  return [...rows.map((row) => row[2]), ...sizes, ...sides].map((v) => Math.round(v * 1e3) + 0).join();
}

interface Piece {
  xml: string;
  transform: number[];
}

/** The model's objects: the meshes behind a number, wherever they are. */
class Objects {
  readonly #files: Project['files'];
  readonly #models = new Map<string, Map<string, string>>();
  readonly #numbers = new Map<string, number>();

  constructor(files: Project['files']) {
    this.#files = files;
  }

  xml(path: string, id: string): string {
    let model = this.#models.get(path);
    if (!model) {
      if (!this.#files[path]) throw damaged(`${path} is missing`);
      const objects = [...elements(textOf(this.#files, path), 'object')];
      model = new Map(objects.map(({ attributes, inner }) => [attributes.id ?? '', inner]));
      this.#models.set(path, model);
    }
    const xml = model.get(id);
    if (xml === undefined) throw damaged(`object ${id} of ${path} is missing`);
    return xml;
  }

  components(path: string, id: string) {
    return [...elements(this.xml(path, id), 'component')].map(({ attributes }) => ({
      path: attributes['p:path']?.replace(/^\//, '') ?? path,
      id: attributes.objectid ?? '',
      transform: transformOf(attributes.transform),
    }));
  }

  meshes(path: string, id: string, transform = IDENTITY, depth = 0): Piece[] {
    if (depth > 10) throw damaged(`object ${id} holds itself`);
    const components = this.components(path, id);
    if (components.length === 0) return [{ xml: this.xml(path, id), transform }];
    return components.flatMap((c) => this.meshes(c.path, c.id, then(c.transform, transform), depth + 1));
  }

  /** The object and everything it is made of. */
  family(path: string, id: string): { path: string; id: string }[] {
    return [{ path, id }, ...this.components(path, id).flatMap((c) => this.family(c.path, c.id))];
  }

  /** Equal meshes have equal numbers. */
  number(xml: string): number {
    const known = this.#numbers.get(xml);
    if (known !== undefined) return known;
    this.#numbers.set(xml, this.#numbers.size);
    return this.#numbers.size - 1;
  }
}

function meshOf(pieces: Piece[], transform: readonly number[]): Mesh {
  const vertices: number[] = [];
  const triangles: number[] = [];
  for (const piece of pieces) {
    const whole = then(piece.transform, [...transform.slice(0, 9), 0, 0, 0]);
    const first = vertices.length / 3;
    const points = triples(piece.xml, 'vertex', ['x', 'y', 'z']);
    for (let i = 0; i < points.length; i += 3) {
      const [x, y, z] = apply(whole, [points[i]!, points[i + 1]!, points[i + 2]!]);
      vertices.push(x, y, z);
    }
    for (const v of triples(piece.xml, 'triangle', ['v1', 'v2', 'v3'])) triangles.push(first + v);
  }
  if (!vertices.every(Number.isFinite) || !triangles.every((v) => v < vertices.length / 3)) {
    throw damaged('a mesh cannot be read');
  }
  return { vertices, triangles };
}

/** Lines and elements about an object in the files that count objects from 1. */
const sideNotes = (files: Project['files'], index: number) => [
  ...LINES.map((name) => textOf(files, name).split('\n').find((line) => line.startsWith(`object_id=${index}|`))),
  ...RANGES.map((name) => [...elements(textOf(files, name), 'object')].find((e) => e.attributes.id === String(index))?.inner),
];

/** Objects as the slicer counts them: in the order the build first names them. */
const orderOf = (model: string) => [...new Set([...elements(model, 'item')].map((e) => e.attributes.objectid ?? ''))];

/** Reads a project. `limit` is for everything in it, unpacked. */
export function openProject(file: Uint8Array, limit = 512 * 1024 * 1024): Project {
  const files = unpack(file, limit);
  if (!files[MODEL] || !files[SETTINGS] || !files[OBJECTS]) {
    throw new ProjectError('not_3mf', 'the file is not a project of a slicer');
  }
  const settings = parseSettings(files);
  try {
    const plates = readPlates(files, settings);
    if (plates.length === 0) throw new ProjectError('no_plates', 'the project has no plates');
    return { settings, plates, files };
  } catch (error) {
    if (error instanceof SyntaxError) throw damaged(error.message);
    throw error;
  }
}

function readPlates(files: Project['files'], settings: Settings): ProjectPlate[] {
  const model = textOf(files, MODEL);
  const config = textOf(files, OBJECTS);
  const objects = new Objects(files);
  const order = orderOf(model);
  const configs = new Map([...elements(config, 'object')].map((e) => [e.attributes.id ?? '', e.inner]));
  const items = Map.groupBy(elements(model, 'item'), (e) => e.attributes.objectid ?? '');
  const colours = Array.isArray(settings.filament_type) ? settings.filament_type.length : 1;

  const describe = (id: string) => {
    const inner = configs.get(id) ?? '';
    const own = metadataOf(inner, 'part');
    const volumes = [...elements(inner, 'part')].map((e) => ({ ...e.attributes, values: metadataOf(e.inner, 'part') }));
    const components = objects.components(MODEL, id);
    const all = components.length > 0
      ? components.map((c) => ({ id: c.id, pieces: objects.meshes(c.path, c.id, c.transform) }))
      : [{ id, pieces: objects.meshes(MODEL, id) }];
    const typed = all.map(({ id: volume, pieces }) => {
      const known = volumes.find((v) => 'id' in v && v.id === volume) as { subtype?: string; values: Record<string, string> } | undefined;
      return { pieces, type: known?.subtype ?? 'normal_part', values: known?.values ?? {} };
    });
    const { name = '', ...rest } = own;
    const plain = ({ name: _, ...values }: Record<string, string>) =>
      Object.entries(values).filter(([key]) => !key.startsWith('source_')).sort();
    const key = JSON.stringify([
      plain(own),
      typed.map((v) => [v.type, plain(v.values), v.pieces.map((p) => [objects.number(p.xml), p.transform])]),
      sideNotes(files, order.indexOf(id) + 1),
    ]);
    const solid = typed.filter((v) => v.type === 'normal_part').flatMap((v) => v.pieces);

    const main = Number(own.extruder) || 1;
    const used = new Set(typed.map((v) => (v.type.startsWith('support') ? main : Number(v.values.extruder) || main)));
    const setting = (key: string) => own[key] ?? settings[key];
    if (setting('enable_support') === '1') {
      for (const key of ['support_filament', 'support_interface_filament']) {
        if (Number(setting(key))) used.add(Number(setting(key)));
      }
    }
    if (solid.some((p) => /\s(paint_color|slic3rpe:mmu_segmentation)="/.test(p.xml))) {
      for (let i = 1; i <= colours; i++) used.add(i);
    }
    return { name, settings: rest, key, solid, filaments: [...used].sort((a, b) => a - b) };
  };
  const described = new Map<string, ReturnType<typeof describe>>();

  return [...elements(config, 'plate')].map(({ inner }, index) => {
    const own = metadataOf(inner, 'model_instance');
    const kinds = new Map<string, ProjectPart>();
    for (const instance of elements(inner, 'model_instance')) {
      const { object_id: id = '', instance_id: number = '0' } = metadataOf(instance.inner, 'part');
      const item = items.get(id)?.[Number(number)];
      if (!item || item.attributes.printable === '0') continue;
      const object = described.get(id) ?? describe(id);
      described.set(id, object);
      const transform = transformOf(item.attributes.transform);
      const kind = `${tiltOf(transform)} ${object.key}`;
      const known = kinds.get(kind);
      if (known) {
        known.copies++;
        continue;
      }
      const { name, settings: set, filaments, solid } = object;
      kinds.set(kind, { name, copies: 1, mesh: meshOf(solid, transform), filaments, settings: set, object: id, transform });
    }
    return { name: own.plater_name ?? '', number: Number(own.plater_id) || index + 1, parts: [...kinds.values()] };
  });
}

/** The bed of a printer with these settings. Its front-left corner is (0, 0), wherever the printer counts from. */
export type ProjectBed = Bed & Required<Pick<Bed, 'allowed' | 'excluded'>>;

function pointsOf(value: unknown): Point[] {
  if (!Array.isArray(value)) return [];
  return value.map((text) => {
    const [x, y] = String(text).split('x').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw damaged(`"${text}" is not a point of the bed`);
    return [x!, y!];
  });
}

function areaOfBed(settings: Settings) {
  const shape = pointsOf(settings.printable_area);
  if (shape.length < 3) throw damaged('the settings have no bed');
  const [x, y, right, back] = boundsOf([{ outer: shape, holes: [] }]);
  return { shape, x, y, width: right - x, depth: back - y };
}

export function bedOf(settings: Settings): ProjectBed {
  const { shape, x, y, width, depth } = areaOfBed(settings);
  const move = (points: Point[]) => points.map(([a, b]): Point => [a - x, b - y]);
  const corners = move(pointsOf(settings.bed_exclude_area));
  const excluded = []; // the slicer reads four corners as one area
  for (let i = 0; i + 4 <= corners.length; i += 4) excluded.push(corners.slice(i, i + 4));
  const height = Number(settings.printable_height);
  const plain = shape.length === 4 && move(shape).every(([a, b]) => (a === 0 || a === width) && (b === 0 || b === depth));
  return { width, depth, ...(height > 0 && { height }), allowed: plain ? [] : [move(shape)], excluded };
}

/** `filaments`: a part needs one the settings do not have. `prime_tower`: its place is known only after slicing. */
export type Obstacle = 'filaments' | 'prime_tower' | 'spiral';

/** Why these parts cannot be laid out with these settings, or null. */
export function obstacle(settings: Settings, parts: readonly Pick<ProjectPart, 'filaments'>[]): Obstacle | null {
  const used = new Set(parts.flatMap((part) => part.filaments));
  const has = Array.isArray(settings.filament_type) ? settings.filament_type.length : 1;
  if (Math.max(...used) > has) return 'filaments';
  if (settings.spiral_mode === '1') return 'spiral'; // prints a single object only
  const smooth = settings.timelapse_type === '1';
  if (settings.enable_prime_tower === '1' && (used.size > 1 || smooth)) return 'prime_tower';
  return null;
}

/** How far the brim of a part reaches, in millimetres; null when the slicer decides. `settings` are the source's. */
export function brimOf(settings: Settings, part: ProjectPart): number | null {
  const value = (key: string) => String(part.settings[key] ?? settings[key] ?? '');
  switch (value('brim_type')) {
    case 'outer_only':
    case 'outer_and_inner':
    case 'brim_ears':
      return (Number(value('brim_width')) || 0) + (Number(value('brim_object_gap')) || 0);
    case 'no_brim':
    case 'inner_only':
      return 0;
    default:
      return null;
  }
}

const listed = (value: unknown) => (Array.isArray(value) ? value.join() : String(value));

/** The source's settings that describe the part, where `chosen` says otherwise. */
function kept(source: Settings, chosen: Settings): [string, string][] {
  return PART_SETTINGS.filter((key) => source[key] !== undefined && listed(source[key]) !== listed(chosen[key])).map(
    (key) => [key, listed(source[key])],
  );
}

function printSettings(settings: Settings): Settings {
  const [process = '', ...others] = Array.isArray(settings.different_settings_to_system)
    ? settings.different_settings_to_system.map(String)
    : [];
  const changed = new Set([...process.split(';').filter(Boolean), 'print_order', 'print_sequence']);
  return {
    ...settings,
    // each layer ends near where it began, and by object would need far more room
    print_order: 'best_of',
    print_sequence: 'by layer',
    // without this the slicer takes the values of the preset
    different_settings_to_system: [[...changed].join(';'), ...others],
  };
}

const uuid = (n: number, rest: string) => `${n.toString(16).padStart(8, '0')}-${rest}`;
const millimetres = (v: number) => String(Number(v.toFixed(5)) + 0);

/**
 * A project with a plate for each of `beds`, holding copies of `parts` of `plate`.
 *
 * `chosen` gives the printer, the filaments and the process, and is the source itself by default. The parts keep their
 * own walls, top and bottom, infill, supports and brim either way.
 */
export function writeProject(
  source: Project,
  plate: ProjectPlate,
  parts: readonly ProjectPart[],
  beds: readonly FilledBed[],
  chosen: Project = source,
): Uint8Array {
  const { files } = source;
  const model = textOf(files, MODEL);
  const config = textOf(files, OBJECTS);
  const objects = new Objects(files);
  const area = areaOfBed(chosen.settings);
  const columns = Math.ceil(Math.sqrt(beds.length));

  const placed = beds.map(() => [] as string[]);
  const items: string[] = [];
  const instances = new Map<string, number>();
  const order = orderOf(model).filter((id) => parts.some((part) => part.object === id));
  // the slicer counts objects in the order the build names them, so theirs is kept
  for (const id of order) {
    beds.forEach((bed, index) => {
      for (const { item, x, y, angle } of bed.placements) {
        const part = parts[item];
        if (!part) throw new RangeError(`bed ${index}: there is no part ${item}`);
        if (part.object !== id) continue;
        const turned = turn(angle);
        const rows = [0, 3, 6].flatMap((i) => [...turned([part.transform[i]!, part.transform[i + 1]!]), part.transform[i + 2]!]);
        const left = (index % columns) * area.width * STRIDE + area.x + x;
        const front = -Math.floor(index / columns) * area.depth * STRIDE + area.y + y;
        const at = [...rows.map((v) => String(Number(v.toFixed(9)) + 0)), ...[left, front, part.transform[11]!].map(millimetres)];
        const number = instances.get(id) ?? 0;
        instances.set(id, number + 1);
        items.push(`  <item objectid="${id}" p:UUID="${uuid(items.length + 1, 'b1ec-4553-aec9-835e5b724bb4')}" transform="${at.join(' ')}" printable="1"/>`);
        placed[index]!.push(`<model_instance>${metadata({ object_id: id, instance_id: number, identify_id: items.length })}</model_instance>`);
      }
    });
  }
  const used = order.filter((id) => instances.has(id));

  const keep = kept(source.settings, chosen.settings);
  const configs = [...elements(config, 'object')].filter((e) => used.includes(e.attributes.id ?? '')).map(({ inner, outer }) => {
    const own = metadataOf(inner, 'part');
    const added = metadata(Object.fromEntries(keep.filter(([key]) => !(key in own))));
    const open = outer.indexOf('>') + 1;
    return `${outer.slice(0, open)}${added}${outer.slice(open)}`;
  });
  const old = [...elements(config, 'plate')].map((e) => metadataOf(e.inner, 'model_instance'));
  const { gcode_file, thumbnail_file, thumbnail_no_light_file, top_file, pick_file, pattern_bbox_file, print_sequence, ...own } =
    (chosen === source && old.find((values, i) => (Number(values.plater_id) || i + 1) === plate.number)) || {};
  const plates = beds.map(
    ({ name }, i) => `<plate>${metadata({ ...own, plater_id: i + 1, plater_name: name })}\n${placed[i]!.join('\n')}\n</plate>`,
  );

  const family = used.flatMap((id) => objects.family(MODEL, id));
  const paths = [...new Set(family.map(({ path }) => path))].filter((path) => path !== MODEL);
  const inside = new Set(family.filter(({ path }) => path === MODEL).map(({ id }) => id));
  const buildAt = model.search(/<build[\s/>]/);
  const [head, build] = [model.slice(0, buildAt), /^<build[^>]*?(?=\/?>)/.exec(model.slice(buildAt))?.[0]];
  if (!build) throw damaged('the model has no build');
  const resources = [...elements(head, 'object')].reduce(
    (text, e) => (inside.has(e.attributes.id ?? '') ? text : text.replace(e.outer, () => '')),
    head,
  );

  const written: Record<string, string> = {
    [MODEL]: `${resources}${build}>\n${items.join('\n')}\n </build>\n</model>\n`,
    [MODEL_LINKS]: `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${paths.map((path, i) => `<Relationship Target="/${encode(path)}" Id="rel-${i + 1}" Type="${LINK}"/>`).join('')}</Relationships>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/${MODEL}" Id="rel-1" Type="${LINK}"/></Relationships>`,
    [OBJECTS]: `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${[...configs, ...plates].join('\n')}\n</config>\n`,
    [SETTINGS]: JSON.stringify(printSettings(chosen.settings), null, 4),
  };
  const before = orderOf(model);
  const renumbered = used.map((id, i) => [before.indexOf(id) + 1, i + 1] as const);
  for (const name of LINES.filter((n) => files[n])) {
    const lines = textOf(files, name).split('\n');
    const moved = renumbered.flatMap(([from, to]) =>
      lines.filter((l) => l.startsWith(`object_id=${from}|`)).map((l) => l.replace(/\d+/, String(to))),
    );
    if (moved.length > 0) written[name] = [...lines.filter((l) => l && !l.startsWith('object_id=')), ...moved, ''].join('\n');
  }
  for (const name of RANGES.filter((n) => files[n])) {
    const about = [...elements(textOf(files, name), 'object')];
    const moved = renumbered.flatMap(([from, to]) =>
      about.filter((e) => e.attributes.id === String(from)).map((e) => e.outer.replace(/\bid="\d+"/, `id="${to}"`)),
    );
    if (moved.length > 0) written[name] = `<?xml version="1.0" encoding="utf-8"?>\n<objects>\n${moved.join('\n')}\n</objects>\n`;
  }
  const pauses = [...elements(textOf(files, PAUSES), 'plate')].find((e) =>
    [...elements(e.inner, 'plate_info')].some((info) => info.attributes.id === String(plate.number)),
  );
  if (pauses) {
    const every = beds.map((_, i) => pauses.outer.replace(/(<plate_info\s+id=")\d+/, `$1${i + 1}`));
    written[PAUSES] = `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n${every.join('\n')}\n</custom_gcodes_per_layer>\n`;
  }

  const replaced = new Set([...LINES, ...RANGES, PAUSES]);
  const result: Record<string, Uint8Array> = {};
  for (const [name, bytes] of Object.entries(files)) {
    const mesh = /\.model$/.test(name) && name !== MODEL;
    if (!replaced.has(name) && !PRESETS.test(name) && (!mesh || paths.includes(name))) result[name] = bytes;
  }
  for (const [name, bytes] of Object.entries(chosen.files)) if (PRESETS.test(name)) result[name] = bytes;
  for (const [name, text] of Object.entries(written)) result[name] = strToU8(text);
  return zipSync(result, { level: 6, mtime: new Date(1980, 0, 1) });
}
