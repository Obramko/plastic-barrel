/**
 * A busy cat farm as one SQL script, for the upgrade check (`pnpm upgrade:check`): about 30 printers,
 * plates with gcode, orders, queues, thousands of print runs and notifications. Every value is
 * generated, never copied from a farm, and every id is fixed, so the check can read known rows back
 * after an upgrade.
 *
 * The script is written for the schema of the baseline release, the oldest one the check upgrades
 * from (`BASELINE`), and runs after that release's first start. When the baseline moves to a newer
 * release, the script moves with it: the check then fails on the first column that changed.
 */
import { createHash } from 'node:crypto';
import { createMarker } from '@plastic-barrel/core';

/** The commit the live farm ran when the check was written, migrations up to 0148. */
export const BASELINE = '3295489ac40840933fd6d6a52d7c5bf6380005dc';
/** The last migration of the baseline. */
export const BASELINE_MIGRATION = '0148-service-file-repair-all-rejected';

/** Every timestamp counts back from here, so two runs of the script give the same farm. */
const ANCHOR = Date.parse('2026-12-01T06:00:00Z');
const HOUR = 3600_000;

// biome-ignore format: a list of names reads better ten to a line
export const PRINTER_NAMES = [
  'Whiskers', 'Mittens', 'Tom', 'Luna', 'Ginger', 'Felix', 'Simba', 'Nala', 'Oreo', 'Pumpkin',
  'Shadow', 'Smokey', 'Tiger', 'Coco', 'Pepper', 'Misty', 'Biscuit', 'Mochi', 'Socks', 'Boots',
  'Muffin', 'Cleo', 'Jasper', 'Milo', 'Ziggy', 'Nacho', 'Pixel', 'Sushi', 'Tofu', 'Waffles',
] as const;

// biome-ignore format: a list of names reads better ten to a line
const PEOPLE = [
  'tabby', 'calico', 'tuxedo', 'siamese', 'persian', 'sphynx', 'bengal', 'ragdoll', 'manx',
  'birman', 'chartreux', 'korat',
] as const;

// biome-ignore format: a list of names reads better ten to a line
const PARTS = [
  'Wand handle', 'Feather clip', 'Laser mouse shell', 'Laser mouse wheel', 'Scratching post cap',
  'Scratching post foot', 'Ball track', 'Ball track ramp', 'Bell cage', 'Fish charm', 'Tunnel ring',
  'Food bowl stand',
] as const;

/** Products as kits of parts: name, then part index and quantity per kit. */
const PRODUCTS: Array<[string, Array<[number, number]>]> = [
  [
    'Cat wand toy',
    [
      [0, 1],
      [1, 2],
    ],
  ],
  [
    'Laser mouse',
    [
      [2, 1],
      [3, 2],
    ],
  ],
  [
    'Scratching post',
    [
      [4, 1],
      [5, 4],
    ],
  ],
  [
    'Ball track',
    [
      [6, 2],
      [7, 1],
      [8, 1],
    ],
  ],
  ['Fish charm set', [[9, 3]]],
];

const CUSTOMERS = ['Whisker shop', 'Purrfect toys', 'The cattery'] as const;

/** How many of each kind of row the bulk parts of the script make. */
export const SIZE = { runs: 8100, notifications: 10_000, orders: 400, plates: 20 } as const;

/** One stored plate version: its gcode as uploaded and the marked copy printers get. */
export interface SeededVersion {
  id: string;
  plateName: string;
  number: number;
  original: { sha256: string; size: number };
  marked: { sha256: string; size: number };
}

/** A queue with conditions in the old columns, and the tree migration 0151 must turn them into. */
export interface SeededQueue {
  id: string;
  name: string;
  conditions: unknown;
}

export interface BusyFarm {
  /** One script, to run in a single transaction on a farm after its first start. */
  sql: string;
  /** How many rows the script adds to each table it fills. */
  added: Record<string, number>;
  printers: Array<{ id: string; name: string }>;
  versions: SeededVersion[];
  queues: SeededQueue[];
  /** Rows to read back by id. */
  known: {
    printer: { id: string; name: string; runs: number; tags: string[] };
    order: { id: string; name: string; quantity: number; product: string };
    run: { id: string; printer: string; outcome: string; printedS: number };
  };
}

/** A fixed id: the MD5 of a name, as `md5(name)::uuid` gives it in PostgreSQL. */
export function fixedId(kind: string, n: number | string): string {
  const hex = createHash('md5').update(`upgrade-check:${kind}:${n}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The SQL expression of `fixedId` for a number column `n`. */
const sqlId = (kind: string, n: string) => `md5('upgrade-check:${kind}:' || ${n})::uuid`;

const text = (value: string) => `'${value.replaceAll("'", "''")}'`;
const at = (ms: number) => `'${new Date(ms).toISOString()}'::timestamptz`;
const uuids = (ids: readonly string[]) => `'{${ids.join(',')}}'::uuid[]`;
const texts = (values: readonly string[]) => `array[${values.map(text).join(', ')}]::text[]`;
const ints = (values: readonly number[]) => `'{${values.join(',')}}'::int[]`;

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** A sliced file as a slicer writes it: a header, a thumbnail, settings, then moves. */
export function slicedGcode(plateName: string, number: number): Buffer {
  const thumbnail = Buffer.from(`${plateName} ${number}`.repeat(12))
    .toString('base64')
    .match(/.{1,76}/g)
    ?.map((line) => `; ${line}`);
  const moves = Array.from(
    { length: 400 + number * 40 },
    (_, i) => `G1 X${(i * 13) % 220} Y${(i * 7) % 220} E0.0${(i % 9) + 1}`,
  );
  return Buffer.from(
    [
      '; generated by a cat slicer',
      ';',
      `; thumbnail begin 16x16 ${thumbnail?.join('').length ?? 0}`,
      ...(thumbnail ?? []),
      '; thumbnail end',
      '; THUMBNAIL_BLOCK_END',
      '',
      `; plate: ${plateName}, version ${number}`,
      '; filament_type = PLA',
      `; estimated printing time (normal mode) = ${number}h 10m`,
      'M140 S60',
      'G28',
      ...moves,
      'M84',
      '',
    ].join('\n'),
  );
}

/** The marked copy, as the baseline stored it next to the original before 12.4bm. */
export function markedCopy(original: Buffer, versionId: string): Buffer {
  const marker = createMarker(versionId);
  return Buffer.concat([...marker.push(original), ...marker.end()]);
}

/** A well-formed argon2id hash of a password nobody knows: these people never sign in. */
function lockedPassword(n: number): string {
  const salt = createHash('sha256').update(`salt ${n}`).digest().subarray(0, 16);
  const hash = createHash('sha256').update(`hash ${n}`).digest();
  const b64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=65536,t=3,p=4$${b64(salt)}$${b64(hash)}`;
}

export function busyFarm(): BusyFarm {
  const lines: string[] = [];
  const add = (statement: string) => lines.push(`${statement.trim()};`);
  const added: Record<string, number> = {};
  const count = (table: string, n: number) => {
    added[table] = (added[table] ?? 0) + n;
  };

  // People. Roles come from the baseline's built-in ones.
  const people = PEOPLE.map((name, i) => ({ id: fixedId('person', i), name }));
  add(`insert into users (id, username, password_hash, created_at) values
    ${people.map((p, i) => `('${p.id}', ${text(p.name)}, ${text(lockedPassword(i))}, ${at(ANCHOR - (400 - i) * 24 * HOUR)})`).join(',\n    ')}`);
  count('users', people.length);
  add(`insert into user_roles (user_id, role)
    select p.id, 'operator' from unnest(${uuids(people.map((p) => p.id))}) as p(id)`);
  count('user_roles', people.length);

  // A second location next to the default one.
  const annex = fixedId('location', 'annex');
  add(`insert into locations (id, name, time_zone, sort, created_at)
    values ('${annex}', 'Cattery annex', 'Europe/Lisbon', 1, ${at(ANCHOR - 300 * 24 * HOUR)})`);
  count('locations', 1);

  // One printer model and profile for the whole fleet.
  const model = fixedId('model', 1);
  const profile = fixedId('profile', 1);
  add(`insert into printer_models (id, vendor, name, bed_polygon, max_height)
    values ('${model}', 'Whisker Works', 'Whisker Works Mittens 220',
      '[[0,0],[220,0],[220,220],[0,220]]'::jsonb, 250)`);
  add(`insert into printer_profiles (id, model_id, name, variant, nozzle_diameters, gcode_flavor)
    values ('${profile}', '${model}', 'Whisker Works Mittens 220 0.4 nozzle', '0.4', '{0.4}', 'klipper')`);
  count('printer_models', 1);
  count('printer_profiles', 1);

  // Printers. Nothing answers at their address, as for a farm whose printers are switched off.
  const printers = PRINTER_NAMES.map((name, i) => ({ id: fixedId('printer', i), name }));
  const modes = (i: number) => (i >= 28 ? 'out_of_service' : i >= 22 ? 'manual' : 'auto');
  const tags = (i: number) => (i % 3 === 0 ? ['big-bed', 'pla'] : ['pla']);
  add(`insert into printers (id, name, adapter, base_url, tags, mode, ever_connected, profile_id, created_at)
    values ${printers
      .map(
        (p, i) =>
          `('${p.id}', ${text(p.name)}, 'moonraker', 'http://127.0.0.1:9/${p.name.toLowerCase()}', ${texts(tags(i))}, '${modes(i)}', true, '${profile}', ${at(ANCHOR - (360 - i) * 24 * HOUR)})`,
      )
      .join(',\n    ')}`);
  count('printers', printers.length);

  // The catalog: parts, products as kits, customers.
  const parts = PARTS.map((name, i) => ({ id: fixedId('part', i), name }));
  add(`insert into parts (id, name, created_at) values
    ${parts.map((p, i) => `('${p.id}', ${text(p.name)}, ${at(ANCHOR - (350 - i) * 24 * HOUR)})`).join(',\n    ')}`);
  count('parts', parts.length);
  const customers = CUSTOMERS.map((name, i) => ({ id: fixedId('customer', i), name }));
  add(`insert into customers (id, name) values
    ${customers.map((c) => `('${c.id}', ${text(c.name)})`).join(', ')}`);
  count('customers', customers.length);
  const products = PRODUCTS.map(([name, lines], i) => ({ id: fixedId('product', i), name, lines }));
  add(`insert into products (id, name, customer_id) values
    ${products.map((p, i) => `('${p.id}', ${text(p.name)}, '${customers[i % customers.length]?.id}')`).join(',\n    ')}`);
  count('products', products.length);
  const bom = products.flatMap((p) =>
    p.lines.map(([part, quantity]) => `('${p.id}', '${parts[part]?.id}', ${quantity})`),
  );
  add(`insert into bom_lines (product_id, part_id, quantity) values ${bom.join(', ')}`);
  count('bom_lines', bom.length);

  // Plates, each with two versions whose gcode is stored: the original and its marked copy.
  const plates = Array.from({ length: SIZE.plates }, (_, i) => {
    const part = parts[i % parts.length] as { id: string; name: string };
    return { id: fixedId('plate', i), name: `${part.name} x${(i % 5) + 2}`, part, i };
  });
  add(`insert into plates (id, name, printer_profile_id, created_at) values
    ${plates.map((p) => `('${p.id}', ${text(p.name)}, '${profile}', ${at(ANCHOR - (300 - p.i) * 24 * HOUR)})`).join(',\n    ')}`);
  count('plates', plates.length);
  const versions: Array<SeededVersion & { partId: string; perPrint: number; durationS: number }> =
    [];
  const files: string[] = [];
  const bytesRows: string[] = [];
  const uses: string[] = [];
  const versionRows: string[] = [];
  const yields: string[] = [];
  for (const plate of plates) {
    for (const number of [1, 2]) {
      const id = fixedId('version', `${plate.i}.${number}`);
      const original = slicedGcode(plate.name, number);
      const marked = markedCopy(original, id);
      const durationS = 3600 + ((plate.i * 7 + number * 11) % 30) * 600;
      const created = ANCHOR - (290 - plate.i - number * 30) * 24 * HOUR;
      const perPrint = (plate.i % 4) + 2;
      versions.push({
        id,
        plateName: plate.name,
        number,
        original: { sha256: sha(original), size: original.length },
        marked: { sha256: sha(marked), size: marked.length },
        partId: plate.part.id,
        perPrint,
        durationS,
      });
      versionRows.push(`('${id}', '${plate.id}', ${number}, ${durationS}, 60, ${at(created)})`);
      yields.push(`('${id}', '${plate.part.id}', ${perPrint})`);
      for (const [role, bytes] of [
        ['original', original],
        ['marked', marked],
      ] as const) {
        const hash = sha(bytes);
        files.push(
          `('${hash}', 'database', ${bytes.length}, 'text/x-gcode', ${at(created)}, ${at(created)}, ${bytes.length})`,
        );
        bytesRows.push(`('${hash}', '\\x${bytes.toString('hex')}'::bytea)`);
        uses.push(`('${hash}', 'plate_version', '${id}', '${role}', ${at(created)})`);
      }
    }
  }
  add(`insert into plate_versions (id, plate_id, number, duration_s, bed_temp_c, created_at) values
    ${versionRows.join(',\n    ')}`);
  count('plate_versions', versionRows.length);
  add(`insert into plate_version_parts (version_id, part_id, count) values ${yields.join(', ')}`);
  count('plate_version_parts', yields.length);
  add(`insert into stored_files (sha256, backend, size_bytes, media_type, created_at, touched_at, stored_bytes)
    values ${files.join(',\n    ')}`);
  count('stored_files', files.length);
  add(`insert into stored_file_bytes (sha256, bytes) values ${bytesRows.join(',\n    ')}`);
  count('stored_file_bytes', bytesRows.length);
  add(`insert into file_usage (sha256, consumer, ref_id, role, created_at) values
    ${uses.join(',\n    ')}`);
  count('file_usage', uses.length);
  add(`insert into plate_version_files (version_id, role, sha256)
    select ref_id::uuid, role, sha256 from file_usage where consumer = 'plate_version'
      and ref_id = any(${texts(versions.map((v) => v.id))})`);
  count('plate_version_files', uses.length);

  // Orders: most of them done, the newest still active or paused, a few for one part alone.
  const productIds = products.map((p) => p.id);
  add(`insert into orders (id, name, customer_id, product_id, part_id, quantity, state, deadline, created_at, created_by)
    select ${sqlId('order', 'n')},
      case when n % 10 = 0 then 'Spare ' || lower((${texts(parts.map((p) => p.name))})[1 + n % ${parts.length}]) || 's #' || n
           else (${texts(products.map((p) => p.name))})[1 + n % ${products.length}] || ' #' || n end,
      (${uuids(customers.map((c) => c.id))})[1 + n % ${customers.length}],
      case when n % 10 = 0 then null else (${uuids(productIds)})[1 + n % ${products.length}] end,
      case when n % 10 = 0 then (${uuids(parts.map((p) => p.id))})[1 + n % ${parts.length}] end,
      5 + (n * 7) % 60,
      case when n > ${SIZE.orders - 30} then (case when n % 7 = 0 then 'paused' else 'active' end)
           when n % 25 = 0 then 'cancelled' else 'done' end,
      case when n % 3 = 0 then ${at(ANCHOR)} - (${SIZE.orders} - n) * interval '5 hours' + interval '14 days' end,
      ${at(ANCHOR)} - (${SIZE.orders} - n) * interval '5 hours',
      (${uuids(people.map((p) => p.id))})[1 + n % ${people.length}]
    from generate_series(1, ${SIZE.orders}) as n`);
  count('orders', SIZE.orders);
  add(`insert into order_parts (order_id, part_id, margin_kind, margin_value)
    select ${sqlId('order', 'n')}, (${uuids(parts.map((p) => p.id))})[1 + n % ${parts.length}], 'count', 1
    from generate_series(1, ${SIZE.orders}) as n where n % 10 = 0`);
  count('order_parts', SIZE.orders / 10);
  const orderN = 41;
  const order = {
    id: fixedId('order', orderN),
    name: `${products[orderN % products.length]?.name} #${orderN}`,
    quantity: 5 + ((orderN * 7) % 60),
    product: products[orderN % products.length]?.name ?? '',
  };

  // Queues with conditions in the baseline's columns, and the trees migration 0151 makes of them.
  const sortedIds = (indexes: number[]) => indexes.map((i) => people[i]?.id ?? '').sort();
  const nightOwls = fixedId('queue', 'night-owls');
  const weekend = fixedId('queue', 'weekend');
  const whiskersOwn = fixedId('queue', 'whiskers-own');
  const windowFrom = new Date(ANCHOR + 24 * HOUR).toISOString();
  const windowTo = new Date(ANCHOR + 40 * 24 * HOUR).toISOString();
  const nextPosition = (column: string, value: string) =>
    `(select coalesce(max(position), 0) + 1 from queues where ${column} = ${value})`;
  add(`insert into queues (id, location_id, name, position, ends, spool_lasts, days, colour)
    values ('${nightOwls}', (select id from locations where is_default), 'Night owls',
      ${nextPosition('location_id', '(select id from locations where is_default)')}, 'away', true, '{5,1,3,2,4}', 'series-3')`);
  add(`insert into queues (id, location_id, name, position, ends, days, window_from, window_to, colour)
    values ('${weekend}', '${annex}', 'Weekend batch', ${nextPosition('location_id', `'${annex}'`)},
      'here', '{7,6}', '${windowFrom}', '${windowTo}', '#ff8800')`);
  add(`insert into queues (id, printer_id, name, position, colour)
    values ('${whiskersOwn}', '${printers[0]?.id}', 'Whiskers only', ${nextPosition('printer_id', `'${printers[0]?.id}'`)}, 'series-5')`);
  count('queues', 3);
  const shift: Array<[string, string, number[]]> = [
    [nightOwls, 'some_of', [2, 5, 7]],
    [weekend, 'only', [0, 1]],
    [weekend, 'none_of', [9]],
  ];
  const shiftRows = shift.flatMap(([queue, kind, who]) =>
    who.map((i) => `('${queue}', '${kind}', '${people[i]?.id}')`),
  );
  add(`insert into queue_shift_people (queue_id, kind, user_id) values ${shiftRows.join(', ')}`);
  count('queue_shift_people', shiftRows.length);
  const and = (...children: unknown[]) => ({ type: 'group', op: 'and', not: false, children });
  const queues: SeededQueue[] = [
    {
      id: nightOwls,
      name: 'Night owls',
      conditions: and(
        { type: 'away', not: false },
        { type: 'spoolLasts', not: false },
        { type: 'days', not: false, days: [1, 2, 3, 4, 5] },
        { type: 'someOf', not: false, userIds: sortedIds([2, 5, 7]) },
      ),
    },
    {
      id: weekend,
      name: 'Weekend batch',
      conditions: and(
        { type: 'here', not: false },
        { type: 'days', not: false, days: [6, 7] },
        { type: 'window', not: false, from: windowFrom, to: windowTo },
        { type: 'only', not: false, userIds: sortedIds([0, 1]) },
        { type: 'noneOf', not: false, userIds: sortedIds([9]) },
      ),
    },
    { id: whiskersOwn, name: 'Whiskers only', conditions: and() },
  ];

  // Rows of the queues: the active orders, and two rows a person added by hand.
  const rowOrders = Array.from({ length: 12 }, (_, i) => SIZE.orders - 29 + i * 2).filter(
    (n) => n % 10 !== 0,
  );
  const rows = rowOrders.map((n, i) => ({
    id: fixedId('row', n),
    queue: i % 2 === 0 ? nightOwls : weekend,
    order: fixedId('order', n),
    plate: plates[n % plates.length] as (typeof plates)[number],
    position: Math.floor(i / 2),
  }));
  const handRows = [0, 1].map((i) => ({
    id: fixedId('row', `hand-${i}`),
    queue: whiskersOwn,
    plate: plates[i + 3] as (typeof plates)[number],
    position: i,
  }));
  add(`insert into queue_rows (id, queue_id, order_id, group_no, position, created_at) values
    ${[
      ...rows.map(
        (r) => `('${r.id}', '${r.queue}', '${r.order}', 1, ${r.position}, ${at(ANCHOR)})`,
      ),
      ...handRows.map((r) => `('${r.id}', '${r.queue}', null, 1, ${r.position}, ${at(ANCHOR)})`),
    ].join(',\n    ')}`);
  count('queue_rows', rows.length + handRows.length);
  const allRows = [...rows, ...handRows];
  add(`insert into queue_row_variants (row_id, position, plate_id) values
    ${allRows.map((r) => `('${r.id}', 0, '${r.plate.id}')`).join(', ')}`);
  count('queue_row_variants', allRows.length);
  add(`insert into queue_row_targets (row_id, part_id, count) values
    ${allRows.map((r, i) => `('${r.id}', '${r.plate.part.id}', ${i < rows.length ? 'null' : 24})`).join(', ')}`);
  count('queue_row_targets', allRows.length);

  // Print runs over about three months: mostly complete, some cancelled, a few failed.
  const runVersion = (n: string) => `1 + (${n} * 7) % ${versions.length}`;
  add(`insert into print_runs (id, printer_id, printer_name, version_id, source, started_by, path, state,
      outcome, reason, yields, rejects, reached_at, settled_at, created_at, printed_s, started_via)
    select ${sqlId('run', 'n')},
      (${uuids(printers.map((p) => p.id))})[1 + n % ${printers.length}],
      (${texts(printers.map((p) => p.name))})[1 + n % ${printers.length}],
      (${uuids(versions.map((v) => v.id))})[${runVersion('n')}],
      'manager',
      case when n % 4 = 0 then (${uuids(people.map((p) => p.id))})[1 + n % ${people.length}] end,
      'plastic-barrel/' || n || '.gcode',
      'ended',
      case when n % 20 = 0 then 'error' when n % 13 = 0 then 'cancelled' else 'complete' end,
      case when n % 20 = 0 then 'Lost communication with MCU ''mcu''' when n % 13 = 0 then 'Cancelled on the printer' end,
      jsonb_build_object((${uuids(versions.map((v) => v.partId))})[${runVersion('n')}]::text,
        (${ints(versions.map((v) => v.perPrint))})[${runVersion('n')}]),
      case when n % 17 = 0 then jsonb_build_object((${uuids(versions.map((v) => v.partId))})[${runVersion('n')}]::text, 1)
           else '{}'::jsonb end,
      jsonb_build_object('printing', ${at(ANCHOR)} - n * interval '16 minutes' + interval '5 minutes'),
      ${at(ANCHOR)} - n * interval '16 minutes' + (${ints(versions.map((v) => v.durationS))})[${runVersion('n')}] * interval '1 second',
      ${at(ANCHOR)} - n * interval '16 minutes',
      case when n % 20 <> 0 and n % 13 <> 0 then (${ints(versions.map((v) => v.durationS))})[${runVersion('n')}] end,
      (array['web', 'bot', 'slicer', null])[1 + n % 4]
    from generate_series(1, ${SIZE.runs}) as n`);
  count('print_runs', SIZE.runs);
  const knownRunN = 4242;
  const knownVersion = versions[(knownRunN * 7) % versions.length] as (typeof versions)[number];
  const known = {
    printer: {
      ...(printers[0] as { id: string; name: string }),
      runs: Math.floor(SIZE.runs / printers.length),
      tags: tags(0),
    },
    order,
    run: {
      id: fixedId('run', knownRunN),
      printer: printers[knownRunN % printers.length]?.name ?? '',
      outcome: knownRunN % 20 === 0 ? 'error' : knownRunN % 13 === 0 ? 'cancelled' : 'complete',
      printedS: knownVersion.durationS,
    },
  };

  // Notifications: what those runs told people, all closed but the newest.
  const kinds = [
    'print_finished',
    'print_finished',
    'print_finished',
    'needs_check',
    'print_failed',
  ];
  const closing = ['plate_cleared', 'plate_cleared', 'plate_cleared', 'checked', 'checked'];
  add(`insert into notifications (id, kind, printer_id, printer_name, created_at, reason, closed_at, closed_reason, shelf)
    select ${sqlId('notification', 'n')},
      (${texts(kinds)})[1 + n % ${kinds.length}],
      (${uuids(printers.map((p) => p.id))})[1 + n % ${printers.length}],
      (${texts(printers.map((p) => p.name))})[1 + n % ${printers.length}],
      ${at(ANCHOR)} - n * interval '13 minutes',
      case when n % ${kinds.length} = 3 then 'print_failed' end,
      case when n > 5 then ${at(ANCHOR)} - n * interval '13 minutes' + interval '40 minutes' end,
      case when n > 5 then (${texts(closing)})[1 + n % ${kinds.length}] end,
      case when n % 3 = 0 then 'visit' else 'now' end
    from generate_series(1, ${SIZE.notifications}) as n`);
  count('notifications', SIZE.notifications);
  add(`insert into notification_reads (notification_id, user_id, read_at)
    select ${sqlId('notification', 'n')}, (${uuids(people.map((p) => p.id))})[1 + n % ${people.length}],
      ${at(ANCHOR)} - n * interval '13 minutes' + interval '20 minutes'
    from generate_series(1, ${SIZE.notifications}) as n where n % 2 = 0`);
  count('notification_reads', SIZE.notifications / 2);

  return {
    sql: `${lines.join('\n\n')}\n`,
    added,
    printers,
    versions: versions.map(({ id, plateName, number, original, marked }) => ({
      id,
      plateName,
      number,
      original,
      marked,
    })),
    queues,
    known,
  };
}
