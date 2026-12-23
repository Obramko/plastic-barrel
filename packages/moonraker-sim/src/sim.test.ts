import { afterEach, describe, expect, it } from 'vitest';
import { MoonrakerSim, type SimSpoolman } from './sim.ts';
import { TestClient } from './test-client.ts';

let sim: MoonrakerSim | undefined;
const clients: TestClient[] = [];

async function setup(apiKey = 'cat-key'): Promise<{ sim: MoonrakerSim; client: TestClient }> {
  sim = await MoonrakerSim.start({ apiKey });
  const client = await TestClient.open(sim);
  clients.push(client);
  return { sim, client };
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await sim?.stop();
  sim = undefined;
});

describe('MoonrakerSim', () => {
  it('accepts the right API key and records the user agent', async () => {
    const { sim, client } = await setup();
    const reply = await client.call('server.connection.identify', {
      client_name: 'test',
      version: '1',
      type: 'other',
      url: 'x',
      api_key: 'cat-key',
    });
    expect(reply.error).toBeUndefined();
    expect(sim.userAgents).toEqual(['test-client/1']);
  });

  it('rejects a wrong API key with code 401 and refuses calls before identify', async () => {
    const { client } = await setup();
    expect((await client.call('server.info')).error?.code).toBe(401);
    const reply = await client.call('server.connection.identify', { api_key: 'dog-key' });
    expect(reply.error?.code).toBe(401);
  });

  it('returns the full requested state on subscribe', async () => {
    const { client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    const reply = await client.call('printer.objects.subscribe', {
      objects: { heater_bed: null, print_stats: ['state'] },
    });
    expect(reply.result).toMatchObject({
      status: {
        heater_bed: { temperature: 22, target: 0, power: 0 },
        print_stats: { state: 'standby' },
      },
    });
  });

  it('goes off the network: drops its clients, cuts every new connection and counts them', async () => {
    const { sim, client } = await setup();
    const closed = new Promise<void>((resolve) => client.onClose(resolve));
    sim.setOffline(true);
    await closed;
    await expect(TestClient.open(sim)).rejects.toThrow();
    await expect(fetch(`${sim.url}/server/info`)).rejects.toThrow();
    expect(sim.offlineAttempts).toBe(2);
    sim.setOffline(false);
    const back = await TestClient.open(sim);
    clients.push(back);
    expect(
      (await back.call('server.connection.identify', { api_key: 'cat-key' })).error,
    ).toBeUndefined();
    expect(sim.offlineAttempts).toBe(2);
  });

  it('switches every stepper on and off together', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    const steppers = async () => {
      const reply = await client.call('printer.objects.query', {
        objects: { stepper_enable: ['steppers'] },
      });
      return (reply.result as { status: { stepper_enable: { steppers: object } } }).status
        .stepper_enable.steppers;
    };
    expect(Object.values(await steppers())).toEqual([false, false, false, false]);
    sim.setSteppersEnabled(true);
    expect(Object.values(await steppers())).toEqual([true, true, true, true]);
    sim.setSteppersEnabled(false);
    expect(Object.values(await steppers())).toEqual([false, false, false, false]);
  });

  describe('excluded objects', () => {
    const FILE = [
      "EXCLUDE_OBJECT_DEFINE NAME='feather clip A' CENTER=10,10",
      'EXCLUDE_OBJECT_DEFINE NAME=handle_1 CENTER=40,10',
      'G1 X10 Y10',
    ].join('\n');

    async function excludeStatus(client: TestClient) {
      const reply = await client.call('printer.objects.query', {
        objects: { exclude_object: ['objects', 'excluded_objects'] },
      });
      return (
        reply.result as {
          status: {
            exclude_object: { objects: Array<{ name: string }>; excluded_objects: string[] };
          };
        }
      ).status.exclude_object;
    }

    it('the simulator lists an excluded object until the next print', async () => {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.files.put('wand.gcode', new TextEncoder().encode(FILE));
      sim.files.put('mouse.gcode', new TextEncoder().encode('G1 X1'));
      expect(await excludeStatus(client)).toEqual({ objects: [], excluded_objects: [] });
      sim.startPrint('wand.gcode');
      expect((await excludeStatus(client)).objects.map((o) => o.name)).toEqual([
        'FEATHER CLIP A',
        'HANDLE_1',
      ]);
      await client.call('printer.gcode.script', {
        script: "EXCLUDE_OBJECT NAME='feather clip A'\nEXCLUDE_OBJECT NAME=handle_1",
      });
      expect((await excludeStatus(client)).excluded_objects).toEqual([
        'FEATHER CLIP A',
        'HANDLE_1',
      ]);
      sim.finishPrint('complete');
      expect((await excludeStatus(client)).excluded_objects).toEqual([
        'FEATHER CLIP A',
        'HANDLE_1',
      ]);
      sim.startPrint('mouse.gcode');
      expect(await excludeStatus(client)).toEqual({ objects: [], excluded_objects: [] });
    });

    it('upper-cases names as Klipper does and resolves them without regard to case', async () => {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.files.put('wand.gcode', new TextEncoder().encode(FILE));
      sim.startPrint('wand.gcode');
      sim.excludeObject('handle_1');
      sim.excludeObject('Handle_1');
      expect((await excludeStatus(client)).excluded_objects).toEqual(['HANDLE_1']);
    });

    it('refuses an object the print does not have', async () => {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.files.put('wand.gcode', new TextEncoder().encode(FILE));
      sim.startPrint('wand.gcode');
      const reply = await client.call('printer.gcode.script', {
        script: 'EXCLUDE_OBJECT NAME=laser_mouse',
      });
      expect(reply.error?.code).toBe(400);
      expect((await excludeStatus(client)).excluded_objects).toEqual([]);
    });

    it('lists the centre and the outline of each object, and the one printing now', async () => {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.files.put(
        'wand.gcode',
        new TextEncoder().encode(
          [
            'EXCLUDE_OBJECT_DEFINE NAME=handle_1 CENTER=70,80 POLYGON=[[60,70],[80,70],[80,90],[60,90]]',
            'EXCLUDE_OBJECT_DEFINE NAME=handle_2 CENTER=100.5,80',
            'G1 X10 Y10',
          ].join('\n'),
        ),
      );
      sim.startPrint('wand.gcode');
      sim.setCurrentObject('handle_2');
      const reply = await client.call('printer.objects.query', {
        objects: { exclude_object: ['objects', 'current_object'] },
      });
      expect(
        (reply.result as { status: { exclude_object: unknown } }).status.exclude_object,
      ).toEqual({
        objects: [
          {
            name: 'HANDLE_1',
            center: [70, 80],
            polygon: [
              [60, 70],
              [80, 70],
              [80, 90],
              [60, 90],
            ],
          },
          { name: 'HANDLE_2', center: [100.5, 80] },
        ],
        current_object: 'HANDLE_2',
      });
    });

    it('forgets the skipped objects on RESET=1', async () => {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.files.put('wand.gcode', new TextEncoder().encode(FILE));
      sim.startPrint('wand.gcode');
      await client.call('printer.gcode.script', { script: 'EXCLUDE_OBJECT NAME=handle_1' });
      await client.call('printer.gcode.script', { script: 'EXCLUDE_OBJECT RESET=1' });
      expect((await excludeStatus(client)).excluded_objects).toEqual([]);
    });
  });

  it('applies a status change queued for after the subscribe at the next request', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.queueStatusAfterSubscribe({ print_stats: { state: 'printing' } });
    const objects = { print_stats: ['state'] };
    await client.call('printer.objects.query', { objects });
    const subscribed = await client.call('printer.objects.subscribe', { objects });
    expect(subscribed.result).toMatchObject({ status: { print_stats: { state: 'standby' } } });
    const queried = await client.call('printer.objects.query', { objects });
    expect(queried.result).toMatchObject({ status: { print_stats: { state: 'printing' } } });
  });

  it('announces a shutdown, then sends the webhooks state with the reason', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.objects.subscribe', { objects: { webhooks: null } });
    sim.setKlippy('shutdown', 'Heater extruder not heating at expected rate');
    await client.flush();
    expect(client.notifications.map((n) => n.method)).toEqual([
      'notify_klippy_shutdown',
      'notify_status_update',
    ]);
    expect(client.notifications[1]?.params[0]).toEqual({
      webhooks: {
        state: 'shutdown',
        state_message: 'Heater extruder not heating at expected rate',
      },
    });
  });

  it('printer.emergency_stop shuts Klipper down and ends the job at once', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.objects.subscribe', {
      objects: { webhooks: null, print_stats: ['state'] },
    });
    sim.files.put('wand.gcode', new Uint8Array(1));
    sim.startPrint('wand.gcode');
    expect((await client.call('printer.emergency_stop')).result).toBe('ok');
    sim.tick(100_000);
    const reply = await client.call('printer.info');
    expect(reply.result).toMatchObject({
      state: 'shutdown',
      state_message: 'Shutdown due to webhooks request',
    });
    await client.flush();
    expect(client.notifications.map((n) => n.params[0])).toContainEqual({
      print_stats: { state: 'error' },
    });
  });

  it('a cancel waits behind a long command, and an emergency stop goes out at once', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.files.put('wand.gcode', new Uint8Array(1));
    sim.startPrint('wand.gcode');
    sim.beginLongCommand('BED_MESH_CALIBRATE');
    expect(sim.longCommand).toBe('BED_MESH_CALIBRATE');

    let cancelled: { result?: unknown; error?: { code: number } } | null = null;
    void client.call('printer.print.cancel').then((reply) => {
      cancelled = reply;
    });
    let paused = false;
    void client.call('printer.print.pause').then(() => {
      paused = true;
    });
    expect((await client.call('printer.emergency_stop')).result).toBe('ok');
    await client.flush();
    // As on the farm's printer: the queued cancel got no answer after the stop.
    expect(cancelled).toBeNull();
    expect(paused).toBe(false);

    // A restart takes Klipper away, and Moonraker fails what still waited for it.
    expect((await client.call('printer.firmware_restart')).result).toBe('ok');
    await client.flush();
    expect(cancelled).toMatchObject({ error: { code: 503 } });
    expect(sim.longCommand).toBeNull();
  });

  it('a cancel queued behind a long command runs once the command ends', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.files.put('wand.gcode', new Uint8Array(1));
    sim.startPrint('wand.gcode');
    sim.beginLongCommand();
    const cancelled = client.call('printer.print.cancel');
    await client.flush();
    sim.finishLongCommand();
    expect((await cancelled).result).toBe('ok');
    const reply = await client.call('printer.objects.query', { objects: { print_stats: null } });
    expect(reply.result).toMatchObject({ status: { print_stats: { state: 'cancelled' } } });
  });

  it('printer.emergency_stop is refused while Klipper is away', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setKlippy('disconnected');
    expect((await client.call('printer.emergency_stop')).error?.code).toBe(503);
  });

  it('printer.firmware_restart takes Klipper through startup back to ready, job forgotten', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.emergency_stop');
    expect((await client.call('printer.firmware_restart')).result).toBe('ok');
    await client.flush();
    expect(client.notifications.map((n) => n.method)).toContain('notify_klippy_disconnected');
    sim.tick(3);
    expect((await client.call('printer.info')).result).toMatchObject({ state: 'startup' });
    sim.tick(4);
    expect((await client.call('printer.info')).result).toMatchObject({ state: 'ready' });
    await client.flush();
    expect(client.notifications.map((n) => n.method)).toContain('notify_klippy_ready');
    const reply = await client.call('printer.objects.query', { objects: { print_stats: null } });
    expect(reply.result).toMatchObject({ status: { print_stats: { state: 'standby' } } });
  });

  it('printer.restart cannot bring back boards that shut down: Klipper lands in error', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.emergency_stop');
    expect((await client.call('printer.restart')).result).toBe('ok');
    sim.tick(7);
    expect((await client.call('printer.info')).result).toMatchObject({ state: 'error' });
    await client.call('printer.firmware_restart');
    sim.tick(7);
    expect((await client.call('printer.info')).result).toMatchObject({ state: 'ready' });
  });

  it('printer.restart clears a Klipper error when the boards run', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setKlippy('error', 'Option in the wrong section');
    await client.call('printer.restart');
    sim.tick(7);
    expect((await client.call('printer.info')).result).toMatchObject({ state: 'ready' });
  });

  it.each(['printer.restart', 'printer.firmware_restart'])(
    '%s fails on demand, and answers ok with Klipper away, as Moonraker does',
    async (method) => {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.fail(method, 'Not today');
      expect((await client.call(method)).error?.code).toBe(500);
      sim.fail(method, null);
      sim.setKlippy('disconnected');
      expect((await client.call(method)).result).toBe('ok');
      sim.tick(7);
      expect((await client.call('printer.info')).result).toMatchObject({ state: 'disconnected' });
    },
  );

  it('runs a delayed G-code of the config its initial_duration after Klipper is back', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setKlipperSections({
      'delayed_gcode bed_off_at_start': {
        initial_duration: '5.0',
        gcode:
          '\nSET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=1\nG4 P2000\nSET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0',
      },
      'delayed_gcode later_by_hand': { gcode: '\nSET_HEATER_TEMPERATURE HEATER=extruder TARGET=1' },
    });
    sim.setStatus({ extruder: { target: 0 } });
    await client.call('printer.firmware_restart');
    sim.tick(7);
    await client.call('printer.gcode.script', {
      script: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=70',
    });
    sim.tick(4);
    const bed = async () =>
      (await client.call('printer.objects.query', { objects: { heater_bed: ['target'] } })).result;
    expect(await bed()).toMatchObject({ status: { heater_bed: { target: 70 } } });
    sim.tick(1);
    expect(await bed()).toMatchObject({ status: { heater_bed: { target: 0 } } });
    const extruder = await client.call('printer.objects.query', {
      objects: { extruder: ['target'] },
    });
    expect(extruder.result).toMatchObject({ status: { extruder: { target: 0 } } });
  });

  it('an emergency stop during a restart keeps Klipper shut down', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.emergency_stop');
    await client.call('printer.firmware_restart');
    sim.tick(3);
    await client.call('printer.emergency_stop');
    sim.tick(7);
    expect((await client.call('printer.info')).result).toMatchObject({ state: 'shutdown' });
  });

  it('sends only changed fields and keeps the rest of the state', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.objects.subscribe', { objects: { heater_bed: null } });
    sim.setStatus({ heater_bed: { target: 60 } });
    await client.flush();
    const update = client.notifications.find((n) => n.method === 'notify_status_update');
    expect(update?.params[0]).toEqual({ heater_bed: { target: 60 } });
    const query = await client.call('printer.objects.query', { objects: { heater_bed: null } });
    expect(query.result).toMatchObject({ status: { heater_bed: { temperature: 22, target: 60 } } });
  });

  it('drops subscriptions when Klipper disconnects', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    await client.call('printer.objects.subscribe', { objects: { heater_bed: null } });
    sim.setKlippy('disconnected');
    sim.setKlippy('ready');
    sim.setStatus({ heater_bed: { target: 60 } });
    await client.flush();
    const methods = client.notifications.map((n) => n.method);
    expect(methods).toContain('notify_klippy_disconnected');
    expect(methods).toContain('notify_klippy_ready');
    expect(methods).not.toContain('notify_status_update');
  });

  it('broadcasts console lines', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.emitConsole('// purr');
    await client.flush();
    expect(client.notifications).toContainEqual({
      jsonrpc: '2.0',
      method: 'notify_gcode_response',
      params: ['// purr'],
    });
  });

  it('rejects unknown methods with -32601', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    expect((await client.call('printer.reboot_cat', { filename: 'x' })).error?.code).toBe(-32601);
    expect(sim.received.map((r) => r.method)).toEqual([
      'server.connection.identify',
      'printer.reboot_cat',
    ]);
  });

  describe('job history', () => {
    const identify = (client: TestClient) =>
      client.call('server.connection.identify', { api_key: 'cat-key' });
    const at = (seconds: number) => new Date(seconds * 1000);
    const list = async (client: TestClient, params: Record<string, unknown>) => {
      const reply = await client.call('server.history.list', params);
      return (reply.result as { jobs: Array<Record<string, unknown>> }).jobs;
    };

    it('the simulator lists jobs since a time, oldest first', async () => {
      const { sim, client } = await setup();
      await identify(client);
      sim.addHistoryJob({
        filename: 'Wand handle.gcode',
        status: 'completed',
        startedAt: at(1_000),
        endedAt: at(1_600),
      });
      sim.addHistoryJob({
        filename: 'Laser mouse.gcode',
        status: 'klippy_shutdown',
        startedAt: at(2_000),
        endedAt: at(2_100),
        printedS: 90,
        filamentMm: 1500.5,
      });
      sim.addHistoryJob({
        filename: 'Feather clip A.gcode',
        status: 'interrupted',
        startedAt: at(3_000),
        endedAt: null,
      });

      const jobs = await list(client, { since: 1_500, order: 'asc' });
      expect(jobs).toMatchObject([
        {
          job_id: '000002',
          filename: 'Laser mouse.gcode',
          status: 'klippy_shutdown',
          start_time: 2_000,
          end_time: 2_100,
          print_duration: 90,
          total_duration: 100,
          filament_used: 1500.5,
        },
        {
          job_id: '000003',
          filename: 'Feather clip A.gcode',
          status: 'interrupted',
          start_time: 3_000,
          end_time: null,
          print_duration: 0,
          filament_used: 0,
        },
      ]);
      expect((await list(client, {})).map((job) => job.job_id)).toEqual([
        '000003',
        '000002',
        '000001',
      ]);
      // `before` goes by the end: a job that has not ended is left out, as one ending at it is.
      expect(
        (await list(client, { before: 2_500, order: 'asc' })).map((job) => job.job_id),
      ).toEqual(['000001', '000002']);
      expect(
        (await list(client, { before: 3_500, order: 'asc' })).map((job) => job.job_id),
      ).toEqual(['000001', '000002']);
      expect(
        (await list(client, { before: 2_100, order: 'asc' })).map((job) => job.job_id),
      ).toEqual(['000001']);
    });

    it('since is strict: a job that started at that second is not listed', async () => {
      const { sim, client } = await setup();
      await identify(client);
      sim.addHistoryJob({
        filename: 'Wand handle.gcode',
        status: 'completed',
        startedAt: at(1_000),
        endedAt: at(1_600),
      });
      expect(await list(client, { since: 1_000 })).toEqual([]);
      expect(await list(client, { since: 999.5 })).toHaveLength(1);
    });

    it('pages with start and limit', async () => {
      const { sim, client } = await setup();
      await identify(client);
      for (let i = 0; i < 5; i++) {
        sim.addHistoryJob({
          filename: `Wand handle ${i}.gcode`,
          status: 'completed',
          startedAt: at(1_000 + i),
          endedAt: at(1_100 + i),
        });
      }
      const reply = await client.call('server.history.list', { order: 'asc', start: 2, limit: 2 });
      expect((reply.result as { count: number }).count).toBe(2);
      const page = await list(client, { order: 'asc', start: 2, limit: 2 });
      expect(page.map((job) => job.filename)).toEqual([
        'Wand handle 2.gcode',
        'Wand handle 3.gcode',
      ]);
    });

    it('a job started here carries the simulator clock, and ends with it', async () => {
      const { sim, client } = await setup();
      await identify(client);
      sim.setTime(at(5_000));
      sim.files.put('wand.gcode', new Uint8Array(1));
      sim.startPrint('wand.gcode');
      expect(await list(client, {})).toMatchObject([
        { status: 'in_progress', start_time: 5_000, end_time: null },
      ]);
      sim.tick(30);
      sim.finishPrint('complete');
      expect(await list(client, {})).toMatchObject([
        { status: 'completed', start_time: 5_000, end_time: 5_030, total_duration: 30 },
      ]);
      expect((await list(client, {}))[0]?.filament_used).toEqual(expect.any(Number));
    });

    it('lists the Spoolman spools of each job as auxiliary data', async () => {
      const { sim, client } = await setup();
      await identify(client);
      sim.addHistoryJob({
        filename: 'Wand handle.gcode',
        status: 'completed',
        startedAt: at(1_000),
        endedAt: at(1_600),
        spoolIds: [41, 7],
      });
      sim.addHistoryJob({
        filename: 'Laser mouse.gcode',
        status: 'completed',
        startedAt: at(2_000),
        endedAt: at(2_600),
      });
      const jobs = await list(client, { order: 'asc' });
      expect(jobs.map((job) => job.auxiliary_data)).toEqual([
        [
          {
            provider: 'spoolman',
            name: 'spool_ids',
            value: [41, 7],
            description: 'Spool IDs used',
            units: null,
          },
        ],
        [],
      ]);
    });

    it('a simulator without history answers -32601 and leaves the component out', async () => {
      sim = await MoonrakerSim.start({ apiKey: 'cat-key', history: false });
      const client = await TestClient.open(sim);
      clients.push(client);
      await identify(client);
      expect((await client.call('server.history.list', {})).error?.code).toBe(-32601);
      const info = await client.call('server.info');
      expect((info.result as { components: string[] }).components).not.toContain('history');
    });
  });

  it('serves the temperature store, built from the live state unless set', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setStatus({ 'temperature_sensor mcu_temp': { temperature: 40 } });
    expect((await client.call('server.temperature_store')).result).toEqual({
      heater_bed: { temperatures: [22], targets: [0], powers: [0] },
      extruder: { temperatures: [22], targets: [0], powers: [0] },
      'temperature_sensor mcu_temp': { temperatures: [40] },
    });
    sim.setTemperatureStore({ extruder: { temperatures: [1, 2] } });
    expect((await client.call('server.temperature_store')).result).toEqual({
      extruder: { temperatures: [1, 2] },
    });
    sim.setTemperatureStore(null);
    expect((await client.call('server.temperature_store')).error?.code).toBe(404);
  });

  it('keeps sampling the temperature store while Klipper is down, repeating the last values', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setStatus({ heater_bed: { temperature: 250, target: 250, power: 0.8 } });
    sim.sampleTemperatures(2);
    sim.setKlippy('shutdown', 'Heater heater_bed not heating at expected rate');
    sim.sampleTemperatures(3);
    sim.setKlippy('ready');
    sim.setStatus({ heater_bed: { temperature: 40, target: 0, power: 0 } });
    sim.sampleTemperatures(1);
    const store = (await client.call('server.temperature_store')).result as Record<
      string,
      Record<string, unknown[]>
    >;
    expect(store.heater_bed).toEqual({
      temperatures: [250, 250, 250, 250, 250, 40],
      targets: [250, 250, 250, 250, 250, 0],
      powers: [0.8, 0.8, 0.8, 0.8, 0.8, 0],
    });
  });

  it('reports the host and its throttling, and Moonraker warnings', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setWarnings(['Moonraker purrs too loudly']);
    expect(((await client.call('server.info')).result as { warnings: string[] }).warnings).toEqual([
      'Moonraker purrs too loudly',
    ]);
    sim.setHost({ cpuTemp: 81, throttledBits: 0x10001 });
    await client.flush();
    expect(client.notifications.map((n) => n.method)).toEqual([
      'notify_proc_stat_update',
      'notify_cpu_throttled',
    ]);
    expect(client.notifications[1]?.params).toEqual([
      { bits: 0x10001, flags: ['Under-Voltage Detected', 'Previously Under-Volted'] },
    ]);
    expect((await client.call('machine.proc_stats')).result).toMatchObject({
      cpu_temp: 81,
      throttled_state: { bits: 0x10001 },
    });
  });

  it('tells about the host and the printer software', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    expect((await client.call('machine.system_info')).result).toMatchObject({
      system_info: {
        cpu_info: { cpu_count: 4, model: 'Cat board 4 Rev 1.0' },
        distribution: { name: 'Debian GNU/Linux 12 (bookworm)' },
        network: {
          wlan0: {
            ip_addresses: expect.arrayContaining([
              expect.objectContaining({ family: 'ipv4', address: '192.0.2.31' }),
            ]),
          },
        },
      },
    });
    expect((await client.call('printer.info')).result).toMatchObject({
      hostname: 'mittens',
      software_version: 'v0.12.0-sim',
    });
    expect(
      (await client.call('server.files.get_directory', { path: 'gcodes' })).result,
    ).toMatchObject({ disk_usage: { total: 31_000_000_000, used: 6_200_000_000 } });
    sim.setHost({ cpuUsage: 37.5 });
    expect((await client.call('machine.proc_stats')).result).toMatchObject({
      system_cpu_usage: { cpu: 37.5, cpu0: 37.5 },
      system_memory: { total: 3_884_836, used: 884_836 },
      network: { wlan0: { rx_bytes: 123_456, tx_bytes: 654_321 } },
    });
    await client.flush();
    expect(client.notifications.at(-1)?.params[0]).toMatchObject({
      system_cpu_usage: { cpu: 37.5 },
      moonraker_stats: { time: 1_793_073_600 },
    });
  });

  it('lists config files and serves them over HTTP to a client with the key', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setConfigFiles({ 'printer.cfg': '[printer]\nkinematics: corexy\n', 'macros/purr.cfg': '' });
    expect((await client.call('server.files.list', { root: 'config' })).result).toEqual([
      { path: 'macros/purr.cfg', modified: 1_793_000_000, size: 0, permissions: 'rw' },
      { path: 'printer.cfg', modified: 1_793_000_000, size: 29, permissions: 'rw' },
    ]);
    const file = await fetch(`${sim.url}/server/files/config/printer.cfg`, {
      headers: { 'X-Api-Key': 'cat-key' },
    });
    expect(file.status).toBe(200);
    expect(await file.text()).toBe('[printer]\nkinematics: corexy\n');
    expect((await fetch(`${sim.url}/server/files/config/printer.cfg`)).status).toBe(401);
    const missing = await fetch(`${sim.url}/server/files/config/dog.cfg`, {
      headers: { 'X-Api-Key': 'cat-key' },
    });
    expect(missing.status).toBe(404);
    expect(sim.httpRequests).toEqual([
      'GET /server/files/config/printer.cfg',
      'GET /server/files/config/printer.cfg',
      'GET /server/files/config/dog.cfg',
    ]);
  });

  it('serves file metadata', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setFileMetadata('cat-wand-handle.gcode', { estimated_time: 3600 });
    const reply = await client.call('server.files.metadata', { filename: 'cat-wand-handle.gcode' });
    expect(reply.result).toMatchObject({ estimated_time: 3600 });
    expect(
      (await client.call('server.files.metadata', { filename: 'missing.gcode' })).error?.code,
    ).toBe(404);
  });

  it('lists its webcams and tells clients when they change', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    expect((await client.call('server.webcams.list')).result).toEqual({ webcams: [] });
    const whisker = {
      name: 'Whisker cam',
      service: 'mjpegstreamer',
      stream_url: '/webcam/?action=stream',
    };
    sim.setWebcams([whisker]);
    await client.flush();
    expect(client.notifications).toContainEqual({
      jsonrpc: '2.0',
      method: 'notify_webcams_changed',
      params: [{ webcams: [expect.objectContaining({ name: 'Whisker cam', enabled: true })] }],
    });
    expect((await client.call('server.webcams.list')).result).toEqual({
      webcams: [expect.objectContaining({ ...whisker, rotation: 0, aspect_ratio: '4:3' })],
    });
  });

  it('serves a camera snapshot and an MJPEG stream without the API key', async () => {
    const { sim } = await setup();
    const snapshot = await fetch(`${sim.url}/webcam/?action=snapshot`);
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get('content-type')).toBe('image/jpeg');
    const bytes = new Uint8Array(await snapshot.arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);

    const stream = await fetch(`${sim.url}/webcam/?action=stream`);
    expect(stream.headers.get('content-type')).toMatch(/^multipart\/x-mixed-replace;\s*boundary=/);
    const reader = stream.body?.getReader();
    let text = '';
    while (reader !== undefined && (text.match(/Content-Type: image\/jpeg/g) ?? []).length < 2) {
      const { value, done } = await reader.read();
      if (done) break;
      text += Buffer.from(value).toString('latin1');
    }
    await reader?.cancel();
    expect((text.match(/Content-Type: image\/jpeg/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((await fetch(`${sim.url}/webcam/?action=nothing`)).status).toBe(404);
  });

  it('has a runout sensor; running out pauses a print, unless the sensor is off', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    const sensor = 'filament_switch_sensor runout';
    const reply = await client.call('printer.objects.subscribe', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    expect(reply.result).toMatchObject({
      status: { [sensor]: { filament_detected: true, enabled: true } },
    });

    sim.setStatus({ print_stats: { state: 'printing' } });
    sim.setFilament(false);
    await client.flush();
    const query = await client.call('printer.objects.query', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    expect(query.result).toMatchObject({
      status: { [sensor]: { filament_detected: false }, print_stats: { state: 'paused' } },
    });

    sim.setFilament(true);
    sim.setStatus({ print_stats: { state: 'printing' } });
    sim.setFilamentSensorEnabled(false);
    sim.setFilament(false);
    const after = await client.call('printer.objects.query', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    expect(after.result).toMatchObject({
      status: {
        [sensor]: { filament_detected: false, enabled: false },
        print_stats: { state: 'printing' },
      },
    });
  });

  it('sets the nozzle to 0 before every pause when its PAUSE macro does so', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    sim.setPauseMacroHeaterOff(true);
    sim.setStatus({ print_stats: { state: 'printing' }, extruder: { target: 220 } });
    sim.setFilament(false);
    const runout = await client.call('printer.objects.query', {
      objects: { extruder: ['target'], heater_bed: ['target'], print_stats: ['state'] },
    });
    expect(runout.result).toMatchObject({
      status: { extruder: { target: 0 }, print_stats: { state: 'paused' } },
    });

    sim.setFilament(true);
    sim.setStatus({ print_stats: { state: 'standby' } });
    sim.files.put('wand.gcode', new TextEncoder().encode('G1 X1'));
    sim.startPrint('wand.gcode');
    sim.setStatus({ extruder: { target: 230 } });
    sim.pausePrint();
    const paused = await client.call('printer.objects.query', {
      objects: { extruder: ['target'], print_stats: ['state'] },
    });
    expect(paused.result).toMatchObject({
      status: { extruder: { target: 0 }, print_stats: { state: 'paused' } },
    });
  });

  it('turns the runout sensor off after a runout pause when its PAUSE macro does so', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    const sensor = 'filament_switch_sensor runout';
    await client.call('printer.objects.subscribe', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    sim.setPauseMacroDisablesSensor(true);
    sim.setStatus({ print_stats: { state: 'printing' } });
    await client.flush();
    client.notifications.length = 0;

    sim.setFilament(false);
    await client.flush();
    const updates = client.notifications
      .filter((n) => n.method === 'notify_status_update')
      .map((n) => n.params[0]);
    expect(updates).toEqual([
      { [sensor]: { filament_detected: false }, print_stats: { state: 'paused' } },
      { [sensor]: { enabled: false } },
    ]);
    const query = await client.call('printer.objects.query', {
      objects: { [sensor]: null, print_stats: ['state'] },
    });
    expect(query.result).toMatchObject({
      status: {
        [sensor]: { filament_detected: false, enabled: false },
        print_stats: { state: 'paused' },
      },
    });
  });

  describe('bed mesh', () => {
    const FRESH = [
      [0.01, 0.02, 0.03],
      [0.02, 0.04, 0.05],
      [0.01, 0.03, 0.04],
    ];
    const SAVED = [
      [0.1, 0.1],
      [0.2, 0.2],
    ];

    async function subscribed(fields: string[] | null = ['probed_matrix']) {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      const reply = await client.call('printer.objects.subscribe', {
        objects: { bed_mesh: fields },
      });
      const updates = () =>
        client.notifications
          .filter((n) => n.method === 'notify_status_update')
          .map((n) => n.params[0]);
      return { sim, client, reply, updates };
    }

    it('lists a probe and a bed mesh and starts with a 5x5 default profile loaded', async () => {
      const { client, reply } = await subscribed();
      const listed = await client.call('printer.objects.list');
      expect((listed.result as { objects: string[] }).objects).toEqual(
        expect.arrayContaining(['probe', 'bed_mesh']),
      );
      const matrix = (reply.result as { status: { bed_mesh: { probed_matrix: number[][] } } })
        .status.bed_mesh.probed_matrix;
      expect(matrix).toHaveLength(5);
      for (const row of matrix) expect(row).toHaveLength(5);
      const query = await client.call('printer.objects.query', {
        objects: { bed_mesh: null },
      });
      const mesh = (query.result as { status: { bed_mesh: Record<string, unknown> } }).status
        .bed_mesh;
      expect(mesh.profile_name).toBe('default');
      expect(mesh.probed_matrix).toEqual(matrix);
    });

    it('answers a query for the rest of the object on demand', async () => {
      const { client } = await subscribed();
      const query = await client.call('printer.objects.query', {
        objects: { bed_mesh: ['mesh_min', 'mesh_max', 'profile_name', 'profiles'] },
      });
      const mesh = (query.result as { status: { bed_mesh: Record<string, unknown> } }).status
        .bed_mesh;
      expect(Object.keys(mesh).sort()).toEqual([
        'mesh_max',
        'mesh_min',
        'profile_name',
        'profiles',
      ]);
      expect(mesh.mesh_min).toEqual([20, 20]);
      expect(mesh.mesh_max).toEqual([220, 220]);
      const profiles = mesh.profiles as Record<
        string,
        { points: number[][]; mesh_params: Record<string, unknown> }
      >;
      expect(Object.keys(profiles)).toEqual(['default']);
      expect(profiles.default?.points).toHaveLength(5);
      expect(profiles.default?.mesh_params).toMatchObject({ x_count: 5, y_count: 5 });
    });

    it('keeps the interpolated mesh_matrix apart from the probed points', async () => {
      const { client } = await subscribed();
      const query = await client.call('printer.objects.query', {
        objects: { bed_mesh: ['probed_matrix', 'mesh_matrix'] },
      });
      const mesh = (
        query.result as {
          status: { bed_mesh: { probed_matrix: number[][]; mesh_matrix: number[][] } };
        }
      ).status.bed_mesh;
      expect(mesh.mesh_matrix.length).toBeGreaterThan(mesh.probed_matrix.length);
    });

    it('publishes a fresh probed_matrix only when the next print starts', async () => {
      const { sim, client, updates } = await subscribed();
      sim.setStatus({ print_stats: { state: 'standby' } });
      sim.probeOnPrintStart(FRESH);
      await client.flush();
      expect(updates()).toEqual([]);

      sim.setStatus({ print_stats: { state: 'printing' } });
      await client.flush();
      expect(updates()).toEqual([{ bed_mesh: { probed_matrix: FRESH } }]);

      // One mesh per start: a pause and resume, or a second start, publishes nothing new.
      sim.setStatus({ print_stats: { state: 'paused' } });
      sim.setStatus({ print_stats: { state: 'printing' } });
      await client.flush();
      expect(updates()).toHaveLength(1);
    });

    it('saves a print-start probe into the default profile, as BED_MESH_CALIBRATE does', async () => {
      const { sim, client, updates } = await subscribed(['probed_matrix', 'profile_name']);
      sim.setSavedProfile('socks', SAVED);
      sim.loadProfile('socks');
      await client.flush();
      const before = updates().length;

      sim.probeOnPrintStart(FRESH);
      sim.setStatus({ print_stats: { state: 'printing' } });
      await client.flush();
      // The matrix and the profile name arrive in one update, as from Klipper.
      expect(updates().slice(before)).toEqual([
        { bed_mesh: { probed_matrix: FRESH, profile_name: 'default' } },
      ]);
      const query = await client.call('printer.objects.query', {
        objects: { bed_mesh: ['probed_matrix', 'profile_name', 'profiles'] },
      });
      const mesh = (query.result as { status: { bed_mesh: Record<string, unknown> } }).status
        .bed_mesh;
      const profiles = mesh.profiles as Record<string, { points: number[][] }>;
      expect(mesh.profile_name).toBe('default');
      expect(profiles.default?.points).toEqual(FRESH);
      expect(profiles.socks?.points).toEqual(SAVED);
    });

    it('publishes nothing at a print start unless a mesh was queued, and can unqueue it', async () => {
      const { sim, client, updates } = await subscribed();
      sim.setStatus({ print_stats: { state: 'printing' } });
      sim.setStatus({ print_stats: { state: 'standby' } });
      sim.probeOnPrintStart(FRESH);
      sim.probeOnPrintStart(null);
      sim.setStatus({ print_stats: { state: 'printing' } });
      await client.flush();
      expect(updates()).toEqual([]);
    });

    it('sends only the fields a client subscribed to, and only when they change', async () => {
      const { sim, client, updates } = await subscribed();
      sim.setSavedProfile('socks', SAVED);
      await client.flush();
      expect(updates()).toEqual([]);

      sim.loadProfile('socks');
      sim.loadProfile('socks');
      await client.flush();
      expect(updates()).toEqual([{ bed_mesh: { probed_matrix: SAVED } }]);
    });

    it('loads a saved profile into probed_matrix, as BED_MESH_PROFILE LOAD does', async () => {
      const { sim, client } = await subscribed(['probed_matrix', 'profile_name']);
      sim.setSavedProfile('socks', SAVED);
      sim.loadProfile('socks');
      await client.flush();
      const query = await client.call('printer.objects.query', {
        objects: { bed_mesh: ['probed_matrix', 'profile_name', 'profiles'] },
      });
      const mesh = (query.result as { status: { bed_mesh: Record<string, unknown> } }).status
        .bed_mesh;
      expect(mesh.probed_matrix).toEqual(SAVED);
      expect(mesh.profile_name).toBe('socks');
      expect(Object.keys(mesh.profiles as object).sort()).toEqual(['default', 'socks']);
      expect(() => sim.loadProfile('missing')).toThrow(/missing/);
    });

    it('sends an empty matrix after clearBedMesh', async () => {
      const { sim, client, updates } = await subscribed();
      sim.clearBedMesh();
      await client.flush();
      expect(updates()).toEqual([{ bed_mesh: { probed_matrix: [] } }]);
      const query = await client.call('printer.objects.query', {
        objects: { bed_mesh: ['profile_name'] },
      });
      expect(query.result).toMatchObject({ status: { bed_mesh: { profile_name: '' } } });
    });

    it('can lack a probe, or a bed mesh', async () => {
      const { sim, client } = await subscribed();
      sim.withoutProbe();
      const listed = await client.call('printer.objects.list');
      const objects = (listed.result as { objects: string[] }).objects;
      expect(objects).not.toContain('probe');
      expect(objects).toContain('bed_mesh');

      sim.withoutBedMesh();
      const after = await client.call('printer.objects.list');
      expect((after.result as { objects: string[] }).objects).not.toContain('bed_mesh');
      const query = await client.call('printer.objects.query', {
        objects: { bed_mesh: ['probed_matrix'] },
      });
      expect(query.result).toMatchObject({ status: {} });
      expect((query.result as { status: object }).status).not.toHaveProperty('bed_mesh');
    });

    async function meshNow(client: Awaited<ReturnType<typeof subscribed>>['client']) {
      const query = await client.call('printer.objects.query', {
        objects: {
          bed_mesh: ['probed_matrix', 'profile_name', 'profiles'],
          configfile: null,
          exclude_object: ['objects'],
        },
      });
      const status = (query.result as { status: Record<string, Record<string, unknown>> }).status;
      return {
        matrix: status.bed_mesh?.probed_matrix as number[][],
        profileName: status.bed_mesh?.profile_name as string,
        profiles: Object.keys(status.bed_mesh?.profiles as object),
        pending: status.configfile?.save_config_pending as boolean,
        pendingItems: status.configfile?.save_config_pending_items as Record<string, unknown>,
        objects: ((status.exclude_object?.objects ?? []) as Array<{ name: string }>).map(
          (o) => o.name,
        ),
      };
    }

    async function gcode(client: Awaited<ReturnType<typeof subscribed>>['client'], script: string) {
      return client.call('printer.gcode.script', { script });
    }

    it('keeps a pending save after a measured profile is removed, as Klipper does', async () => {
      const { sim, client } = await subscribed();
      sim.setSavedProfile('cat_bed', SAVED);
      sim.loadProfile('cat_bed');
      sim.nextProbe(FRESH);
      await gcode(client, 'G28');
      await gcode(client, 'BED_MESH_CALIBRATE PROFILE=plastic_barrel');
      const measured = await meshNow(client);
      expect(measured).toMatchObject({
        matrix: FRESH,
        profileName: 'plastic_barrel',
        profiles: expect.arrayContaining(['plastic_barrel', 'cat_bed', 'default']),
        pending: true,
      });
      expect(measured.pendingItems['bed_mesh plastic_barrel']).toMatchObject({ version: '1' });

      // Klipper's configfile.remove_section marks the section for removal: the item stays, as null.
      await gcode(client, 'BED_MESH_PROFILE REMOVE=plastic_barrel\nBED_MESH_PROFILE LOAD=cat_bed');
      const after = await meshNow(client);
      expect(after.profiles).not.toContain('plastic_barrel');
      expect(after).toMatchObject({
        matrix: SAVED,
        profileName: 'cat_bed',
        pending: true,
        pendingItems: { 'bed_mesh plastic_barrel': null },
      });

      await gcode(client, 'BED_MESH_CLEAR');
      expect(await meshNow(client)).toMatchObject({ matrix: [], profileName: '' });
    });

    it('removes a profile saved before with a pending item, and ignores one it does not hold', async () => {
      const { sim, client } = await subscribed();
      sim.setSavedProfile('cat_bed', SAVED);
      await gcode(client, 'BED_MESH_PROFILE REMOVE=whiskers');
      expect(await meshNow(client)).toMatchObject({ pending: false, pendingItems: {} });
      await gcode(client, 'BED_MESH_PROFILE REMOVE=cat_bed');
      expect(await meshNow(client)).toMatchObject({
        pending: true,
        pendingItems: { 'bed_mesh cat_bed': null },
      });
    });

    it('saves no profile for an adaptive mesh over defined objects, and leaves nothing pending', async () => {
      const { sim, client } = await subscribed();
      sim.nextProbe(FRESH);
      await gcode(
        client,
        [
          'G28',
          'EXCLUDE_OBJECT_DEFINE RESET=1',
          'EXCLUDE_OBJECT_DEFINE NAME=PLASTIC_BARREL_BED POLYGON=[[20,20],[220,20],[220,220],[20,220]]',
          'BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1',
        ].join('\n'),
      );
      const measured = await meshNow(client);
      expect(measured).toMatchObject({
        matrix: FRESH,
        profileName: expect.stringMatching(/^adaptive-/),
        profiles: ['default'],
        pending: false,
        pendingItems: {},
        objects: ['PLASTIC_BARREL_BED'],
      });
      await gcode(client, 'EXCLUDE_OBJECT_DEFINE RESET=1');
      expect((await meshNow(client)).objects).toEqual([]);
    });

    it('saves an adaptive mesh into its profile when no object is defined, or without exclude_object', async () => {
      const { sim, client } = await subscribed();
      await gcode(client, 'G28\nBED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1');
      expect(await meshNow(client)).toMatchObject({ profileName: 'plastic_barrel', pending: true });

      sim.withoutExcludeObject();
      const reply = await gcode(client, 'EXCLUDE_OBJECT_DEFINE RESET=1');
      // Klipper answers an unknown command on the console alone.
      expect(reply.result).toBe('ok');
      expect(client.notifications.at(-1)?.params).toEqual([
        '// Unknown command:"EXCLUDE_OBJECT_DEFINE"',
      ]);
    });

    it('forgets what was pending when Klipper restarts, and a SAVE_CONFIG writes it', async () => {
      const { sim, client } = await subscribed();
      await gcode(client, 'G28\nBED_MESH_CALIBRATE PROFILE=plastic_barrel');
      expect((await meshNow(client)).pending).toBe(true);
      sim.restartKlipper();
      // Klipper is back about seven seconds after a restart.
      sim.tick(10);
      const restarted = await meshNow(client);
      expect(restarted).toMatchObject({ pending: false, pendingItems: {} });
      expect(restarted.profiles).not.toContain('plastic_barrel');

      await gcode(client, 'G28\nBED_MESH_CALIBRATE PROFILE=plastic_barrel');
      await gcode(client, 'SAVE_CONFIG');
      sim.tick(10);
      const saved = await meshNow(client);
      expect(saved).toMatchObject({ pending: false });
      expect(saved.profiles).toContain('plastic_barrel');
    });

    it('replaces the default profile when a measurement names none, as Klipper does', async () => {
      const { sim, client } = await subscribed();
      sim.nextProbe(FRESH);
      await gcode(client, 'G28\nBED_MESH_CALIBRATE');
      const mesh = await meshNow(client);
      expect(mesh).toMatchObject({ matrix: FRESH, profileName: 'default', pending: true });
    });

    it('fails the next measurement with the probe error it was given', async () => {
      const { sim, client } = await subscribed();
      sim.failNextProbe('Probe triggered prior to movement');
      await gcode(client, 'G28');
      const reply = await gcode(client, 'BED_MESH_CALIBRATE PROFILE=plastic_barrel');
      expect(reply.error?.message).toBe('Probe triggered prior to movement');
      expect((await meshNow(client)).profiles).not.toContain('plastic_barrel');
      const again = await gcode(client, 'BED_MESH_CALIBRATE PROFILE=plastic_barrel');
      expect(again.error).toBeUndefined();
    });

    it('refuses to load a profile it does not hold', async () => {
      const { client } = await subscribed();
      const reply = await gcode(client, 'BED_MESH_PROFILE LOAD=whiskers');
      expect(reply.error?.message).toContain('whiskers');
    });
  });

  it('answers M400 and changes nothing by it', async () => {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    const before = structuredClone(sim.toolhead);
    const reply = await client.call('printer.gcode.script', { script: 'M400' });
    expect(reply.error).toBeUndefined();
    expect(sim.toolhead).toEqual(before);
    const { gcode_store: store } = (await client.call('server.gcode_store', { count: 10 }))
      .result as { gcode_store: Array<{ type: string }> };
    expect(store.filter(({ type }) => type === 'response')).toEqual([]);
  });

  describe('FORCE_MOVE', () => {
    async function moving(motion: Parameters<MoonrakerSim['addMotion']>[0]) {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.addMotion(motion);
      return {
        sim,
        client,
        run: (script: string) => client.call('printer.gcode.script', { script }),
      };
    }

    it('turns one motor and leaves it on, with nothing homed and no new position', async () => {
      const { sim, client, run } = await moving({ kinematics: 'cartesian', forceMove: true });
      const reply = await run('FORCE_MOVE STEPPER=stepper_z DISTANCE=10 VELOCITY=5 ACCEL=100');
      expect(reply.error).toBeUndefined();
      await run('FORCE_MOVE STEPPER=stepper_z DISTANCE=-0.5 VELOCITY=5');
      expect(sim.forcedMm).toEqual({ stepper_z: 9.5 });
      expect(sim.toolhead).toMatchObject({ homedAxes: '', position: [0, 0, 0, 0] });
      const { status } = (
        await client.call('printer.objects.query', { objects: { stepper_enable: null } })
      ).result as { status: { stepper_enable: { steppers: Record<string, boolean> } } };
      expect(status.stepper_enable.steppers).toEqual({
        stepper_x: false,
        stepper_y: false,
        stepper_z: true,
        extruder: false,
      });
    });

    it.each([[false], ['off' as const]])(
      'is unknown when switched off (%s): a console line, no error and no move',
      async (forceMove) => {
        const { sim, client, run } = await moving({ kinematics: 'cartesian', forceMove });
        const reply = await run('FORCE_MOVE STEPPER=stepper_z DISTANCE=10 VELOCITY=5');
        expect(reply.result).toBe('ok');
        expect(sim.forcedMm).toEqual({});
        expect(
          client.notifications
            .filter((n) => n.method === 'notify_gcode_response')
            .map((n) => n.params[0]),
        ).toEqual(['// Unknown command:"FORCE_MOVE"']);
      },
    );

    it('refuses a motor it does not have, a missing distance and no speed', async () => {
      const { run } = await moving({ kinematics: 'corexy', forceMove: true });
      const error = async (line: string) => (await run(line)).error?.message;
      expect(await error('FORCE_MOVE STEPPER=stepper_z1 DISTANCE=1 VELOCITY=5')).toContain(
        "The value 'stepper_z1' is not valid for STEPPER",
      );
      expect(await error('FORCE_MOVE STEPPER=stepper_z VELOCITY=5')).toContain('missing DISTANCE');
      expect(await error('FORCE_MOVE STEPPER=stepper_z DISTANCE=1 VELOCITY=0')).toContain(
        'VELOCITY must be above',
      );
    });
  });

  describe('the console', () => {
    async function talking() {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      const store = async (count?: number) =>
        (
          (await client.call('server.gcode_store', count === undefined ? {} : { count }))
            .result as { gcode_store: Array<{ message: string; time: number; type: string }> }
        ).gcode_store;
      return {
        sim,
        client,
        store,
        run: (script: string) => client.call('printer.gcode.script', { script }),
      };
    }

    it('keeps the commands of every program and the answers, in order', async () => {
      const { sim, store, run } = await talking();
      sim.noteCommand('G28');
      expect((await run('M118 meow')).result).toBe('ok');
      const lines = await store();
      expect(lines.map(({ message, type }) => [type, message])).toEqual([
        ['command', 'G28'],
        ['command', 'M118 meow'],
        ['response', 'echo: meow'],
      ]);
      expect(new Set(lines.map((line) => line.time)).size).toBe(3);
      expect((await store(1)).map((line) => line.message)).toEqual(['echo: meow']);
    });

    it('fails a command with its message on the console too, and takes an unknown one', async () => {
      const { store, run } = await talking();
      expect((await run('PURR')).result).toBe('ok');
      expect((await run('G1 X10')).error?.message).toContain('Must home axis first');
      expect((await store()).filter((line) => line.type === 'response')).toEqual([
        expect.objectContaining({ message: '// Unknown command:"PURR"' }),
        expect.objectContaining({ message: expect.stringMatching(/^!! Must home axis first/) }),
      ]);
    });

    it('lists the commands with a description, macros included', async () => {
      const { sim, client } = await talking();
      sim.addMacros({ PET_CAT: {} });
      const help = (await client.call('printer.gcode.help')).result as Record<string, string>;
      expect(help.STATUS).toBe('Report the printer status');
      expect(help.PET_CAT).toBe('G-Code macro');
      expect(help.G28).toBeUndefined();
    });
  });

  describe('bed screws', () => {
    async function measuring() {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.addScrewsTilt();
      sim.setScrewProbeMs(5);
      return { sim, client };
    }
    const status = async (client: TestClient) =>
      (
        (
          await client.call('printer.objects.query', {
            objects: { screws_tilt_adjust: null, configfile: ['settings'] },
          })
        ).result as {
          status: {
            screws_tilt_adjust: { results: Record<string, unknown>; error: boolean };
            configfile: { settings: Record<string, Record<string, unknown>> };
          };
        }
      ).status;

    it('lists the section with four screws and no result', async () => {
      const { client } = await measuring();
      const listed = await client.call('printer.objects.list');
      expect((listed.result as { objects: string[] }).objects).toContain('screws_tilt_adjust');
      const { screws_tilt_adjust, configfile } = await status(client);
      expect(screws_tilt_adjust).toEqual({ error: false, max_deviation: null, results: {} });
      expect(configfile.settings.screws_tilt_adjust).toMatchObject({
        screw1: [30, 30],
        screw1_name: 'front left screw',
        screw4: [30, 190],
        screw_thread: 'CW-M3',
      });
    });

    it('places other screws where a test asks, all level', async () => {
      const { sim, client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      sim.addScrewsTilt([
        [110, 200],
        [20, 20],
        [200, 20],
      ]);
      sim.setScrewProbeMs(1);
      const { configfile } = await status(client);
      expect(configfile.settings.screws_tilt_adjust).toMatchObject({
        screw1: [110, 200],
        screw3: [200, 20],
      });
      expect(configfile.settings.screws_tilt_adjust?.screw1_name).toBeUndefined();
      await client.call('printer.gcode.script', { script: 'G28' });
      await client.call('printer.gcode.script', { script: 'SCREWS_TILT_CALCULATE' });
      const results = (await status(client)).screws_tilt_adjust.results;
      expect(Object.values(results).map((screw) => (screw as { adjust: string }).adjust)).toEqual([
        '00:00',
        '00:00',
        '00:00',
      ]);
    });

    it('refuses to measure before homing', async () => {
      const { client } = await measuring();
      const reply = await client.call('printer.gcode.script', { script: 'SCREWS_TILT_CALCULATE' });
      expect(reply.error?.message).toMatch(/Must home axis first/);
    });

    it('probes each screw on the console and keeps the turns as Klipper does', async () => {
      const { sim, client } = await measuring();
      sim.setScrewHeights([2.36, 2.43, 2.29, 2.37]);
      await client.call('printer.gcode.script', { script: 'G28' });
      const reply = await client.call('printer.gcode.script', { script: 'SCREWS_TILT_CALCULATE' });
      expect(reply.error).toBeUndefined();
      const lines = client.notifications
        .filter((n) => n.method === 'notify_gcode_response')
        .map((n) => n.params[0]);
      expect(lines.filter((line) => String(line).includes('bed will contact'))).toEqual([
        '// probe: at 30.000,30.000 bed will contact at z=2.360000',
        '// probe: at 190.000,30.000 bed will contact at z=2.430000',
        '// probe: at 190.000,190.000 bed will contact at z=2.290000',
        '// probe: at 30.000,190.000 bed will contact at z=2.370000',
      ]);
      expect(lines).toContain(
        '// front right screw : x=190.0, y=30.0, z=2.43000 : adjust CCW 00:08',
      );
      const { screws_tilt_adjust } = await status(client);
      expect(screws_tilt_adjust.results).toEqual({
        screw1: { z: 2.36, sign: 'CW', adjust: '00:00', is_base: true },
        screw2: { z: 2.43, sign: 'CCW', adjust: '00:08', is_base: false },
        screw3: { z: 2.29, sign: 'CW', adjust: '00:08', is_base: false },
        screw4: { z: 2.37, sign: 'CCW', adjust: '00:01', is_base: false },
      });
    });

    it('forgets the result when Klipper restarts', async () => {
      const { client } = await measuring();
      await client.call('printer.gcode.script', { script: 'G28' });
      await client.call('printer.gcode.script', { script: 'SCREWS_TILT_CALCULATE' });
      expect(Object.keys((await status(client)).screws_tilt_adjust.results)).toHaveLength(4);
      await client.call('printer.restart');
      expect((await status(client)).screws_tilt_adjust.results).toEqual({});
    });

    it('does not know the command without the section', async () => {
      const { client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      await client.call('printer.gcode.script', { script: 'G28' });
      const reply = await client.call('printer.gcode.script', { script: 'SCREWS_TILT_CALCULATE' });
      expect(reply.result).toBe('ok');
      expect(client.notifications.at(-1)?.params).toEqual([
        '// Unknown command:"SCREWS_TILT_CALCULATE"',
      ]);
    });
  });

  describe('Spoolman', () => {
    const SPOOLMAN: SimSpoolman = {
      spools: [
        { id: 7, material: 'PLA', colourHex: 'FF8800', remainingG: 640, initialG: 1000 },
        { id: 8, material: 'PETG', colourHex: '2244AA', remainingG: 910, initialG: 1000 },
      ],
      activeId: 7,
    };

    async function withSpoolman(): Promise<{ sim: MoonrakerSim; client: TestClient }> {
      sim = await MoonrakerSim.start({ apiKey: 'cat-key', spoolman: SPOOLMAN });
      const client = await TestClient.open(sim);
      clients.push(client);
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      return { sim, client };
    }

    it('is listed in server.info only when enabled, and its methods do not exist without it', async () => {
      const { client } = await setup();
      await client.call('server.connection.identify', { api_key: 'cat-key' });
      const plain = await client.call('server.info');
      expect((plain.result as { components: string[] }).components).not.toContain('spoolman');
      expect((await client.call('server.spoolman.get_spool_id')).error?.code).toBe(-32601);

      await sim?.stop();
      const { client: enabled } = await withSpoolman();
      const info = await enabled.call('server.info');
      expect((info.result as { components: string[] }).components).toContain('spoolman');
    });

    it('a job started here lists the spool active at its start and each one set during it', async () => {
      const { sim, client } = await withSpoolman();
      sim.files.put('wand.gcode', new Uint8Array(1));
      sim.startPrint('wand.gcode');
      sim.setActiveSpool(8);
      sim.setActiveSpool(7);
      sim.finishPrint('complete');
      const reply = await client.call('server.history.list', {});
      const [job] = (reply.result as { jobs: Array<{ auxiliary_data: unknown }> }).jobs;
      expect(job?.auxiliary_data).toMatchObject([{ name: 'spool_ids', value: [7, 8] }]);
    });

    it('answers the active id and one spool through the proxy, in v2 only when asked', async () => {
      const { client } = await withSpoolman();
      expect((await client.call('server.spoolman.get_spool_id')).result).toEqual({ spool_id: 7 });
      const raw = {
        id: 7,
        registered: '2026-10-01T08:00:00Z',
        first_used: '2026-10-20T08:00:00Z',
        remaining_weight: 640,
        initial_weight: 1000,
        used_weight: 360,
        archived: false,
        filament: { id: 1, material: 'PLA', color_hex: 'FF8800' },
      };
      const v2 = await client.call('server.spoolman.proxy', {
        use_v2_response: true,
        request_method: 'GET',
        path: '/v1/spool/7',
      });
      expect(v2.result).toEqual({ response: raw, error: null });
      // Moonraker's default, version 1, passes Spoolman's answer on as it is.
      const v1 = await client.call('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool/7',
      });
      expect(v1.result).toEqual(raw);
    });

    it('lists the spools of one filament from the query, archived ones only when asked', async () => {
      const { client } = await withSpoolman();
      const ids = async (query: string) =>
        (
          (
            await client.call('server.spoolman.proxy', {
              use_v2_response: true,
              request_method: 'GET',
              path: '/v1/spool',
              query,
            })
          ).result as { response: { id: number }[] }
        ).response.map((spool) => spool.id);
      expect(await ids('filament.id=1&allow_archived=false')).toEqual([7, 8]);
      expect(await ids('filament.id=2&allow_archived=true')).toEqual([]);
    });

    it('refuses anything else through the proxy', async () => {
      const { client } = await withSpoolman();
      const deleted = await client.call('server.spoolman.proxy', {
        request_method: 'DELETE',
        path: '/v1/spool/7',
      });
      expect(deleted.error?.code).toBe(400);
      const other = await client.call('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/vendor',
      });
      expect(other.error?.code).toBe(400);
    });

    it('reports a missing spool as Spoolman’s error, inside the v2 answer', async () => {
      const { client } = await withSpoolman();
      const v1 = await client.call('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool/99',
      });
      expect(v1.error?.code).toBe(404);
      const v2 = await client.call('server.spoolman.proxy', {
        use_v2_response: true,
        request_method: 'GET',
        path: '/v1/spool/99',
      });
      expect(v2.result).toEqual({
        response: null,
        error: { status_code: 404, message: 'No spool with ID 99 found.' },
      });
    });

    it('sets the active spool and tells clients', async () => {
      const { client } = await withSpoolman();
      const reply = await client.call('server.spoolman.post_spool_id', { spool_id: 8 });
      expect(reply.error).toBeUndefined();
      expect((await client.call('server.spoolman.get_spool_id')).result).toEqual({ spool_id: 8 });
      expect(client.notifications).toEqual([
        { jsonrpc: '2.0', method: 'notify_active_spool_set', params: [{ spool_id: 8 }] },
      ]);
      expect(
        (await client.call('server.spoolman.post_spool_id', { spool_id: 99 })).error?.code,
      ).toBe(404);
    });

    it('changes the active spool by itself, tells clients, and can have none', async () => {
      const { sim, client } = await withSpoolman();
      sim.setActiveSpool(null);
      expect((await client.call('server.spoolman.get_spool_id')).result).toEqual({
        spool_id: null,
      });
      expect(client.notifications.at(-1)?.params).toEqual([{ spool_id: null }]);
    });

    it('changes the weight of a spool, and can be down', async () => {
      const { sim, client } = await withSpoolman();
      sim.setSpoolRemaining(7, 0);
      const spool = await client.call('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool/7',
      });
      expect(spool.result).toMatchObject({ remaining_weight: 0 });

      sim.setSpoolmanDown(true);
      expect((await client.call('server.spoolman.get_spool_id')).error?.code).toBe(503);
      sim.setSpoolmanDown(false);
      expect((await client.call('server.spoolman.get_spool_id')).result).toEqual({ spool_id: 7 });
    });
  });
});

describe('a file that prints its plate again and again (Klipper’s sdcard_loop)', () => {
  /** The loop holds 80 bytes, its last line with them; 10 come after it. */
  const looped = (begin: string, end = 'M808') =>
    [begin.padEnd(9), 'G1 X1 E1'.padEnd(79 - end.length - 1), end, 'M84'.padEnd(10)].join('\n');

  async function printing(file: string, loops = true) {
    const { sim, client } = await setup();
    await client.call('server.connection.identify', { api_key: 'cat-key' });
    if (loops) sim.addLoops();
    sim.files.put('belt.gcode', new TextEncoder().encode(file));
    sim.setFileMetadata('belt.gcode', { estimated_time: 100, filament_total: 800 });
    sim.startPrint('belt.gcode');
    const now = () => {
      const { print_stats: job, virtual_sdcard: card } = sim.status() as {
        print_stats: { state: string; print_duration: number; filament_used: number };
        virtual_sdcard: { progress: number };
      };
      return {
        state: job.state,
        printS: job.print_duration,
        filamentMm: job.filament_used,
        progress: Math.round(card.progress * 1000) / 1000,
      };
    };
    return { sim, client, now };
  }

  it.each(['M808 L3', 'SDCARD_LOOP_BEGIN COUNT=3'])(
    '%s goes back twice, while time and filament grow',
    async (begin) => {
      const end = begin === 'M808 L3' ? 'M808' : 'SDCARD_LOOP_END';
      const { sim, now } = await printing(looped(begin, end));
      const { length } = looped(begin, end);
      const from = (begin.padEnd(9).length + 1) / length;
      const passS = (100 * 80) / length;
      sim.tick(100 * from + passS / 2);
      expect(now().filamentMm).toBeCloseTo(400, 0);
      const half = now().progress;
      sim.tick(passS);
      expect(now()).toMatchObject({ state: 'printing', progress: half });
      expect(now().filamentMm).toBeCloseTo(1200, 0);
      sim.tick(passS);
      expect(now()).toMatchObject({ state: 'printing', progress: half });
      expect(now().printS).toBeCloseTo(100 * from + 2.5 * passS);
      sim.tick(passS);
      expect(now()).toMatchObject({ state: 'complete' });
      expect(now().filamentMm).toBeCloseTo(2400, 0);
    },
  );

  it('SDCARD_LOOP_DESIST ends the repeats after the pass under way', async () => {
    const { sim, client, now } = await printing(looped('M808 L0'));
    sim.tick(1000);
    expect(now().state).toBe('printing');
    await client.call('printer.gcode.script', { script: 'SDCARD_LOOP_DESIST' });
    expect(now().state).toBe('printing');
    sim.tick(100);
    expect(now().state).toBe('complete');
  });

  it('SDCARD_LOOP_DESIST before the loop begins changes nothing', async () => {
    const { sim, client, now } = await printing(looped('M808 L0'));
    sim.tick(5);
    await client.call('printer.gcode.script', { script: 'SDCARD_LOOP_DESIST' });
    sim.tick(1000);
    expect(now().state).toBe('printing');
  });

  it('a loop inside a pass is done with before the pass goes on', async () => {
    const file = looped('M808 L2').replace('G1 X1 E1', 'M808 L3\nG4 P1\nM808\n');
    const { sim, now } = await printing(file);
    const inner = 'G4 P1\nM808\n'.length;
    const pass = file.indexOf('M84') - file.indexOf('\n') - 1;
    // The second pass, and two more turns of the inner loop in each of the two.
    sim.tick((100 * (file.length + pass + 4 * inner)) / file.length - 1);
    expect(now().state).toBe('printing');
    sim.tick(2);
    expect(now().state).toBe('complete');
  });

  it('refuses the command from the file itself, as Klipper does', async () => {
    const { sim, client, now } = await printing(looped('M808 K'));
    sim.tick(20);
    expect(now().state).toBe('error');
    await client.call('server.info');
    expect(JSON.stringify(client.notifications)).toContain('Only permitted outside of a SD file.');
  });

  it('prints one pass on a printer without the module, which does not know the command', async () => {
    const { sim, client, now } = await printing(looped('M808 L3'), false);
    const answer = await client.call('printer.gcode.script', { script: 'SDCARD_LOOP_DESIST' });
    expect(answer.error).toBeUndefined();
    expect(JSON.stringify(client.notifications)).toContain('Unknown command');
    sim.tick(100);
    expect(now().state).toBe('complete');
  });
});
