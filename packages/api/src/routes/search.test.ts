import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let seeded: SeededCatalog;
let mouse: string;
let orderId: string;
const sessions: Record<string, string> = {};

interface Hit {
  id: string;
  name: string | null;
  [key: string]: unknown;
}
interface Section {
  kind: string;
  total: number;
  hits: Hit[];
}

async function holder(name: string, permissions: string[]): Promise<void> {
  await t.accounts.createRole(name, { labels: { en: name }, permissions });
  await t.createUser(name, 'purr-purr-purr', [name]);
  sessions[name] = await t.login(name, 'purr-purr-purr');
}

const ask = (who: string, q: string) =>
  t.app.inject({
    method: 'GET',
    url: `/api/search?q=${encodeURIComponent(q)}`,
    cookies: { pb_session: sessions[who] ?? '' },
  });

async function found(who: string, q: string): Promise<Record<string, Section>> {
  const answer = await ask(who, q);
  expect(answer.statusCode).toBe(200);
  return Object.fromEntries(
    (answer.json().sections as Section[]).map((section) => [section.kind, section]),
  );
}

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  sessions.admin = await t.login('whiskers', 'purr-purr');
  await holder('printers_only', ['printers.view']);
  await holder('queues_only', ['queues.view']);
  await holder('nobody', ['tokens.own']);
  for (const name of ['Mouse', 'Mouse old']) {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: sessions.admin ?? '' },
      payload: { name, baseUrl: sim.url, apiKey: 'cat-key' },
    });
    expect(created.statusCode).toBe(201);
    if (name === 'Mouse') mouse = created.json().id;
    else {
      const archived = await t.app.inject({
        method: 'POST',
        url: `/api/printers/${created.json().id}/archive`,
        cookies: { pb_session: sessions.admin ?? '' },
      });
      expect(archived.statusCode).toBeLessThan(300);
    }
  }
  seeded = await seedCatalog(t.database.db, t.files);
  const { rows } = await sql<{ id: string }>`
    insert into orders (name, part_id, quantity, state)
    values ('Laser mice for December', ${seeded.parts.mouse}, 40, 'active') returning id`.execute(
    t.database.db,
  );
  orderId = rows[0]?.id ?? '';
  await sql`insert into order_made_parts (order_id, part_id, count)
    values (${orderId}, ${seeded.parts.mouse}, 12)`.execute(t.database.db);
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

describe('GET /api/search', () => {
  it('finds each kind the person may see, the archived printer left out', async () => {
    const sections = await found('admin', 'mouse');
    expect(sections.printer?.hits).toEqual([
      { id: mouse, name: 'Mouse', match: 'start', archived: false, aside: null },
    ]);
    expect(sections.part?.hits.map((hit) => hit.id)).toContain(seeded.parts.mouse);
    // A printer's queue is not found by the printer alone.
    expect(sections.queue).toBeUndefined();
  });

  it('gives an order its progress and state', async () => {
    expect((await found('admin', 'december')).order).toEqual({
      kind: 'order',
      total: 1,
      hits: [
        {
          id: orderId,
          name: 'Laser mice for December',
          match: 'word',
          archived: false,
          aside: null,
          state: 'active',
          progress: { made: 12, quantity: 40 },
        },
      ],
    });
  });

  it('says nothing about what the person may not see', async () => {
    expect(Object.keys(await found('printers_only', 'mouse'))).toEqual(['printer']);
    expect((await ask('printers_only', 'december')).json()).toEqual({
      query: 'december',
      sections: [],
    });
    expect((await ask('nobody', 'mouse')).json()).toEqual({ query: 'mouse', sections: [] });
  });

  it('finds the queues the farm made in both languages, by whose they are', async () => {
    for (const text of ['ручна mouse', 'manual mouse', 'mouse черга manual']) {
      expect((await found('admin', text)).queue?.hits, text).toEqual([
        expect.objectContaining({
          name: null,
          preset: 'manual',
          owner: { kind: 'printer', id: mouse, name: 'Mouse' },
        }),
      ]);
    }
    const seen = (await found('queues_only', 'manual')).queue?.hits ?? [];
    expect(seen.map((hit) => (hit.owner as { kind: string }).kind)).toEqual(['location']);
  });

  it('tries the other keyboard layout when nothing matches', async () => {
    const answer = (await ask('admin', 'ьщгіу')).json();
    expect(answer.query).toBe('mouse');
    expect(answer.sections[0]).toMatchObject({ kind: 'printer', hits: [{ id: mouse }] });
    expect((await ask('admin', 'mouse')).json().query).toBe('mouse');
    expect((await ask('admin', 'ЇЇЇ')).json()).toEqual({ query: 'ЇЇЇ', sections: [] });
  });

  it('refuses an empty text, a very long one and a stranger', async () => {
    expect((await ask('admin', '')).statusCode).toBe(400);
    expect((await ask('admin', 'a'.repeat(101))).statusCode).toBe(400);
    expect((await ask('no one', 'mouse')).statusCode).toBe(401);
    expect((await ask('admin', '   ')).json()).toEqual({ query: '   ', sections: [] });
  });
});
