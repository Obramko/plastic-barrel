import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let admin: string;
let manager: string;
let tiger: { id: string; sim: MoonrakerSim };

const call = (
  method: 'GET' | 'POST',
  path: string,
  payload?: Record<string, unknown>,
  session = admin,
) =>
  farm.t.app.inject({
    method,
    url: `/api/printers/${tiger.id}/${path}`,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
const send = (line: string) => call('POST', 'console', { line });
const view = () => farm.t.farm.view(tiger.id);
const consoleLog = async () =>
  ((await call('GET', 'log')).json() as Array<{ condition: string }>).filter(
    (entry) => entry.condition === 'console',
  );

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('ada', 'purr-purr-purr', ['admin']);
  await farm.t.createUser('mia', 'purr-purr-purr', ['manager']);
  admin = await farm.t.login('ada', 'purr-purr-purr');
  manager = await farm.t.login('mia', 'purr-purr-purr');
  tiger = await farm.addPrinter('Tiger', {}, undefined, (sim) =>
    sim.addMacros({ PURGE: {}, M117: {} }),
  );
}, 60_000);

afterAll(async () => {
  await farm?.close();
});

describe('the console of a printer', () => {
  it('is an administrator’s alone', async () => {
    expect((await call('GET', 'console', undefined, manager)).statusCode).toBe(403);
    expect((await call('POST', 'console', { line: 'M105' }, manager)).statusCode).toBe(403);
    expect((await call('GET', 'console/commands', undefined, manager)).statusCode).toBe(403);
    expect(tiger.sim.sentScripts).toEqual([]);
  });

  it('shows what every program sent and the printer said, then only what is new', async () => {
    tiger.sim.noteCommand('BED_MESH_CLEAR');
    expect((await send('STATUS')).statusCode).toBe(204);
    const first = (await call('GET', 'console')).json();
    expect(first).toMatchObject({ reset: true, online: true, running: null, refusal: null });
    expect(
      first.lines.map((line: { kind: string; text: string }) => [line.kind, line.text]),
    ).toEqual([
      ['command', 'BED_MESH_CLEAR'],
      ['command', 'STATUS'],
      ['response', '// Klipper state: Ready'],
    ]);
    const since = first.lines.at(-1).time;
    expect((await call('GET', `console?since=${since}`)).json()).toMatchObject({
      reset: false,
      lines: [],
    });
    // More than the few lines it asks for first: nothing is lost.
    for (let i = 0; i < 80; i++) tiger.sim.emitConsole(`// meow ${i}`);
    const next = (await call('GET', `console?since=${since}`)).json();
    expect([next.reset, next.lines.length]).toEqual([false, 80]);
    tiger.sim.clearGcodeStore();
    tiger.sim.emitConsole('// back');
    const after = (await call('GET', `console?since=${since}`)).json();
    expect([after.reset, after.lines.length]).toEqual([true, 1]);
  });

  it('leaves an auto printer in auto after a question and takes it for anything else', async () => {
    await farm.t.farm.setMode(tiger.id, 'auto');
    await send('M105');
    expect((await send('SDCARD_PRINT_FILE FILENAME=wand.gcode')).json().code).toBe(
      'print_from_farm',
    );
    const comment = await send('; meow');
    expect([comment.statusCode, comment.json().code]).toEqual([409, 'not_a_command']);
    expect(view()?.mode).toBe('auto');
    await send('G28');
    expect(view()).toMatchObject({
      mode: 'manual',
      manualBy: { name: 'ada', action: 'console' },
    });
    expect((await call('GET', 'control')).json().homedAxes).toBe('xyz');
  });

  it('logs every command with the person, and a refused one with the answer', async () => {
    await send('M84');
    const failed = await send('G1 X10');
    expect([failed.statusCode, failed.json().code]).toEqual([502, 'command_failed']);
    expect(failed.json().error).toContain('Must home axis first');
    expect(await consoleLog()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subject: 'ada',
          via: 'web',
          failed: true,
          message: expect.stringMatching(/^G1 X10: Must home axis first/),
        }),
        expect.objectContaining({ subject: 'ada', message: 'M84', failed: false }),
      ]),
    );
  });

  it('records the heat a command left as set by this person', async () => {
    await send('M140 S60');
    const rows = await farm.t.heaterActions.open();
    expect(rows).toEqual([
      expect.objectContaining({ heater: 'heater_bed', setC: 60, foundC: 0, purpose: 'person' }),
    ]);
    await until(
      'the bed target',
      () => view()?.snapshot.heaters.some((heater) => heater.target === 60) === true,
    );
    await send('TURN_OFF_HEATERS');
    await until(
      'no bed target',
      () => view()?.snapshot.heaters.every((heater) => heater.target === 0) === true,
    );
    await until('the row ended', async () => (await farm.t.heaterActions.open()).length === 0);
  });

  it('lists the commands and which of them go during a print', async () => {
    const commands = (await call('GET', 'console/commands')).json() as Array<{
      name: string;
      duringPrint: boolean;
    }>;
    const find = (name: string) => commands.find((command) => command.name === name);
    expect(find('STATUS')?.duringPrint).toBe(true);
    expect(find('PURGE')?.duringPrint).toBe(false);
    // The printer's config replaces it with a macro.
    expect(find('M117')?.duringPrint).toBe(false);
  });

  it('sends nothing that moves or heats while a print runs or is paused', async () => {
    tiger.sim.files.put('wand.gcode', new Uint8Array(1));
    tiger.sim.startPrint('wand.gcode');
    const job = () => view()?.snapshot.job.state;
    await until('printing', () => job() === 'printing');
    tiger.sim.sentScripts.length = 0;
    for (const line of ['G28', 'M104 S0', 'PURGE', 'M117 cats', 'PURR', 'RESTART'])
      expect((await send(line)).json().code, line).toBe('not_during_print');
    expect((await send('M220 S90')).statusCode).toBe(204);
    tiger.sim.pausePrint();
    await until('paused', () => job() === 'paused');
    expect((await send('G28')).json().code).toBe('not_during_print');
    expect((await send('M105')).statusCode).toBe(204);
    expect(tiger.sim.sentScripts).toEqual(['M220 S90', 'M105']);
    tiger.sim.finishPrint('cancelled');
    await until('idle', () => job() === 'cancelled');
  });

  it('answers that a long command still runs, shows it, and M112 stops the printer', async () => {
    await farm.t.farm.setMode(tiger.id, 'manual');
    tiger.sim.beginLongCommand('PID_CALIBRATE');
    const sending = send('STATUS');
    await until(
      'the console busy',
      async () => (await call('GET', 'console')).json().running !== null,
    );
    await farm.t.lightSchedule.advance(5000);
    const answer = await sending;
    expect([answer.statusCode, answer.json().code]).toEqual([202, 'still_running']);
    const during = (await call('GET', 'console')).json();
    expect(during).toMatchObject({
      running: { line: 'STATUS', by: 'ada' },
      refusal: 'action_in_progress',
    });
    expect((await send('M105')).json().code).toBe('action_in_progress');
    expect((await send('m112')).statusCode).toBe(204);
    await until(
      'the console free',
      async () => (await call('GET', 'console')).json().running === null,
    );
    await until('shut down', () => view()?.snapshot.klippy === 'shutdown');
    expect((await call('GET', 'console')).json()).toMatchObject({
      online: true,
      refusal: 'not_ready',
    });
    expect((await send('STATUS')).json().code).toBe('not_ready');
    expect((await send('M112')).json().code).toBe('already_shut_down');
  }, 20_000);
});
