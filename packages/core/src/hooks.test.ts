import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import {
  callSafely,
  createFarmHooks,
  filterSafely,
  type PrinterView,
  rankSafely,
  runGuards,
} from './hooks.ts';
import { laserMouse } from './scheduler/fixtures/laser-mouse.ts';
import type { Option } from './scheduler/model.ts';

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

describe('filterSafely', () => {
  const input = laserMouse();
  const plates = { luna: ['mouse-bodies', 'mouse-ears'], tiger: ['mouse-bodies'] };

  it('hands each tap what the taps before it left, and keeps only plates it was given', async () => {
    const hooks = createFarmHooks();
    const seen: unknown[] = [];
    hooks.filterCandidates.tapPromise('no-ears', async (current) => {
      seen.push(structuredClone(current));
      return { ...current, luna: (current.luna ?? []).filter((id) => id !== 'mouse-ears') };
    });
    hooks.filterCandidates.tap('adds-a-plate', (current) => ({
      ...current,
      tiger: [...(current.tiger ?? []), 'scratching-post'],
    }));
    hooks.filterCandidates.tap('keeps-all', () => undefined as never);
    const errors: string[] = [];
    const result = await filterSafely(hooks.filterCandidates, plates, { input }, (_e, tap) =>
      errors.push(tap),
    );
    expect(seen).toEqual([plates]);
    // A plate a tap adds is not a candidate it may make up.
    expect(result).toEqual({ luna: ['mouse-bodies'], tiger: ['mouse-bodies'] });
    expect(errors).toEqual([]);
  });

  it('skips a tap that throws, hangs or answers garbage, and goes on with the plates before it', async () => {
    const hooks = createFarmHooks();
    hooks.filterCandidates.tap('throws', () => {
      throw new Error('hairball');
    });
    hooks.filterCandidates.tapPromise('hangs', () => new Promise(() => {}));
    hooks.filterCandidates.tap('not-an-object', () => 'all of them' as never);
    hooks.filterCandidates.tap('forgets-a-printer', () => ({ luna: [] }));
    hooks.filterCandidates.tap(
      'ids-are-not-strings',
      (current) => ({ ...current, luna: [1] }) as never,
    );
    hooks.filterCandidates.tap('changes-in-place', (current) => {
      current.tiger = [];
      throw new Error('then gives up');
    });
    hooks.filterCandidates.tap('no-ears', (current) => ({
      ...current,
      luna: ['mouse-bodies'],
    }));
    const errors: string[] = [];
    const result = await filterSafely(
      hooks.filterCandidates,
      plates,
      { input },
      (_error, tap) => errors.push(tap),
      20,
    );
    expect(result).toEqual({ luna: ['mouse-bodies'], tiger: ['mouse-bodies'] });
    expect(errors).toEqual([
      'throws',
      'hangs',
      'not-an-object',
      'forgets-a-printer',
      'ids-are-not-strings',
      'changes-in-place',
    ]);
  });
});

describe('rankSafely', () => {
  const input = laserMouse();
  const option = (plateId: string) => ({ plateId, heatAt: new Date(0) }) as unknown as Option;
  const options = [option('mouse-bodies'), option('mouse-ears'), option('mouse-tails')];

  it('reorders the options as each tap answers, keeping the engine’s own objects', () => {
    const hooks = createFarmHooks();
    hooks.rankCandidates.tap('tails-first', (current) => [
      ...current.filter((o) => o.plateId === 'mouse-tails'),
      ...current.filter((o) => o.plateId !== 'mouse-tails'),
    ]);
    hooks.rankCandidates.tap('moves-a-time', (current, context) => {
      expect(context).toEqual({ printerId: 'luna', input });
      return current.map((o) => ({ ...o, heatAt: new Date(1) }));
    });
    hooks.rankCandidates.tap('keeps-order', () => undefined as never);
    const errors: string[] = [];
    const result = rankSafely(
      hooks.rankCandidates,
      options,
      { printerId: 'luna', input },
      (_e, tap) => errors.push(tap),
    );
    expect(result.map((o) => o.plateId)).toEqual(['mouse-tails', 'mouse-bodies', 'mouse-ears']);
    // A tap reorders; it does not change what the engine worked out.
    expect(result[0]).toBe(options[2]);
    expect(result[0]?.heatAt).toEqual(new Date(0));
    expect(errors).toEqual([]);
  });

  it('skips a tap that throws or answers anything but a reordering of the same options', () => {
    const hooks = createFarmHooks();
    hooks.rankCandidates.tap('throws', () => {
      throw new Error('hairball');
    });
    hooks.rankCandidates.tap('not-an-array', () => 'mouse-ears first' as never);
    hooks.rankCandidates.tap('drops-one', (current) => current.slice(1));
    hooks.rankCandidates.tap(
      'twice',
      (current) => [current[0], current[0], current[1]] as Option[],
    );
    hooks.rankCandidates.tap('made-up', (current) => [option('laser'), ...current.slice(1)]);
    hooks.rankCandidates.tap('changes-in-place', (current) => {
      current.reverse();
      throw new Error('then gives up');
    });
    hooks.rankCandidates.tap('ears-first', (current) => [
      current[1] as Option,
      current[0] as Option,
      current[2] as Option,
    ]);
    const errors: string[] = [];
    const result = rankSafely(
      hooks.rankCandidates,
      options,
      { printerId: 'luna', input },
      (_e, tap) => errors.push(tap),
    );
    expect(result).toEqual([options[1], options[0], options[2]]);
    expect(errors).toEqual([
      'throws',
      'not-an-array',
      'drops-one',
      'twice',
      'made-up',
      'changes-in-place',
    ]);
  });

  it('answers the same list without taps', () => {
    const hooks = createFarmHooks();
    expect(rankSafely(hooks.rankCandidates, options, { printerId: 'luna', input }, () => {})).toBe(
      options,
    );
  });
});
