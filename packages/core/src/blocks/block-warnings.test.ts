import { describe, expect, it } from 'vitest';
import { emptySnapshot } from '../adapter.ts';
import type { PrinterView } from '../hooks.ts';
import type { PrinterMode, TechnicalState } from '../printer.ts';
import { printsPastOverrun } from './block-warnings.ts';
import type { BlockedStretch } from './model.ts';

const at = (iso: string) => new Date(iso);
const now = at('2026-10-26T10:00:00Z');

function view(
  name: string,
  state: TechnicalState,
  endsAt: string | null,
  mode: PrinterMode = 'auto',
): PrinterView {
  return {
    id: name.toLowerCase(),
    name,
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
    mode,
    needsCheck: null,
    state,
    snapshot: emptySnapshot('online'),
    capabilities: [],
    cameras: [],
    cameraAccess: 'server',
    remainingS: null,
    endsAt: endsAt === null ? null : at(endsAt),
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
}

/** The planned power cut of spec 5.15: 14:00 to 16:00 with 30 minutes of overrun. */
const cut: BlockedStretch = {
  from: at('2026-10-26T14:00:00Z'),
  to: at('2026-10-26T16:00:00Z'),
  blockIds: ['cut'],
  notes: ['planned power cut'],
  policy: {
    overrunMin: 30,
    preheatBeforeEndMin: 0,
    autoStartAfter: false,
    measurementsAllowed: false,
  },
};

describe('printsPastOverrun', () => {
  it('names a print that ends a minute after the window start plus its overrun', () => {
    const tiger = view('Tiger', 'printing', '2026-10-26T14:31:00Z');
    expect(printsPastOverrun([tiger], new Map([['tiger', [cut]]]), now)).toEqual([
      {
        printerId: 'tiger',
        printerName: 'Tiger',
        blockId: 'cut',
        note: 'planned power cut',
        endsAt: at('2026-10-26T14:31:00Z'),
        limit: at('2026-10-26T14:30:00Z'),
      },
    ]);
  });

  it('leaves a print that ends exactly at the limit alone', () => {
    const tiger = view('Tiger', 'printing', '2026-10-26T14:30:00Z');
    expect(printsPastOverrun([tiger], new Map([['tiger', [cut]]]), now)).toEqual([]);
  });

  it('names a print whatever the printer mode, and a paused one', () => {
    const luna = view('Luna', 'printing', '2026-10-26T15:00:00Z', 'manual');
    const nala = view('Nala', 'paused', '2026-10-26T15:00:00Z', 'out_of_service');
    const stretches = new Map([
      ['luna', [cut]],
      ['nala', [cut]],
    ]);
    expect(printsPastOverrun([luna, nala], stretches, now).map((w) => w.printerName)).toEqual([
      'Luna',
      'Nala',
    ]);
  });

  it('ignores printers that run nothing or have no estimate', () => {
    const views = [
      view('Luna', 'idle', null),
      view('Nala', 'awaiting_clear', '2026-10-26T15:00:00Z'),
      view('Mittens', 'printing', null),
      view('Socks', 'heating', '2026-10-26T15:00:00Z'),
    ];
    const stretches = new Map(views.map((v) => [v.id, [cut]]));
    expect(printsPastOverrun(views, stretches, now)).toEqual([]);
  });

  it('judges a print against the next stretch that has not ended, not an older one', () => {
    const over: BlockedStretch = {
      ...cut,
      from: at('2026-10-26T08:00:00Z'),
      to: at('2026-10-26T09:00:00Z'),
      blockIds: ['old'],
    };
    const tiger = view('Tiger', 'printing', '2026-10-26T14:20:00Z');
    expect(printsPastOverrun([tiger], new Map([['tiger', [over, cut]]]), now)).toEqual([]);
  });

  it('warns about a print that began before a window now in force', () => {
    const inForce: BlockedStretch = {
      ...cut,
      from: at('2026-10-26T09:30:00Z'),
      to: null,
      policy: { ...cut.policy, overrunMin: 0 },
    };
    const tiger = view('Tiger', 'printing', '2026-10-26T11:00:00Z');
    const [warning] = printsPastOverrun([tiger], new Map([['tiger', [inForce]]]), now);
    expect(warning?.limit).toEqual(at('2026-10-26T09:30:00Z'));
  });

  it('says nothing for a printer with no stretch', () => {
    const tiger = view('Tiger', 'printing', '2026-10-26T20:00:00Z');
    expect(printsPastOverrun([tiger], new Map(), now)).toEqual([]);
  });
});
