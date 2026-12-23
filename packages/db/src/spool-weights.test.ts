import { randomBytes } from 'node:crypto';
import type { SpoolWeightRecord } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterRepository } from './printers.ts';
import { SpoolWeightRepository } from './spool-weights.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let weights: SpoolWeightRepository;
let whiskers: string;

const at = (iso: string) => new Date(iso);

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  weights = new SpoolWeightRepository(test.db);
  whiskers = (
    await new PrinterRepository(test.db, randomBytes(32), storage.files).create({
      adapter: 'moonraker',
      name: 'Whiskers',
      baseUrl: 'http://whiskers.local',
      apiKey: null,
    })
  ).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

describe('SpoolWeightRepository', () => {
  it('keeps a record per spool and replaces it', async () => {
    const full: SpoolWeightRecord = {
      spoolId: '57',
      registeredAt: at('2026-10-01T08:00:00Z'),
      seenUsedG: 1503.25,
      density: 1.213,
      printerId: whiskers,
      pointUsedG: 1500,
      realG: 1520.5,
      legs: [{ usedG: 20, printerId: null, density: null }],
      realFrom: [whiskers],
      pointAt: at('2026-12-20T08:00:00Z'),
      notPrintedG: -12.5,
      runoutAt: at('2026-12-20T09:00:00Z'),
      dueAt: at('2026-12-20T10:00:00Z'),
      write: { fromG: 1503.25, toG: 1523.9 },
    };
    const plain: SpoolWeightRecord = {
      ...full,
      spoolId: '58',
      registeredAt: null,
      density: null,
      printerId: null,
      legs: [],
      realFrom: [],
      runoutAt: null,
      dueAt: null,
      write: null,
    };
    await weights.put([]);
    await weights.put([full, plain]);
    expect(await weights.all()).toEqual(
      new Map([
        ['57', full],
        ['58', plain],
      ]),
    );
    const changed = { ...plain, spoolId: '57', registeredAt: at('2026-12-01T08:00:00Z') };
    await weights.put([changed]);
    expect((await weights.all()).get('57')).toEqual(changed);
  });
});
