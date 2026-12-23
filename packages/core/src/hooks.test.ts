import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import {
  type BedLook,
  callSafely,
  createFarmHooks,
  type PrinterView,
  runBedLook,
  runGuards,
} from './hooks.ts';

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

describe('runBedLook', () => {
  const context = () => ({ printer, signal: new AbortController().signal });
  const errors: string[] = [];
  const options = {
    timeoutMs: 20,
    onError: (error: unknown, tap: string) => errors.push(`${tap}:${String(error)}`),
  };

  it('is null when nobody can look, and when those asked cannot look at this printer', async () => {
    const hooks = createFarmHooks();
    expect(await runBedLook(hooks.lookAtBed, context(), options)).toBeNull();
    hooks.lookAtBed.tapPromise('no camera', async () => undefined);
    expect(await runBedLook(hooks.lookAtBed, context(), options)).toBeNull();
  });

  it('takes the first answer', async () => {
    const hooks = createFarmHooks();
    const called: string[] = [];
    const answers = (name: string, look: BedLook | undefined) =>
      hooks.lookAtBed.tapPromise(name, async () => {
        called.push(name);
        return look;
      });
    answers('none', undefined);
    answers('camera', { state: 'not_empty' });
    answers('later', { state: 'empty' });
    expect(await runBedLook(hooks.lookAtBed, context(), options)).toEqual({ state: 'not_empty' });
    expect(called).toEqual(['none', 'camera']);
  });

  it('a listener that breaks or hangs could not tell', async () => {
    for (const listener of [
      async () => {
        throw new Error('no camera');
      },
      () => new Promise<undefined>(() => {}),
    ]) {
      errors.length = 0;
      const hooks = createFarmHooks();
      hooks.lookAtBed.tapPromise('camera', listener);
      expect(await runBedLook(hooks.lookAtBed, context(), options)).toEqual({
        state: 'cannot_tell',
        failed: true,
      });
      expect(errors).toHaveLength(1);
    }
  });

  it('stops with the start it is for, without a word in the log', async () => {
    errors.length = 0;
    const hooks = createFarmHooks();
    const start = new AbortController();
    let stopped = false;
    hooks.lookAtBed.tapPromise('camera', ({ signal }) => {
      signal.addEventListener('abort', () => {
        stopped = true;
      });
      return new Promise<undefined>(() => {});
    });
    const look = runBedLook(
      hooks.lookAtBed,
      { printer, signal: start.signal },
      { ...options, timeoutMs: 5_000 },
    );
    setTimeout(() => start.abort(), 5);
    expect(await look).toMatchObject({ state: 'cannot_tell' });
    expect(stopped).toBe(true);
    expect(errors).toEqual([]);
  });
});
