import { afterEach, describe, expect, it } from 'vitest';
import { BUSY_FARM_MIX, type Fleet, planFleet, startFleet } from './fleet.ts';
import { TestClient } from './test-client.ts';

let fleet: Fleet | undefined;
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await fleet?.stop();
  fleet = undefined;
});

const NOW = new Date('2026-10-26T09:30:00Z');

describe('planFleet', () => {
  it('gives 60 printers of a busy farm their roles, cat names and staggered prints', () => {
    const plan = planFleet(60);
    const count = (role: string) => plan.filter((printer) => printer.role === role).length;
    expect(count('printing')).toBe(36);
    expect(count('paused')).toBe(3);
    expect(count('fault')).toBe(2);
    expect(count('offline')).toBe(2);
    expect(count('troubled')).toBe(2);
    expect(count('idle')).toBe(15);
    expect(new Set(plan.map((printer) => printer.name)).size).toBe(60);
    expect(plan[0]?.name).toBe('Luna 01');
    const printing = plan.filter((printer) => printer.role === 'printing');
    expect(new Set(printing.map((printer) => printer.printedS)).size).toBeGreaterThan(30);
    for (const printer of printing) expect(printer.printedS).toBeLessThan(printer.printS);
    // The roles are spread over the fleet, not lined up.
    expect(plan.slice(0, 15).some((printer) => printer.role !== 'printing')).toBe(true);
  });

  it('repeats a plan for the same seed and gives a small fleet one of each role', () => {
    expect(planFleet(60, { seed: 3 })).toEqual(planFleet(60, { seed: 3 }));
    expect(planFleet(60, { seed: 3 })).not.toEqual(planFleet(60, { seed: 4 }));
    const small = planFleet(6, { mix: BUSY_FARM_MIX });
    expect(small.map((printer) => printer.role).sort()).toEqual(
      ['fault', 'idle', 'offline', 'paused', 'printing', 'troubled'].sort(),
    );
  });
});

describe('startFleet', () => {
  it('starts each printer in its role and moves the prints on', async () => {
    const plan = planFleet(6);
    fleet = await startFleet(plan, { apiKey: 'cat-key', now: NOW });
    const of = (role: string) => {
      const member = fleet?.printers.find((printer) => printer.plan.role === role);
      if (member === undefined) throw new Error(`No ${role} printer`);
      return member.sim;
    };
    const printing = of('printing');
    expect(printing.status().print_stats?.state).toBe('printing');
    expect(of('paused').status().print_stats?.state).toBe('paused');
    expect(of('fault').status().webhooks?.state).toBe('shutdown');
    expect(of('idle').status().print_stats?.state).toBe('standby');
    await expect(TestClient.open(of('offline'))).rejects.toThrow();

    const before = printing.status().virtual_sdcard?.progress as number;
    const nozzle = () => (printing.status().extruder as { temperature: number }).temperature;
    const readings = new Set<number>();
    for (let i = 0; i < 5; i++) {
      fleet.step(60);
      readings.add(nozzle());
    }
    expect(printing.status().virtual_sdcard?.progress as number).toBeGreaterThan(before);
    // A hot nozzle wavers around its target.
    expect(readings.size).toBeGreaterThan(1);
    for (const reading of readings) expect(Math.abs(reading - 215)).toBeLessThan(0.5);
  });

  it('takes the whole fleet off the network and back, all but the unplugged printer', async () => {
    fleet = await startFleet(planFleet(6), { apiKey: 'cat-key', now: NOW });
    fleet.setOffline(true);
    for (const { sim } of fleet.printers) await expect(TestClient.open(sim)).rejects.toThrow();
    fleet.setOffline(false);
    for (const { plan, sim } of fleet.printers) {
      if (plan.role === 'offline') {
        await expect(TestClient.open(sim)).rejects.toThrow();
      } else {
        const client = await TestClient.open(sim);
        clients.push(client);
      }
    }
  });
});
