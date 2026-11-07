/**
 * Fills the development database with the cat wand and laser mouse catalog: `pnpm dev:seed` (M2a
 * plan R32). It reads `DATABASE_URL` and `PB_FILES_DIR` from `.local-data/server.env`, migrates
 * the database and refuses one that already has plates. Plates and versions come from sliced files
 * in M2b; until then this is how the catalog screens get something to show.
 */
import { systemClock } from '@plastic-barrel/core';
import {
  createDatabase,
  DatabaseBackend,
  DiskBackend,
  FileStore,
  migrateToLatest,
} from '@plastic-barrel/db';
import { seedDevelopment } from '@plastic-barrel/db/testing';

const url = process.env.DATABASE_URL;
const filesDir = process.env.PB_FILES_DIR;
if (url === undefined || url === '' || filesDir === undefined || filesDir === '') {
  throw new Error('Set DATABASE_URL and PB_FILES_DIR, as .local-data/server.env does');
}
const db = createDatabase(url);
try {
  await migrateToLatest(db, { filesDir });
  const disk = new DiskBackend({ dir: filesDir });
  await disk.claim(db);
  await disk.prepare();
  const files = new FileStore({
    db,
    backends: [disk, new DatabaseBackend(db)],
    clock: systemClock,
    policy: {
      backendFor: async () => null,
      reserveBytes: async () => 0,
      compressionLevel: async () => null,
      compressibleMediaTypes: [],
    },
  });
  const seeded = await seedDevelopment(db, files);
  console.log(
    `Seeded the catalog: 4 parts, 2 products, 4 named colours, 3 plates (printer profile ${seeded.printerProfileId}).`,
  );
} finally {
  await db.destroy();
}
