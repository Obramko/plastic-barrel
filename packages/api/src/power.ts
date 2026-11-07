import {
  type Clock,
  callSafely,
  type FarmHooks,
  type FarmRuntime,
  PowerBudget,
  type PowerSource,
} from '@plastic-barrel/core';
import type { PowerSourceRepository } from '@plastic-barrel/db';

export interface FarmPowerDeps {
  farm: FarmRuntime;
  sources: PowerSourceRepository;
  hooks: FarmHooks;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * The farm's one power budget (scheduler spec 4.4): it hears every snapshot, reads printers from the
 * farm and reloads its sources when one changes.
 */
export async function createFarmPower(deps: FarmPowerDeps): Promise<PowerBudget> {
  const { farm, hooks, clock, onHookError } = deps;
  let sources: PowerSource[] = await deps.sources.list();
  const budget = new PowerBudget({
    clock,
    sources: () => sources,
    printer: (printerId) => {
      const view = farm.view(printerId);
      if (view === null) return null;
      return {
        power:
          view.power === null ? null : { sourceId: view.power.sourceId, cost: view.power.cost },
        preheatS: (farm.printerSettings(printerId)?.preheatMin.value ?? 0) * 60,
      };
    },
    onFreed: (sourceId) => {
      void callSafely(hooks.powerFreed, { sourceId }, onHookError);
    },
  });
  farm.setSnapshotObserver((printerId, snapshot) => budget.observe(printerId, snapshot));
  hooks.powerChanged.tapPromise('farm-power', async () => {
    sources = await deps.sources.list();
    budget.sourcesChanged();
  });
  return budget;
}
