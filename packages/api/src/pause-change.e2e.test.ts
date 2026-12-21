import { Readable } from 'node:stream';
import { GCODE_KIND } from '@plastic-barrel/db';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { newToken } from './auth/tokens.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let luna: { id: string; sim: MoonrakerSim };
let versionId: string;
let mouse: string;
let body: string;
let ears: string;
let pink: string;

const FILE = ['; thumbnail end', 'M73 P0', 'G1 X1', 'M73 P40', 'M600', 'G1 X2', 'M73 P90'].join(
  '\n',
);

/** Where the file's change stands, as the reader counts it. */
const changeAt = (FILE.indexOf('M600') + 'M600\n'.length) / FILE.length;

function send(method: 'GET' | 'POST', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: operator },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const openRun = () => farm.t.runs.open(luna.id);

/** A test that failed leaves the next one a free printer all the same. */
async function freeLuna(): Promise<void> {
  const open = await openRun();
  if (open !== null) {
    if (farm.t.farm.view(luna.id)?.snapshot.job.state !== 'standby')
      luna.sim.finishPrint('complete');
    await until('the run to end', async () => (await openRun()) === null);
  }
  await farm.t.farm.clearPlates([luna.id], { userId: null, via: 'web' });
  await farm.t.farm.changeFilament(luna.id, null);
  luna.sim.setActiveSpool(1);
  await until('the first spool', () => farm.t.farm.view(luna.id)?.spool?.id === '1');
}

async function startAndPause(): Promise<string> {
  const started = await send('POST', `/api/printers/${luna.id}/print`, {
    versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
  expect(started.statusCode).toBe(202);
  const { runId } = started.json();
  await until('the run to print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  luna.sim.tick(300);
  await until('the change', async () => (await farm.t.runs.get(runId))?.atChange === true);
  return runId;
}

async function finish(runId: string): Promise<void> {
  luna.sim.resumePrint();
  await until('the run to go on', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  luna.sim.finishPrint('complete');
  await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
  await farm.t.farm.clearPlates([luna.id], { userId: null, via: 'web' });
}

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  operator = await t.login('mittens', 'mew-mew-mew');
  luna = await farm.addPrinter('Luna', {}, undefined, undefined, {
    spoolman: {
      spools: [
        {
          id: 1,
          filamentId: 11,
          material: 'PLA',
          colourHex: '777777',
          remainingG: 900,
          initialG: 1000,
        },
        {
          id: 2,
          filamentId: 12,
          material: 'PLA',
          colourHex: 'ff88aa',
          remainingG: 800,
          initialG: 1000,
        },
      ],
      activeId: 1,
    },
  });
  ({ id: pink } = await t.colours.createProfile({
    name: 'Cat PLA Pink',
    printerProfileId: farm.catTower,
    material: 'PLA',
  }));
  let part = await t.parts.create('Laser mouse');
  const first = part.roles[0]?.id ?? '';
  part = await t.parts.renameRole(part.id, first, 'body');
  part = await t.parts.addRole(part.id, 'ears');
  mouse = part.id;
  body = first;
  ears = part.roles.find((role) => role.name === 'ears')?.id ?? '';
  const plate = await t.plates.create({
    name: 'Laser mouse shells x8',
    printerProfileId: farm.catTower,
    requiredTags: [],
  });
  const stored = await t.files.put(Readable.from([Buffer.from(FILE)]), GCODE_KIND);
  const version = await t.plates.addVersion(plate.id, {
    yields: { [mouse]: 8 },
    slots: [
      { slot: 0, filamentProfileId: farm.pla, grams: 60, feed: 'pause' },
      { slot: 1, filamentProfileId: pink, grams: 45, feed: 'pause' },
    ],
    roles: [
      { partId: mouse, roleId: body, slot: 0 },
      { partId: mouse, roleId: ears, slot: 1 },
    ],
    durationS: 600,
    pauseChanges: [{ toSlot: 1, share: 0.4, position: changeAt }],
  });
  await t.database.db.transaction().execute(async (trx) => {
    await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
  });
  versionId = version.id;
});

afterEach(freeLuna);

afterAll(async () => {
  await farm?.close();
});

describe('a filament change at a pause', () => {
  it('a run pauses at its first change and says what to load', async () => {
    const runId = await startAndPause();
    const listed = (await send('GET', '/api/print-runs?open=true')).json();
    expect(listed[0].pauseChange).toMatchObject({
      index: 0,
      total: 1,
      toSlot: 1,
      profile: { name: 'Cat PLA Pink' },
      roles: ['ears'],
      grams: 45,
    });
    await finish(runId);
  });

  it('the message names the next slot’s colour of the part, in place of "print paused"', async () => {
    const runId = await startAndPause();
    const kinds = async () => (await send('GET', '/api/notifications?limit=100')).json();
    await until('the notification', async () =>
      (await kinds()).some((one: { kind: string }) => one.kind === 'filament_change_needed'),
    );
    const all: Array<{ kind: string; reason: string | null }> = await kinds();
    const said = all.find((notification) => notification.kind === 'filament_change_needed');
    expect(said?.reason).toBe('Cat PLA Pink (ears)');
    expect(all.some((notification) => notification.kind === 'print_paused')).toBe(false);
    await finish(runId);
  });

  it('a spool picked for the next slot is recorded as a change of slot 1 and put on the printer', async () => {
    const runId = await startAndPause();
    const picked = await send('POST', `/api/print-runs/${runId}/next-spool`, { spoolId: '2' });
    expect(picked.statusCode).toBe(204);
    const run = await farm.t.runs.get(runId);
    expect(run?.spoolChanges).toEqual([expect.objectContaining({ slot: 1, spoolId: '2' })]);
    await until('the spool on Luna', () => farm.t.farm.view(luna.id)?.spool?.id === '2');
    await finish(runId);
  });

  it('a kiosk screen picks the spool at the pause, and the print stays paused', async () => {
    const { t } = farm;
    const kiosk = await t.kiosks.create(
      { name: 'Rack screen', kind: 'touch', roles: ['kiosk'] },
      t.clock.now(),
    );
    const session = newToken();
    await t.kiosks.createScreenSession(
      { kioskId: kiosk.id, tokenHash: session.hash, name: null, connectedBy: 'mittens' },
      (n) => `Screen ${n}`,
      t.clock.now(),
      new Date(t.clock.now().getTime() + 24 * 3600 * 1000),
    );
    const runId = await startAndPause();
    const picked = await t.app.inject({
      method: 'POST',
      url: `/api/print-runs/${runId}/next-spool`,
      cookies: { pb_session: session.value },
      payload: { spoolId: '2' },
    });
    expect(picked.statusCode).toBe(204);
    const run = await t.runs.get(runId);
    expect(run?.spoolChanges).toEqual([expect.objectContaining({ slot: 1, spoolId: '2' })]);
    // Choosing the spool resumes nothing: the person at the printer still loads it first.
    expect(run?.state).toBe('paused');
    await finish(runId);
  });

  it('a second pick replaces the first', async () => {
    const runId = await startAndPause();
    await send('POST', `/api/print-runs/${runId}/next-spool`, { spoolId: '2' });
    const again = await send('POST', `/api/print-runs/${runId}/next-spool`, {
      manual: { material: 'PLA', colour: 'pink', remainingG: 300 },
    });
    expect(again.statusCode).toBe(204);
    const run = await farm.t.runs.get(runId);
    expect(run?.spoolChanges).toEqual([
      expect.objectContaining({ slot: 1, spoolId: null, manual: expect.anything() }),
    ]);
    await finish(runId);
  });

  it('a run that is not at a change refuses a next spool', async () => {
    const runId = await startAndPause();
    luna.sim.resumePrint();
    await until(
      'the change to pass',
      async () => (await farm.t.runs.get(runId))?.atChange === false,
    );
    expect((await farm.t.runs.get(runId))?.changesPassed).toBe(1);
    const late = await send('POST', `/api/print-runs/${runId}/next-spool`, { spoolId: '2' });
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe('not_at_change');
    luna.sim.finishPrint('complete');
    await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    await farm.t.farm.clearPlates([luna.id], { userId: null, via: 'web' });
  });

  it('a spool changed after the change counts for the slot printing', async () => {
    const runId = await startAndPause();
    luna.sim.resumePrint();
    await until(
      'the change to pass',
      async () => (await farm.t.runs.get(runId))?.changesPassed === 1,
    );
    luna.sim.setActiveSpool(2);
    await until('the change of spool', async () => {
      const changes = (await farm.t.runs.get(runId))?.spoolChanges ?? [];
      return changes.some((change) => change.spoolId === '2');
    });
    const run = await farm.t.runs.get(runId);
    expect(run?.spoolChanges.at(-1)?.slot).toBe(1);
    luna.sim.finishPrint('complete');
    await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    await farm.t.farm.clearPlates([luna.id], { userId: null, via: 'web' });
  });

  it('a run that ended says nothing of its change and takes no spool', async () => {
    const runId = await startAndPause();
    luna.sim.finishPrint('complete');
    await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    expect((await send('GET', `/api/print-runs/${runId}`)).json().pauseChange).toBeNull();
    const late = await send('POST', `/api/print-runs/${runId}/next-spool`, { spoolId: '2' });
    expect(late.statusCode).toBe(409);
  });

  it('a person says a pause is no change: it stops asking, and the change stays ahead', async () => {
    const runId = await startAndPause();
    const said = await send('POST', `/api/print-runs/${runId}/not-a-change`);
    expect(said.statusCode).toBe(204);
    await farm.t.hooks.runChanged.promise({ runId, printerId: luna.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await farm.t.runs.get(runId)).toMatchObject({ atChange: false, changesPassed: 0 });
    expect((await send('GET', `/api/print-runs/${runId}`)).json().pauseChange).toBeNull();
    luna.sim.resumePrint();
    await until(
      'the print to go on',
      async () => (await farm.t.runs.get(runId))?.state === 'printing',
    );
    expect((await farm.t.runs.get(runId))?.changesPassed).toBe(0);
    const late = await send('POST', `/api/print-runs/${runId}/not-a-change`);
    expect(late.statusCode).toBe(409);
  });

  it('a runout remembered across a restart stays a runout, though the printer no longer says', async () => {
    const remembered = vi.spyOn(farm.t.farm, 'pauseCause').mockReturnValue('runout');
    try {
      const started = await send('POST', `/api/printers/${luna.id}/print`, {
        versionId,
        spool: null,
        overrideBlock: false,
        power: 'wait',
      });
      const { runId } = started.json();
      await until('printing', async () => (await farm.t.runs.get(runId))?.state === 'printing');
      luna.sim.tick(300);
      await until('the pause', async () => (await farm.t.runs.get(runId))?.state === 'paused');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await farm.t.runs.get(runId))?.atChange).toBe(false);
      luna.sim.resumePrint();
    } finally {
      remembered.mockRestore();
    }
  });

  it('a person resumes the print from the manager, and the log names them', async () => {
    const runId = await startAndPause();
    const resumed = await send('POST', `/api/printers/${luna.id}/resume`);
    expect(resumed.statusCode).toBe(204);
    await until(
      'the change to pass',
      async () => (await farm.t.runs.get(runId))?.changesPassed === 1,
    );
    expect(farm.t.farm.view(luna.id)?.snapshot.job.state).toBe('printing');
    const log = await farm.t.printerLog.list(luna.id, { limit: 20 });
    expect(log).toContainEqual(
      expect.objectContaining({ condition: 'print_resumed', subject: 'mittens' }),
    );
    const again = await send('POST', `/api/printers/${luna.id}/resume`);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('not_paused');
  });

  it('a person who may only start prints resumes only a pause at a change', async () => {
    await farm.t.accounts.createRole('starter', {
      labels: { en: 'Starter' },
      permissions: ['prints.start', 'printers.view'],
    });
    await farm.t.createUser('socks', 'mew-mew-mew', ['starter']);
    const starter = await farm.t.login('socks', 'mew-mew-mew');
    const started = await send('POST', `/api/printers/${luna.id}/print`, {
      versionId,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    const { runId } = started.json();
    await until('printing', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    luna.sim.tick(230);
    luna.sim.setFilament(false);
    await until('the pause', async () => (await openRun())?.state === 'paused');
    const refused = await farm.t.app.inject({
      method: 'POST',
      url: `/api/printers/${luna.id}/resume`,
      cookies: { pb_session: starter },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('not_at_change');
    expect(farm.t.farm.view(luna.id)?.snapshot.job.state).toBe('paused');
    luna.sim.setFilament(true);
    luna.sim.resumePrint();
  });

  it('a runout pause stays a runout', async () => {
    const started = await send('POST', `/api/printers/${luna.id}/print`, {
      versionId,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    const { runId } = started.json();
    await until(
      'the run to print',
      async () => (await farm.t.runs.get(runId))?.state === 'printing',
    );
    luna.sim.tick(230);
    luna.sim.setFilament(false);
    await until('the pause', async () => (await openRun())?.state === 'paused');
    expect((await openRun())?.atChange).toBe(false);
    luna.sim.setFilament(true);
    await finish(runId);
  });
});
