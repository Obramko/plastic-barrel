import { crc32, deflateRawSync } from 'node:zlib';

/** An entry of a test zip: its name, bytes and whether they are deflated. */
export interface TestZipEntry {
  name: string;
  data: string | Buffer;
  method?: 'store' | 'deflate';
}

/**
 * A zip archive built in memory for tests, as slicers write one: local headers, the central
 * directory and its end record. `zip64` writes the ZIP64 end records and marks the offsets in the
 * directory as stored in ZIP64 extra fields, as a writer does for a large archive.
 */
export function buildZip(entries: TestZipEntry[], options: { zip64?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const plain = typeof entry.data === 'string' ? Buffer.from(entry.data) : entry.data;
    const deflate = entry.method !== 'store';
    const packed = deflate ? deflateRawSync(plain) : plain;
    const name = Buffer.from(entry.name);
    const crc = crc32(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);

    const extra = Buffer.alloc(options.zip64 ? 12 : 0);
    if (options.zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(offset), 4);
    }
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(45, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(deflate ? 8 : 0, 10);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(packed.length, 20);
    header.writeUInt32LE(plain.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(extra.length, 30);
    header.writeUInt32LE(options.zip64 ? 0xffffffff : offset, 42);
    central.push(header, name, extra);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const tail: Buffer[] = [];
  if (options.zip64) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(entries.length), 24);
    record.writeBigUInt64LE(BigInt(entries.length), 32);
    record.writeBigUInt64LE(BigInt(directory.length), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    tail.push(record, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(options.zip64 ? 0xffff : entries.length, 8);
  end.writeUInt16LE(options.zip64 ? 0xffff : entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(options.zip64 ? 0xffffffff : offset, 16);
  return Buffer.concat([...locals, directory, ...tail, end]);
}

/** 8 KiB that do not compress, the same for the same seed: a stand-in for a mesh. */
function mesh(seed: number): Buffer {
  const bytes = Buffer.alloc(8192);
  let state = seed * 2654435761;
  for (let i = 0; i < bytes.length; i++) {
    state = (state * 1103515245 + 12345) >>> 0;
    bytes[i] = state >>> 24;
  }
  return bytes;
}

function metadata(values: Record<string, string>, indent: string): string {
  return Object.entries(values)
    .map(([key, value]) => `${indent}<metadata key="${key}" value="${value}"/>`)
    .join('\n');
}

/** An object of a test project and the settings changed on it. */
export interface TestProjectObject {
  id: number;
  name: string;
  settings?: Record<string, string>;
}

/**
 * A project 3MF as OrcaSlicer saves one, built from cat toys: objects, plates with their instances,
 * the global settings, a mesh for each object that nothing reads, and a plate picture.
 */
export function buildProject(
  input: {
    objects?: TestProjectObject[];
    plates?: Array<Array<{ object: number; instance: number }>>;
    settings?: Record<string, string | string[]>;
    extra?: TestZipEntry[];
  } = {},
): Buffer {
  const objects = input.objects ?? [
    { id: 2, name: 'Handle', settings: { brim_type: 'no_brim' } },
    { id: 4, name: 'Feather clip' },
  ];
  const plates = input.plates ?? [
    [0, 1, 2, 3].map((instance) => ({ object: 2, instance })),
    [0, 1].map((instance) => ({ object: 4, instance })),
  ];
  const settings = input.settings ?? {
    brim_type: 'auto_brim',
    sparse_infill_density: '15%',
    layer_height: '0.2',
  };
  const modelSettings = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<config>',
    ...objects.map((object) =>
      [
        `  <object id="${object.id}">`,
        metadata({ name: object.name, extruder: '1', ...object.settings }, '    '),
        `    <part id="${object.id - 1}" subtype="normal_part">`,
        metadata({ name: object.name, matrix: '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1' }, '      '),
        '    </part>',
        '  </object>',
      ].join('\n'),
    ),
    ...plates.map((instances, i) =>
      [
        '  <plate>',
        metadata({ plater_id: String(i + 1) }, '    '),
        ...instances.map(
          ({ object, instance }) =>
            `    <model_instance>\n${metadata({ object_id: String(object), instance_id: String(instance) }, '      ')}\n    </model_instance>`,
        ),
        '  </plate>',
      ].join('\n'),
    ),
    '</config>',
  ].join('\n');
  const items = plates
    .flat()
    .map(({ object }) => `  <item objectid="${object}" printable="1"/>`)
    .join('\n');
  const model = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    ' <metadata name="Application">BambuStudio-2.4.1</metadata>',
    ' <resources/>',
    items === '' ? ' <build/>' : ` <build>\n${items}\n </build>`,
    '</model>',
  ].join('\n');
  return buildZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: '3D/3dmodel.model', data: model },
    ...objects.map((object) => ({
      name: `3D/Objects/${object.name}_${object.id}.model`,
      data: mesh(object.id),
    })),
    { name: 'Metadata/plate_1.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]), method: 'store' },
    { name: 'Metadata/project_settings.config', data: JSON.stringify(settings) },
    { name: 'Metadata/model_settings.config', data: modelSettings },
    ...(input.extra ?? []),
  ]);
}
