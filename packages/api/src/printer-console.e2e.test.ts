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
const send = (script: string) => call('POST', 'console', { script });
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
    expect((await call('POST', 'console', { script: 'M105' }, manager)).statusCode).toBe(403);
    expect((await call('GET', 'console/commands', undefined, manager)).statusCode).toBe(403);
    expect(tiger.sim.sentScripts).toEqual([]);
  });

  it('shows what every program sent and the printer said, then only what is new', async () => {
    tiger.sim.noteCommand('BED_MESH_CLEAR');
    expect((await send('STATUS')).statusCode).toBe(204);
    const first = (await call('GET', 'console')).json();
    expect(first).toMatchObject({ reset: true, online: true, refusal: null });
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
    await send('M105\n; how warm is it');
    expect(view()?.mode).toBe('auto');
    await send('G28');
    expect(view()).toMatchObject({
      mode: 'manual',
      manualBy: { name: 'ada', action: 'console' },
    });
    expect((await call('GET', 'control')).json().homedAxes).toBe('xyz');
  });

  it('sends several lines at once, however long, and the start of a print', async () => {
    tiger.sim.sentScripts.length = 0;
    const long = `M117 ${'meow '.repeat(400)}cat`;
    const text = `M220 S95\n; tail up\n${long}\nSDCARD_PRINT_FILE FILENAME=wand.gcode`;
    expect((await send(text)).statusCode).toBe(204);
    expect(tiger.sim.sentScripts).toEqual(text.split('\n'));
    expect(await consoleLog()).toContainEqual(
      expect.objectContaining({ message: text, subject: 'ada', failed: false }),
    );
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

  it('lists the commands the printer describes', async () => {
    const commands = (await call('GET', 'console/commands')).json();
    expect(commands).toContainEqual({ name: 'STATUS', help: 'Report the printer status' });
    expect(commands).toContainEqual({ name: 'PURGE', help: 'G-Code macro' });
  });

  it('sends anything during a print and a pause, and leaves the printer in auto', async () => {
    await farm.t.farm.setMode(tiger.id, 'auto');
    tiger.sim.files.put('wand.gcode', new Uint8Array(1));
    tiger.sim.startPrint('wand.gcode');
    const job = () => view()?.snapshot.job.state;
    await until('printing', () => job() === 'printing');
    tiger.sim.sentScripts.length = 0;
    for (const line of ['M104 S205', 'PURGE', 'M117 cats', 'PURR'])
      expect((await send(line)).statusCode, line).toBe(204);
    tiger.sim.pausePrint();
    await until('paused', () => job() === 'paused');
    expect((await send('G28')).statusCode).toBe(204);
    expect(tiger.sim.sentScripts).toEqual(['M104 S205', 'PURGE', 'M117 cats', 'PURR', 'G28']);
    expect(view()?.mode).toBe('auto');
    // Whose the heat of a running print is, the farm cannot tell: the file sets it too.
    expect((await farm.t.heaterActions.open()).map((row) => row.setC)).not.toContain(205);
    tiger.sim.finishPrint('cancelled');
    await until('idle', () => job() === 'cancelled');
  });

  it('goes past a start or an action that holds the printer, and leaves its mode', async () => {
    await farm.t.farm.setMode(tiger.id, 'auto');
    let release = () => {};
    const held = farm.t.printStarts.withLock(
      tiger.id,
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    expect((await call('GET', 'console')).json().refusal).toBeNull();
    expect((await send('M106 S0')).statusCode).toBe(204);
    expect(view()?.mode).toBe('auto');
    release();
    await held;
  });

  it('a long command holds neither the next one nor the farm’s own buttons', async () => {
    await farm.t.farm.setMode(tiger.id, 'manual');
    tiger.sim.sentScripts.length = 0;
    const before = (await consoleLog()).length;
    tiger.sim.beginLongCommand('PID_CALIBRATE');
    const first = send('STATUS');
    const second = send('M105');
    await until('both sent', async () => {
      const { lines } = (await call('GET', 'console')).json();
      return ['STATUS', 'M105'].every((text) =>
        lines.slice(-2).some((line: { text: string }) => line.text === text),
      );
    });
    await farm.t.lightSchedule.advance(5000);
    for (const answer of [await first, await second])
      expect([answer.statusCode, answer.json().code]).toEqual([202, 'still_running']);
    // Who sent them is in the log before they end.
    const logged = await consoleLog();
    expect(logged).toHaveLength(before + 2);
    expect((await call('GET', 'control')).json().actions).toMatchObject({
      home: null,
      console: null,
    });
    const homing = call('POST', 'home', {});
    tiger.sim.finishLongCommand();
    expect((await homing).statusCode).toBe(204);
    expect(tiger.sim.sentScripts.slice(0, 2).sort()).toEqual(['M105', 'STATUS']);
    // Neither is logged a second time when it ends.
    expect(await consoleLog()).toHaveLength(logged.length);
  });

  it('M112 stops the printer at once; then Klipper itself answers what is sent', async () => {
    tiger.sim.beginLongCommand('PID_CALIBRATE');
    const waiting = send('STATUS');
    expect((await send('G28\nm112')).statusCode).toBe(204);
    await until('shut down', () => view()?.snapshot.klippy === 'shutdown');
    // A stop ends the command under way, and Klipper answers those behind it.
    tiger.sim.finishLongCommand();
    expect((await waiting).json().code).toBe('command_failed');
    expect((await call('GET', 'console')).json()).toMatchObject({ online: true, refusal: null });
    const answer = await send('STATUS');
    expect([answer.statusCode, answer.json().code]).toEqual([502, 'command_failed']);
    expect((await send('M112')).json().code).toBe('already_shut_down');
  }, 20_000);
});
