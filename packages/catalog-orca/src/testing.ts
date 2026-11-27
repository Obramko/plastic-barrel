/**
 * A synthetic Orca Slicer `resources/profiles` tree for tests, in Orca's exact format and with cat
 * printers only. No real Orca data belongs in this repository (ADR 0012).
 */
import { crc32, deflateSync } from 'node:zlib';
import type { CatalogRelease } from '@plastic-barrel/core';
import { gitBlobSha, type OrcaTransport } from './transport.ts';

const VENDOR = 'Whiskers Works';
const MITTENS = 'Whiskers Works Mittens 220';
const TABBY = 'Whiskers Works Tabby Delta';
const HAIRBALL = 'Whiskers Works Hairball FGF';
const OTHER = 'Purrfect Prints';
const BISCUIT = 'Purrfect Prints Biscuit';
const KITTEN = 'Purrfect Prints Generic Kitten';

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A small solid-colour PNG, standing in for an Orca `_cover.png`. */
export function drawCover(red: number, green: number, blue: number, size = 4): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array(size).fill([red, green, blue]).flat()),
  ]);
  const pixels = deflateSync(Buffer.concat(Array(size).fill(row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A round delta bed of 180 mm centred on 0,0, written as Orca writes it. */
function deltaArea(): string[] {
  return Array.from({ length: 72 }, (_, index) => {
    const angle = (2 * Math.PI * index) / 72;
    return `${(90 * Math.cos(angle)).toFixed(4)}x${(90 * Math.sin(angle)).toFixed(4)}`;
  });
}

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 4));

/** Paths relative to `resources/profiles`, as the transports list them. */
export function orcaFixture(): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const put = (path: string, value: unknown) => files.set(path, json(value));

  put(`${VENDOR}.json`, {
    name: VENDOR,
    version: '01.02.00.03',
    force_update: '0',
    description: 'Whiskers Works configurations',
    machine_model_list: [
      { name: MITTENS, sub_path: `machine/${MITTENS}.json` },
      { name: TABBY, sub_path: `machine/${TABBY}.json` },
      { name: HAIRBALL, sub_path: `machine/${HAIRBALL}.json` },
    ],
    process_list: [],
    filament_list: [],
    machine_list: [
      { name: 'fdm_machine_common', sub_path: 'machine/fdm_machine_common.json' },
      { name: 'fdm_whiskers_common', sub_path: 'machine/fdm_whiskers_common.json' },
      { name: `${MITTENS} 0.4 nozzle`, sub_path: `machine/${MITTENS} 0.4 nozzle.json` },
      { name: `${MITTENS} 0.6 nozzle`, sub_path: `machine/${MITTENS} 0.6 nozzle.json` },
      { name: `${MITTENS} 0.8 nozzle`, sub_path: `machine/${MITTENS} 0.8 nozzle.json` },
      { name: `${TABBY} 0.4 nozzle`, sub_path: `machine/${TABBY} 0.4 nozzle.json` },
      { name: `${HAIRBALL} 1.0 nozzle`, sub_path: `machine/${HAIRBALL} 1.0 nozzle.json` },
    ],
  });
  put(`${VENDOR}/machine/${MITTENS}.json`, {
    type: 'machine_model',
    name: MITTENS,
    model_id: 'Whiskers-Mittens-220',
    nozzle_diameter: '0.4;0.6; 0.8',
    machine_tech: 'FFF',
    family: VENDOR,
    bed_model: 'whiskers_mittens_buildplate_model.stl',
    bed_texture: 'whiskers_mittens_buildplate_texture.svg',
    default_materials: 'Generic PLA',
  });
  put(`${VENDOR}/machine/${TABBY}.json`, {
    type: 'machine_model',
    name: TABBY,
    model_id: 'Whiskers-Tabby-Delta',
    nozzle_diameter: '0.4',
    machine_tech: 'FFF',
  });
  put(`${VENDOR}/machine/${HAIRBALL}.json`, {
    type: 'machine_model',
    name: HAIRBALL,
    nozzle_diameter: '1.0',
    machine_tech: 'FGF',
  });
  // The base of every chain sets no bed, so Orca's defaults apply to whatever does not override it.
  put(`${VENDOR}/machine/fdm_machine_common.json`, {
    type: 'machine',
    name: 'fdm_machine_common',
    from: 'system',
    instantiation: 'false',
    gcode_flavor: 'marlin',
    nozzle_diameter: ['0.4'],
  });
  put(`${VENDOR}/machine/fdm_whiskers_common.json`, {
    type: 'machine',
    name: 'fdm_whiskers_common',
    inherits: 'fdm_machine_common',
    from: 'system',
    instantiation: 'false',
    gcode_flavor: 'klipper',
    printable_area: ['0x0', '220x0', '220x220', '0x220'],
    printable_height: '250',
    nozzle_type: 'brass',
    thumbnails: ['380x380/COLPIC', '210x210/COLPIC'],
  });
  put(`${VENDOR}/machine/${MITTENS} 0.4 nozzle.json`, {
    type: 'machine',
    name: `${MITTENS} 0.4 nozzle`,
    inherits: 'fdm_whiskers_common',
    from: 'system',
    setting_id: 'WWM220-04',
    instantiation: 'true',
    printer_model: MITTENS,
    printer_variant: '0.4',
    nozzle_diameter: ['0.4'],
  });
  put(`${VENDOR}/machine/${MITTENS} 0.6 nozzle.json`, {
    type: 'machine',
    name: `${MITTENS} 0.6 nozzle`,
    inherits: 'fdm_whiskers_common',
    instantiation: 'true',
    printer_model: MITTENS,
    printer_variant: '0.6',
    nozzle_diameter: ['0.6'],
    // Some vendors write the area as one string.
    printable_area: '0x0,220x0,220x220,0x220',
    // Older presets write the list as one string.
    thumbnails: '300x300/PNG, 32x32/PNG',
  });
  put(`${VENDOR}/machine/${MITTENS} 0.8 nozzle.json`, {
    type: 'machine',
    name: `${MITTENS} 0.8 nozzle`,
    inherits: `${MITTENS} 0.4 nozzle`,
    instantiation: 'true',
    printer_variant: '0.8',
    nozzle_diameter: ['0.8'],
    nozzle_type: 'hardened_steel',
    // A bigger nozzle needs a taller hotend: this variant prints lower.
    printable_height: '240',
    bed_exclude_area: ['0x0', '20x0', '20x20', '0x20'],
  });
  put(`${VENDOR}/machine/${TABBY} 0.4 nozzle.json`, {
    type: 'machine',
    name: `${TABBY} 0.4 nozzle`,
    inherits: 'fdm_machine_common',
    instantiation: 'true',
    printer_model: TABBY,
    printer_variant: '0.4',
    printable_area: deltaArea(),
    printable_height: '300',
    bed_exclude_area: ['0x0'],
  });
  put(`${VENDOR}/machine/${HAIRBALL} 1.0 nozzle.json`, {
    type: 'machine',
    name: `${HAIRBALL} 1.0 nozzle`,
    inherits: 'fdm_machine_common',
    instantiation: 'true',
    printer_model: HAIRBALL,
    printer_variant: '1.0',
    nozzle_diameter: ['1.0'],
    // Not a size the manager can use: the profile gets no value from it.
    thumbnails: ['0x0/PNG'],
  });
  files.set(`${VENDOR}/${MITTENS}_cover.png`, drawCover(200, 120, 40));
  files.set(`${VENDOR}/${HAIRBALL}_cover.png`, drawCover(120, 120, 120));
  files.set(`${VENDOR}/whiskers_mittens_buildplate_model.stl`, new TextEncoder().encode('solid'));
  files.set(
    `${VENDOR}/whiskers_mittens_buildplate_texture.svg`,
    new TextEncoder().encode('<svg/>'),
  );

  // A second vendor whose presets are broken in the ways real data can be.
  put(`${OTHER}.json`, {
    name: OTHER,
    version: '00.01.00.00',
    machine_model_list: [
      { name: BISCUIT, sub_path: `machine/${BISCUIT}.json` },
      { name: KITTEN, sub_path: `machine/${KITTEN}.json` },
    ],
    machine_list: [
      // Not every vendor names its presets after the model.
      { name: 'MyKitten 0.4 nozzle', sub_path: 'machine/MyKitten 0.4 nozzle.json' },
      { name: 'biscuit_base_a', sub_path: 'machine/biscuit_base_a.json' },
      { name: 'biscuit_base_b', sub_path: 'machine/biscuit_base_b.json' },
      { name: `${BISCUIT} 0.2 nozzle`, sub_path: `machine/${BISCUIT} 0.2 nozzle.json` },
      { name: `${BISCUIT} 0.4 nozzle`, sub_path: `machine/${BISCUIT} 0.4 nozzle.json` },
      { name: `${BISCUIT} 0.6 nozzle`, sub_path: `machine/${BISCUIT} 0.6 nozzle.json` },
    ],
  });
  put(`${OTHER}/machine/${BISCUIT}.json`, {
    type: 'machine_model',
    name: BISCUIT,
    nozzle_diameter: '0.2;0.4;0.6',
  });
  put(`${OTHER}/machine/${KITTEN}.json`, {
    type: 'machine_model',
    name: KITTEN,
    nozzle_diameter: '0.4',
  });
  put(`${OTHER}/machine/MyKitten 0.4 nozzle.json`, {
    name: 'MyKitten 0.4 nozzle',
    instantiation: 'true',
    printer_model: KITTEN,
    printer_variant: '0.4',
    printable_area: ['0x0', '180x0', '180x180', '0x180'],
    printable_height: '180',
  });
  put(`${OTHER}/machine/biscuit_base_a.json`, {
    name: 'biscuit_base_a',
    inherits: 'biscuit_base_b',
  });
  put(`${OTHER}/machine/biscuit_base_b.json`, {
    name: 'biscuit_base_b',
    inherits: 'biscuit_base_a',
  });
  put(`${OTHER}/machine/${BISCUIT} 0.2 nozzle.json`, {
    name: `${BISCUIT} 0.2 nozzle`,
    printer_model: BISCUIT,
    printer_variant: '0.2',
    nozzle_diameter: ['0.2'],
    printable_area: ['0x0', '120x0', '120x120', '0x120'],
    printable_height: '120',
  });
  put(`${OTHER}/machine/${BISCUIT} 0.4 nozzle.json`, {
    name: `${BISCUIT} 0.4 nozzle`,
    inherits: 'biscuit_base_a',
    printer_model: BISCUIT,
    printer_variant: '0.4',
  });
  put(`${OTHER}/machine/${BISCUIT} 0.6 nozzle.json`, {
    name: `${BISCUIT} 0.6 nozzle`,
    inherits: 'a base nobody wrote',
    printer_model: BISCUIT,
    printer_variant: '0.6',
  });
  files.set(`${OTHER}/${BISCUIT}_cover.png`, drawCover(230, 200, 150));

  // Not vendors: Orca's filament library and its blacklist.
  put('OrcaFilamentLibrary.json', { name: 'OrcaFilamentLibrary', filament_list: [] });
  put('OrcaFilamentLibrary/filament/Generic PLA.json', { name: 'Generic PLA' });
  put('blacklist.json', { vendor: [] });
  return files;
}

const TOWERS = 'Cat Tower Co';
const TOWER = 'Cat Tower 500';
const POST = 'Scratching Post 300';

/**
 * A vendor of IDEX printers, written as Orca writes them: "Cat Tower 500" with its "COPY MODE" and
 * "MIRROR MODE" models, each with 0.4 and 0.6 presets whose copy and mirror ones print in a strip,
 * and "Scratching Post 300 COPY MODE", a mode model without its single-mode model.
 */
export function idexFixture(): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const put = (path: string, value: unknown) => files.set(path, json(value));
  const models = [TOWER, `${TOWER} COPY MODE`, `${TOWER} MIRROR MODE`, `${POST} COPY MODE`];
  const presets = models.flatMap((model) =>
    (model.startsWith(POST) ? ['0.4'] : ['0.4', '0.6']).map((variant) => ({ model, variant })),
  );
  put(`${TOWERS}.json`, {
    name: TOWERS,
    version: '02.00.00.01',
    machine_model_list: models.map((name) => ({ name, sub_path: `machine/${name}.json` })),
    machine_list: [
      { name: 'fdm_tower_common', sub_path: 'machine/fdm_tower_common.json' },
      ...presets.map(({ model, variant }) => ({
        name: `${model} ${variant} nozzle`,
        sub_path: `machine/${model} ${variant} nozzle.json`,
      })),
    ],
  });
  for (const model of models) {
    put(`${TOWERS}/machine/${model}.json`, {
      type: 'machine_model',
      name: model,
      nozzle_diameter: model.startsWith(POST) ? '0.4' : '0.4;0.6',
      machine_tech: 'FFF',
    });
  }
  put(`${TOWERS}/machine/fdm_tower_common.json`, {
    type: 'machine',
    name: 'fdm_tower_common',
    from: 'system',
    instantiation: 'false',
    gcode_flavor: 'klipper',
    printable_area: ['0x0', '500x0', '500x500', '0x500'],
    printable_height: '500',
  });
  for (const { model, variant } of presets) {
    const strip = model.includes('COPY')
      ? ['125x0', '375x0', '375x500', '125x500']
      : model.includes('MIRROR')
        ? ['150x0', '350x0', '350x500', '150x500']
        : undefined;
    put(`${TOWERS}/machine/${model} ${variant} nozzle.json`, {
      type: 'machine',
      name: `${model} ${variant} nozzle`,
      inherits: 'fdm_tower_common',
      instantiation: 'true',
      printer_model: model,
      printer_variant: variant,
      nozzle_diameter: [variant, variant],
      ...(strip === undefined ? {} : { printable_area: strip }),
    });
  }
  files.set(`${TOWERS}/${TOWER}_cover.png`, drawCover(90, 60, 30));
  files.set(`${TOWERS}/${TOWER} COPY MODE_cover.png`, drawCover(90, 60, 30));
  return files;
}

export const FIXTURE = {
  VENDOR,
  MITTENS,
  TABBY,
  HAIRBALL,
  OTHER,
  BISCUIT,
  KITTEN,
  TOWERS,
  TOWER,
  POST,
} as const;

/**
 * A transport over files in memory, at a made-up release. `reads` lists every path read, so a test
 * can check what was fetched.
 */
export function memoryTransport(
  files: Map<string, Uint8Array> = orcaFixture(),
  release: Partial<CatalogRelease> = {},
): OrcaTransport & { reads: string[]; files: Map<string, Uint8Array> } {
  const reads: string[] = [];
  const info: CatalogRelease = {
    name: 'OrcaSlicer',
    label: 'v9.9.9',
    commit: 'c0ffee0000000000000000000000000000000000',
    url: 'https://example.com/orca/tree',
    license: 'AGPL-3.0',
    ...release,
  };
  return {
    reads,
    files,
    async snapshot() {
      return {
        release: info,
        files: new Map([...files].map(([path, bytes]) => [path, { sha: gitBlobSha(bytes) }])),
      };
    },
    async read(_snapshot, path) {
      reads.push(path);
      const bytes = files.get(path);
      if (bytes === undefined) throw new Error(`No file ${path}`);
      return bytes;
    },
    fileUrl(_snapshot, path) {
      return `https://example.com/orca/blob/${encodeURI(path)}`;
    },
  };
}
