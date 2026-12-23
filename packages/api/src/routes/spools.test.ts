import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let operator: string;
let viewer: string;
let printerId: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['operator']);
  await t.createUser('nala', 'mew-mew-mew', ['viewer']);
  const admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('socks', 'meow-meow');
  viewer = await t.login('nala', 'mew-mew-mew');
  // Nothing listens on the discard port, so the printer stays offline and no real printer is asked.
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name: 'Pumpkin', baseUrl: 'http://127.0.0.1:9', apiKey: null },
  });
  printerId = created.json().id;
});

afterAll(async () => {
  await t?.close();
});

const call = (session: string, method: 'POST' | 'PUT', url: string, payload?: unknown) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

describe('spools', () => {
  it('a manual filament makes the printer show its spool without Spoolman', async () => {
    const response = await call(operator, 'PUT', `/api/printers/${printerId}/filament`, {
      filament: { material: 'PLA', colour: 'orange', remainingG: 120 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().spool).toEqual({
      id: null,
      filamentId: null,
      material: 'PLA',
      colour: 'orange',
      remainingG: 120,
      initialG: null,
      source: 'manual',
      spoolmanG: null,
      correction: null,
      filamentName: null,
      vendor: null,
      multiColourHexes: null,
      multiColourKind: null,
      comment: null,
    });
    expect(t.farm.view(printerId)?.spool?.remainingG).toBe(120);
  });

  it('spool replaced counts the filament as full by the farm setting', async () => {
    const response = await call(operator, 'POST', `/api/printers/${printerId}/spool-replaced`);
    expect(response.statusCode).toBe(200);
    expect(response.json().spool.remainingG).toBe(1000);
  });

  it('forgetting the filament leaves nothing to replace', async () => {
    expect(
      (
        await call(operator, 'PUT', `/api/printers/${printerId}/filament`, { filament: null })
      ).json().spool,
    ).toBeNull();
    const response = await call(operator, 'POST', `/api/printers/${printerId}/spool-replaced`);
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('no_filament_known');
  });

  it('needs printers.operate and a known printer', async () => {
    expect(
      (await call(viewer, 'POST', `/api/printers/${printerId}/spool-replaced`)).statusCode,
    ).toBe(403);
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect(
      (await call(operator, 'POST', `/api/printers/${unknown}/spool-replaced`)).statusCode,
    ).toBe(404);
    expect(
      (await call(operator, 'PUT', `/api/printers/${unknown}/filament`, { filament: null }))
        .statusCode,
    ).toBe(404);
  });
});

describe('spool kept (spec 4.5.16)', () => {
  it('"No" closes "Spool replaced?" and answers the printer without the question', async () => {
    expect(
      (await call(operator, 'POST', `/api/printers/${printerId}/spool-kept`)).json().code,
    ).toBe('no_spool_question');
    const closed: Array<string | null> = [];
    t.hooks.notificationClosed.tapPromise('spool-kept-test', async (notification) => {
      if (notification.kind === 'spool_replaced_question') closed.push(notification.closedReason);
    });
    await t.farm.askSpoolReplaced(printerId, null);
    expect(t.farm.view(printerId)?.spoolQuestion).not.toBeNull();
    expect((await call(viewer, 'POST', `/api/printers/${printerId}/spool-kept`)).statusCode).toBe(
      403,
    );
    const response = await call(operator, 'POST', `/api/printers/${printerId}/spool-kept`);
    expect(response.statusCode).toBe(200);
    expect(response.json().spoolQuestion).toBeNull();
    expect(closed).toEqual(['spool_kept']);
  });

  it('"Spool replaced" answers the question too', async () => {
    await call(operator, 'PUT', `/api/printers/${printerId}/filament`, {
      filament: { material: 'PLA', colour: 'orange', remainingG: 300 },
    });
    await t.farm.askSpoolReplaced(printerId, null);
    const response = await call(operator, 'POST', `/api/printers/${printerId}/spool-replaced`);
    expect(response.statusCode).toBe(200);
    await expect.poll(() => t.farm.view(printerId)?.spoolQuestion ?? null).toBeNull();
  });

  it('says a printer that does not exist is not found', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await call(operator, 'POST', `/api/printers/${unknown}/spool-kept`)).statusCode).toBe(
      404,
    );
  });
});

describe('unlinking a spool without Spoolman', () => {
  it('is refused: the farm has no Spoolman', async () => {
    const response = await call(operator, 'PUT', `/api/printers/${printerId}/loaded`, {
      kind: 'empty',
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('spoolman_unconfigured');
  });
});
