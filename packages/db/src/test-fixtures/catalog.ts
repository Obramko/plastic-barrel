import { Readable } from 'node:stream';
import { type Clock, createMarker, rectangleBed, systemClock } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import { ColourRepository } from '../colours.ts';
import { CustomerRepository } from '../customers.ts';
import type { Database } from '../database.ts';
import { GCODE_KIND } from '../files/gcode-kind.ts';
import type { FileStore } from '../files/store.ts';
import { OrderBookStore } from '../order-book-store.ts';
import { OrderRepository } from '../orders.ts';
import { PartRepository } from '../parts.ts';
import { PlateFileRepository } from '../plate-files.ts';
import { PlateRepository } from '../plates.ts';
import { PrinterModelRepository } from '../printer-models.ts';
import { ProductRepository } from '../products.ts';

/** The ids of the cat wand and laser mouse catalog. */
export interface SeededCatalog {
  printerProfileId: string;
  customerId: string;
  parts: { handle: string; clipA: string; clipB: string; mouse: string };
  roles: { handle: string; clipA: string; clipB: string; body: string; ears: string };
  products: { wand: string; mouse: string };
  colours: { black: string; pink: string; grey: string; glitter: string };
  profiles: { pla: string; petg: string };
  plates: { handles: string; clips: string; mice: string };
}

/**
 * Gives a version a sliced file: an original and its marked copy (M2b spec 2.5), so the version
 * prints.
 */
async function giveFile(
  db: Kysely<Database>,
  files: FileStore,
  versionId: string,
  name: string,
): Promise<void> {
  const text = `; ${name}, sliced for the development catalog\nG28\nG1 Z0.2 F600\n`;
  const marker = createMarker(versionId);
  const marked = Buffer.concat([...marker.push(Buffer.from(text)), ...marker.end()]);
  const original = (await files.put(Readable.from([Buffer.from(text)]), GCODE_KIND)).sha256;
  const markedSha = (await files.put(Readable.from([marked]), GCODE_KIND)).sha256;
  const versionFiles = new PlateFileRepository(db, files);
  await db.transaction().execute(async (trx) => {
    await versionFiles.attach(trx, versionId, 'original', original);
    await versionFiles.attach(trx, versionId, 'marked', markedSha);
  });
}

/**
 * Fills a database with the cat wand and laser mouse catalog (M2a plan, Task 9): parts and their
 * colours, the two products, named colours, filament profiles and three plates with versions, one
 * version without a file and one made before the mouse got "ears". Everything goes through the
 * repositories. Without `printerProfileId` it makes the printer model "Cat 220" with one profile.
 */
export async function seedCatalog(
  db: Kysely<Database>,
  files: FileStore,
  options: { printerProfileId?: string } = {},
): Promise<SeededCatalog> {
  const models = new PrinterModelRepository(db, files);
  const parts = new PartRepository(db, files);
  const products = new ProductRepository(db);
  const customers = new CustomerRepository(db);
  const colours = new ColourRepository(db);
  const plates = new PlateRepository(db);

  let printerProfileId = options.printerProfileId;
  if (printerProfileId === undefined) {
    const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
    const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat 220', bed });
    printerProfileId = (await models.createProfile({ modelId: model.id, name: 'Cat 220 0.4' })).id;
  }

  const handle = await parts.create('Handle');
  const clipA = await parts.create('Feather clip A');
  const clipB = await parts.create('Feather clip B');
  let mouse = await parts.create('Laser mouse');
  const roleOf = (part: { roles: Array<{ id: string }> }, index = 0) => {
    const role = part.roles[index];
    if (role === undefined) throw new Error('A seeded part lost its colour');
    return role.id;
  };
  const body = roleOf(mouse);
  mouse = await parts.renameRole(mouse.id, body, 'body');

  const customer = await customers.create('Whisker shop');
  const wand = await products.create({
    name: 'Cat wand toy',
    customerId: customer.id,
    lines: [
      { partId: handle.id, quantity: 1, margin: null },
      { partId: clipA.id, quantity: 1, margin: { kind: 'percent', value: 10 } },
      { partId: clipB.id, quantity: 1, margin: null },
    ],
  });
  const mouseProduct = await products.create({
    name: 'Laser mouse',
    customerId: null,
    lines: [{ partId: mouse.id, quantity: 1, margin: { kind: 'count', value: 1 } }],
  });

  const black = await colours.createNamed({ name: 'black', hex: '#1a1a1a' });
  const pink = await colours.createNamed({ name: 'pink', hex: '#ff88aa' });
  const grey = await colours.createNamed({ name: 'grey', hex: '#888888' });
  const glitter = await colours.createNamed({ name: 'black with glitter', hex: '#222222' });
  const pla = await colours.createProfile({
    name: 'Cat PLA Basic',
    printerProfileId,
    material: 'PLA',
  });
  const petg = await colours.createProfile({
    name: 'Cat PETG',
    printerProfileId,
    material: 'PETG',
  });

  const handles = await plates.create({
    name: 'Wand handles x4',
    printerProfileId,
    requiredTags: [],
  });
  const handlesV1 = await plates.addVersion(handles.id, {
    yields: { [handle.id]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla.id, grams: 48 }],
    durationS: 2 * 3600,
    bedTempC: 60,
  });
  await giveFile(db, files, handlesV1.id, 'Wand handles x4');

  const clips = await plates.create({ name: 'Feather clips', printerProfileId, requiredTags: [] });
  const clipsV1 = await plates.addVersion(clips.id, {
    yields: { [clipA.id]: 6, [clipB.id]: 6 },
    slots: [{ slot: 0, filamentProfileId: pla.id, grams: 30 }],
    durationS: 3600,
    bedTempC: 60,
  });
  await giveFile(db, files, clipsV1.id, 'Feather clips');
  // A newer version whose file is gone: never printable, so version 1 stays the one that prints.
  await plates.addVersion(clips.id, {
    yields: { [clipA.id]: 8, [clipB.id]: 8 },
    slots: [{ slot: 0, filamentProfileId: pla.id, grams: 40 }],
    durationS: 4500,
    bedTempC: 60,
  });

  const mice = await plates.create({ name: 'Laser mice', printerProfileId, requiredTags: [] });
  // Made while the mouse had one colour, so it maps no "ears".
  const miceV1 = await plates.addVersion(mice.id, {
    yields: { [mouse.id]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla.id, grams: 36 }],
    durationS: 3 * 3600,
    bedTempC: 60,
  });
  await giveFile(db, files, miceV1.id, 'Laser mice, one colour');
  mouse = await parts.addRole(mouse.id, 'ears');
  const ears = roleOf(mouse, 1);
  const miceV2 = await plates.addVersion(mice.id, {
    yields: { [mouse.id]: 4 },
    slots: [
      { slot: 0, filamentProfileId: pla.id, grams: 32 },
      { slot: 1, filamentProfileId: pla.id, grams: 6 },
    ],
    roles: [
      { partId: mouse.id, roleId: body, slot: 0 },
      { partId: mouse.id, roleId: ears, slot: 1 },
    ],
    durationS: 3.5 * 3600,
    bedTempC: 60,
  });
  await giveFile(db, files, miceV2.id, 'Laser mice');

  return {
    printerProfileId,
    customerId: customer.id,
    parts: { handle: handle.id, clipA: clipA.id, clipB: clipB.id, mouse: mouse.id },
    roles: {
      handle: roleOf(handle),
      clipA: roleOf(clipA),
      clipB: roleOf(clipB),
      body,
      ears,
    },
    products: { wand: wand.id, mouse: mouseProduct.id },
    colours: { black: black.id, pink: pink.id, grey: grey.id, glitter: glitter.id },
    profiles: { pla: pla.id, petg: petg.id },
    plates: { handles: handles.id, clips: clips.id, mice: mice.id },
  };
}

/**
 * Seeds a development database with the catalog (`pnpm dev:seed`, plan R32) and two orders: 20 laser
 * mice in batches of 5 with grey or black PLA bodies and pink PLA ears, and 250 cat wands in batches
 * of 100. Refuses a database that already has plates, so it never mixes with real work.
 */
export async function seedDevelopment(
  db: Kysely<Database>,
  files: FileStore,
  options: { printerProfileId?: string; clock?: Clock } = {},
): Promise<SeededCatalog> {
  const { rows } = await sql<{ count: string }>`select count(*) as count from plates`.execute(db);
  if (Number(rows[0]?.count ?? 0) > 0) {
    throw new Error(
      'The database already has plates; the development seed runs only on one without',
    );
  }
  const seeded = await seedCatalog(db, files, options);
  const orders = new OrderRepository(
    db,
    new OrderBookStore(db, { clock: options.clock ?? systemClock }),
  );
  const actor = { userId: null };
  await orders.create(
    {
      name: 'Laser mice',
      priority: 1,
      deadline: null,
      target: { kind: 'product', productId: seeded.products.mouse, kits: 20 },
      batchSize: 5,
      parts: [
        {
          partId: seeded.parts.mouse,
          margin: null,
          rules: [
            {
              roleId: seeded.roles.body,
              materials: ['PLA'],
              mode: 'named',
              values: [seeded.colours.grey, seeded.colours.black],
              mixing: false,
            },
            {
              roleId: seeded.roles.ears,
              materials: ['PLA'],
              mode: 'named',
              values: [seeded.colours.pink],
              mixing: false,
            },
          ],
        },
      ],
    },
    actor,
  );
  await orders.create(
    {
      name: 'Cat wands',
      priority: 2,
      deadline: null,
      target: { kind: 'product', productId: seeded.products.wand, kits: 250 },
      batchSize: 100,
      parts: [],
    },
    actor,
  );
  return seeded;
}
