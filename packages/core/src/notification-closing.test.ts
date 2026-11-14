import { describe, expect, it } from 'vitest';
import type { FarmNotification, NotificationKind } from './hooks.ts';
import {
  archivePrinter,
  CLOSING_KINDS,
  type PrinterState,
  settleFarm,
  settlePrinter,
} from './notification-closing.ts';

let next = 0;

function notification(
  kind: NotificationKind,
  overrides: Partial<FarmNotification> = {},
): FarmNotification {
  next += 1;
  return {
    id: `n${next}`,
    kind,
    printerId: 'whiskers',
    printerName: 'Whiskers',
    reason: null,
    hold: null,
    bed: null,
    recipientIds: null,
    toGroupChats: true,
    toPrivateChats: true,
    createdAt: new Date(Date.UTC(2026, 9, 31, 10, next)),
    closedAt: null,
    closedReason: null,
    ...overrides,
  };
}

/** Whiskers online and idle, its plate waiting, nothing to check and no warnings. */
const waiting: PrinterState = {
  online: true,
  printing: false,
  paused: false,
  plateCleared: false,
  needsCheck: false,
  outOfService: false,
  warningConditions: [],
};

describe('settlePrinter', () => {
  it.each(['print_finished', 'print_failed', 'print_cancelled'] as const)(
    'keeps %s open while the plate waits and closes it once cleared',
    (kind) => {
      const open = notification(kind);
      expect(settlePrinter([open], waiting)).toEqual([]);
      expect(settlePrinter([open], { ...waiting, plateCleared: true })).toEqual([
        { id: open.id, reason: 'plate_cleared' },
      ]);
    },
  );

  it.each(['run_needs_details', 'repeat_not_started'] as const)(
    'leaves %s to the code that raised it: printer state never closes it',
    (kind) => {
      const open = notification(kind);
      expect(settlePrinter([open], waiting)).toEqual([]);
      expect(settlePrinter([open], { ...waiting, plateCleared: true, online: false })).toEqual([]);
    },
  );

  it('closes a print notification as a new print when a print runs on the plate', () => {
    const finished = notification('print_finished');
    expect(settlePrinter([finished], { ...waiting, plateCleared: true, printing: true })).toEqual([
      { id: finished.id, reason: 'print_started' },
    ]);
  });

  it('closes a failed print start once the printer starts a print', () => {
    const failed = notification('print_start_failed', { reason: 'start_failed' });
    expect(settlePrinter([failed], waiting)).toEqual([]);
    expect(settlePrinter([failed], { ...waiting, printing: true })).toEqual([
      { id: failed.id, reason: 'print_started' },
    ]);
  });

  it('closes a repeat that did not start once the printer starts a print', () => {
    const refused = notification('repeat_not_started', { reason: 'print_blocked' });
    expect(settlePrinter([refused], waiting)).toEqual([]);
    expect(settlePrinter([refused], { ...waiting, printing: true })).toEqual([
      { id: refused.id, reason: 'print_started' },
    ]);
  });

  it('closes an older print notification when a newer one exists, and keeps the newer', () => {
    const older = notification('print_finished');
    const newer = notification('print_failed');
    expect(settlePrinter([newer, older], waiting)).toEqual([
      { id: older.id, reason: 'print_started' },
    ]);
  });

  it('keeps a pause notification open while the printer is paused', () => {
    const paused = notification('print_paused');
    expect(settlePrinter([paused], { ...waiting, printing: true, paused: true })).toEqual([]);
    expect(
      settlePrinter([paused], { ...waiting, online: false, printing: true, paused: true }),
    ).toEqual([]);
  });

  it('closes a pause notification as resumed when the print runs again', () => {
    const paused = notification('print_paused');
    expect(settlePrinter([paused], { ...waiting, printing: true })).toEqual([
      { id: paused.id, reason: 'resumed' },
    ]);
  });

  it('closes a pause notification as ended when the job is over', () => {
    const paused = notification('print_paused');
    expect(settlePrinter([paused], waiting)).toEqual([{ id: paused.id, reason: 'print_ended' }]);
  });

  it('closes a needs-check notification once the check is lifted', () => {
    const check = notification('needs_check', { reason: 'first_connection' });
    expect(settlePrinter([check], { ...waiting, needsCheck: true })).toEqual([]);
    expect(settlePrinter([check], waiting)).toEqual([{ id: check.id, reason: 'checked' }]);
  });

  it('closes an offline notification once the printer is online', () => {
    const offline = notification('printer_offline');
    expect(settlePrinter([offline], { ...waiting, online: false })).toEqual([]);
    expect(settlePrinter([offline], waiting)).toEqual([{ id: offline.id, reason: 'online' }]);
  });

  it('closes a warning once no open warning of its condition is left', () => {
    const warning = notification('printer_warning', { reason: 'driver_overheating' });
    expect(
      settlePrinter([warning], {
        ...waiting,
        warningConditions: ['driver_overheating', 'host_throttled'],
      }),
    ).toEqual([]);
    expect(settlePrinter([warning], { ...waiting, warningConditions: ['host_throttled'] })).toEqual(
      [{ id: warning.id, reason: 'warning_cleared' }],
    );
  });

  it('closes a warning that names no condition only when no warning is left', () => {
    const warning = notification('printer_warning');
    expect(settlePrinter([warning], { ...waiting, warningConditions: ['host_throttled'] })).toEqual(
      [],
    );
    expect(settlePrinter([warning], waiting)).toEqual([
      { id: warning.id, reason: 'warning_cleared' },
    ]);
  });

  it.each([
    'printer_online',
    'clearing_hold_ended',
    'catalog_rate_limited',
    'print_block_set',
    'deadline_at_risk',
  ] as const)('never closes %s by itself', (kind) => {
    expect(
      settlePrinter([notification(kind)], {
        ...waiting,
        plateCleared: true,
        printing: true,
      }),
    ).toEqual([]);
  });

  it('closes everything about a printer out of service or gone', () => {
    const finished = notification('print_finished');
    const online = notification('printer_online');
    const removed = [
      { id: finished.id, reason: 'printer_removed' },
      { id: online.id, reason: 'printer_removed' },
    ];
    expect(settlePrinter([finished, online], { ...waiting, outOfService: true })).toEqual(removed);
    expect(settlePrinter([finished, online], null)).toEqual(removed);
  });

  it('keeps run_needs_details open on a printer out of service, and closes it when the printer is gone', () => {
    const wait = notification('run_needs_details');
    expect(settlePrinter([wait], { ...waiting, outOfService: true })).toEqual([]);
    expect(settlePrinter([wait], null)).toEqual([{ id: wait.id, reason: 'printer_removed' }]);
  });

  describe('the left-on warning of a printer out of service', () => {
    const repair: PrinterState = { ...waiting, outOfService: true, warningConditions: ['left_on'] };

    it('stays open while the warning is open', () => {
      const leftOn = notification('printer_warning', { reason: 'left_on' });
      expect(settlePrinter([leftOn], repair)).toEqual([]);
    });

    it('closes once the warning is gone', () => {
      const leftOn = notification('printer_warning', { reason: 'left_on' });
      expect(settlePrinter([leftOn], { ...repair, warningConditions: [] })).toEqual([
        { id: leftOn.id, reason: 'warning_cleared' },
      ]);
    });

    it('closes when the printer is gone or archived', () => {
      const leftOn = notification('printer_warning', { reason: 'left_on' });
      expect(settlePrinter([leftOn], null)).toEqual([{ id: leftOn.id, reason: 'printer_removed' }]);
      expect(archivePrinter([leftOn])).toEqual([{ id: leftOn.id, reason: 'printer_archived' }]);
    });

    it('leaves the printer’s other warnings closing as before', () => {
      const leftOn = notification('printer_warning', { reason: 'left_on' });
      const hot = notification('printer_warning', { reason: 'driver_overheating' });
      const unnamed = notification('printer_warning');
      expect(
        settlePrinter([leftOn, hot, unnamed], {
          ...repair,
          warningConditions: ['left_on', 'driver_overheating'],
        }),
      ).toEqual([
        { id: hot.id, reason: 'printer_removed' },
        { id: unnamed.id, reason: 'printer_removed' },
      ]);
    });
  });
});

describe('CLOSING_KINDS', () => {
  it('watches failed print starts, repeats that did not start and waiting uploads', () => {
    expect(CLOSING_KINDS).toContain('print_start_failed');
    expect(CLOSING_KINDS).toContain('repeat_not_started');
    expect(CLOSING_KINDS).toContain('upload_waiting');
  });

  it('watches automatic plate versions and failed distributions, which their code closes', () => {
    expect(CLOSING_KINDS).toContain('plate_version_added');
    expect(CLOSING_KINDS).toContain('distribution_failed');
  });
});

describe('settleFarm', () => {
  it('closes the hold notifications once no hold is in force', () => {
    const set = notification('clearing_hold_set', { printerId: null, printerName: '' });
    const changed = notification('clearing_hold_changed', { printerId: null, printerName: '' });
    const block = notification('print_block_set', { printerId: null, printerName: '' });
    // A waiting upload closes when the upload is decided, not with the hold.
    const upload = notification('upload_waiting', { printerId: null, printerName: '' });
    expect(settleFarm([set, changed, block, upload], true)).toEqual([]);
    expect(settleFarm([set, changed, block, upload], false)).toEqual([
      { id: set.id, reason: 'hold_ended' },
      { id: changed.id, reason: 'hold_ended' },
    ]);
  });
});

describe('archivePrinter', () => {
  it('closes every open notification of the printer as archived', () => {
    const finished = notification('print_finished');
    const check = notification('needs_check');
    expect(archivePrinter([finished, check])).toEqual([
      { id: finished.id, reason: 'printer_archived' },
      { id: check.id, reason: 'printer_archived' },
    ]);
  });
});
