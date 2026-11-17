import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
const ids: Record<string, string> = {};
let farmId: string;
let homeId: string;
let operator: string;
let extensionToken: string;

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer behind its own simulator, in a place when one is given, and waits for its check. */
async function addPrinter(name: string, placeId: string | null): Promise<void> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
    ...(placeId === null ? {} : { placement: { placeId, row: 0, column: 0 } }),
  });
  ids[name] = created.id;
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
}

type Plans = {
  locations: Array<{
    location: { id: string; name: string };
    plan: {
      next: { printers: Array<{ name: string }> } | null;
      lastVisitAt: string | null;
      onMyWay: { username: string } | null;
    };
  }>;
};

async function plans(): Promise<Plans['locations']> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/visit',
    cookies: { pb_session: operator },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as Plans).locations;
}

const going = (query = '') =>
  t.app.inject({
    method: 'POST',
    url: `/api/visit/on-my-way${query}`,
    cookies: { pb_session: operator },
  });

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const socksUser = await t.createUser('socks', 'meow-meow', ['operator']);
  const admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('socks', 'meow-meow');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  extensionToken = token.json().token;
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: operator },
    payload: { channel: 'telegram' },
  });
  await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extensionToken}` },
    payload: { channel: 'telegram', address: '4001', code: code.json().code, chatKind: 'private' },
  });

  farmId = (await t.locations.default()).id;
  homeId = (await t.locations.create({ name: 'Home', timeZone: null })).id;
  // Socks is on shift all Monday at home (the clock stands on a Monday, the zone is UTC), so
  // their private chat is reminded of the visit there.
  await t.schedules.setPersonSchedule(
    socksUser.id,
    homeId,
    [{ day: 1, from: '00:00', to: '23:59' }],
    t.clock.now(),
  );
  const sofa = await t.places.create({
    name: 'Sofa',
    kind: 'table',
    rows: 1,
    columns: 1,
    locationId: homeId,
  });
  await t.farm.refreshAll();
  // Luna stands at the farm without a place, Smokey on the sofa at home; both wait for a check.
  await addPrinter('Luna', null);
  await addPrinter('Smokey', sofa.id);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('the next visit per location', () => {
  it('two locations get two plans, each from its own printers and last visit', async () => {
    const [farm, home] = await plans();
    expect(farm?.location).toEqual({ id: farmId, name: 'Farm' });
    expect(farm?.plan.next?.printers.map((printer) => printer.name)).toEqual(['Luna']);
    expect(home?.location).toEqual({ id: homeId, name: 'Home' });
    expect(home?.plan.next?.printers.map((printer) => printer.name)).toEqual(['Smokey']);

    t.clock.advance(60_000);
    await t.farm.clearNeedsCheck([ids.Luna as string], { userId: null, via: 'web' });
    const [farmAfter, homeAfter] = await plans();
    expect(farmAfter?.plan.lastVisitAt).toBe(t.clock.now().toISOString());
    expect(farmAfter?.plan.next).toBeNull();
    expect(homeAfter?.plan.lastVisitAt).toBeNull();
  });

  it('asks which location an "I\'m going" is for while there are several', async () => {
    const refused = await going();
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('location_required');
    const unknown = await going('?locationId=00000000-0000-4000-8000-000000000000');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe('location_not_found');
    // Nothing waits at the farm any more.
    expect((await going(`?locationId=${farmId}`)).statusCode).toBe(409);

    const accepted = await going(`?locationId=${homeId}`);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().onMyWay).toMatchObject({ locationId: homeId, username: 'socks' });
    const [farm, home] = await plans();
    expect(farm?.plan.onMyWay).toBeNull();
    expect(home?.plan.onMyWay).toMatchObject({ username: 'socks' });
  });

  it('the visit message for a home printer names the location', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/visit-messages?channel=telegram',
      headers: { authorization: `Bearer ${extensionToken}` },
    });
    expect(response.statusCode).toBe(200);
    const home = (response.json() as Array<{ address: string; location: { id: string } }>).filter(
      (message) => message.location.id === homeId,
    );
    expect(home).toEqual([
      expect.objectContaining({
        address: '4001',
        location: { id: homeId, name: 'Home' },
        severalLocations: true,
        printers: [expect.objectContaining({ name: 'Smokey' })],
      }),
    ]);
  });

  it('takes back an answer for one location only', async () => {
    const taken = await t.app.inject({
      method: 'DELETE',
      url: `/api/visit/on-my-way?locationId=${farmId}`,
      cookies: { pb_session: operator },
    });
    expect(taken.statusCode).toBe(404);
    const home = await t.app.inject({
      method: 'DELETE',
      url: `/api/visit/on-my-way?locationId=${homeId}`,
      cookies: { pb_session: operator },
    });
    expect(home.statusCode).toBe(204);
  });
});
