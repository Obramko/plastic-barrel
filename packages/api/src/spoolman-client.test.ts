import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSpoolmanClient,
  SpoolmanAuthError,
  SpoolmanError,
  sendsLoginInClear,
  translucentHexOf,
} from './spoolman-client.ts';

const servers: SimSpoolmanServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function spoolman(): Promise<SimSpoolmanServer> {
  const server = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Cat PLA Black',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '1A1A1A',
      },
      {
        id: 2,
        name: 'Cat PLA Tabby',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: null,
        multiColourHexes: ['000000', 'FF8800'],
        multiColourDirection: 'coaxial',
      },
      { id: 3, name: 'Plain PETG', vendor: null, material: 'PETG', colourHex: '' },
    ],
    spools: [
      {
        id: 11,
        filamentId: 1,
        remainingG: 800,
        initialG: 1000,
        registered: '2026-10-01T10:00:00Z',
        comment: 'dried 12.12',
      },
      {
        id: 12,
        filamentId: 2,
        remainingG: 1000,
        initialG: 1000,
        registered: '2026-10-02T10:00:00Z',
      },
      {
        id: 13,
        filamentId: 1,
        remainingG: 0,
        initialG: 1000,
        registered: '2026-09-01T10:00:00Z',
        archived: true,
        usedG: 950,
        firstUsed: '2026-09-02T08:00:00Z',
        lastUsed: '2026-09-20T18:00:00Z',
      },
    ],
  }).start();
  servers.push(server);
  return server;
}

describe('createSpoolmanClient', () => {
  it('the client sends only the three GET requests', async () => {
    const server = await spoolman();
    const client = createSpoolmanClient({ url: server.url });
    expect(await client.info()).toEqual({ version: '0.22.1' });
    await client.filaments();
    await client.spools();
    expect(server.requests).toEqual([
      { method: 'GET', path: '/api/v1/info' },
      { method: 'GET', path: '/api/v1/filament' },
      { method: 'GET', path: '/api/v1/spool' },
    ]);
  });

  it('keeps a path the address has', async () => {
    const server = await spoolman();
    const client = createSpoolmanClient({ url: `${server.url}/spoolman/` });
    await expect(client.info()).rejects.toThrow(SpoolmanError);
    expect(server.requests).toEqual([{ method: 'GET', path: '/spoolman/api/v1/info' }]);
  });

  it('calls any address the farm set, the loopback included', async () => {
    const server = await spoolman();
    expect(await createSpoolmanClient({ url: server.url }).info()).toEqual({ version: '0.22.1' });
  });

  it('sends HTTP Basic with the login, and a wrong password is refused as such', async () => {
    const server = await new SimSpoolmanServer({
      filaments: [],
      spools: [],
      login: { username: 'whiskers', password: 'tuna-treats' },
    }).start();
    servers.push(server);
    const right = createSpoolmanClient({
      url: server.url,
      username: 'whiskers',
      password: 'tuna-treats',
    });
    expect(await right.info()).toEqual({ version: '0.22.1' });
    expect(server.authorizations.at(-1)).toBe(
      `Basic ${Buffer.from('whiskers:tuna-treats').toString('base64')}`,
    );
    const wrong = createSpoolmanClient({
      url: server.url,
      username: 'whiskers',
      password: 'kibble',
    });
    const error = await wrong.filaments().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SpoolmanAuthError);
    expect(String((error as Error).message)).not.toContain('kibble');
    const none = createSpoolmanClient({ url: server.url });
    await expect(none.info()).rejects.toBeInstanceOf(SpoolmanAuthError);
    expect(server.authorizations.at(-1)).toBeNull();
  });

  it('a login in the address is refused with a hint to the login fields', () => {
    expect(() => createSpoolmanClient({ url: 'http://whiskers:tuna@10.0.0.5:7912' })).toThrow(
      /Login and Password fields/,
    );
  });

  it('says when a login would travel as plain text', () => {
    expect(sendsLoginInClear('http://203.0.113.7:7912', 'whiskers')).toBe(true);
    expect(sendsLoginInClear('https://203.0.113.7:7912', 'whiskers')).toBe(false);
    expect(sendsLoginInClear('http://10.0.0.5:7912', 'whiskers')).toBe(false);
    expect(sendsLoginInClear('http://spoolman.local:7912', 'whiskers')).toBe(false);
    expect(sendsLoginInClear('http://203.0.113.7:7912', null)).toBe(false);
  });

  it('refuses an address that is not http or https', () => {
    expect(() => createSpoolmanClient({ url: 'ftp://10.0.0.5' })).toThrow(SpoolmanError);
    expect(() => createSpoolmanClient({ url: 'http://cat:pass@10.0.0.5' })).toThrow(SpoolmanError);
  });

  it('a redirect is not followed', async () => {
    const server = await spoolman();
    const elsewhere = await spoolman();
    server.redirectTo(`${elsewhere.url}/api/v1/info`);
    const client = createSpoolmanClient({ url: server.url });
    await expect(client.info()).rejects.toThrow(/302/);
    expect(elsewhere.requests).toEqual([]);
  });

  it('filaments come with their colour as #rrggbb', async () => {
    const client = createSpoolmanClient({ url: (await spoolman()).url });
    const filaments = await client.filaments();
    expect(filaments[0]).toEqual({
      id: '1',
      name: 'Cat PLA Black',
      vendor: 'Whisker Works',
      material: 'PLA',
      colourHex: '#1a1a1a',
      multiColourHexes: null,
      multiColourKind: null,
      density: 1.24,
      diameterMm: 1.75,
    });
    expect(filaments[2]).toMatchObject({ id: '3', vendor: null, colourHex: null });
  });

  it('a coextruded filament comes with its colours in order and the kind coaxial', async () => {
    const client = createSpoolmanClient({ url: (await spoolman()).url });
    const tabby = (await client.filaments()).find((filament) => filament.id === '2');
    expect(tabby).toMatchObject({
      colourHex: null,
      multiColourHexes: ['#000000', '#ff8800'],
      multiColourKind: 'coaxial',
    });
  });

  it('a spool says how much was used from it', async () => {
    const client = createSpoolmanClient({ url: (await spoolman()).url });
    expect(await client.spools()).toEqual([
      {
        id: '11',
        filamentId: '1',
        remainingG: 800,
        usedG: 200,
        wholeG: 1000,
        firstUsedAt: new Date('2026-10-20T08:00:00Z'),
        lastUsedAt: new Date('2026-10-20T08:00:00Z'),
        registeredAt: new Date('2026-10-01T10:00:00Z'),
        comment: 'dried 12.12',
      },
      {
        id: '12',
        filamentId: '2',
        remainingG: 1000,
        usedG: 0,
        wholeG: 1000,
        firstUsedAt: null,
        lastUsedAt: null,
        registeredAt: new Date('2026-10-02T10:00:00Z'),
        comment: null,
      },
    ]);
  });

  it('archived spools say what they held and what Spoolman counted as used', async () => {
    const server = await spoolman();
    const client = createSpoolmanClient({ url: server.url });
    expect(await client.archivedSpools()).toEqual([
      {
        id: '13',
        filamentId: '1',
        initialG: 1000,
        usedG: 950,
        firstUsedAt: new Date('2026-09-02T08:00:00Z'),
        lastUsedAt: new Date('2026-09-20T18:00:00Z'),
        registeredAt: new Date('2026-09-01T10:00:00Z'),
      },
    ]);
    expect(server.requests.at(-1)).toEqual({
      method: 'GET',
      path: '/api/v1/spool?allow_archived=true',
    });
  });

  it('writes a filament density with PATCH and nothing else of the filament', async () => {
    const server = await spoolman();
    const client = createSpoolmanClient({ url: server.url });
    await client.setFilamentDensity('1', 1.305);
    expect(server.requests.at(-1)).toEqual({ method: 'PATCH', path: '/api/v1/filament/1' });
    expect(server.bodies.at(-1)).toEqual({ density: 1.305 });
    expect((await client.filaments())[0]).toMatchObject({ name: 'Cat PLA Black', density: 1.305 });
  });

  it('a refused density write fails the call', async () => {
    const client = createSpoolmanClient({ url: (await spoolman()).url });
    await expect(client.setFilamentDensity('99', 1.3)).rejects.toThrow(/404/);
  });

  it('reads one spool, archived or not, with what is left on it', async () => {
    const server = await spoolman();
    const client = createSpoolmanClient({ url: server.url });
    expect(await client.spool('11')).toEqual({
      id: '11',
      filamentId: '1',
      remainingG: 800,
      usedG: 200,
      wholeG: 1000,
      firstUsedAt: new Date('2026-10-20T08:00:00Z'),
      lastUsedAt: new Date('2026-10-20T08:00:00Z'),
      registeredAt: new Date('2026-10-01T10:00:00Z'),
      comment: 'dried 12.12',
      archived: false,
    });
    expect(await client.spool('13')).toMatchObject({ remainingG: 0, archived: true });
    expect(server.requests.at(-1)).toEqual({ method: 'GET', path: '/api/v1/spool/13' });
    await expect(client.spool('99')).rejects.toThrow(/404/);
  });

  it('writes a used weight with PATCH and answers the spool after it', async () => {
    const server = await spoolman();
    const client = createSpoolmanClient({ url: server.url });
    expect(await client.setSpoolUsed('11', 207.5)).toMatchObject({
      usedG: 207.5,
      remainingG: 792.5,
    });
    expect(server.requests.at(-1)).toEqual({ method: 'PATCH', path: '/api/v1/spool/11' });
    expect(server.bodies.at(-1)).toEqual({ used_weight: 207.5 });
    await expect(client.setSpoolUsed('99', 1)).rejects.toThrow(/404/);
  });

  it('archives a spool with PATCH and nothing else of the spool', async () => {
    const server = await spoolman();
    const client = createSpoolmanClient({ url: server.url });
    await client.archiveSpool('11');
    expect(server.requests.at(-1)).toEqual({ method: 'PATCH', path: '/api/v1/spool/11' });
    expect(server.bodies.at(-1)).toEqual({ archived: true });
    expect((await client.spools()).map((spool) => spool.id)).toEqual(['12']);
    await expect(client.archiveSpool('99')).rejects.toThrow(/404/);
  });

  it('a Spoolman that is down fails the call', async () => {
    const server = await spoolman();
    server.setDown(true);
    const client = createSpoolmanClient({ url: server.url });
    await expect(client.filaments()).rejects.toThrow(/503/);
  });
});

describe('translucentHexOf', () => {
  it('keeps the colour of a see-through hex and nothing else', () => {
    expect(translucentHexOf('FF880080')).toBe('#ff8800');
    expect(translucentHexOf('#ff8800ff')).toBeNull();
    expect(translucentHexOf('ff8800')).toBeNull();
    expect(translucentHexOf(null)).toBeNull();
  });
});
