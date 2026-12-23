import type { FactContext, PrinterWarning } from '@plastic-barrel/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../auth/plugin.ts';
import { type PrintFarm, printFarm } from '../print-test-support.ts';
import { type FactsFor, subjectFacts } from './facts.ts';
import { detailedSubject, noteCleaner, type SubjectDeps } from './subject.ts';

const LOST = "Lost communication with MCU 'mcu'\nOnce the underlying issue is corrected, …";
const MINUTE = 60_000;

let farm: PrintFarm;
let luna: string;
let tiger: string;
let whiskers: string;
let sendsLog = false;
let errors: string[] = [];
let log: SubjectDeps['farm']['logEnd'] = async () => null;
let logged: { bytes: number }[] = [];

const person = (...permissions: string[]): Principal => ({
  userId: whiskers,
  username: 'whiskers',
  roles: [],
  permissions: new Set(permissions),
  via: 'session',
  tokenName: null,
  tokenId: null,
  sessionHash: null,
  kiosk: null,
});

const ago = (minutes: number) => new Date(farm.t.clock.now().getTime() - minutes * MINUTE);

function to(over: Partial<FactsFor> = {}): FactsFor {
  const ctx: FactContext = { now: farm.t.clock.now(), timeZone: 'UTC', search: '' };
  const all = person('printers.view', 'catalog.view');
  return { person: all, ctx, locationId: null, signal: AbortSignal.timeout(20_000), ...over };
}

function facts(type: 'printer' | 'print_run', id: string, over: Partial<FactsFor> = {}) {
  const { t } = farm;
  const shared = { readAs: t.app.readAs, farmActions: t.farmActions, accounts: t.accounts };
  return detailedSubject(subjectFacts(shared), {
    ...shared,
    farm: {
      hostInfo: (id) => t.farm.hostInfo(id),
      logEnd: async (id, bytes, signal) => {
        logged.push({ bytes });
        return log(id, bytes, signal);
      },
    },
    printers: t.printers,
    runs: t.runs,
    sendsLog: async () => sendsLog,
    onError: (_, what) => errors.push(what),
  })({ ...to(over), subject: { type, id } });
}

async function stopped(
  printerId: string,
  minutes: number,
  over: Partial<PrinterWarning> & { over?: boolean } = {},
) {
  const { over: isOver = false, ...change } = over;
  const id = await farm.t.printerLog.add(
    printerId,
    {
      condition: 'klipper_shutdown',
      subject: null,
      severity: 'critical',
      message: LOST,
      value: null,
      ...change,
    },
    ago(minutes),
  );
  if (isOver) await farm.t.printerLog.clear(id, ago(minutes - 1));
  return id;
}

async function failedRun(
  minutes: number,
  versionId: string | null = null,
  reason = 'the printer reported an error',
) {
  const { id } = await farm.t.runs.create({
    printerId: luna,
    printerName: 'Luna',
    versionId,
    source: 'manager',
    startedBy: null,
    path: 'toys/laser mouse.gcode',
    state: 'printing',
    yields: { [farm.handle]: 4 },
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: ago(minutes + 60),
    ended: { outcome: 'error', at: ago(minutes), reason },
  });
  return id;
}

beforeAll(async () => {
  farm = await printFarm();
  whiskers = (await farm.t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  luna = (await farm.addPrinter('Luna')).id;
  tiger = (await farm.addPrinter('Tiger')).id;
});
beforeEach(() => {
  sendsLog = false;
  errors = [];
  logged = [];
  log = async () => `mew\nTransition to shutdown state: Lost communication with MCU 'mcu'`;
});
afterEach(async () => {
  await farm.t.database.db.deleteFrom('printer_log').execute();
  await farm.t.database.db.deleteFrom('print_runs').execute();
});
afterAll(async () => {
  await farm?.close();
});

describe('a question about a printer', () => {
  it('tells why it stopped, what the farm would check and what stopped with it', async () => {
    await stopped(luna, 10);
    await stopped(tiger, 10);
    const found = await facts('printer', luna);
    expect(found?.summary).toBe("printer Luna, stopped: Lost communication with MCU 'mcu'");
    expect(found?.blocks.map(({ title }) => title)).toEqual([
      'Printer Luna now',
      'Why it stands now',
      'What the farm logged of it in the last 24 hours',
      'Prints on Luna',
    ]);
    const why = found?.blocks[1]?.text ?? '';
    expect(why).toContain("Klipper says: Lost communication with MCU 'mcu' Once the underlying");
    expect(why).toContain('Tiger');
    expect(why).toMatch(/What to check, in order: 1\. /);
    expect(errors).toEqual([]);
  });

  it('says so when the farm does not know the stop', async () => {
    await stopped(luna, 10, { message: 'Hairball in the extruder', over: true });
    const found = await facts('printer', luna);
    expect(found?.blocks[1]).toEqual({
      title: 'Its last stop, now over',
      text: 'Klipper says: Hairball in the extruder\nThe farm has no explanation of its own for this message.',
    });
  });

  it('looks back a day, except for trouble that still lasts, and keeps light commands out', async () => {
    await stopped(luna, 26 * 60, { over: true, message: 'Old hairball' });
    await stopped(luna, 27 * 60, {
      condition: 'mcu_temperature_high' as PrinterWarning['condition'],
      message: 'Warm paws',
    });
    await farm.t.printerLog.addEvent(
      luna,
      { condition: 'light_command', subject: 'lamp', message: 'wled at the sofa' },
      ago(5),
    );
    const text = JSON.stringify(await facts('printer', luna));
    expect(text).toContain('Warm paws');
    expect(text).not.toMatch(/Old hairball|sofa|stopped:/);
  });

  it('hides the people and the files a message names', async () => {
    await failedRun(30);
    await stopped(luna, 10, { message: 'whiskers left laser mouse at 192.168.1.7' });
    const found = await facts('printer', luna);
    expect(found?.summary).toBe('printer Luna, stopped: [hidden] left [hidden] at [address]');
    expect(found?.blocks[1]?.text).not.toMatch(/whiskers|laser|192/);
  });

  it('hides them in Klipper’s words in every block, also of a print', async () => {
    const words = 'whiskers left /home/whiskers/cat.cfg at 192.168.1.7 token=mew';
    const run = await failedRun(30, null, words);
    farm.sims[0]?.setKlippy('shutdown', words);
    try {
      await expect
        .poll(async () => (await facts('printer', luna))?.blocks[0]?.text)
        .toContain('the printer says: ');
      for (const found of [await facts('printer', luna), await facts('print_run', run)]) {
        const text = found?.blocks.map((block) => block.text).join('\n') ?? '';
        expect(text).toContain('the printer says: [hidden] left [path] at [address] token=[key]');
        expect(text).toContain('reason: [hidden] left [path] at [address] token=[key]');
        expect(text).not.toMatch(/whiskers left|home|192|mew/);
      }
    } finally {
      farm.sims[0]?.setKlippy('ready');
      await expect.poll(() => farm.t.farm.view(luna)?.snapshot.klippy).toBe('ready');
      await farm.t.farm.clearNeedsCheck([luna], { userId: null, via: 'web' });
    }
  });

  it('tells nothing a printer said when the names to hide cannot be read', async () => {
    await failedRun(30, null, 'whiskers did it');
    const { listUsers } = farm.t.accounts;
    farm.t.accounts.listUsers = async () => {
      farm.t.accounts.listUsers = listUsers;
      throw new Error('asleep');
    };
    try {
      const text = JSON.stringify(await facts('printer', luna));
      expect(text).toContain('reason: something, which is not told here');
      expect(text).not.toContain('whiskers');
      expect(errors).toEqual(['the names to hide']);
    } finally {
      farm.t.accounts.listUsers = listUsers;
    }
  });

  it('is nothing to a person who may not see it', async () => {
    expect(await facts('printer', luna, { person: person('orders.view') })).toBeNull();
  });
});

describe('the printer’s log', () => {
  const block = async (type: 'printer' | 'print_run', id: string) =>
    (await facts(type, id))?.blocks.find(({ title }) => title.startsWith('The end of'))?.text;

  it('is not read unless the farm agreed to send it', async () => {
    await stopped(luna, 10);
    expect(await block('printer', luna)).toBeUndefined();
    expect(logged).toEqual([]);
  });

  it('is not read for a printer that did not stop', async () => {
    sendsLog = true;
    expect(await block('printer', luna)).toBeUndefined();
    expect(logged).toEqual([]);
  });

  it('goes with the question once the farm agreed, cleaned', async () => {
    sendsLog = true;
    await stopped(luna, 10);
    log = async () =>
      `whiskers pets 127.0.0.1 pb_0123456789abcdef\nTransition to shutdown state: mew`;
    expect(await block('printer', luna)).toBe(
      '[hidden] pets [hidden] pb_[redacted]\nTransition to shutdown state: mew',
    );
    expect(logged).toEqual([{ bytes: 2 * 1024 * 1024 }]);
  });

  it('says it could not be read and keeps the rest', async () => {
    sendsLog = true;
    await stopped(luna, 10);
    log = async () => {
      throw new Error('asleep');
    };
    expect(await block('printer', luna)).toBe("The printer's log could not be read.");
    expect(errors).toEqual(["the printer's log"]);
  });

  it('is left out when it no longer reaches back to a stop that is over', async () => {
    sendsLog = true;
    log = async () => 'the cat naps\nthe cat eats';
    await stopped(luna, 60, { over: true });
    expect(await block('printer', luna)).toBe(
      "The printer's log no longer reaches back to that stop.",
    );
    await stopped(luna, 10);
    expect(await block('printer', luna)).toBe('the cat naps\nthe cat eats');
  });

  it('goes with a print only while the stop that ended it is the last one', async () => {
    sendsLog = true;
    const run = await failedRun(60);
    await stopped(luna, 60, { over: true });
    expect(await block('print_run', run)).toContain('Transition to shutdown state');
    await stopped(luna, 10);
    expect(await block('print_run', run)).toBeUndefined();
  });
});

describe('a question about a print', () => {
  it('tells how it went, why it stopped and what the farm logged then', async () => {
    const { versionId } = await farm.plateOf('Wand handles');
    await farm.t.versionSettings.put(
      versionId,
      {
        slicer: { name: 'OrcaSlicer', version: '2.4.0' },
        values: { layer_height: '0.2', filament_type: 'PLA' },
        cut: [],
      },
      ago(100),
    );
    const run = await failedRun(60, versionId);
    await farm.t.runs.setNozzleTargets(run, { '0': { '215': 3600 } });
    await stopped(luna, 60, { over: true });
    await stopped(luna, 10, { message: 'A later hairball' });
    const found = await facts('print_run', run);
    expect(found?.summary).toContain('the print of "Wand handles" on printer Luna, stopped: Lost');
    expect(found?.blocks.map(({ title }) => title)).toEqual([
      'The print',
      'Why the printer stopped',
      'What the farm logged of the printer then',
      'Printer Luna now',
      'Prints on Luna',
    ]);
    const print = found?.blocks[0]?.text ?? '';
    expect(print).toContain('Plate "Wand handles", version 1.');
    expect(print).toContain('The nozzle was set to 215 °C for 1 h.');
    expect(print).toContain('Slicer settings: filament_type PLA; layer_height 0.2');
    expect(found?.blocks[2]?.text).not.toContain('later');
  });

  it('is nothing when there is no such print', async () => {
    expect(await facts('print_run', '00000000-0000-4000-8000-000000000000')).toBeNull();
  });
});

describe('for an AI client', () => {
  it('leaves out the prints of a printer without queues and prints', async () => {
    const titles = async (hides: FactContext['hides']) => {
      const ctx = { ...to().ctx, ...(hides === undefined ? {} : { hides }) };
      return (await facts('printer', luna, { ctx }))?.blocks.map(({ title }) => title) ?? [];
    };
    expect(await titles(undefined)).toContain('Prints on Luna');
    expect(await titles(new Set(['production']))).not.toContain('Prints on Luna');
    expect(await titles(new Set(['production']))).toContain('Printer Luna now');
  });

  it('hides logins of any length in what a printer said, without people', async () => {
    await farm.t.createUser('bo', 'purr-purr', []);
    await stopped(luna, 10, { message: 'Emergency stop pressed by bo' });
    const said = async (hides: FactContext['hides']) => {
      const ctx = { ...to().ctx, ...(hides === undefined ? {} : { hides }) };
      const found = await facts('printer', luna, { ctx });
      return JSON.stringify(found);
    };
    expect(await said(undefined)).toContain('pressed by bo');
    expect(await said(new Set(['people']))).not.toMatch(/\bbo\b/);
  });

  it('cleans a note of hosts, addresses, keys and logins', () => {
    const clean = noteCleaner(['tabby.lan', 'burrow'], ['day', 'cat+1', 'al']);
    const text = clean('Ask Day, al or cat+1 on monday: 192.0.2.7, tabby.lan, Burrow, token=purr');
    expect(text).toContain('monday');
    expect(text).not.toMatch(/\bday\b|\bal\b|cat\+1|192\.0|tabby|burrow|purr/i);
    expect(noteCleaner([], null)('Ask Day on monday')).toBe('Ask Day on monday');
  });
});
