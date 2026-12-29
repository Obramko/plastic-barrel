/**
 * Projects and meshes for tests, after those of platenest's own tests (AGPL-3.0-or-later), which its package leaves
 * out.
 */
import { strToU8, zipSync } from 'fflate';
import type { Mesh, Point } from 'platenest';

/** Prisms over convex polygons, as one mesh. */
function prisms(polygons: Point[][], height = 5): Mesh {
  const vertices: number[] = [];
  const triangles: number[] = [];
  for (const polygon of polygons) {
    const first = vertices.length / 3;
    const n = polygon.length;
    for (const z of [0, height]) for (const [x, y] of polygon) vertices.push(x, y, z);
    for (let i = 1; i < n - 1; i++) {
      triangles.push(first, first + i + 1, first + i);
      triangles.push(first + n, first + n + i, first + n + i + 1);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      triangles.push(first + i, first + j, first + n + j, first + i, first + n + j, first + n + i);
    }
  }
  return { vertices, triangles };
}

const rect = (w: number, d: number): Point[] => [
  [0, 0],
  [w, 0],
  [w, d],
  [0, d],
];

export const box = (w: number, d: number): Mesh => prisms([rect(w, d)]);

export const bracket = (w: number, d: number, wall: number): Mesh =>
  prisms([rect(w, wall), rect(wall, d)]);

/** What a slicer saves, small. An object without a `file` has the first of the meshes; objects may share one. */
export interface Saved {
  objects?: { id: number; file?: string; settings?: Record<string, string> }[];
  plates?: { name: string; holds: [object: number, instance: number][] }[];
  settings?: Record<string, unknown>;
  meshes: Record<string, Mesh>;
  /** More files, such as those with layer heights. */
  files?: Record<string, string>;
}

const mesh = ({ vertices, triangles }: Mesh) => {
  const rows = (list: ArrayLike<number>, tag: string, names: string[]) =>
    Array.from(
      { length: list.length / 3 },
      (_, i) => `<${tag} ${names.map((name, k) => `${name}="${list[3 * i + k]}"`).join(' ')}/>`,
    ).join('\n');
  return `<mesh><vertices>${rows(vertices, 'vertex', ['x', 'y', 'z'])}</vertices><triangles>${rows(triangles, 'triangle', ['v1', 'v2', 'v3'])}</triangles></mesh>`;
};

const metadata = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `<metadata key="${key}" value="${value}"/>`)
    .join('\n');

export const SETTINGS = {
  printable_area: ['0x0', '200x0', '200x200', '0x200'],
  printable_height: '180',
  bed_exclude_area: ['0x0'],
  filament_type: ['PLA'],
  wall_loops: '4',
  sparse_infill_density: '20%',
  enable_support: '0',
  layer_height: '0.2',
  brim_type: 'auto_brim',
  brim_width: '5',
  brim_object_gap: '0.1',
  enable_prime_tower: '1',
  spiral_mode: '0',
  print_sequence: 'by object',
  different_settings_to_system: ['wall_loops', '', ''],
};

export function save(saved: Saved): Uint8Array {
  const names = Object.keys(saved.meshes);
  const objects = (saved.objects ?? [{ id: 100 }]).map((object) => ({
    file: String(names[0]),
    settings: {},
    ...object,
  }));
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">BambuStudio-02.08.01.55</metadata><metadata name="OrcaSlicer">2.5.4</metadata>
 <resources>
${objects.map(({ id, file }) => `<object id="${id}" p:UUID="${id}" type="model"><components><component p:path="/3D/Objects/${file}.model" objectid="${names.indexOf(file) + 1}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>`).join('\n')}
 </resources>
 <build p:UUID="b">
${objects.map(({ id }) => `<item objectid="${id}" p:UUID="i${id}" transform="1 0 0 0 1 0 0 0 1 50 60 0" printable="1"/>`).join('\n')}
 </build>
</model>`;
  const config = `<?xml version="1.0" encoding="UTF-8"?>
<config>
${objects
  .map(
    ({ id, file, settings }) => `<object id="${id}">
${metadata({ name: `${file} &amp; ${id}`, extruder: '1', ...settings })}
<part id="${names.indexOf(file) + 1}" subtype="normal_part">
${metadata({ name: file, source_object_id: String(id), source_volume_id: '0' })}
<mesh_stat edges_fixed="0"/></part>
</object>`,
  )
  .join('\n')}
${(
  saved.plates ?? [
    {
      name: 'Toys',
      holds: [...new Set(objects.map(({ id }) => id))].map((id): [number, number] => [id, 0]),
    },
  ]
)
  .map(
    ({ name, holds }, i) => `<plate>
${metadata({ plater_id: String(i + 1), plater_name: name, locked: 'true', gcode_file: 'Metadata/plate_1.gcode', thumbnail_file: 'Metadata/plate_1.png', print_sequence: 'by object' })}
${holds.map(([object, instance]) => `<model_instance>${metadata({ object_id: String(object), instance_id: String(instance), identify_id: '9' })}</model_instance>`).join('\n')}
</plate>`,
  )
  .join('\n')}
<assemble><assemble_item object_id="${objects[0]?.id}" instance_id="0" transform="1 0 0 0 1 0 0 0 1 0 0 0" offset="0 0 0"/></assemble>
</config>`;
  const text: Record<string, string> = {
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/><Relationship Target="/Metadata/plate_1.png" Id="rel-2" Type="thumbnail"/></Relationships>',
    '3D/3dmodel.model': model,
    '3D/_rels/3dmodel.model.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((name, i) => `<Relationship Target="/3D/Objects/${name}.model" Id="rel-${i + 1}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>`).join('')}</Relationships>`,
    'Metadata/model_settings.config': config,
    'Metadata/project_settings.config': JSON.stringify({ ...SETTINGS, ...saved.settings }),
    'Metadata/plate_1.png': 'picture',
    'Metadata/plate_1.gcode': 'G28',
    'Metadata/slice_info.config': '<config/>',
    ...saved.files,
  };
  Object.entries(saved.meshes).forEach(([name, shape], i) => {
    text[`3D/Objects/${name}.model`] =
      `<model><resources><object id="${i + 1}" type="model">${mesh(shape)}</object></resources><build/></model>`;
  });
  return zipSync(
    Object.fromEntries(Object.entries(text).map(([name, value]) => [name, strToU8(value)])),
  );
}
