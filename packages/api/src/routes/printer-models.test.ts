import { circleBed, rectangleBed, sha256Hex } from '@plastic-barrel/core';
import { FILE_GRACE_MS } from '@plastic-barrel/db';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000004', 'hex');

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const mittens = {
  vendor: 'Whiskers Works',
  name: 'Mittens 220',
  variants: ['0.4', '0.6'],
  bed: { polygon: rectangleBed(220, 215), maxHeight: 250 },
};

async function createModel(body: object = mittens) {
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/printer-models',
    cookies: { pb_session: admin },
    payload: body,
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

describe('printer model routes', () => {
  it('adds a model by hand and describes its bed', async () => {
    const model = await createModel();
    expect(model).toMatchObject({
      vendor: 'Whiskers Works',
      name: 'Mittens 220',
      technology: 'fff',
      variants: ['0.4', '0.6'],
      bed: { shape: 'rectangle', width: 220, depth: 215, originX: 0, maxHeight: 250, exclude: [] },
      imageId: null,
      source: null,
      printerCount: 0,
    });
    const delta = await createModel({
      vendor: 'Whiskers Works',
      name: 'Tabby Delta',
      bed: { polygon: circleBed(180), maxHeight: 300 },
    });
    expect(delta.bed).toMatchObject({ shape: 'circle', originX: -90 });

    const list = await t.app.inject({
      method: 'GET',
      url: '/api/printer-models',
      cookies: { pb_session: viewer },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().map((m: { name: string }) => m.name)).toEqual([
      'Mittens 220',
      'Tabby Delta',
    ]);
  });

  it('lets only printers.manage change models', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/printer-models',
      cookies: { pb_session: viewer },
      payload: mittens,
    });
    expect(response.statusCode).toBe(403);
  });

  it('refuses a bed of fewer than three points', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/printer-models',
      cookies: { pb_session: admin },
      payload: {
        ...mittens,
        bed: {
          polygon: [
            [0, 0],
            [1, 1],
          ],
          maxHeight: 100,
        },
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });

  it('adds, changes and deletes profiles, and refuses deleting one in use', async () => {
    const model = await createModel({ ...mittens, name: 'Socks 300' });
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printer-profiles',
      cookies: { pb_session: admin },
      payload: { modelId: model.id, name: 'Socks 0.4', variant: '0.4', nozzleDiameters: [0.4] },
    });
    expect(created.statusCode).toBe(201);
    const profile = created.json();
    expect(profile).toMatchObject({ modelId: model.id, bed: null, printerCount: 0 });

    const own = await t.app.inject({
      method: 'PATCH',
      url: `/api/printer-profiles/${profile.id}`,
      cookies: { pb_session: admin },
      payload: { bed: { polygon: rectangleBed(200, 200), maxHeight: 240 }, gcodeFlavor: 'klipper' },
    });
    expect(own.json()).toMatchObject({
      gcodeFlavor: 'klipper',
      bed: { shape: 'rectangle', width: 200, maxHeight: 240 },
    });

    const printer = await t.printers.create({
      name: 'Socks',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: null,
      profileId: profile.id,
    });
    for (const url of [`/api/printer-profiles/${profile.id}`, `/api/printer-models/${model.id}`]) {
      const refused = await t.app.inject({ method: 'DELETE', url, cookies: { pb_session: admin } });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error).toContain('Socks');
    }
    await t.printers.update(printer.id, { profileId: null });
    const deleted = await t.app.inject({
      method: 'DELETE',
      url: `/api/printer-models/${model.id}`,
      cookies: { pb_session: admin },
    });
    expect(deleted.statusCode).toBe(204);
    const gone = await t.app.inject({
      method: 'PATCH',
      url: `/api/printer-profiles/${profile.id}`,
      cookies: { pb_session: admin },
      payload: { name: 'x' },
    });
    expect(gone.json().code).toBe('profile_not_found');
  });

  it('moves the printers to a replacement when it deletes a profile in use', async () => {
    const model = await createModel({ ...mittens, name: 'Pounce 250' });
    const profile = async (name: string, modelId = model.id) => {
      const created = await t.app.inject({
        method: 'POST',
        url: '/api/printer-profiles',
        cookies: { pb_session: admin },
        payload: { modelId, name },
      });
      return created.json().id as string;
    };
    const old = await profile('Pounce 0.4');
    const replacement = await profile('Pounce 0.6');
    const foreign = await profile('Mittens 0.4', (await createModel()).id);
    const added = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Pounce', baseUrl: 'http://127.0.0.1:9', apiKey: null, profileId: old },
    });
    expect(added.statusCode).toBe(201);
    const printer = added.json();
    const remove = (query = '') =>
      t.app.inject({
        method: 'DELETE',
        url: `/api/printer-profiles/${old}${query}`,
        cookies: { pb_session: admin },
      });

    const inUse = await remove();
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json()).toMatchObject({ code: 'profile_in_use' });
    expect(inUse.json().error).toContain('Pounce');
    expect(inUse.json().error).toContain('replacementProfileId');
    const wrongModel = await remove(`?replacementProfileId=${foreign}`);
    expect(wrongModel.statusCode).toBe(400);
    expect(wrongModel.json().code).toBe('invalid_replacement');
    const unknown = await remove('?replacementProfileId=00000000-0000-4000-8000-000000000000');
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_profile');

    // A delete that fails after the printers moved leaves them where they were.
    const { db } = t.database;
    await sql`create function refuse_delete() returns trigger language plpgsql as
      $$ begin raise exception 'refused by the test'; end $$`.execute(db);
    await sql`create trigger refuse_delete before delete on printer_profiles
      for each row execute function refuse_delete()`.execute(db);
    try {
      expect((await remove(`?replacementProfileId=${replacement}`)).statusCode).toBe(500);
    } finally {
      await sql`drop trigger refuse_delete on printer_profiles`.execute(db);
      await sql`drop function refuse_delete`.execute(db);
    }
    expect((await t.printers.get(printer.id))?.profileId).toBe(old);

    expect((await remove(`?replacementProfileId=${replacement}`)).statusCode).toBe(204);
    expect((await t.printers.get(printer.id))?.profileId).toBe(replacement);
    expect(t.farm.view(printer.id)?.profileId).toBe(replacement);
  });

  it('takes a profile’s mode and refuses a new mode once plates use it', async () => {
    const model = await createModel({ ...mittens, name: 'Cat Tower 500' });
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printer-profiles',
      cookies: { pb_session: admin },
      payload: { modelId: model.id, name: 'Cat Tower 500 COPY MODE 0.4 nozzle', mode: 'copy' },
    });
    expect(created.statusCode).toBe(201);
    const profile = created.json();
    expect(profile.mode).toBe('copy');
    const printer = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: {
        name: 'Tiger',
        baseUrl: 'http://127.0.0.1:9',
        apiKey: null,
        profileId: profile.id,
      },
    });
    expect(printer.statusCode).toBe(400);
    expect(printer.json().code).toBe('mode_profile');
    await sql`insert into plates (name, printer_profile_id)
      values ('Laser mice', ${profile.id})`.execute(t.database.db);
    const changed = await t.app.inject({
      method: 'PATCH',
      url: `/api/printer-profiles/${profile.id}`,
      cookies: { pb_session: admin },
      payload: { mode: 'single' },
    });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().code).toBe('profile_has_plates');
  });

  it('refuses a profile for an unknown model', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/printer-profiles',
      cookies: { pb_session: admin },
      payload: { modelId: '00000000-0000-4000-8000-000000000000', name: 'Ghost' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('unknown_model');
  });

  it('takes a picture for a model and serves it with an immutable cache', async () => {
    const model = await createModel({ ...mittens, name: 'Ginger 180' });
    const uploaded = await t.app.inject({
      method: 'PUT',
      url: `/api/printer-models/${model.id}/image`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/png' },
      payload: PNG,
    });
    expect(uploaded.statusCode).toBe(200);
    const { imageId } = uploaded.json();
    expect(imageId).toMatch(/^[0-9a-f]{64}$/);

    const image = await t.app.inject({
      method: 'GET',
      url: `/api/images/${imageId}`,
      cookies: { pb_session: viewer },
    });
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(image.rawPayload.equals(PNG)).toBe(true);
    expect(image.headers.etag).toBe(`"${imageId}"`);
    const cached = await t.app.inject({
      method: 'GET',
      url: `/api/images/${imageId}`,
      cookies: { pb_session: viewer },
      headers: { 'if-none-match': `"${imageId}"` },
    });
    expect(cached.statusCode).toBe(304);

    const missing = await t.app.inject({
      method: 'GET',
      url: `/api/images/${'0'.repeat(64)}`,
      cookies: { pb_session: viewer },
    });
    expect(missing.json().code).toBe('image_not_found');
    const anonymous = await t.app.inject({ method: 'GET', url: `/api/images/${imageId}` });
    expect(anonymous.statusCode).toBe(401);

    // The picture is released with the model's use of it and goes once the grace has passed.
    t.clock.advance(FILE_GRACE_MS + 1000);
    const removed = await t.app.inject({
      method: 'DELETE',
      url: `/api/printer-models/${model.id}/image`,
      cookies: { pb_session: admin },
    });
    expect(removed.json().imageId).toBeNull();
    expect(await t.files.stat(imageId)).toBeNull();
    const gone = await t.app.inject({
      method: 'GET',
      url: `/api/images/${imageId}`,
      cookies: { pb_session: viewer },
    });
    expect(gone.statusCode).toBe(404);
  });

  it('takes a picture from a multipart form', async () => {
    const model = await createModel({ ...mittens, name: 'Ginger 190' });
    const boundary = 'cat-boundary';
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="ginger.png"\r\n` +
          'content-type: image/png\r\n\r\n',
      ),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const uploaded = await t.app.inject({
      method: 'PUT',
      url: `/api/printer-models/${model.id}/image`,
      cookies: { pb_session: admin },
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(uploaded.statusCode).toBe(200);
    const image = await t.app.inject({
      method: 'GET',
      url: `/api/images/${uploaded.json().imageId}`,
      cookies: { pb_session: viewer },
    });
    expect(image.rawPayload.equals(PNG)).toBe(true);
  });

  it('answers 404 to a model that does not exist and keeps nothing attached', async () => {
    const response = await t.app.inject({
      method: 'PUT',
      url: '/api/printer-models/00000000-0000-4000-8000-000000000000/image',
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/png' },
      payload: Buffer.concat([PNG, Buffer.from('nobody')]),
    });
    expect(response.statusCode).toBe(404);
  });

  it('does not serve a stored file that no model or printer shows', async () => {
    const printer = await t.printers.create({
      name: 'Cfg cat',
      adapter: 'moonraker',
      baseUrl: 'http://cfg.local',
      apiKey: null,
    });
    const content = '[printer]\nkinematics: cartesian\n';
    const sha256 = await sha256Hex(content);
    await t.configBackups.save(
      printer.id,
      t.clock.now(),
      [
        {
          path: 'printer.cfg',
          sha256,
          content,
          sizeBytes: content.length,
          modifiedAt: t.clock.now(),
        },
      ],
      5,
    );
    expect(await t.files.stat(sha256)).not.toBeNull();
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/images/${sha256}`,
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('image_not_found');
  });

  it('answers 410 when the bytes of a shown picture are gone', async () => {
    const model = await createModel({ ...mittens, name: 'Ginger 195' });
    const bytes = Buffer.concat([PNG, Buffer.from('lost')]);
    const uploaded = await t.app.inject({
      method: 'PUT',
      url: `/api/printer-models/${model.id}/image`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/png' },
      payload: bytes,
    });
    const { imageId } = uploaded.json();
    await t.disk.delete(imageId);
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/images/${imageId}`,
      cookies: { pb_session: viewer },
    });
    expect(response.statusCode).toBe(410);
    expect(response.json().code).toBe('file_missing');
    expect(response.headers['cache-control'] ?? '').not.toMatch(/immutable/);
  });

  it('refuses a file that only claims to be a picture', async () => {
    const model = await createModel({ ...mittens, name: 'Luna 200' });
    const response = await t.app.inject({
      method: 'PUT',
      url: `/api/printer-models/${model.id}/image`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from('<svg onload="alert(1)"/>'),
    });
    expect(response.statusCode).toBe(415);
    expect(response.json().code).toBe('file_type_not_allowed');
    expect((await t.models.getModel(model.id))?.imageId).toBeNull();
    const gif = await t.app.inject({
      method: 'PUT',
      url: `/api/printer-models/${model.id}/image`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/gif' },
      payload: Buffer.from('GIF89a'),
    });
    expect(gif.statusCode).toBe(415);
  });

  it('refuses a picture over 5 MB', async () => {
    const model = await createModel({ ...mittens, name: 'Luna 210' });
    const response = await t.app.inject({
      method: 'PUT',
      url: `/api/printer-models/${model.id}/image`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/png' },
      payload: Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().code).toBe('file_too_large');
    expect((await t.models.getModel(model.id))?.imageId).toBeNull();
  });
});
