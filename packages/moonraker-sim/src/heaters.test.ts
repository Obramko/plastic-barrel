import { afterEach, describe, expect, it } from 'vitest';
import { MoonrakerSim } from './sim.ts';
import { TestClient } from './test-client.ts';

let sim: MoonrakerSim | undefined;
let client: TestClient | undefined;

async function setup(): Promise<{ sim: MoonrakerSim; client: TestClient }> {
  sim = await MoonrakerSim.start();
  client = await TestClient.open(sim);
  await client.call('server.connection.identify', {
    client_name: 'test',
    version: '1',
    type: 'other',
    url: 'x',
  });
  return { sim, client };
}

async function bed(c: TestClient): Promise<{ temperature: number; target: number }> {
  const answer = await c.call('printer.objects.query', { objects: { heater_bed: null } });
  const result = answer.result as {
    status: { heater_bed: { temperature: number; target: number } };
  };
  return result.status.heater_bed;
}

async function printStats(c: TestClient): Promise<{ state: string; filename: string }> {
  const answer = await c.call('printer.objects.query', { objects: { print_stats: null } });
  return (answer.result as { status: { print_stats: { state: string; filename: string } } }).status
    .print_stats;
}

afterEach(async () => {
  client?.close();
  await sim?.stop();
  sim = undefined;
  client = undefined;
});

describe('the heater curve', () => {
  it('a bed heats towards its target as time ticks', async () => {
    const { sim, client } = await setup();
    await client.call('printer.gcode.script', {
      script: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
    });
    sim.tick(10);
    expect(await bed(client)).toMatchObject({ temperature: 37, target: 60 });
    sim.tick(1000);
    expect((await bed(client)).temperature).toBe(60);
  });

  it('a slow heater stays short of its target', async () => {
    const { sim, client } = await setup();
    sim.setHeatRate('heater_bed', 0.01);
    await client.call('printer.gcode.script', {
      script: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
    });
    sim.tick(100);
    expect((await bed(client)).temperature).toBe(23);
  });

  it('a target above max_temp is refused as Klipper does', async () => {
    const { client } = await setup();
    const answer = await client.call('printer.gcode.script', {
      script: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=150',
    });
    expect(answer.error?.message).toContain('out of range');
    expect((await bed(client)).target).toBe(0);
  });

  it('TURN_OFF_HEATERS clears every target and the bed cools', async () => {
    const { sim, client } = await setup();
    await client.call('printer.gcode.script', {
      script: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
    });
    sim.tick(1000);
    await client.call('printer.gcode.script', { script: 'TURN_OFF_HEATERS' });
    sim.tick(10);
    expect(await bed(client)).toMatchObject({ temperature: 45, target: 0 });
  });
});

describe('print jobs', () => {
  it('a print starts for a file that exists', async () => {
    const { sim, client } = await setup();
    sim.files.put('Cat Café/Wand handles x4 v1.gcode', new Uint8Array(4));
    const answer = await client.call('printer.print.start', {
      filename: 'Cat Café/Wand handles x4 v1.gcode',
    });
    expect(answer.error).toBeUndefined();
    expect(await printStats(client)).toMatchObject({
      state: 'printing',
      filename: 'Cat Café/Wand handles x4 v1.gcode',
    });
    expect(sim.files.inUse).toBe('Cat Café/Wand handles x4 v1.gcode');
    expect(sim.printStarts).toEqual(['Cat Café/Wand handles x4 v1.gcode']);
  });

  it('a missing file is refused', async () => {
    const { client } = await setup();
    const answer = await client.call('printer.print.start', { filename: 'gone.gcode' });
    expect(answer.error?.message).toBe('File not found');
  });

  it('a busy printer refuses a second start', async () => {
    const { sim, client } = await setup();
    sim.files.put('a.gcode', new Uint8Array(1));
    sim.files.put('b.gcode', new Uint8Array(1));
    await client.call('printer.print.start', { filename: 'a.gcode' });
    const answer = await client.call('printer.print.start', { filename: 'b.gcode' });
    expect(answer.error?.message).toBe('Printer is busy');
  });

  it('finishPrint ends the job and frees the file', async () => {
    const { sim, client } = await setup();
    sim.files.put('a.gcode', new Uint8Array(1));
    await client.call('printer.print.start', { filename: 'a.gcode' });
    await client.call('printer.gcode.script', {
      script: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
    });
    sim.finishPrint('complete');
    expect((await printStats(client)).state).toBe('complete');
    expect(sim.files.inUse).toBeNull();
    expect((await bed(client)).target).toBe(0);
  });

  it('a job ends complete once ticks cover its length', async () => {
    const { sim, client } = await setup();
    sim.files.put('a.gcode', new Uint8Array(1));
    sim.setFileMetadata('a.gcode', { estimated_time: 100 });
    await client.call('printer.print.start', { filename: 'a.gcode' });
    sim.tick(50);
    const answer = await client.call('printer.objects.query', {
      objects: { virtual_sdcard: null },
    });
    expect(answer.result).toMatchObject({ status: { virtual_sdcard: { progress: 0.5 } } });
    sim.tick(50);
    expect((await printStats(client)).state).toBe('complete');
  });

  it('printer.print.cancel cancels the job', async () => {
    const { sim, client } = await setup();
    sim.files.put('a.gcode', new Uint8Array(1));
    await client.call('printer.print.start', { filename: 'a.gcode' });
    await client.call('printer.print.cancel');
    expect((await printStats(client)).state).toBe('cancelled');
  });

  it('history lists the job with its filename', async () => {
    const { sim, client } = await setup();
    sim.files.put('a.gcode', new Uint8Array(1));
    sim.files.put('b.gcode', new Uint8Array(1));
    await client.call('printer.print.start', { filename: 'a.gcode' });
    sim.finishPrint('complete');
    await client.call('printer.print.start', { filename: 'b.gcode' });
    const answer = await client.call('server.history.list', { limit: 1 });
    expect(answer.result).toEqual({
      count: 2,
      jobs: [{ job_id: '000002', filename: 'b.gcode', status: 'in_progress' }],
    });
  });

  it('a refused start answers once and the next one goes through', async () => {
    const { sim, client } = await setup();
    sim.files.put('a.gcode', new Uint8Array(1));
    sim.failNextPrintStart('refuse');
    const refused = await client.call('printer.print.start', { filename: 'a.gcode' });
    expect(refused.error).toBeDefined();
    const started = await client.call('printer.print.start', { filename: 'a.gcode' });
    expect(started.error).toBeUndefined();
  });

  it('a silent start sends no answer and starts nothing', async () => {
    const { sim, client } = await setup();
    sim.files.put('a.gcode', new Uint8Array(1));
    sim.failNextPrintStart('silent');
    let answered = false;
    void client.call('printer.print.start', { filename: 'a.gcode' }).then(() => {
      answered = true;
    });
    await client.flush();
    expect(answered).toBe(false);
    expect(sim.printStarts).toEqual(['a.gcode']);
    expect((await printStats(client)).state).toBe('standby');
  });
});
