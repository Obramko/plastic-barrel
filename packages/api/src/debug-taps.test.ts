import {
  createFarmHooks,
  type DispatchJobEnd,
  type DispatchJobFactory,
  type FarmNotification,
  type PrinterView,
} from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { tapDebugLog, trackDispatchJobs } from './debug-taps.ts';
import { type DebugCategory, LogBook } from './log-book.ts';

const T0 = Date.UTC(2026, 10, 15, 9, 0, 0);

function setup(categories: DebugCategory[]) {
  const clock = { now: () => new Date(T0) };
  const book = new LogBook({ clock, chatKey: Buffer.alloc(32) });
  book.setCategories(categories);
  const hooks = createFarmHooks();
  const taps = tapDebugLog({ hooks, debug: book });
  const entries = () =>
    book
      .export({ people: 'shown', known: [], header: {} })
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { book, hooks, taps, entries };
}

function view(overrides: {
  connection?: PrinterView['snapshot']['connection'];
  klippy?: PrinterView['snapshot']['klippy'];
  job?: PrinterView['snapshot']['job']['state'];
  state?: PrinterView['state'];
  needsCheck?: PrinterView['needsCheck'];
}): PrinterView {
  return {
    id: 'p-mittens',
    name: 'Mittens',
    mode: 'auto',
    state: overrides.state ?? 'idle',
    needsCheck: overrides.needsCheck ?? null,
    snapshot: {
      connection: overrides.connection ?? 'online',
      klippy: overrides.klippy === undefined ? 'ready' : overrides.klippy,
      job: { state: overrides.job ?? 'standby', filename: null },
    },
  } as unknown as PrinterView;
}

describe('tapDebugLog: printer state', () => {
  it('writes a printer change only when a field it follows changed, with before and after', async () => {
    const { hooks, entries } = setup(['printer-state']);
    await hooks.printerUpdated.promise(view({ klippy: null, state: 'offline' }));
    await hooks.printerUpdated.promise(view({ klippy: null, state: 'offline' }));
    await hooks.printerUpdated.promise(
      view({ klippy: null, state: 'offline', needsCheck: { reason: 'reconnected' } }),
    );
    await hooks.printerUpdated.promise(
      view({ job: 'printing', state: 'printing', needsCheck: { reason: 'reconnected' } }),
    );
    const written = entries();
    expect(written.map((entry) => entry.msg)).toEqual([
      'Printer changed',
      'Printer changed',
      'Printer changed',
    ]);
    expect(written[0]).toMatchObject({
      category: 'printer-state',
      printerId: 'p-mittens',
      before: null,
      after: { connection: 'online', klippy: null, state: 'offline', needsCheck: null },
    });
    expect(written[1]).toMatchObject({
      before: { needsCheck: null },
      after: { needsCheck: 'reconnected' },
    });
    expect(written[2]).toMatchObject({
      before: { klippy: null, job: 'standby', state: 'offline' },
      after: { klippy: 'ready', job: 'printing', state: 'printing' },
    });
  });

  it('writes nothing while the category is off', async () => {
    const { hooks, entries } = setup([]);
    await hooks.printerUpdated.promise(view({}));
    expect(entries()).toEqual([]);
  });
});

describe('tapDebugLog: other categories', () => {
  it('writes notifications raised and closed', async () => {
    const { hooks, entries } = setup(['notifications']);
    const notification = {
      id: 'n-1',
      kind: 'needs_check',
      printerId: 'p-mittens',
      printerName: 'Mittens',
      reason: 'reconnected',
      closedReason: null,
    } as unknown as FarmNotification;
    await hooks.notification.promise(notification);
    await hooks.notificationClosed.promise({ ...notification, closedReason: 'resolved' } as never);
    expect(entries().map((entry) => [entry.msg, entry.kind, entry.printerId])).toEqual([
      ['Notification raised', 'needs_check', 'p-mittens'],
      ['Notification closed', 'needs_check', 'p-mittens'],
    ]);
  });

  it('writes uploads waiting, light changes and decision runs', async () => {
    const { hooks, taps, entries } = setup(['uploads', 'lights', 'scheduler']);
    await hooks.uploadChanged.promise({ waiting: 2 });
    await hooks.lightChanged.promise({ lightId: 'l-1', printerIds: ['p-mittens'] });
    taps.decisionRun({
      events: ['plate_cleared'],
      mode: 'shadow',
      startedAt: new Date(T0),
      endedAt: new Date(T0 + 42),
      failed: false,
    });
    await hooks.schedulerDecided.promise({
      mode: 'shadow',
      decidedAt: new Date(T0),
      decisions: [{ kind: 'wait', printerId: 'p-mittens' } as never],
    });
    expect(entries()).toEqual([
      expect.objectContaining({ category: 'uploads', msg: 'Uploads waiting', waiting: 2 }),
      expect.objectContaining({ category: 'lights', msg: 'Light changed', lightId: 'l-1' }),
      expect.objectContaining({
        category: 'scheduler',
        msg: 'Decision run',
        events: ['plate_cleared'],
        tookMs: 42,
        failed: false,
      }),
      expect.objectContaining({
        category: 'scheduler',
        msg: 'Decisions',
        decisions: [{ printerId: 'p-mittens', kind: 'wait' }],
      }),
    ]);
  });
});

describe('trackDispatchJobs', () => {
  it('counts running jobs and writes their start and end', () => {
    const { book, entries } = setup(['scheduler']);
    let finish: ((end: DispatchJobEnd) => void) | null = null;
    const inner: DispatchJobFactory = {
      start: (_reservation, _plate, done) => {
        finish = done;
        return { abort: () => {} };
      },
      interrupted: async () => {},
    };
    const ended: DispatchJobEnd[] = [];
    const jobs = trackDispatchJobs(inner, book);
    jobs.start({ printerId: 'p-mittens' } as never, { versionId: 'v-1' } as never, (end) =>
      ended.push(end),
    );
    expect(jobs.running()).toBe(1);
    (finish as unknown as (end: DispatchJobEnd) => void)({ kind: 'started' });
    expect(jobs.running()).toBe(0);
    expect(ended).toEqual([{ kind: 'started' }]);
    expect(entries().map((entry) => [entry.msg, entry.printerId])).toEqual([
      ['Dispatch job started', 'p-mittens'],
      ['Dispatch job ended', 'p-mittens'],
    ]);
  });
});
