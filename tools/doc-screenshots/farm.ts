/**
 * The farm the documentation screenshots show: a throwaway database on the development PostgreSQL
 * with the cat wand and laser mouse catalog, four simulated printers named after cats, and the server
 * with the built web app. It runs on the test support's fixed clock, so times on screen hold still
 * from one run to the next, and it may write only to the simulators on 127.0.0.1.
 */
import { join } from 'node:path';
import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { rectangleBed } from '@plastic-barrel/core';
import { seedDevelopment } from '@plastic-barrel/db/testing';
import { MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';

/** The printers on screen, the same in both languages. */
export const PRINTER_NAMES = ['Luna', 'Tom', 'Ginger', 'Smudge'] as const;
export type PrinterName = (typeof PRINTER_NAMES)[number];

/** The account the screenshots sign in with. */
export const DOCS_ADMIN = { username: 'whiskers', password: 'docs-farm-only' } as const;

/** The time on every screen: a working morning, the same on each run. */
const SCREEN_TIME = new Date('2026-10-26T09:30:00Z');

const API_KEY = 'docs-key';

/** The farm's Telegram bot as the account page shows it; the bot itself does not run. */
export const BOT_USERNAME = 'catfarm_example_bot';

export type DocsFarm = {
  /** Where the browser opens the web app. */
  baseUrl: string;
  /** The server's insides, for a shot that needs a state no route makes. */
  t: TestApp;
  sims: Record<PrinterName, MoonrakerSim>;
  printerIds: Record<PrinterName, string>;
  /** The session cookie of the docs admin. */
  session: string;
  /** The server's clock, which the browser's clock follows. */
  now(): Date;
  /** A request to the server's API as the docs admin. */
  api(path: string, init?: RequestInit): Promise<Response>;
  /**
   * Switches the farm and the docs admin to a language. A signed-in person sees their own setting,
   * whatever the browser remembers.
   */
  setLanguage(language: 'en' | 'uk'): Promise<void>;
  stop(): Promise<void>;
};

/**
 * Starts the farm. `host` is the address the server listens on; the browser in its container must
 * reach it there.
 */
export async function startDocsFarm(options: { host: string; webDist: string }): Promise<DocsFarm> {
  const t = await createTestApp({
    webDist: options.webDist,
    printWriteHosts: ['127.0.0.1'],
    schemaCompilation: 'at-start',
  });
  const sims: MoonrakerSim[] = [];
  let spoolman: SimSpoolmanServer | null = null;
  try {
    t.clock.advance(SCREEN_TIME.getTime() - t.clock.now().getTime());
    const model = await t.models.createModel({
      vendor: 'Whisker Works',
      name: 'Cat Tower',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    });
    const profile = await t.models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    });
    await seedDevelopment(t.database.db, t.files, { printerProfileId: profile.id, clock: t.clock });

    const named = {} as Record<PrinterName, MoonrakerSim>;
    const printerIds = {} as Record<PrinterName, string>;
    for (const name of PRINTER_NAMES) {
      const sim = await MoonrakerSim.start({ apiKey: API_KEY });
      sims.push(sim);
      sim.setTime(t.clock.now());
      named[name] = sim;
    }
    // Luna and Tom print parts of the catalog and finish within minutes of each other, as the
    // overview page tells. Their progress never moves: the simulators only change when told to.
    named.Luna.setFileMetadata('Wand handles.gcode', { estimated_time: 3 * 3600 });
    named.Luna.setStatus({
      print_stats: { state: 'printing', filename: 'Wand handles.gcode', print_duration: 7776 },
      heater_bed: { temperature: 60, target: 60, power: 0.3 },
      extruder: { temperature: 215, target: 215, power: 0.4 },
      virtual_sdcard: { progress: 0.72 },
    });
    named.Tom.setFileMetadata('Laser mice.gcode', { estimated_time: 3.5 * 3600 });
    named.Tom.setStatus({
      print_stats: { state: 'printing', filename: 'Laser mice.gcode', print_duration: 9450 },
      heater_bed: { temperature: 60, target: 60, power: 0.3 },
      extruder: { temperature: 215, target: 215, power: 0.4 },
      virtual_sdcard: { progress: 0.75 },
    });

    for (const name of PRINTER_NAMES) {
      const { id } = await t.printers.create({
        name,
        adapter: 'moonraker',
        baseUrl: named[name].url,
        apiKey: API_KEY,
        profileId: profile.id,
      });
      await t.farm.reload(id);
      await until(`${name} ready`, () => t.farm.view(id)?.snapshot.klippy === 'ready');
      // Smudge keeps the check of its first connection, as a printer just added does.
      if (name !== 'Smudge') await t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
      printerIds[name] = id;
    }

    await t.createUser(DOCS_ADMIN.username, DOCS_ADMIN.password, ['admin']);
    const session = await t.login(DOCS_ADMIN.username, DOCS_ADMIN.password);
    const address = await t.app.listen({ host: options.host, port: 0 });
    const baseUrl = address.replace('0.0.0.0', '127.0.0.1');
    const api = (path: string, init: RequestInit = {}) =>
      fetch(new URL(path, baseUrl), {
        ...init,
        headers: { cookie: `pb_session=${session}`, ...init.headers },
      });
    const put = async (method: 'POST' | 'PUT', path: string, body: unknown) => {
      const answer = await api(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!answer.ok)
        throw new Error(`${method} ${path} answered ${answer.status}: ${await answer.text()}`);
    };

    // A Spoolman with two cat filaments that no named colour claims yet. Its address changes from run
    // to run, so no shot shows it.
    spoolman = await new SimSpoolmanServer({
      filaments: [
        {
          id: 1,
          name: 'Cat PLA Black',
          vendor: 'Whisker Works',
          material: 'PLA',
          colourHex: '1a1a1a',
        },
        {
          id: 2,
          name: 'Cat PLA Pink',
          vendor: 'Whisker Works',
          material: 'PLA',
          colourHex: 'f4a6c0',
        },
      ],
      spools: [
        {
          id: 11,
          filamentId: 1,
          remainingG: 640,
          initialG: 1000,
          registered: '2026-10-01T08:00:00Z',
        },
        {
          id: 12,
          filamentId: 2,
          remainingG: 1000,
          initialG: 1000,
          registered: '2026-10-02T08:00:00Z',
        },
      ],
    }).start();
    await put('POST', '/api/external-services', {
      type: 'spoolman',
      name: 'Spoolman',
      url: spoolman.url,
      username: null,
    });
    await put('PUT', '/api/channel-links/telegram/bot', { username: BOT_USERNAME });

    return {
      baseUrl,
      t,
      sims: named,
      printerIds,
      session,
      now: () => t.clock.now(),
      api,
      async setLanguage(language) {
        for (const path of ['/api/settings/farm', '/api/settings/mine']) {
          await put('PUT', path, { language });
        }
      },
      stop: () => stopAll(t, sims, spoolman),
    };
  } catch (error) {
    await stopAll(t, sims, spoolman);
    throw error;
  }
}

async function stopAll(
  t: TestApp,
  sims: MoonrakerSim[],
  spoolman: SimSpoolmanServer | null,
): Promise<void> {
  await t.close();
  await Promise.all([...sims.map((sim) => sim.stop()), spoolman?.close()]);
}

/** The web app's path in this repository, built by `pnpm build:web`. */
export const webDistDir = join(import.meta.dirname, '..', '..', 'packages', 'web', 'dist');

async function until(what: string, check: () => boolean, tries = 1000): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
