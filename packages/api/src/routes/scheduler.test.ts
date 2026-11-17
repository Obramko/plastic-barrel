import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';
import type { DecisionOut } from '../scheduler-decisions.ts';

/**
 * The scheduler's decisions over the API (M3 plan Task 7.5) and confirmations from a chat (Task
 * 7.6), on a running app in shadow mode: what it decided, the plates it weighed, and confirming,
 * skipping and switching the next plate. Nothing reaches the printer.
 *
 * Mittens holds a Spoolman spool of PLA, and the plates' filament profile is linked to no
 * filament yet, so every start the engine picks waits for a person to confirm it
 * (`filament_unmapped`).
 */
describe('scheduler routes', () => {
  let farm: PrintFarm;
  let mittens: { id: string; sim: PrintFarm['sims'][number] };
  let order: string;
  let first: SchedulerPlate;
  let second: SchedulerPlate;
  let extensionToken: string;
  const sessions: Record<string, string> = {};

  const send = (user: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    farm.t.app.inject({
      method,
      url,
      cookies: { pb_session: sessions[user] as string },
      ...(payload === undefined ? {} : { payload }),
    });
  const setMode = async (mode: 'off' | 'shadow') => {
    const saved = await send('whiskers', 'PUT', '/api/settings/farm', { schedulerMode: mode });
    expect(saved.statusCode).toBe(200);
    await farm.t.schedulerLoop.poke({ kind: 'settings_changed' });
  };
  let listening: string | undefined;
  /** The address of the event stream; the app listens once for every test that needs it. */
  const eventsBase = async () => {
    listening ??= (await farm.t.app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
    return listening;
  };
  const reservation = async () =>
    (await farm.t.reservations.list()).find((candidate) => candidate.printerId === mittens.id);
  const decisionOf = async () => {
    const response = await send('socks', 'GET', '/api/scheduler/decisions');
    return response
      .json()
      .decisions.find((decision: { printerId: string }) => decision.printerId === mittens.id);
  };
  const confirmFrom = (address: string, body: object) =>
    farm.t.app.inject({
      method: 'POST',
      url: `/api/channel-links/telegram/${address}/printers/${mittens.id}/start-confirmation`,
      headers: { authorization: `Bearer ${extensionToken}` },
      payload: body,
    });

  /** A print started at the printer ends, its plate waits, and someone clears it. */
  async function clearPlate() {
    mittens.sim.files.put('cat-toy.gcode', new TextEncoder().encode('G1 X1\n'));
    mittens.sim.startPrint('cat-toy.gcode');
    await until('the print', () => farm.t.farm.view(mittens.id)?.state === 'printing');
    mittens.sim.finishPrint('complete');
    await until('the plate waits', () => farm.t.farm.view(mittens.id)?.state === 'awaiting_clear');
    return send('socks', 'POST', '/api/printers/plate-cleared', { printers: [{ id: mittens.id }] });
  }

  async function link(username: string, address: string) {
    const created = await send(username, 'POST', '/api/channel-links/codes', {
      channel: 'telegram',
    });
    const redeemed = await farm.t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${extensionToken}` },
      payload: { channel: 'telegram', address, code: created.json().code, chatKind: 'private' },
    });
    expect(redeemed.statusCode).toBe(200);
  }

  beforeAll(async () => {
    farm = await printFarm();
    const { t } = farm;
    // Socks may start and clear but not link filaments.
    await t.accounts.createRole('starter', {
      labels: { en: 'Starter' },
      permissions: ['printers.view', 'printers.operate', 'orders.view'],
    });
    for (const [username, role] of [
      ['whiskers', 'admin'],
      ['socks', 'starter'],
      ['nala', 'viewer'],
    ] as const) {
      await t.createUser(username, 'purr-purr-purr', [role]);
      sessions[username] = await t.login(username, 'purr-purr-purr');
    }
    const token = await send('whiskers', 'POST', '/api/tokens', {
      name: 'telegram',
      permissions: ['channels.link'],
    });
    extensionToken = token.json().token;
    await link('whiskers', '7001');
    await link('socks', '7002');
    first = await farm.plateOf('Wand handles A');
    second = await farm.plateOf('Wand handles B');
    order = (
      await t.orders.create(
        {
          name: 'Cat wands',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: farm.handle, count: 8 },
          batchSize: 8,
          parts: [],
        },
        { userId: null },
      )
    ).order.id;
    mittens = await farm.addPrinter('Mittens', {}, undefined, undefined, {
      spoolman: {
        spools: [
          {
            id: 1,
            filamentId: 11,
            material: 'PLA',
            colourHex: '222222',
            remainingG: 900,
            initialG: 1000,
          },
        ],
        activeId: 1,
      },
    });
    await until('the spool', () => t.farm.view(mittens.id)?.spool?.id === '1');
    // The farm calls the spool's filament by a named colour; Spoolman knows only its code.
    const midnight = await t.colours.createNamed({ name: 'Midnight whisker', hex: '#222222' });
    const filament = {
      id: '11',
      name: 'Cat PLA Black',
      vendor: null,
      material: 'PLA',
      colourHex: '#222222',
      multiColourHexes: null,
      multiColourKind: null,
    };
    await t.colours.linkFilament('11', midnight.id, new Map([['11', filament]]));
    await t.queues.setServing(mittens.id, [(await t.queues.top()).id]);
    await setMode('shadow');
  });

  afterAll(async () => {
    await farm?.close();
  });

  it('lists the decisions for anyone who sees printers', async () => {
    await farm.t.schedulerLoop.poke({ kind: 'tick' });
    const response = await send('nala', 'GET', '/api/scheduler/decisions');
    expect(response.statusCode).toBe(200);
    expect(response.json().mode).toBe('shadow');
    const decision = await decisionOf();
    expect(decision).toMatchObject({
      mode: 'shadow',
      kind: 'start',
      start: {
        awaitsConfirmation: true,
        confirmation: null,
        unmappedSlots: [
          { slot: 0, filamentProfileId: farm.pla, filamentProfileName: 'Cat PLA Black' },
        ],
        loadedSpool: { spoolId: '1', material: 'PLA', colourName: 'Midnight whisker' },
      },
    });
    expect(decision.start.confirmationReasons).toContain('filament_unmapped');
    expect([first.id, second.id]).toContain(decision.start.plate.plateId);
  });

  it('lists the candidates of a printer', async () => {
    const response = await send('nala', 'GET', `/api/printers/${mittens.id}/candidates`);
    expect(response.statusCode).toBe(200);
    const plates = response.json().candidates.map((plate: { plateId: string }) => plate.plateId);
    expect(plates.sort()).toEqual([first.id, second.id].sort());
  });

  it('says why an order goes', async () => {
    const response = await send('nala', 'GET', `/api/orders/${order}/why`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ orderId: order, mode: 'shadow', atRisk: false });
    expect(response.json().printers).toContainEqual(
      expect.objectContaining({ printerId: mittens.id, role: 'chosen' }),
    );
  });

  it('the event stream sends each decision on connect and again when it changes', async () => {
    const base = await eventsBase();
    const socket = new WebSocket(`${base}/api/events`, {
      headers: { cookie: `pb_session=${sessions.nala}` },
    });
    const messages: Array<{ type: string; printerId?: string; decision?: DecisionOut | null }> = [];
    socket.on('message', (data) => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const decisions = () =>
      messages.filter(
        (message) => message.type === 'scheduler' && message.printerId === mittens.id,
      );
    try {
      await until('the decision on connect', () => decisions().length === 1);
      const chosen = decisions()[0]?.decision?.start?.plate.plateId;
      const other = chosen === first.id ? second.id : first.id;
      const switched = await send('socks', 'PUT', `/api/printers/${mittens.id}/next-plate`, {
        plateId: other,
      });
      expect(switched.statusCode).toBe(200);
      await until('the changed decision', () =>
        decisions().some((message) => message.decision?.start?.plate.plateId === other),
      );
    } finally {
      socket.close();
    }
  });

  it('switch reserves the chosen candidate, and refuses a plate the printer cannot take', async () => {
    const refused = await send('socks', 'PUT', `/api/printers/${mittens.id}/next-plate`, {
      plateId: '00000000-0000-4000-8000-000000000000',
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('plate_not_possible');
    const other = (await reservation())?.plateId === first.id ? second.id : first.id;
    const switched = await send('socks', 'PUT', `/api/printers/${mittens.id}/next-plate`, {
      plateId: other,
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json().decision.start.plate.plateId).toBe(other);
    expect((await reservation())?.plateId).toBe(other);
  });

  it('a confirmation needs printers.operate, and filaments.map to save the compatibility', async () => {
    const url = `/api/printers/${mittens.id}/start-confirmation`;
    expect((await send('nala', 'POST', url, {})).statusCode).toBe(403);
    expect((await send('socks', 'POST', url, { saveCompatibility: true })).statusCode).toBe(403);
    expect((await reservation())?.confirmedAt).toBeNull();
  });

  it('a confirmation this time only freezes the reserved start, in shadow mode too', async () => {
    const url = `/api/printers/${mittens.id}/start-confirmation`;
    const response = await send('socks', 'POST', url, {});
    expect(response.statusCode).toBe(200);
    expect(response.json().linked).toEqual([]);
    expect(response.json().decision.start.confirmation).toMatchObject({ confirmedBy: 'socks' });
    expect(await reservation()).toMatchObject({ confirmedBy: 'socks', frozen: true });
    const again = await send('socks', 'POST', url, {});
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('nothing_to_confirm');
    expect(mittens.sim.printStarts).toEqual([]);
  });

  it('cancel makes the printer wait, and its candidates stay', async () => {
    const response = await send('socks', 'POST', `/api/printers/${mittens.id}/next-plate/cancel`);
    expect(response.statusCode).toBe(200);
    expect(response.json().decision).toMatchObject({
      kind: 'wait',
      wait: { reason: 'cancelled_by_person' },
    });
    expect(await reservation()).toBeUndefined();
    const candidates = await send('socks', 'GET', `/api/printers/${mittens.id}/candidates`);
    expect(candidates.json().candidates).toHaveLength(2);
  });

  it('plate cleared answers with the decision', async () => {
    const response = await clearPlate();
    expect(response.statusCode).toBe(200);
    expect(response.json().decisions).toEqual([
      expect.objectContaining({ printerId: mittens.id, kind: 'start' }),
    ]);
    expect((await reservation())?.confirmedAt).toBeNull();
  });

  it('the macro at the printer confirms the start for this print only, with nobody behind it', async () => {
    const before = await reservation();
    expect(before?.awaitsConfirmation).toBe(true);
    expect(before?.confirmedAt).toBeNull();
    mittens.sim.emitConsole('// action:plastic_barrel_start_confirm');
    await until('the confirmation', async () => (await reservation())?.confirmedAt != null);
    expect(await reservation()).toMatchObject({
      confirmedBy: null,
      confirmedById: null,
      frozen: true,
    });
    expect(await decisionOf()).toMatchObject({ start: { confirmation: { confirmedBy: null } } });
    expect((await farm.t.colours.getProfile(farm.pla))?.filamentIds).toEqual([]);
    expect(mittens.sim.printStarts).toEqual([]);
    // The next plate waits for a confirmation again, from a chat this time.
    await send('socks', 'POST', `/api/printers/${mittens.id}/next-plate/cancel`);
    await clearPlate();
  });

  it('a chat confirms for its user, and saves the compatibility only with filaments.map', async () => {
    const denied = await confirmFrom('7002', { saveCompatibility: true });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe('missing_permission');
    expect((await confirmFrom('7999', {})).json().code).toBe('link_not_found');
    const saved = await confirmFrom('7001', { saveCompatibility: true });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().linked).toEqual([
      { slot: 0, filamentProfileId: farm.pla, filamentId: '11' },
    ]);
    expect(await reservation()).toMatchObject({ confirmedBy: 'whiskers' });
    expect((await farm.t.colours.getProfile(farm.pla))?.filamentIds).toEqual(['11']);
  });

  it('the event stream sends a printing printer’s likely decision again when presence moves it', async () => {
    const base = await eventsBase();
    const socket = new WebSocket(`${base}/api/events`, {
      headers: { cookie: `pb_session=${sessions.nala}` },
    });
    const messages: Array<{ type: string; printerId?: string; decision?: DecisionOut | null }> = [];
    socket.on('message', (data) => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const likely = () =>
      messages.flatMap((message) =>
        message.type === 'scheduler' &&
        message.printerId === mittens.id &&
        message.decision?.likely === true
          ? [message.decision]
          : [],
      );
    const locationId = (await farm.t.locations.default()).id;
    const coming = (from: string, to: string) =>
      send('socks', 'POST', '/api/presence/changes', { kind: 'coming', locationId, from, to });
    try {
      // The clock stands at 03:00; the print ends about half an hour later.
      mittens.sim.files.put('cat-toy-long.gcode', new TextEncoder().encode('G1 X1\n'));
      mittens.sim.setFileMetadata('cat-toy-long.gcode', { estimated_time: 1800 });
      mittens.sim.startPrint('cat-toy-long.gcode');
      await until('the print', () => farm.t.farm.view(mittens.id)?.remainingS != null);
      // Someone comes at 07:00 to clear it, so the printer has a likely next plate.
      expect((await coming('2026-10-26T07:00:00Z', '2026-10-26T08:00:00Z')).statusCode).toBe(201);
      await until('the likely decision', () => likely().length > 0);
      const later = likely().at(-1)?.start?.plate.heatAt ?? '';
      // Coming at 04:00 instead clears it earlier: only the likely decision changes.
      expect((await coming('2026-10-26T04:00:00Z', '2026-10-26T05:00:00Z')).statusCode).toBe(201);
      await until('the likely decision moved', () =>
        likely().some((decision) => (decision.start?.plate.heatAt ?? later) < later),
      );
    } finally {
      socket.close();
      mittens.sim.finishPrint('complete');
      await until(
        'the plate waits',
        () => farm.t.farm.view(mittens.id)?.state === 'awaiting_clear',
      );
      await send('socks', 'POST', '/api/printers/plate-cleared', {
        printers: [{ id: mittens.id }],
      });
    }
  });

  it('while off there is nothing to decide, skip or switch', async () => {
    await setMode('off');
    const decisions = await send('socks', 'GET', '/api/scheduler/decisions');
    expect(decisions.json()).toEqual({ mode: 'off', decisions: [], reservations: [] });
    const cancel = await send('socks', 'POST', `/api/printers/${mittens.id}/next-plate/cancel`);
    expect(cancel.statusCode).toBe(409);
    expect(cancel.json().code).toBe('scheduler_off');
    const switched = await send('socks', 'PUT', `/api/printers/${mittens.id}/next-plate`, {
      plateId: first.id,
    });
    expect(switched.json().code).toBe('scheduler_off');
    const url = `/api/printers/${mittens.id}/start-confirmation`;
    expect((await send('socks', 'POST', url, {})).json().code).toBe('nothing_to_confirm');
    expect(mittens.sim.printStarts).toEqual([]);
  });
});
