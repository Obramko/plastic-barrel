import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { PROJECT_KIND } from '@plastic-barrel/db';
import { box, save } from '@plastic-barrel/fill/testing';
import { openProject } from 'platenest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/** Filling beds on the server, with the real process that computes (fill the plate design 3, 7). */

let t: TestApp;
let whiskers: string;
let mittens: string;
let purrs: string;
let viewer: string;
let tower: string;
let bracket: { plateId: string; versionId: string };
let bare: { plateId: string; versionId: string };

function call(method: 'GET' | 'POST', url: string, payload?: object, session = whiskers) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'whiskers-pass', ['admin']);
  await t.createUser('mittens', 'mittens-pass', ['admin']);
  await t.createUser('socks', 'socks-pass', ['viewer']);
  whiskers = await t.login('whiskers', 'whiskers-pass');
  mittens = await t.login('mittens', 'mittens-pass');
  await t.createUser('purrs', 'purrs-pass', ['admin']);
  purrs = await t.login('purrs', 'purrs-pass');
  viewer = await t.login('socks', 'socks-pass');
  // The farm knows a smaller bed than the project's 200 × 200 mm.
  const bed = { polygon: rectangleBed(100, 100), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  tower = (
    await t.models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 0.4',
      nozzleDiameters: [0.6],
    })
  ).id;
  const part = (await t.parts.create('Bracket')).id;
  const pla = await t.colours.createProfile({
    name: 'Cat PLA',
    printerProfileId: tower,
    material: 'PLA',
  });
  const plate = async (name: string) => {
    const { id } = await t.plates.create({ name, printerProfileId: tower, requiredTags: [] });
    const version = await t.plates.addVersion(id, {
      yields: { [part]: 1 },
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 10 }],
    });
    return { plateId: id, versionId: version.id };
  };
  bracket = await plate('Bracket');
  bare = await plate('Scratching post');
  const project = await t.files.put(
    Readable.from([Buffer.from(save({ meshes: { bracket: box(40, 20) } }))]),
    PROJECT_KIND,
  );
  await t.versionProjects.attach(
    bracket.versionId,
    project.sha256,
    {
      plateIndex: 1,
      slicer: { name: 'OrcaSlicer', version: '2.5.4', checked: true },
      objectSettings: [],
      differences: [],
    },
    null,
    t.clock.now(),
  );
});

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await t.settings.setFarm({ fillComputeAt: 'choose' }, t.clock.now());
});

const body = (change: object = {}) => ({
  versionId: bracket.versionId,
  groups: [{ items: [{ part: 0, count: 1 }] }],
  counts: [1, 5],
  most: false,
  spacing: 2,
  printers: [{ printerProfileId: tower, versionId: bracket.versionId }],
  ...change,
});

const ended = (id: string, session = whiskers) =>
  vi.waitFor(
    async () => {
      const job = (await call('GET', `/api/fills/${id}`, undefined, session)).json();
      if (job.state === 'waiting' || job.state === 'running') throw new Error(job.state);
      return job;
    },
    { timeout: 30_000, interval: 50 },
  );

describe('fills API', { timeout: 60_000 }, () => {
  it('finds beds on the server and gives the project of them', async () => {
    const started = await call('POST', '/api/fills', body());
    expect(started.statusCode).toBe(200);
    const { id } = started.json();
    const job = await ended(id);
    expect(job).toMatchObject({
      state: 'ended',
      problem: null,
      plateId: bracket.plateId,
      request: { counts: [1, 5], printers: [{ printerProfileId: tower }] },
      projects: [
        {
          state: 'ended',
          problem: null,
          refusal: null,
          dense: true,
          most: 5,
          bed: { width: 100, depth: 100, offset: [0, 0] },
          beds: [{ count: 1 }, { count: 5 }],
        },
      ],
    });
    expect(job.projects[0].beds[1].placements).toHaveLength(5);

    const file = await call('GET', `/api/fills/${id}/projects/0?name=Bracket%202&counts=1,5`);
    expect(file.statusCode).toBe(200);
    expect(decodeURIComponent(String(file.headers['content-disposition']))).toContain(
      'Bracket 2 Cat Tower 0.4.3mf',
    );
    const { plates } = openProject(file.rawPayload);
    expect(plates.map(({ parts }) => parts.map(({ copies }) => copies))).toEqual([[1], [5]]);
    expect(plates[1]?.name).toBe('Bracket 2 ×5 – Cat Tower 0.4');
    const objects = (payload: Buffer) => {
      const model = new TextDecoder().decode(openProject(payload).files['3D/3dmodel.model']);
      return [...model.matchAll(/<object /g)].length;
    };
    expect(objects(file.rawPayload)).toBe(6);
    const instances = await call(
      'GET',
      `/api/fills/${id}/projects/0?name=Bracket&counts=1,5&as=instances`,
    );
    expect(objects(instances.rawPayload)).toBe(1);

    const names = ['Paw "left" & <right>'];
    const renamed = await call('POST', '/api/fills', body({ names }));
    expect(renamed.json()).toMatchObject({ id, state: 'ended', request: { names } });
    const named = await call('GET', `/api/fills/${id}/projects/0?name=Paw&counts=5`);
    expect(openProject(named.rawPayload).plates[0]?.parts[0]?.name).toBe(names[0]);

    const missing = await call('GET', `/api/fills/${id}/projects/0?name=Bracket&counts=6`);
    expect([missing.statusCode, missing.json().code]).toEqual([404, 'fill_bed_not_found']);
    expect((await call('GET', `/api/fills/${id}/projects/1?name=B&counts=1`)).statusCode).toBe(404);
  });

  it('fills the bed of a printer without settings', async () => {
    const printers = [{ printerProfileId: tower, versionId: null }];
    const { id } = (await call('POST', '/api/fills', body({ printers }))).json();
    const job = await ended(id);
    expect(job).toMatchObject({
      state: 'ended',
      request: { printers },
      projects: [{ versionId: null, problem: null, most: 5, bed: { width: 100, offset: [0, 0] } }],
    });
    expect(job.request.printers).toEqual(printers);
    const file = await call('GET', `/api/fills/${id}/projects/0?name=Bracket&counts=5`);
    const { settings } = openProject(file.rawPayload);
    expect(settings).toMatchObject({
      printable_area: ['0x0', '100x0', '100x100', '0x100'],
      nozzle_diameter: ['0.6'],
    });
    expect(settings).not.toHaveProperty('layer_height');
    const { problem: _, ...found } = job.projects[0];
    const taken = await call('POST', '/api/fills', body({ printers, found: [found] }), purrs);
    expect(taken.json()).toMatchObject({ state: 'ended', projects: [{ beds: found.beds }] });
  });

  it('goes on from what was found elsewhere, and rests when it is paused', async () => {
    const { id } = (await call('POST', '/api/fills', body())).json();
    const { problem: _, ...found } = (await ended(id)).projects[0];
    const asks = (change: object) => call('POST', '/api/fills', body(change), purrs);
    // As if the browser of another person had found it.
    const taken = await asks({ found: [found] });
    expect(taken.json()).toMatchObject({ state: 'ended', projects: [{ beds: found.beds }] });
    const pause = (session: string) =>
      call('POST', `/api/fills/${taken.json().id}/pause`, undefined, session);
    expect((await pause(purrs)).json()).toEqual(taken.json());
    expect((await pause(mittens)).statusCode).toBe(404);
    const [bed] = found.beds;
    for (const wrong of [
      { ...found, beds: [{ ...bed, count: 2 }] },
      { ...found, group: 1 },
      { ...found, versionId: bare.versionId },
    ]) {
      const refused = await asks({ found: [wrong] });
      expect([refused.statusCode, refused.json().code]).toEqual([400, 'invalid_request']);
    }
  });

  it('gives the person their job for a plate, and nobody else', async () => {
    const { id } = (await call('POST', '/api/fills', body())).json();
    const latest = (session: string) =>
      call('GET', `/api/fills?plateId=${bracket.plateId}`, undefined, session);
    expect((await latest(whiskers)).json()).toMatchObject({ computeAt: 'choose', job: { id } });
    expect((await latest(mittens)).json()).toEqual({ computeAt: 'choose', job: null });
    expect((await latest(viewer)).statusCode).toBe(403);
    for (const [method, url] of [
      ['GET', `/api/fills/${id}`],
      ['POST', `/api/fills/${id}/stop`],
      ['POST', `/api/fills/${id}/more`],
      ['GET', `/api/fills/${id}/projects/0?name=Bracket&counts=1`],
    ] as const) {
      const answer = await call(method, url, method === 'POST' ? {} : undefined, mittens);
      expect([url, answer.statusCode, answer.json().code]).toEqual([
        url,
        404,
        'fill_job_not_found',
      ]);
    }
  });

  it('stops a search and goes on with it', async () => {
    const { id } = (await call('POST', '/api/fills', body({ most: true }))).json();
    const stopped = await call('POST', `/api/fills/${id}/stop`, { project: 0 });
    expect(stopped.json().projects[0].state).toBe('stopped');
    await ended(id);
    const more = await call('POST', `/api/fills/${id}/more`, {});
    expect(more.json().state).toBe('waiting');
    expect((await call('POST', `/api/fills/${id}/more`, { project: 7 })).statusCode).toBe(404);
    await call('POST', `/api/fills/${id}/stop`, {});
    await ended(id);
  });

  it('starts nothing when the farm computes in the browser', async () => {
    await t.settings.setFarm({ fillComputeAt: 'browser' }, t.clock.now());
    const answer = await call('POST', '/api/fills', body());
    expect([answer.statusCode, answer.json().code]).toEqual([403, 'fill_in_browser_only']);
    const latest = await call('GET', `/api/fills?plateId=${bracket.plateId}`);
    expect(latest.json().computeAt).toBe('browser');
  });

  it('refuses what it cannot compute', async () => {
    const code = async (change: object) => {
      const answer = await call('POST', '/api/fills', body(change));
      return [answer.statusCode, answer.json().code];
    };
    expect(await code({ versionId: randomUUID() })).toEqual([404, 'version_not_found']);
    expect(await code({ versionId: bare.versionId })).toEqual([404, 'project_not_found']);
    const printer = { printerProfileId: randomUUID(), versionId: bracket.versionId };
    expect(await code({ printers: [printer] })).toEqual([400, 'unknown_profile']);
    expect(await code({ counts: [0] })).toEqual([400, 'invalid_request']);
    const groups = Array.from({ length: 51 }, () => body().groups[0]);
    const printers = [body().printers[0], body().printers[0]];
    expect(await code({ groups, printers })).toEqual([400, 'invalid_request']);
    expect((await call('POST', '/api/fills', body(), viewer)).statusCode).toBe(403);
  });

  it('a printer whose file has no project says so, and the others are filled', async () => {
    const printers = [
      { printerProfileId: tower, versionId: bare.versionId },
      { printerProfileId: tower, versionId: bracket.versionId },
    ];
    const { id } = (await call('POST', '/api/fills', body({ printers }))).json();
    const job = await ended(id);
    expect(job.projects.map((each: { problem: string }) => each.problem)).toEqual(['gone', null]);
    expect(job.projects[1].most).toBe(5);
  });
});
