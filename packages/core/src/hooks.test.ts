import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import { callSafely, createFarmHooks, type PrinterView, runGuards } from './hooks.ts';

const printer: PrinterView = {
  id: 'p1',
  name: 'Mittens',
  tags: [],
  place: null,
  location: { id: 'farm', name: 'Farm' },
  power: null,
  spool: null,
  profileId: null,
  photo: null,
  hiddenTemperatureSeries: [],
  hiddenCameras: [],
  filesFromPrinterId: null,
  mode: 'auto',
  needsCheck: null,
  state: 'idle',
  snapshot: emptySnapshot('online'),
  capabilities: ['status'],
  cameras: [],
  cameraAccess: 'server',
  remainingS: null,
  endsAt: null,
  waitingSince: null,
  coolingUntil: null,
  coolingS: 0,
  warnings: [],
  bedLevel: {
    enabled: false,
    availability: 'unknown',
    limitMm: 0.5,
    quickLimitMm: 1,
    latest: { quick: null, controlled: null },
    running: null,
    overdueDays: null,
  },
};

describe('callSafely', () => {
  it('keeps calling other taps when one throws', async () => {
    const hooks = createFarmHooks();
    const seen: string[] = [];
    hooks.printerUpdated.tapPromise('broken', async () => {
      throw new Error('boom');
    });
    hooks.printerUpdated.tap('sync-ok', (view) => {
      seen.push(`sync:${view.id}`);
    });
    hooks.printerUpdated.tapPromise('async-ok', async (view) => {
      seen.push(`async:${view.id}`);
    });
    const errors: string[] = [];
    await callSafely(hooks.printerUpdated, printer, (_error, tap) => errors.push(tap));
    expect(seen.sort()).toEqual(['async:p1', 'sync:p1']);
    expect(errors).toEqual(['broken']);
  });
});

describe('outcome hooks', () => {
  it('carries a service action and an adopted external print to their listeners', async () => {
    const hooks = createFarmHooks();
    const seen: string[] = [];
    hooks.serviceAction.tap('test', ({ printerId, action, by }) => {
      seen.push(`${printerId}:${action}:${by}`);
    });
    hooks.externalPrintAdopted.tap('test', ({ runId, printerId }) => {
      seen.push(`${runId}:${printerId}`);
    });
    await hooks.serviceAction.promise({ printerId: 'luna', action: 'cleared_repeat', by: null });
    await hooks.externalPrintAdopted.promise({ runId: 'run-1', printerId: 'luna' });
    expect(seen).toEqual(['luna:cleared_repeat:null', 'run-1:luna']);
  });
});

describe('callSafely timeouts', () => {
  it('gives up on a listener that never finishes', async () => {
    const hooks = createFarmHooks();
    hooks.printerUpdated.tapAsync('stuck', () => {});
    const seen: string[] = [];
    hooks.printerUpdated.tap('ok', (view) => {
      seen.push(view.id);
    });
    const errors: string[] = [];
    await callSafely(
      hooks.printerUpdated,
      printer,
      (error, tap) => errors.push(`${tap}:${String(error)}`),
      30,
    );
    expect(seen).toEqual(['p1']);
    expect(errors).toEqual(['stuck:Error: Hook listener timed out after 30 ms']);
  });
});

describe('runGuards', () => {
  it('allows when nobody objects', async () => {
    const hooks = createFarmHooks();
    expect(
      await runGuards(hooks.beforeStart, { printer }, { timeoutMs: 20, onTimeout: 'block' }),
    ).toEqual({
      allowed: true,
      reason: null,
    });
  });

  it('stops at the first veto', async () => {
    const hooks = createFarmHooks();
    const called: string[] = [];
    hooks.beforeStart.tapPromise('camera', async () => {
      called.push('camera');
      return { allow: false, reason: 'bed not empty' };
    });
    hooks.beforeStart.tapPromise('later', async () => {
      called.push('later');
      return undefined;
    });
    expect(
      await runGuards(hooks.beforeStart, { printer }, { timeoutMs: 20, onTimeout: 'block' }),
    ).toEqual({
      allowed: false,
      reason: 'bed not empty',
    });
    expect(called).toEqual(['camera']);
  });

  it('blocks or allows a hanging guard according to policy', async () => {
    const hooks = createFarmHooks();
    hooks.beforeStart.tapPromise('stuck', () => new Promise(() => {}));
    expect(
      await runGuards(hooks.beforeStart, { printer }, { timeoutMs: 20, onTimeout: 'block' }),
    ).toEqual({
      allowed: false,
      reason: 'timeout:stuck',
    });
    expect(
      await runGuards(hooks.beforeStart, { printer }, { timeoutMs: 20, onTimeout: 'allow' }),
    ).toEqual({
      allowed: true,
      reason: null,
    });
  });

  it('treats a throwing guard like a timeout', async () => {
    const hooks = createFarmHooks();
    hooks.beforeStart.tapPromise('crashing', async () => {
      throw new Error('boom');
    });
    expect(
      (await runGuards(hooks.beforeStart, { printer }, { timeoutMs: 20, onTimeout: 'block' }))
        .reason,
    ).toBe('error:crashing');
  });
});
