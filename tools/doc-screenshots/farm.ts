/**
 * The farm the documentation screenshots show: a throwaway database on the development PostgreSQL
 * with the cat wand and laser mouse catalog, four simulated printers named after cats, and the server
 * with the built web app. It runs on the test support's fixed clock, so times on screen hold still
 * from one run to the next, and it may write only to the simulators on 127.0.0.1.
 */
import { join } from 'node:path';
import { createTestApp, loadPages, type TestApp } from '@plastic-barrel/api/testing';
import { rectangleBed } from '@plastic-barrel/core';
import { type SeededCatalog, seedDevelopment } from '@plastic-barrel/db/testing';
import { MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';

/** The filament profile every plate of the catalog prints with. */
export const PLATES_PROFILE = 'Cat PLA Basic';

/** The printers on screen, the same in both languages. */
export const PRINTER_NAMES = ['Luna', 'Tom', 'Ginger', 'Smudge'] as const;
export type PrinterName = (typeof PRINTER_NAMES)[number];

/** The admin account the setup shots sign in with. */
export const DOCS_ADMIN = { username: 'whiskers', password: 'docs-farm-only' } as const;

/** The operator the daily-work shots sign in with: a person who works at the farm. */
export const DOCS_OPERATOR = { username: 'socks', password: 'docs-farm-only' } as const;

/** The touch kiosk by the printers, with one connected screen. */
export const DOCS_KIOSK = { name: 'Farm screen' } as const;

/** Who a shot signs in as. */
export type Account = 'admin' | 'operator' | 'kiosk';

/** The time on every screen: a working morning, the same on each run. */
const SCREEN_TIME = new Date('2026-10-26T09:30:00Z');

const API_KEY = 'docs-key';

/** The farm's Telegram bot as the account page shows it; the bot itself does not run. */
export const BOT_USERNAME = 'catfarm_example_bot';

/** Who the AI clients say they are, as the farm would read it on the internet. */
export const DOCS_AI_CLIENTS: Record<string, { client_name: string; redirect_uris: string[] }> = {
  'https://claude.ai/oauth/mcp-oauth-client-metadata': {
    client_name: 'Claude',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  },
  'https://claude.ai/oauth/claude-code-client-metadata': {
    client_name: 'Claude Code',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
  },
};

export type DocsFarm = {
  /** Where the browser opens the web app. */
  baseUrl: string;
  /** The server's insides, for a shot that needs a state no route makes. */
  t: TestApp;
  sims: Record<PrinterName, MoonrakerSim>;
  printerIds: Record<PrinterName, string>;
  /** The session cookie of each account. */
  sessions: Record<Account, string>;
  /** The cat wand and laser mouse catalog. */
  catalog: SeededCatalog;
  /** The farm's one location. */
  locationId: string;
  /** The farm's Spoolman, with spools 11 (Cat PLA Black, 640 g) and 12 (Cat PLA Pink, new). */
  spoolman: SimSpoolmanServer;
  /** The server's clock, which the browser's clock follows. */
  now(): Date;
  /** A request to the server's API as the docs admin. */
  api(path: string, init?: RequestInit): Promise<Response>;
  /** A request to the server's API as one of the accounts; fails unless the server says yes. */
  send(account: Account, method: string, path: string, body?: unknown): Promise<unknown>;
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
    // The farm's plastic-barrel.cfg, which the Klipper config shot shows.
    farmConfig: true,
    // Questions about the manager are answered from the pages themselves.
    docsPages: loadPages(join(import.meta.dirname, '..', '..', 'docs', 'user')),
    // Only a model a shot runs on this computer answers; nothing goes to a provider.
    aiFetch: (input, init) => {
      const { hostname } = new URL(input instanceof Request ? input.url : input);
      return hostname === '127.0.0.1'
        ? fetch(input, init)
        : Promise.reject(new Error(`The docs farm asks no AI at ${hostname}`));
    },
    fetchClientDocument: async ({ href }) => {
      const document = DOCS_AI_CLIENTS[href];
      if (document === undefined) throw new Error(`The docs farm knows no AI client ${href}`);
      return { body: { client_id: href, ...document }, maxAgeMs: 0 };
    },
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
    const catalog = await seedDevelopment(t.database.db, t.files, {
      printerProfileId: profile.id,
      clock: t.clock,
    });

    // A Spoolman with two cat filaments that no named colour claims yet. Its address changes from run
    // to run, so no shot shows it.
    const stock = await new SimSpoolmanServer({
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
    spoolman = stock;
    // The profile the plates print with is linked, as on a farm at work; a shot of the starts that
    // wait for links takes them off.
    for (const profile of await t.colours.listProfiles()) {
      if (profile.name === PLATES_PROFILE) await t.colours.linkProfile(profile.id, ['1', '2']);
    }

    const named = {} as Record<PrinterName, MoonrakerSim>;
    const printerIds = {} as Record<PrinterName, string>;
    for (const name of PRINTER_NAMES) {
      // Every printer reports a Spoolman with no spool on it, so a shot can put one on.
      const sim = await MoonrakerSim.start({
        apiKey: API_KEY,
        spoolman: stock.asPrinterSpoolman(null),
      });
      sims.push(sim);
      sim.setTime(t.clock.now());
      named[name] = sim;
    }
    // Ginger stands idle with what its Control tab shows: macros with descriptions, a gantry to
    // level, four bed screws, a part fan and a chamber fan, and the hotend fan Klipper runs by itself.
    // Nothing is homed, and its config allows moving an axis that is not.
    named.Ginger.addMacros({
      PURR_CLEAN_NOZZLE: { description: 'Wipes the nozzle on the brush' },
      PARK_AT_DOOR: { description: 'Parks the head by the door' },
      LOAD_FILAMENT: { description: 'Loads filament' },
      UNLOAD_FILAMENT: { description: 'Unloads filament' },
    });
    named.Ginger.addMotion({ kinematics: 'cartesian', forceMove: true });
    named.Ginger.addLevelling('z_tilt');
    named.Ginger.addScrewsTilt();
    named.Ginger.setScrewProbeMs(1);
    named.Ginger.addFans({ part: true, generic: ['chamber'], auto: ['heater_fan hotend'] });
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
      // A new printer starts in manual mode; the docs show a farm at work, its printers in auto.
      await t.farm.setMode(id, 'auto');
      printerIds[name] = id;
    }

    await t.createUser(DOCS_ADMIN.username, DOCS_ADMIN.password, ['admin']);
    const session = await t.login(DOCS_ADMIN.username, DOCS_ADMIN.password);
    await t.createUser(DOCS_OPERATOR.username, DOCS_OPERATOR.password, ['operator']);
    const operatorSession = await t.login(DOCS_OPERATOR.username, DOCS_OPERATOR.password);
    const address = await t.app.listen({ host: options.host, port: 0 });
    const baseUrl = address.replace('0.0.0.0', '127.0.0.1');
    const api = (path: string, init: RequestInit = {}) =>
      fetch(new URL(path, baseUrl), {
        ...init,
        headers: { cookie: `pb_session=${session}`, ...init.headers },
      });
    const sessions: Record<Account, string> = {
      admin: session,
      operator: operatorSession,
      kiosk: '',
    };
    const send = async (account: Account | null, method: string, path: string, body?: unknown) => {
      const headers: Record<string, string> = {};
      if (account !== null) headers.cookie = `pb_session=${sessions[account]}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const answer = await fetch(new URL(path, baseUrl), {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!answer.ok)
        throw new Error(`${method} ${path} answered ${answer.status}: ${await answer.text()}`);
      if (path === '/api/kiosk/redeem') {
        const cookie = answer.headers.getSetCookie().find((one) => one.startsWith('pb_session='));
        return cookie?.slice('pb_session='.length).split(';')[0];
      }
      const text = await answer.text();
      return text === '' ? null : JSON.parse(text);
    };
    const put = (method: 'POST' | 'PUT', path: string, body: unknown) =>
      send('admin', method, path, body);

    await put('POST', '/api/external-services', {
      type: 'spoolman',
      name: 'Spoolman',
      url: stock.url,
      username: null,
    });
    await put('PUT', '/api/channel-links/telegram/bot', { username: BOT_USERNAME });
    await put('PUT', `/api/printers/${printerIds.Ginger}/settings`, {
      allowedMacros: ['PURR_CLEAN_NOZZLE', 'PARK_AT_DOOR'],
    });

    // The kiosk and its screen, connected with a typed code as a person would.
    const kiosk = (await send('admin', 'POST', '/api/kiosks', {
      name: DOCS_KIOSK.name,
      kind: 'touch',
    })) as { id: string };
    const { code } = (await send('admin', 'POST', `/api/kiosks/${kiosk.id}/codes`)) as {
      code: string;
    };
    sessions.kiosk = (await send(null, 'POST', '/api/kiosk/redeem', {
      code,
    })) as string;
    const [location] = await t.locations.list();
    if (location === undefined) throw new Error('The docs farm has no location');

    return {
      baseUrl,
      t,
      sims: named,
      printerIds,
      sessions,
      catalog,
      locationId: location.id,
      spoolman: stock,
      now: () => t.clock.now(),
      api,
      send: (account, method, path, body) => send(account, method, path, body),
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

export async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  tries = 1000,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
