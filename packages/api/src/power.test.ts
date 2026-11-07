import { emptySnapshot, type PowerBudget } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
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
  it('a bed heating by hand holds the source’s units', async () => {
    const mittens = await printerOnSource('Mittens', source);
    const socks = await printerOnSource('Socks', source);
    expect(farm.t.farm.view(socks.id)?.power?.cost).toBe(1);
    mittens.sim.setStatus({ heater_bed: { temperature: 30, target: 60, power: 1 } });
    await until('the hold', () => power.holds(farm.t.clock.now()).length > 0);
    expect(power.tryClaim(socks.id, 'preheat', farm.t.clock.now())).toBeNull();
  });

  it('a snapshot reads only the printer it came from', async () => {
    const oreo = await printerOnSource('Oreo', source);
    const views = vi.spyOn(farm.t.farm, 'views');
    onTestFinished(() => views.mockRestore());
    power.observe(oreo.id, emptySnapshot('online'));
    expect(views).not.toHaveBeenCalled();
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
