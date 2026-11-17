import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MoonrakerDispatcher } from './dispatcher.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * The preparation spec end to end on the simulator: Tiger prints a plate sliced for 220 °C and runs
 * out; its macro switches the nozzle off. Ann answers "I'm going": Tiger's light goes on and its
 * nozzle heats to 220. She takes it back: the nozzle goes back to 0 and the light off.
 */

let farm: PrintFarm;
let tiger: string;
let sim: MoonrakerSim;
let dispatcher: MoonrakerDispatcher;

const NEVER = new AbortController().signal;
let extensionToken: string;

/** What Ann's chat is told about Tiger in the visit message feed. */
async function tigerInAnnsMessage(): Promise<{ action: string; nozzleC: number | null } | null> {
  const response = await farm.t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-messages?channel=telegram',
    headers: { authorization: `Bearer ${extensionToken}` },
  });
  expect(response.statusCode).toBe(200);
  const messages = response.json() as Array<{
    address: string;
    printers: Array<{ id: string; action: string; nozzleC: number | null }>;
  }>;
  const printer = messages
    .filter((message) => message.address === '4001')
    .flatMap((message) => message.printers)
    .find((candidate) => candidate.id === tiger);
  return printer === undefined ? null : { action: printer.action, nozzleC: printer.nozzleC };
}
const view = () => farm.t.farm.view(tiger);
const nozzle = () => view()?.snapshot.heaters.find((heater) => heater.id === 'extruder');

async function heaterRows() {
  return farm.t.bookStore.database
    .selectFrom('heater_actions')
    .select(['purpose', 'heater', 'found_c', 'set_c'])
    .where('printer_id', '=', tiger)
    .where('purpose', 'in', ['visit_prep', 'take_back'])
    .orderBy('set_at')
    .execute();
}

/** Moves the light timers in steps, letting the commands reach the simulator. */
async function advance(ms: number, step = 5_000): Promise<void> {
  for (let left = ms; left >= 0; left -= step) {
    await farm.t.lightSchedule.advance(Math.min(step, left));
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (left === 0) break;
  }
}

beforeAll(async () => {
  farm = await printFarm({ printWriteHosts: ['127.0.0.1'] });
  const { t } = farm;
  ({ id: tiger, sim } = await farm.addPrinter(
    'Tiger',
    {},
    undefined,
    (s) => {
      s.setPauseMacroHeaterOff(true);
      s.setFilament(true);
    },
    { lights: { pins: { case_light: { pwm: false } } } },
  ));
  await t.lights.setDescriptors('printer', tiger, [
    {
      name: 'Head',
      kind: 'klipper_pin',
      params: { pin: 'case_light' },
      cameras: [],
      disabled: false,
      tuning: {},
    },
  ]);
  await t.lightService.reload();
  await advance(0);
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const ann = await t.createUser('ann', 'mew-mew-mew', ['operator']);
  const farmId = (await t.locations.list())[0]?.id ?? '';
  // Ann is on shift all day; the clock stands on a Monday.
  await t.schedules.setPersonSchedule(
    ann.id,
    farmId,
    [{ day: 1, from: '00:00', to: '23:59' }],
    t.clock.now(),
  );
  const admin = await t.login('whiskers', 'purr-purr');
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
    cookies: { pb_session: await t.login('ann', 'mew-mew-mew') },
    payload: { channel: 'telegram' },
  });
  const linked = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extensionToken}` },
    payload: { channel: 'telegram', address: '4001', code: code.json().code, chatKind: 'private' },
  });
  expect(linked.statusCode).toBe(200);
  const set = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    // The light of a camera stays off; only the visit's switch lights Tiger.
    payload: { visitNozzleHeat: 'on', lightAuto: 'off' },
  });
  expect(set.statusCode).toBe(200);
  ({ dispatcher } = farm.services());
});

afterAll(async () => {
  await farm?.close();
});

/** Tiger prints the plate, whose file says 220 °C, at the 230 °C it was given, and runs out. */
async function printAndRunOut(): Promise<void> {
  const plate = await farm.plateOf('Laser mouse x6');
  await farm.t.bookStore.database
    .updateTable('plate_version_slots')
    .set({ nozzle_c: 220 })
    .where('version_id', '=', plate.versionId)
    .execute();
  // The file goes onto Tiger through the farm, so the print started on Tiger is of that version.
  await dispatcher.openRun(tiger, plate, {
    allocation: { kind: 'batches', lines: [] },
    slots: [],
    startedBy: null,
    overrides: { block: null, overBudget: false },
  });
  await dispatcher.uploadPlate(tiger, plate, NEVER);
  const path = (await farm.t.runs.open(tiger))?.path ?? '';
  await dispatcher.endRun(tiger, 'cancelled', 'started on the printer instead');
  sim.startPrint(path);
  sim.setStatus({ extruder: { target: 230 } });
  await until('the run of the version', async () => {
    const run = await farm.t.runs.open(tiger);
    return run?.versionId === plate.versionId && run.state === 'printing';
  });
  // Twenty minutes of printing; the check confirmed when Tiger was added started a preparation,
  // which ends ten minutes after it.
  await advance(20 * 60_000, 60_000);
  sim.setFilament(false);
  await until('the runout pause', () => view()?.pauseCause === 'runout' && nozzle()?.target === 0);
}

describe('getting Tiger ready for Ann', () => {
  it("lights Tiger and heats its nozzle to the file's 220 °C, and takes it all back", async () => {
    await printAndRunOut();
    const annSession = await farm.t.login('ann', 'mew-mew-mew');
    expect(sim.light('case_light')).toBe(0);

    const going = await farm.t.app.inject({
      method: 'POST',
      url: '/api/visit/on-my-way',
      cookies: { pb_session: annSession },
    });
    expect(going.statusCode).toBe(200);
    await advance(0);
    await until('the light on', () => sim.light('case_light') === 1);
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    expect(sim.sentScripts).toContain('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=220');
    expect(sim.sentScripts.some((script) => script.includes('TURN_OFF_HEATERS'))).toBe(false);
    expect(await tigerInAnnsMessage()).toEqual({ action: 'spool_change', nozzleC: 220 });

    farm.t.clock.advance(3 * 60_000);
    const cancel = await farm.t.app.inject({
      method: 'DELETE',
      url: '/api/visit/on-my-way',
      cookies: { pb_session: annSession },
    });
    expect(cancel.statusCode).toBe(204);
    await until('the nozzle back at 0', () => nozzle()?.target === 0);
    expect((await tigerInAnnsMessage())?.nozzleC ?? null).toBeNull();
    await advance(30_000);
    await until('the light off', () => sim.light('case_light') === 0);
    expect(await heaterRows()).toEqual([
      { purpose: 'visit_prep', heater: 'extruder', found_c: '0', set_c: '220' },
      { purpose: 'take_back', heater: 'extruder', found_c: '220', set_c: '0' },
    ]);
  });
});
