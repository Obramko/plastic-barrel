import {
  createFarmHooks,
  type FarmNotification,
  type FarmRuntime,
  type PrinterView,
  type SpoolRefusal,
} from '@plastic-barrel/core';
import { expect, it } from 'vitest';
import { ServiceActions, type ServiceActionsDeps } from './service-files.ts';

const spool = (id: string, remainingG = 200) =>
  ({
    source: 'spoolman',
    id,
    material: 'PLA',
    colour: '000000',
    remainingG,
  }) as PrinterView['spool'];

/** Whiskers, whose farm refuses every "spool replaced" for `refusal`. */
function whiskers(change: Partial<PrinterView> = {}) {
  let view = { id: 'whiskers', name: 'Whiskers', spool: spool('57'), ...change } as PrinterView;
  let refusal: SpoolRefusal = 'no_unused_spool';
  const hooks = createFarmHooks();
  const open: Array<{ reason: string | null }> = [];
  const closed: string[] = [];
  const logged: string[] = [];
  const farm = {
    view: () => view,
    replaceSpool: async () => ({ ok: false, reason: refusal }),
    announceOnce: async (_kind: string, _printer: unknown, reason: string | null) => {
      if (open.length > 0) return false;
      open.push({ reason });
      return true;
    },
    closeAbout: async (
      _kind: string,
      _printerId: string,
      reason: string,
      matches: (notification: FarmNotification) => boolean = () => true,
    ) => {
      for (const one of open.filter((notification) => matches(notification as FarmNotification))) {
        open.splice(open.indexOf(one), 1);
        closed.push(reason);
      }
    },
  } as unknown as FarmRuntime;
  const actions = new ServiceActions({
    farm,
    hooks,
    runs: {} as ServiceActionsDeps['runs'],
    clearing: {} as ServiceActionsDeps['clearing'],
    settings: { farm: async () => ({}) },
    onHookError: (error) => {
      throw error;
    },
    onRefused: (_printerId, reason) => logged.push(reason),
  });
  actions.start();
  return {
    press: () => actions.act('whiskers', 'spool_replaced', null),
    refuse: (reason: SpoolRefusal) => {
      refusal = reason;
    },
    update: (next: Partial<PrinterView>) => {
      view = { ...view, ...next };
      return hooks.printerUpdated.promise(view);
    },
    reasons: () => open.map(({ reason }) => reason),
    hooks,
    closed,
    logged,
  };
}

it('says it again only when the reason is another one', async () => {
  const { press, refuse, reasons, closed } = whiskers();
  refuse('spoolman_unreachable');
  await press();
  await press();
  expect(reasons()).toEqual(['spoolman_unreachable']);
  expect(closed).toEqual([]);
  refuse('no_unused_spool');
  await press();
  expect(reasons()).toEqual(['no_unused_spool']);
  expect(closed).toEqual(['reminded_again']);
});

it('closes when the printer holds another spool, not when the old one loses weight', async () => {
  const { press, update, reasons, closed } = whiskers();
  await press();
  await update({ spool: spool('57', 150) });
  // The printer may report no spool for a moment, as while Spoolman restarts.
  await update({ spool: null });
  await update({ spool: spool('57', 150) });
  expect(reasons()).toEqual(['no_unused_spool']);
  await update({ spool: spool('58') });
  expect(reasons()).toEqual([]);
  expect(closed).toEqual(['spool_replaced']);
});

it('closes when a spool replaced goes through after all', async () => {
  const { press, hooks, reasons } = whiskers();
  await press();
  await hooks.spoolReplaced.promise({ printerId: 'whiskers' });
  expect(reasons()).toEqual([]);
});

it('tells nobody on a printer whose filament the farm does not track', async () => {
  const at = new Date('2026-12-22T09:00:00Z');
  const { press, refuse, reasons, logged } = whiskers({
    spool: null,
    untracked: { since: at, changedAt: at, entries: [] },
  });
  refuse('no_filament_known');
  await press();
  expect(reasons()).toEqual([]);
  expect(logged).toEqual(['no_filament_known']);
});
