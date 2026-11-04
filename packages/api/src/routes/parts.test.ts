import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const send = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  session: string,
  payload?: unknown,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

const unknown = '00000000-0000-4000-8000-000000000000';

describe('part routes', () => {
  it('reading parts needs only a sign-in', async () => {
    const created = await send('POST', '/api/parts', admin, { name: 'Handle' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({
      id: expect.any(String),
      name: 'Handle',
      archived: false,
      imageId: null,
      roles: [{ id: expect.any(String), name: '', position: 0 }],
    });
    const listed = await send('GET', '/api/parts', viewer);
    expect(listed.statusCode).toBe(200);
    expect(listed.json().map((part: { name: string }) => part.name)).toContain('Handle');
    const one = await send('GET', `/api/parts/${created.json().id}`, viewer);
    expect(one.json()).toEqual(created.json());
    expect((await send('GET', `/api/parts/${unknown}`, viewer)).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: '/api/parts' })).statusCode).toBe(401);
  });

  it('creating a part needs catalog.manage', async () => {
    const refused = await send('POST', '/api/parts', operator, { name: 'Bell' });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('missing_permission');
  });

  it('renames, archives and filters parts by archived', async () => {
    const id = (await send('POST', '/api/parts', admin, { name: 'Ball' })).json().id;
    const changed = await send('PATCH', `/api/parts/${id}`, admin, {
      name: 'Bell ball',
      archived: true,
    });
    expect(changed.json()).toMatchObject({ name: 'Bell ball', archived: true });
    const archived = await send('GET', '/api/parts?archived=true', viewer);
    expect(archived.json().map((part: { id: string }) => part.id)).toEqual([id]);
    const active = await send('GET', '/api/parts?archived=false', viewer);
    expect(active.json().map((part: { id: string }) => part.id)).not.toContain(id);
    expect((await send('PATCH', `/api/parts/${unknown}`, admin, { name: 'x' })).statusCode).toBe(
      404,
    );
  });

  it('adds, renames, orders and removes roles', async () => {
    const part = (await send('POST', '/api/parts', admin, { name: 'Laser mouse' })).json();
    const first = part.roles[0].id;
    const unnamed = await send('POST', `/api/parts/${part.id}/roles`, admin, { name: 'ears' });
    expect(unnamed.statusCode).toBe(400);
    expect(unnamed.json().code).toBe('unnamed_role');
    await send('PATCH', `/api/parts/${part.id}/roles/${first}`, admin, { name: 'body' });
    const two = await send('POST', `/api/parts/${part.id}/roles`, admin, { name: 'ears' });
    expect(two.statusCode).toBe(201);
    const ears = two.json().roles[1].id;
    const ordered = await send('PUT', `/api/parts/${part.id}/roles/order`, admin, {
      roleIds: [ears, first],
    });
    expect(ordered.json().roles.map((role: { name: string }) => role.name)).toEqual([
      'ears',
      'body',
    ]);
    const mismatch = await send('PUT', `/api/parts/${part.id}/roles/order`, admin, {
      roleIds: [ears],
    });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().code).toBe('role_mismatch');
    const removed = await send('DELETE', `/api/parts/${part.id}/roles/${ears}`, admin);
    expect(removed.json().roles.map((role: { name: string }) => role.name)).toEqual(['body']);
    const last = await send('DELETE', `/api/parts/${part.id}/roles/${first}`, admin);
    expect(last.statusCode).toBe(409);
    expect(last.json().code).toBe('last_role');
    expect(
      (await send('POST', `/api/parts/${part.id}/roles`, operator, { name: 'tail' })).statusCode,
    ).toBe(403);
  });

  it('deleting a part on a BOM line answers 409 part_in_use', async () => {
    const clip = (await send('POST', '/api/parts', admin, { name: 'Feather clip A' })).json();
    await send('POST', '/api/products', admin, {
      name: 'Cat wand toy',
      customerId: null,
      lines: [{ partId: clip.id, quantity: 2, margin: null }],
    });
    const refused = await send('DELETE', `/api/parts/${clip.id}`, admin);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('part_in_use');
    const free = (await send('POST', '/api/parts', admin, { name: 'Spare bell' })).json();
    expect((await send('DELETE', `/api/parts/${free.id}`, admin)).statusCode).toBe(204);
    expect((await send('DELETE', `/api/parts/${free.id}`, admin)).statusCode).toBe(404);
  });

  it('a part picture is stored once and detached when replaced', async () => {
    const part = (await send('POST', '/api/parts', admin, { name: 'Scratching post' })).json();
    const put = (bytes: Buffer, type: string) =>
      t.app.inject({
        method: 'PUT',
        url: `/api/parts/${part.id}/picture`,
        cookies: { pb_session: admin },
        headers: { 'content-type': type },
        payload: bytes,
      });
    const first = Buffer.from('89504e470d0a1a0a0000000d4948445200000004', 'hex');
    const uploaded = await put(first, 'image/png');
    expect(uploaded.statusCode).toBe(200);
    const firstId: string = uploaded.json().imageId;
    expect(firstId).toMatch(/^[0-9a-f]{64}$/);
    expect(await t.files.isUsed(firstId, { consumers: ['part'], role: 'picture' })).toBe(true);
    const served = await send('GET', `/api/images/${firstId}`, viewer);
    expect(served.statusCode).toBe(200);
    expect((await put(first, 'image/png')).json().imageId).toBe(firstId);

    const second = Buffer.from('ffd8ffe0706f756e6365', 'hex');
    const replaced = await put(second, 'image/jpeg');
    expect(replaced.json().imageId).not.toBe(firstId);
    expect(await t.files.isUsed(firstId, { consumers: ['part'] })).toBe(false);

    const cleared = await send('DELETE', `/api/parts/${part.id}/picture`, admin);
    expect(cleared.json().imageId).toBeNull();
    expect((await send('GET', `/api/images/${replaced.json().imageId}`, viewer)).statusCode).toBe(
      404,
    );
  });
});
