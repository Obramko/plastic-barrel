import { afterEach, describe, expect, it } from 'vitest';
import { AiConnectionRepository } from './ai-connections.ts';
import { FarmSecretRepository } from './farm-secrets.ts';
import { clearSecrets, MissingSecretRepository } from './missing-secrets.ts';
import { PrinterRepository } from './printers.ts';
import { ENCRYPTED_COLUMNS } from './secrets.ts';
import { createTestDatabase, createTestFiles, type TestDatabase } from './test-db.ts';

const KEY = Buffer.alloc(32, 7);
const NOW = new Date('2026-12-23T12:00:00Z');
const nobody = () => false;

let test: TestDatabase;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A farm with a secret in every encrypted column. */
async function farm() {
  test = await createTestDatabase();
  cleanups.push(test.drop);
  const stored = await createTestFiles(test.db);
  cleanups.push(stored.remove);
  const printers = new PrinterRepository(test.db, KEY, stored.files);
  const printer = (name: string, apiKey: string | null) =>
    printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: `http://127.0.0.1:${name.length}`,
      apiKey,
    });
  const luna = await printer('Luna', 'luna-api-key');
  const tigger = await printer('Tigger', 'tigger-api-key');
  await printer('Tom', null);
  const connections = new AiConnectionRepository(test.db, KEY);
  const oracle = await connections.create(
    {
      name: 'Cat oracle',
      preset: 'custom',
      kind: 'openai',
      baseUrl: 'http://127.0.0.1:1',
      model: 'purr-1',
      acceptsImages: false,
      key: 'oracle-key',
      keyValidUntil: '2027-01-01',
    },
    NOW,
  );
  const secrets = new FarmSecretRepository(test.db, KEY);
  await secrets.set('github_token', 'ghp_catnip', NOW);
  await secrets.set('push_vapid_keys', '{}', NOW);
  return { printers, connections, secrets, luna, tigger, oracle };
}

const names = async () =>
  (await new MissingSecretRepository(test.db).list(nobody)).map((entry) => entry.name ?? entry.id);

describe('clearing the secrets nobody can read', () => {
  it('empties every encrypted column and lists what a person has to enter again', async () => {
    const { luna, tigger, oracle } = await farm();
    await clearSecrets(test.db);
    for (const { table, column } of ENCRYPTED_COLUMNS) {
      const rows = await test.db
        .selectFrom(table)
        .select(column as never)
        .where(column as never, 'is not', null)
        .execute();
      expect(rows, `${table}.${column}`).toEqual([]);
    }
    const [connection] = await test.db.selectFrom('ai_connections').selectAll().execute();
    expect(connection?.key_valid_until).toBeNull();
    // The farm makes new keys for push messages by itself.
    expect(await new MissingSecretRepository(test.db).list(nobody)).toEqual([
      { kind: 'printer', id: luna.id, name: 'Luna' },
      { kind: 'printer', id: tigger.id, name: 'Tigger' },
      { kind: 'ai_connection', id: oracle.id, name: 'Cat oracle' },
      { kind: 'farm_secret', id: 'github_token', name: null },
    ]);
  });

  it('keeps what an earlier restore still misses', async () => {
    const { printers, luna } = await farm();
    await clearSecrets(test.db);
    await printers.update(luna.id, { apiKey: 'new-luna-key' });
    await clearSecrets(test.db);
    expect(await names()).toEqual(['Luna', 'Tigger', 'Cat oracle', 'github_token']);
  });

  it('clears a database from before the tables and columns of today', async () => {
    await farm();
    await test.db.schema.alterTable('ai_connections').dropColumn('key_valid_until').execute();
    await test.db.schema.dropTable('farm_secrets').execute();
    await clearSecrets(test.db);
    expect(await names()).toEqual(['Luna', 'Tigger', 'Cat oracle']);
  });
});

describe('the list of missing secrets', () => {
  it('is empty on a farm that lost none', async () => {
    await farm();
    expect(await names()).toEqual([]);
  });

  it('drops a secret once it is entered or no longer needed', async () => {
    const { printers, connections, secrets, luna, tigger, oracle } = await farm();
    await clearSecrets(test.db);
    await printers.update(luna.id, { apiKey: 'new-luna-key' });
    expect(await names()).toEqual(['Tigger', 'Cat oracle', 'github_token']);
    await secrets.set('github_token', 'ghp_new', NOW);
    await test.db
      .updateTable('printers')
      .set({ archived_at: NOW })
      .where('id', '=', tigger.id)
      .execute();
    expect(await names()).toEqual(['Cat oracle']);
    await connections.remove(oracle.id);
    expect(await names()).toEqual([]);
    // For good: a token removed later is no secret the restore lost.
    await secrets.clear('github_token');
    expect(await names()).toEqual([]);
  });

  it('drops a printer that answers without a key, for good', async () => {
    const { luna } = await farm();
    await clearSecrets(test.db);
    const missing = new MissingSecretRepository(test.db);
    const left = await missing.list((id) => id === luna.id);
    expect(left.map((entry) => entry.name)).toEqual(['Tigger', 'Cat oracle', null]);
    expect(await names()).toEqual(['Tigger', 'Cat oracle', 'github_token']);
  });

  it('can be hidden', async () => {
    await farm();
    await clearSecrets(test.db);
    await new MissingSecretRepository(test.db).hide();
    expect(await names()).toEqual([]);
  });
});
