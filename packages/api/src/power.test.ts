import type { PowerBudget } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFarmPower } from './power.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let power: PowerBudget;
let source: string;

async function printerOnSource(
  name: string,
  powerSourceId: string,
): Promise<Awaited<ReturnType<PrintFarm['addPrinter']>>> {
  const added = await farm.addPrinter(name, { powerSourceId });
  await until('the printer on its source', () => farm.t.farm.view(added.id)?.power !== null);
  return added;
}

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  const location = await t.locations.default();
  const created = await t.powerSources.create({
    locationId: location.id,
    name: 'Kitchen socket',
    capacity: 1,
  });
  source = created.id;
  power = await createFarmPower({ ...t, sources: t.powerSources, onHookError: () => {} });
});

afterAll(async () => {
  await farm?.close();
});

describe('the farm’s power budget', () => {
  it('a print outside the manager whose bed heats in on and off pulses holds no units', async () => {
    const mittens = await printerOnSource('Mittens', source);
    const socks = await printerOnSource('Socks', source);
    expect(farm.t.farm.view(socks.id)?.power?.cost).toBe(1);
    mittens.sim.setStatus({
      print_stats: { state: 'printing', filename: 'Laser mouse.gcode' },
      heater_bed: { temperature: 74, target: 75, power: 1 },
    });
    await until('the print', () => farm.t.farm.view(mittens.id)?.snapshot.job.state === 'printing');
    mittens.sim.setStatus({ heater_bed: { temperature: 75.5, target: 75, power: 0 } });
    mittens.sim.setStatus({ heater_bed: { temperature: 74.5, target: 75, power: 1 } });
    await until('the pulse', () => farm.t.farm.view(mittens.id)?.snapshot.heaters[0]?.power === 1);
    expect(power.held(source)).toBe(0);
    const claim = power.tryClaim(socks.id, 'preheat', farm.t.clock.now());
    expect(claim).not.toBeNull();
    claim?.release();
  });

  it('a claim is released and powerFreed raised', async () => {
    const location = await farm.t.locations.default();
    const shelf = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'Shelf socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(shelf.id);
    const tiger = await printerOnSource('Tiger', shelf.id);
    const freed: string[] = [];
    farm.t.hooks.powerFreed.tapPromise('power-test', async ({ sourceId }) => {
      freed.push(sourceId);
    });
    const claim = power.tryClaim(tiger.id, 'preheat', farm.t.clock.now());
    expect(claim).not.toBeNull();
    claim?.release();
    await until('power_freed', () => freed.includes(shelf.id));
  });
});
