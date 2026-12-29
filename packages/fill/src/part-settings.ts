import type { Mesh, Project, ProjectPart, ProjectPlate, Settings } from 'platenest';

/** Settings that describe a part and not the printer, after platenest's own list. */
const PART_SETTINGS = [
  'wall_loops alternate_extra_wall extra_perimeters_on_overhangs only_one_wall_top',
  'only_one_wall_first_layer ensure_vertical_shell_thickness detect_thin_wall fuzzy_skin',
  'fuzzy_skin_thickness fuzzy_skin_point_distance fuzzy_skin_first_layer fuzzy_skin_mode',
  'top_shell_layers top_shell_thickness top_surface_pattern top_surface_density ironing_type',
  'bottom_shell_layers bottom_shell_thickness bottom_surface_pattern bottom_surface_density',
  'sparse_infill_density sparse_infill_pattern internal_solid_infill_pattern fill_multiline',
  'infill_direction solid_infill_direction sparse_infill_rotate_template',
  'solid_infill_rotate_template align_infill_direction_to_model extra_solid_infills',
  'minimum_sparse_infill_area infill_combination enable_support support_type support_style',
  'support_threshold_angle support_threshold_overlap support_on_build_plate_only',
  'support_critical_regions_only support_remove_small_overhang enforce_support_layers',
  'support_top_z_distance support_bottom_z_distance support_object_xy_distance',
  'support_interface_top_layers support_interface_bottom_layers support_interface_pattern',
  'support_interface_spacing support_bottom_interface_spacing support_base_pattern',
  'support_expansion support_base_pattern_spacing support_angle bridge_no_support',
  'max_bridge_length tree_support_branch_angle tree_support_branch_distance',
  'tree_support_branch_diameter tree_support_tip_diameter tree_support_wall_count raft_layers',
  'raft_expansion raft_contact_distance raft_first_layer_density raft_first_layer_expansion',
  'brim_type brim_width brim_object_gap brim_ears_max_angle brim_ears_detection_length',
].flatMap((line) => line.split(' '));

const listed = (value: unknown) => (Array.isArray(value) ? value.join() : String(value));

/**
 * The settings a part takes along to a plate that does not have it: those that a person changed in
 * the source, where the chosen settings say otherwise. What only the presets of two printers differ
 * in stays behind.
 */
export function carriedSettings(source: Settings, chosen: Settings): Record<string, string> {
  const different = source.different_settings_to_system;
  const changed = new Set(String((Array.isArray(different) ? different[0] : '') ?? '').split(';'));
  return Object.fromEntries(
    PART_SETTINGS.filter(
      (key) =>
        changed.has(key) &&
        source[key] !== undefined &&
        listed(source[key]) !== listed(chosen[key]),
    ).map((key) => [key, listed(source[key])]),
  );
}

/** The volume of a mesh, however it is turned. */
function volumeOf({ vertices, triangles }: Mesh): number {
  const at = (index: number, axis: number) =>
    vertices[3 * (triangles[index] as number) + axis] as number;
  let volume = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [ax, ay, az] = [at(i, 0), at(i, 1), at(i, 2)];
    const [bx, by, bz] = [at(i + 1, 0), at(i + 1, 1), at(i + 1, 2)];
    const [cx, cy, cz] = [at(i + 2, 0), at(i + 2, 1), at(i + 2, 2)];
    volume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return Math.abs(volume / 6);
}

function sameShape(a: Mesh, b: Mesh): boolean {
  if (a.triangles.length !== b.triangles.length) return false;
  const [one, other] = [volumeOf(a), volumeOf(b)];
  return Math.abs(one - other) <= 0.001 * Math.max(one, other);
}

const nameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/\.(stl|step|stp|obj|amf|3mf)$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** The same part on the plate that gives the settings. */
export interface SamePart {
  part: ProjectPart;
  /** Not only its name is the same. */
  shape: boolean;
}

/** The part on the plates, by its shape, else by the name of its object. */
export function samePart(part: ProjectPart, plates: readonly ProjectPlate[]): SamePart | null {
  const all = plates.flatMap((plate) => plate.parts);
  const named = all.filter(({ name }) => nameKey(name) === nameKey(part.name));
  const shaped = [...named, ...all].find((other) => sameShape(part.mesh, other.mesh));
  if (shaped !== undefined) return { part: shaped, shape: true };
  return named[0] === undefined ? null : { part: named[0], shape: false };
}

/** The plates of a project a version was sliced from: its own, or all when it is not known. */
export function platesOf(project: Project, plate: number | null): ProjectPlate[] {
  const own = project.plates.filter(({ number }) => number === plate);
  return own.length > 0 ? own : project.plates;
}
