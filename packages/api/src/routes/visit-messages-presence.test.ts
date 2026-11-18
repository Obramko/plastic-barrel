import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * Who hears of a planned visit (F204): a private chat gets it only while its person is on shift now
 * and will still be on shift at the visit's time, each with their own tolerance. Each case runs its
 * own farm. The clock of a test app stands at Monday 2026-10-26T03:00:00Z, and the farm's zone is UTC.
 */
const HOUR = 3_600_000;
const MINUTE = 60_000;

interface Message {
  address: string;
  state: string;
  at: string | null;
  ring: boolean;
}

class CatFarm {
  t!: TestApp;
  readonly sims: MoonrakerSim[] = [];
  readonly ids: Record<string, string> = {};
  readonly users: Record<string, string> = {};
  readonly #prints: Array<{ id: string; sim: MoonrakerSim; totalS: number; doneS: number }> = [];
  #token = '';

  async start(): Promise<void> {
    this.t = await createTestApp();
    await this.t.createUser('mittens', 'purr-purr', ['admin']);
    const admin = await this.t.login('mittens', 'purr-purr');
    const token = await this.t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
    });
    this.#token = token.json().token;
  }

  async stop(): Promise<void> {
    await this.t?.close();
    await Promise.all(this.sims.map((sim) => sim.stop()));
  }

  /**
   * A person on shift on Mondays from `from` to `to`, with their own visit tolerance, and a chat at
   * `address`; with `group`, also a group chat they linked.
   */
  async person(
    name: string,
    shift: { from: string; to: string; toleranceMin: number },
    address: string,
    group?: string,
  ): Promise<void> {
    const user = await this.t.createUser(name, 'meow-meow-meow', ['operator']);
    this.users[name] = user.id;
    const farmId = (await this.t.locations.default()).id;
    await this.t.schedules.setPersonSchedule(
      user.id,
      farmId,
      [{ day: 1, from: shift.from, to: shift.to }],
      this.t.clock.now(),
    );
    const session = await this.t.login(name, 'meow-meow-meow');
    const mine = await this.t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: session },
      payload: { visitToleranceMin: shift.toleranceMin },
    });
    expect(mine.statusCode).toBe(200);
    await this.#link(session, address, 'private');
    if (group !== undefined) await this.#link(session, group, 'group');
  }

  async #link(session: string, address: string, chatKind: 'private' | 'group'): Promise<void> {
    const created = await this.t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: session },
      payload: { channel: 'telegram' },
    });
    const redeemed = await this.t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${this.#token}` },
      payload: { channel: 'telegram', address, code: created.json().code, chatKind },
    });
    expect(redeemed.statusCode).toBe(200);
  }

  /** Adds a printer behind its own simulator; it needs its first check until someone confirms it. */
  async printer(name: string): Promise<MoonrakerSim> {
    const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    this.sims.push(sim);
    const created = await this.t.printers.create({
      adapter: 'moonraker',
      name,
      baseUrl: sim.url,
      apiKey: 'cat-key',
    });
    this.ids[name] = created.id;
    await this.t.farm.reload(created.id);
    await waitFor(() => this.t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
    return sim;
  }

  /** Adds a printer with a print that needs `remainingS` more. */
  async printing(name: string, remainingS: number): Promise<void> {
    const sim = await this.printer(name);
    const id = this.ids[name] as string;
    await this.t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
    const print = { id, sim, totalS: remainingS + 60, doneS: 60 };
    sim.setFileMetadata('laser-mouse.gcode', { estimated_time: print.totalS });
    this.#prints.push(print);
    await this.#report(print);
  }

  /** Moves the clock on, and every print with it. */
  async advance(ms: number): Promise<void> {
    this.t.clock.advance(ms);
    for (const print of this.#prints) {
      print.doneS += ms / 1000;
      await this.#report(print);
    }
  }

  async #report(print: { id: string; sim: MoonrakerSim; totalS: number; doneS: number }) {
    print.sim.setStatus({
      print_stats: {
        state: 'printing',
        filename: 'laser-mouse.gcode',
        print_duration: print.doneS,
      },
      virtual_sdcard: { progress: 0.01 },
    });
    const remainingS = print.totalS - print.doneS;
    await waitFor(() => this.t.farm.view(print.id)?.remainingS === remainingS, 'the print ETA');
  }

  /** The feed by chat address. */
  async feed(): Promise<Record<string, Message[]>> {
    const response = await this.t.app.inject({
      method: 'GET',
      url: '/api/channel-links/visit-messages?channel=telegram',
      headers: { authorization: `Bearer ${this.#token}` },
    });
    expect(response.statusCode).toBe(200);
    const byChat: Record<string, Message[]> = {};
    for (const message of response.json() as Message[]) {
      byChat[message.address] = [...(byChat[message.address] ?? []), message];
    }
    return byChat;
  }
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('a planned visit after a shift ends (F204)', () => {
  const farm = new CatFarm();

  beforeAll(async () => {
    await farm.start();
    // Whiskers stays until 22:16 and is still counted on shift 45 minutes after it, until 23:01.
    await farm.person(
      'whiskers',
      { from: '18:00', to: '22:16', toleranceMin: 45 },
      '5001',
      '-5003',
    );
    // 22:28: Luna prints until 01:30 and Ginger needs a check.
    farm.t.clock.advance(19 * HOUR + 28 * MINUTE);
    await farm.printing('Luna', (3 * HOUR + 2 * MINUTE) / 1000);
    await farm.printer('Ginger');
  });

  afterAll(() => farm.stop());

  it('Whiskers is called for Ginger at 22:28, within the tolerance', async () => {
    const chats = await farm.feed();
    expect(chats['5001']).toMatchObject([{ state: 'time_to_go', ring: true }]);
  });

  it('at 23:15 Whiskers hears that the Ginger visit is done, and nothing of the visit at 01:30', async () => {
    await farm.advance(30 * MINUTE);
    await farm.t.farm.clearNeedsCheck([farm.ids.Ginger as string], {
      userId: farm.users.whiskers as string,
      via: 'bot',
    });
    expect((await farm.feed())['5001']).toMatchObject([{ state: 'done' }]);
    await farm.advance(17 * MINUTE);
    const chats = await farm.feed();
    expect(chats['5001']).toMatchObject([{ state: 'done' }]);
    expect(chats['5001']).toHaveLength(1);
    // The group chat still hears of the visit at 01:30.
    expect(chats['-5003']).toMatchObject([
      { state: 'done' },
      { state: 'planned', at: expect.stringMatching(/^2026-10-27T01:30/) },
    ]);
  });
});

describe('a planned visit after a shift ends, with someone on shift then (F204)', () => {
  const farm = new CatFarm();

  beforeAll(async () => {
    await farm.start();
    // Socks is on shift until 23:00, plus 20 minutes; Tiger until 23:59.
    await farm.person('socks', { from: '18:00', to: '23:00', toleranceMin: 20 }, '6001');
    await farm.person('tiger', { from: '18:00', to: '23:59', toleranceMin: 20 }, '6002');
    // 21:00: Luna prints until 23:30.
    farm.t.clock.advance(18 * HOUR);
    await farm.printing('Luna', (2 * HOUR + 30 * MINUTE) / 1000);
    await farm.advance(90 * MINUTE);
  });

  afterAll(() => farm.stop());

  it('at 22:30 the visit at 23:30 goes to Tiger, not to Socks', async () => {
    const chats = await farm.feed();
    expect(chats['6002']).toMatchObject([
      { state: 'planned', at: expect.stringMatching(/^2026-10-26T23:30/) },
    ]);
    // Socks may be greeted, but hears nothing of the visit at 23:30.
    expect(chats['6001'] ?? []).not.toContainEqual(
      expect.objectContaining({ at: expect.stringMatching(/^2026-10-26T23:30/) }),
    );
  });
});
